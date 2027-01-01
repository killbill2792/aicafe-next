import { doing, planAdoption, resultWords, reviewAt, trialDays, whoActs, withResults, stillCounts } from "./decision-review";
import { cardFigure, goalWords, nextWords, withoutOwnDays } from "./plan-words";
import { localClock } from "./cafe-clock";
import { interruptedCalls } from "./mcp-calls";
import {reportInput,availableReports} from "./follow-up";
import { waitUntil } from "@vercel/functions";
import { z } from "zod";
import { routine } from "./routines";
import { cafeKnowledgeInput, cafeKnowledgeQuery } from "../integration/business-mcp";
import { workforceRoster } from "../../lib/luna/workforce/roster";
import { authorized, conversationInputParts, failure, imageResponse, json, noCache } from "./http";
import { answerDecidedPlan, eventsResponse, listen, takenMessage } from "./conversations";
import { ownerStaffRequest } from "./staff-http";
import { configuredWorkforce, AccessError, employeeDisplay, planMessageId, referenceLabels, responsibilities, type Workforce } from "./workforce";
import type { Chore, JobEntry, MethodEntry, ReviewEntry, WorkMeasures } from "./workspace-contract";
import { jobEntry, shownJob, workMeasures } from "./jobs";
import type { Employee, Owner } from "../business/workforce-store";
import type { Automation } from "../ai/managed-agents";
import type { WorkspaceFile } from "../integration/vercel-desktop";

const text = z.string().trim().min(1);
const uuid = z.uuid();
const profile = z.object({ name: text, role: text, objectives: text });
/** How often an owner's own responsibility is due, on days that exist. */
const every = <T extends string>(period: T, days: number) => z.strictObject({ every: z.literal(period), on: z.array(z.number().int().min(1).max(days)).min(1).max(days).optional() });
const howOften = z.union([z.strictObject({ every: z.enum(["day", "quarter"]) }), every("week", 7), every("month", 31)]);
const create = profile.extend({ id: uuid, autonomous: z.boolean().default(true) });
const appearance = z.object({
  kind: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
});

async function input<T>(request: Request, schema: z.ZodType<T>) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) throw new AccessError(400, "The request fields are invalid.");
  return parsed.data;
}

const employeeSummary = (employee: Employee) => ({
  ...employeeDisplay(employee),
  ...(responsibilities(employee) ? { responsibilities: responsibilities(employee) } : { objectives: employee.objectives }),
  state: employee.state,
  autonomous: employee.autonomous,
  conversationId: employee.work_session_id,
  appearance: employee.appearance ?? {},
});

function routineSummary(automation: Automation) {
  const { target, metadata, ...schedule } = automation;
  return {
    ...schedule,
    instructions: target.type === "existing_session" ? target.instructions : undefined,
    // Follow-ups an employee created and routines it proposed for the owner's approval.
    ...(metadata?.aicafe_managed_routine === "true" ? { set_up_by_employee: true } : {}),
  };
}

async function schedules(request: Request, workforce: Workforce, owner: Owner, employee: Employee, scheduleId?: string) {
  if (!employee.autonomous) throw new AccessError(404, "Routines are unavailable for this employee.");
  if (request.method === "POST" && !scheduleId) {
    const { requestId, instructions, ...timing } = await input(request, routine.and(z.object({ requestId: uuid })));
    return json(routineSummary(await workforce.createRoutine(owner, employee.id, requestId, timing, instructions)), 201);
  }
  if (request.method === "GET" && !scheduleId) {
    // Reuse the existing short admission/delivery fence for remote reads.
    return workforce.withEmployeeEvidence(owner, employee.id, async (current) => {
      // Every routine targets the employee's standing session (createRoutine), and a
      // successor deletes its predecessor's routines, so that session holds them all.
      const routines = [];
      const sessionId = current.work_session_id;
      if (sessionId) {
        for await (const automation of workforce.agents.routines(sessionId)) {
          if (automation.target.type === "existing_session" && automation.target.session_id === sessionId) {
            routines.push(routineSummary(automation));
          }
        }
      }
      return json({ routines });
    });
  }
  if (request.method === "GET" && scheduleId) {
    return workforce.withEmployeeEvidence(owner, employee.id, async (current) => {
      const existing = await workforce.agents.routine(scheduleId);
      if (existing.target.type !== "existing_session") throw new AccessError(404, "Routine unavailable.");
      await workforce.verifyRoutineSession(current, existing.target.session_id);
      const delivery = await workforce.agents.latestRoutineDelivery(existing.id);
      // Native invocation session_id identifies the receiving session, not a
      // particular completed turn. Never link a session outside this scope.
      const deliveredSessionId = delivery?.session_id === existing.target.session_id
        ? existing.target.session_id : null;
      const refused = delivery && await workforce.refusedDelivery(owner, current, existing, delivery);
      return json({ ...routineSummary(existing), latestDelivery: delivery ? {
        id: delivery.id, sessionId: deliveredSessionId,
        status: delivery.status, createdAt: delivery.created_at, scheduledAt: delivery.scheduled_at,
        source: delivery.source.type, ...(refused ? { refused } : {}),
      } : null });
    });
  }
  const result = await workforce.store.lock(employee.id, (connection) => workforce.withOwnerAuthority(connection, owner, async () => {
    const current = await workforce.store.authorizedEmployee(owner, employee.id, connection);
    if (!current || current.state !== "active") throw new AccessError(409, "The employee is paused.");
    if (!scheduleId) throw new AccessError(404, "Routine unavailable.");
    const existing = await workforce.agents.routine(scheduleId);
    if (existing.target.type !== "existing_session") throw new AccessError(404, "Routine unavailable.");
    const sessionId = existing.target.session_id;
    const session = await workforce.verifyRoutineSession(current, sessionId);
    if (request.method === "DELETE") {
      await workforce.agents.deleteRoutine(existing.id);
      return new Response(null, { status: 204, headers: noCache });
    }
    if (request.method === "PATCH") {
      const update = await input(request, z.discriminatedUnion("operation", [
        z.object({ operation: z.literal("pause") }),
        z.object({ operation: z.literal("resume") }),
        z.object({ operation: z.literal("edit"), schedule: routine }),
      ]));
      if (update.operation === "resume") {
        const binding = await workforce.restoreNativeLearning(current, session, async () => {
          if (!await workforce.store.authorizedEmployee(owner, employee.id, connection)) throw new AccessError(403, "Employee authority changed.");
        }, true);
        return json(routineSummary(await workforce.agents.resumeRoutine(existing.id, binding)));
      }
      if (update.operation === "pause") return json(routineSummary(await workforce.agents.pauseRoutine(existing.id)));
      const { type, instructions, ...timing } = update.schedule;
      if (type !== existing.type) throw new AccessError(400, "Create a new routine to change its schedule type.");
      return json(routineSummary(await workforce.agents.editRoutine(existing.id, {
        ...timing,
        target: { type: "existing_session", session_id: sessionId, instructions },
      })));
    }
    throw new AccessError(405, "Choose a routine operation.");
  }));
  if (!result) throw new AccessError(409, "This employee is being updated. Try again.");
  return result;
}

export async function workforceRequest(request: Request, path: string[]) {
  try {
    const start = performance.now();
    if(path.length===1 && path[0]==="publication-image" && request.method==="GET") {
      const data=await configuredWorkforce().workforce.publicationImage(new URL(request.url).searchParams.get("ticket")??"");
      return new Response(new Uint8Array(data),{headers:{...noCache,"Content-Type":"image/jpeg","X-Content-Type-Options":"nosniff"}});
    }
    const { owner, workforce } = await authorized(request);
    const [id, operation, child, ...rest] = path;
    if(id==="publication-metrics" && !operation && request.method==="POST")
      return json(await workforce.publicationMetrics(owner,await input(request,z.object({id:uuid,revision:z.int().positive()}).strict())));
    if(id==="action-preview" && !operation && request.method==="POST")
      return json(await workforce.actionPreview(owner,await input(request,z.object({id:z.string().min(1).max(512),session:z.string().min(1).max(256),tool:z.string().min(1).max(64),arguments:z.record(z.string(),z.unknown())}).strict())));
    if (!id) {
      const activity = request.method === "GET" ? await workforce.workspaceActivity(owner) : undefined;
      if (request.method === "GET") return await workforce.withOwnerRead(owner, async (connection) => json({
        activity, employees: (await workforce.store.employees(owner, connection, true)).map(employeeSummary),
      }));
      if (request.method === "POST") {
        const { id, ...requestProfile } = await input(request, create);
        return json(employeeSummary(await workforce.provision(owner, id, requestProfile)), 201);
      }
    }
    if (id === "staff" && !child) return await ownerStaffRequest(request, owner, workforce.store, operation);
    if (id === "images" && operation && !child && !rest.length && request.method === "GET") {
      const imageId = z.uuid().safeParse(operation);
      const image = imageId.success ? await workforce.store.cafeImage(owner.businessId, imageId.data.toLowerCase()) : undefined;
      if (!image) throw new AccessError(404, "Image unavailable.");
      return imageResponse(image);
    }
    if (id === "initialize" && !operation && request.method === "POST") {
      await workforce.initializeStarterWorkforce(owner);
      return new Response(null, { status: 204, headers: noCache });
    }
    if (id === "templates" && !operation && request.method === "GET") {
      return json({ templates: workforceRoster().map((template) => ({
        name: template.name, role: template.title, objectives: template.responsibilities.join("\n"),
      })) });
    }
    if (id === "cafe-knowledge" && !child && !rest.length) {
      const actor = { id: owner.userId, kind: "owner" as const };
      if(operation==="report" && request.method==="POST"){
        const saved=await workforce.saveReport(owner,await input(request,reportInput));
        return json({id:saved.id,revision:saved.revision,summary:saved.lesson});
      }
      if (operation === "decision" && request.method === "POST") {
        const { id,revision,action,note,goal,reported } = await input(request,z.object({
          id: uuid.toLowerCase(), revision:z.number().int().positive(),
          goal:z.object({target:z.number(),direction:z.enum(["at_least","at_most"]),
            period:z.object({from:z.iso.date(),through:z.iso.date()}).strict()}).strict().optional(),
          action:z.enum(["reply","accept","decline","retry","observed","unimplemented"]), note:text.optional(),
          reported:z.number().int().positive().optional(),
        }).strict());
        const saved = await workforce.planAction(owner,{id,revision},action,note,goal,waitUntil,reported);
        if (action === "accept" || action === "decline") waitUntil(answerDecidedPlan(workforce,owner,saved));
        return json({id:saved.id,revision:saved.revision});
      }
      if (!operation && request.method === "GET") {
        const params = new URL(request.url).searchParams;
        if (params.has("brief")) return workforce.withOwnerRead(owner, async connection => {
          const timeZone = await workforce.cafeZone(owner.businessId,connection), dayOf = (at:number|string) => localClock(at,timeZone).today;
          const rows = await workforce.store.cafeKnowledge(owner.businessId,{brief:true,reviewHistory:true,forOwner:owner.userId,asOf:new Date().toISOString()},connection);
          const records = Array.isArray(rows) ? rows : rows.knowledge;
          const outcomes = new Map(records.flatMap(row => {
            const decision = row.evidence?.outcome?.decision;
            return decision ? [[decision.id+"/"+decision.revision,row] as const] : [];
          }));
          const entries: ReviewEntry[] = [], plans: ReviewEntry[] = [];
          const implementations = new Map(records.flatMap(row=>{
            const ref = row.evidence?.implementation?.decision;
            return ref && row.author === "owner" ? [[ref.id+"/"+ref.revision,row] as const] : [];
          }));
          const replies=new Map(records.flatMap(r=>{
            const ref=r.evidence?.basis[0];
            return ref && r.evidence?.mail && r.author_id===owner.userId && !r.retired && !r.role ?
              [[ref.id+"/"+ref.revision,r.lesson+" · "+r.evidence.mail.asOf] as const] : [];
          }));
          const emails = Map.groupBy(records.filter(r=>r.evidence?.delivery),r=>{
            const ref = r.evidence!.delivery!.decision;
            return ref.id+"/"+ref.revision;
          });
          const employees = await workforce.store.employees(owner,connection,true);
          const people = records.some(row=>row.evidence?.review?.who) ? await workforce.people(owner,connection) : [];
          // An open question can name a plan that has no measure yet: it is shown with that question, not in the list.
          const named = params.getAll("plan").filter(id=>z.uuid().safeParse(id).success);
          const unmeasured = named.length ? await workforce.store.cafeKnowledge(owner.businessId,{ids:named},connection) : [];
          for (const row of Array.isArray(unmeasured) ? unmeasured : unmeasured.knowledge) {
            if (row.kind === "decision" && row.author === "employee" && row.status === "proposed" && !row.role && !row.evidence?.review && !row.evidence?.choice)
              plans.push({id:row.id,revision:row.revision,...(row.evidence?.proof?.of ? {of:row.evidence.proof.of} : {}),employeeId:row.contributor_id,day:dayOf(row.recorded_at),
                doing:row.lesson,next:"Set a goal for it, check it and tell you how it went",due:"",state:"Needs your yes",actions:[],deliveries:[],adoption:"unknown"});
          }
          for (const decision of records) {
            const review = decision.evidence?.review;
            if (decision.kind !== "decision" || decision.role) continue;
            const expired=!!decision.effective_until && Date.parse(decision.effective_until)<=Date.now();
            if(expired && !decision.evidence?.choice)continue;
            if (!review) continue;
            const choice = decision.evidence?.choice;
            const pending = !choice && decision.author === "employee" && decision.status === "proposed";
            if (!pending && (!choice || decision.author !== "owner")) continue;
            const key = decision.id+"/"+decision.revision;
            const result = outcomes.get(key);
            const implementation = implementations.get(key);
            const evidence = result?.evidence?.outcome;
            const started = !!choice?.accepted && !result && await workforce.planStarted(owner,decision,connection);
            const changed = result ? !!result.basis_changed || result.status === "contradicted" : !!decision.basis_changed && !started;
            const recorded = (result?.evidence?.invocation ? result.effective_from : result?.recorded_at) ?? implementation?.recorded_at ?? decision.recorded_at;
            const employee = employees.find(e=>e.id===review.employeeId);
            const enabled = employee?.state==="active" && employee.authorized_by===owner.userId && employee.autonomous &&
              employee.work_session_id && decision.contributor_id===employee.id;
            // A proposal shows the days it would run if the owner said yes now.
            const period = pending && review.period ? trialDays(review.period,dayOf(Date.now())) : review.period;
            const dueAt = period && period !== review.period ? reviewAt(period,timeZone) : review.due;
            const due = pending && review.period && !period ? true : dueAt*1000 <= Date.now();
            const actions: ReviewEntry["actions"] = [];
            const finding = evidence && resultWords[evidence.result];
            let state = "In progress";
            if (choice && !choice.accepted) state = "Declined";
            else if (changed) state = (finding && evidence.result!=="unknown" ? finding+" · " : "")+"The information behind it changed";
            else if (pending) {
              state = !enabled ? (employee ? employeeDisplay(employee).name : "The employee")+" isn’t available" : due ? "Dates have passed" : "Needs your yes";
              if (enabled) actions.push("accept","decline");
            } else if (finding) state = finding;
            else {
              if (due) state = "Being checked";
              if (!started) {
                state = "The check isn’t set up yet";
                if (enabled && !expired && !due && decision.author_id===owner.userId) actions.push("retry");
              }
            }
            // Whether it was done can be said, or changed, at any time.
            if (enabled && !changed && choice?.accepted && decision.author_id===owner.userId && (!result || result.evidence?.invocation))
              actions.push("observed","unimplemented");
            const deliveries:ReviewEntry["deliveries"] = [];
            for (const row of emails.get(key) ?? []) {
              const delivery = row.evidence!.delivery!;
              const receipt = delivery.state === "sent" && row.author_id === owner.userId
                ? await workforce.actionReceipt(owner,delivery.request,connection) : undefined;
              deliveries.push({revision:row.revision,post:!!delivery.post && !!receipt?.native_id,
                metrics:delivery.metrics ? row.lesson+" · "+delivery.metrics.asOf : replies.get(row.id+"/"+row.revision),followUps:row.author_id===owner.userId?availableReports(row):[],channel:delivery.channel,state:delivery.state,id:row.id,receipt:receipt?.native_id ?? undefined});
            }
            const person = whoActs(review.who,people);
            const staff = await workforce.staffAnswer(owner,decision,people,connection), amount = evidence && result?.evidence?.measurement?.amount;
            const {adoption,happened} = planAdoption(decision,records,staff);
            const measure = {...withoutOwnDays(review),period:period ?? review.period};
            (pending ? plans : entries).push({
              ...(typeof amount === "number" ? {figure:cardFigure(amount,measure,review.target)} : pending && review.direction ? {figure:cardFigure(review.target,measure,review.direction)} : {}),
              ...(staff ? {thread:{name:staff.name,...(staff.words ? {said:staff.words} : {})}} : {}),
              ...(review.who ? {who:{name:person?.name ?? review.who.name,kind:person?.kind}} : {}),
              ...(pending ? {goal:{target:review.target,unit:measure.unit},...(review.of ? {of:review.of} : {})} : {}),
              id:decision.id, revision:decision.revision, employeeId:review.employeeId, day:dayOf(recorded),
              linkable:!expired && !!choice?.accepted && !changed && decision.author_id===owner.userId && decision.status==="confirmed" && !result,
              needsSource:!!changed || evidence?.result==="inconclusive", ask:!changed && evidence?.result==="unknown" && actions.includes("observed"),
              ...(review.problem ? {problem:review.problem} : {}), ...(review.image ? {image:review.image} : pending && review.material ? {material:review.material} : {}), doing:doing(decision), goalWords:goalWords(measure,timeZone), due:new Date(dueAt*1000).toISOString(), period:measure.period, actions, deliveries,
              ...(choice?.note ? {note:choice.note} : {}), ...(choice?.accepted && happened ? {happened} : {}), ...(evidence ? {result:evidence.comparison} : {}),
              ...(!evidence && !(choice && !choice.accepted) ? {next:nextWords(dueAt*1000,timeZone,pending ? {name:person?.name ?? "",kind:person?.kind} : undefined)} : {}),
              followUps:decision.author_id===owner.userId?availableReports(decision):[],direction:review.direction, state, adoption, ...(implementation ? {reported:implementation.revision} : {}),
            });
          }
          const reports=records.flatMap(row=>row.evidence?.report && row.author_id===owner.userId ?
            [{...row.evidence.report,id:row.id,revision:row.revision,summary:row.lesson,basis:row.evidence.basis[0],stale:row.basis_changed}]:[]);
          const daily=records.flatMap(row=>row.evidence?.daily?.owner===owner.userId ?
            [{day:row.evidence.daily.day,summary:row.lesson,stale:!!row.basis_changed,basis:row.evidence.basis}]:[]);
          const handoffs=records.flatMap(row=>{
            const h=row.evidence?.handoff;
            if(!h || h.owner!==owner.userId || h.recovered || !employees.some(e=>e.id===h.employee && e.state==="active" && e.authorized_by===owner.userId))return [];
            const calls=interruptedCalls(h);
            return calls.length ? [{id:row.id,revision:row.revision,employee:h.employee,session:h.session,source:calls.join(", ")}] : [];
          });
          const dropped = await workforce.store.withdrawnDecisions(owner.businessId,connection);
          const chores: Chore[] = (await workforce.store.chores(owner.businessId,connection)).map(({at,...chore})=>({...chore,at:new Date(at).toISOString()}));
          const since = Date.now()-28*86_400_000, work = await workforce.asItStands(owner,await workforce.store.jobs(owner,connection,{since}),connection), current = employees.filter(e=>e.authorized_by===owner.userId);
          // A plan is listed as a plan, and what the owner has to answer is asked already.
          const jobs: JobEntry[] = work.filter(job=>shownJob(job) && !job.work.plan && job.status!=="scheduled" && job.status!=="in_progress" && !(job.status==="waiting" && job.work.wait?.on==="owner")).map(job=>jobEntry(job,timeZone));
          const measures: WorkMeasures[] = current.map(e=>({employeeId:e.id,...workMeasures(work.filter(job=>job.employeeId===e.id),
            records.flatMap(row=>{
              const result = row.evidence?.work?.result ?? row.evidence?.outcome?.result;
              return result && row.contributor_id===e.id && stillCounts(row) && new Date(row.recorded_at).getTime()>=since ? [result] : [];
            }))}));
          const saved = await workforce.store.cafeKnowledge(owner.businessId,{asOf:new Date().toISOString()},connection), all = Array.isArray(saved) ? saved : saved.knowledge;
          const methods: MethodEntry[] = withResults(all.filter(row=>row.kind==="playbook" && row.status!=="contradicted"),all).map(row=>
            ({id:row.id,employeeId:row.contributor_id,title:row.subject,...(row.record ?? {level:"untested",met:0,missed:0})}));
          return json({jobs,measures,methods,handoffs,daily,plans,chores,dropped,reports,entries:entries.sort((a,b)=>b.day.localeCompare(a.day)),timeZone});
        });
        const reference = ["referenceSystem","referenceScope","referenceKind","referenceId"].some(key=>params.has(key))
          ? {system:params.get("referenceSystem"),scope:params.get("referenceScope"),
             kind:params.get("referenceKind"),id:params.get("referenceId")} : undefined;
        const parsed = cafeKnowledgeQuery.safeParse({
          version: params.has("revision") || params.has("id") ? {id:params.get("id"),revision:Number(params.get("revision"))} : undefined,
          relatedTo: params.get("relatedTo") ?? undefined,
          reference,
          subject: params.get("subject") ?? undefined,
          search: params.get("search") ?? undefined,
          asOf: params.get("asOf") ?? undefined,
          pageSize: params.has("pageSize") ? Number(params.get("pageSize")) : undefined,
          offset: params.has("offset") ? Number(params.get("offset")) : undefined,
        });
        if (!parsed.success) throw new AccessError(400, "The request fields are invalid.");
        const meaning = await workforce.searchMeaning(owner.businessId, parsed.data, read => workforce.withOwnerRead(owner, read));
        return await workforce.withOwnerRead(owner, async connection => {
          if (parsed.data.version) {
            const row = await workforce.store.knowledgeVersion(owner.businessId,parsed.data.version,connection);
            return json({knowledge:row ? [row] : []});
          }
          const discovered = await workforce.store.cafeKnowledge(owner.businessId, parsed.data, connection, undefined, false, referenceLabels(parsed.data.search), meaning);
          return json(Array.isArray(discovered) ? { knowledge: discovered } : discovered);
        });
      }
      if (!operation && request.method === "POST") {
        const { id: knowledgeId, ...value } = await input(request, cafeKnowledgeInput.extend({ id: uuid }));
        return await workforce.withOwnerRead(owner, async connection => {
          const record = await workforce.store.rememberCafeKnowledge(owner.businessId, actor, knowledgeId, value, connection);
          if (!record) throw new AccessError(409, "That knowledge ID is unavailable or has changed.");
          return json(record, 201);
        });
      }
      if (uuid.safeParse(operation).success && request.method === "PATCH") {
        const { revision, replacement } = await input(request, z.object({
          revision: z.number().int().positive(), replacement: cafeKnowledgeInput.optional(),
        }));
        return await workforce.withOwnerRead(owner, async connection => {
          const record = await workforce.store.reviseCafeKnowledge(owner.businessId, actor, operation, revision, replacement, connection);
          if (!record) throw new AccessError(409, "That knowledge has already changed or is unavailable.");
          return json(record);
        });
      }
      throw new AccessError(404, "Café knowledge operation unavailable.");
    }
    if (!uuid.safeParse(id).success || rest.length) throw new AccessError(404, "Employee unavailable.");
    if (!operation && request.method === "DELETE") {
      await workforce.changeState(owner, id, "removed");
      return new Response(null, { status: 204, headers: noCache });
    }
    const employee = await workforce.employee(owner, id);
    if (!operation && request.method === "GET") {
      return await workforce.withEmployeeRead(owner, id, async (current) => json(employeeSummary(current)));
    }
    if (!operation && request.method === "PATCH") return json(employeeSummary(
      await workforce.edit(owner, id, await input(request, profile.partial({ role: true, objectives: true }))),
    ));
    if (operation === "renew" && !child && request.method === "POST") {
      const { sessionId } = await input(request, z.object({ sessionId: text.max(256) }));
      if (employee.work_session_id !== sessionId || employee.state !== "active" || !employee.autonomous)
        throw new AccessError(409, "Refresh the active employee before upgrading standing work.");
      if (!await workforce.renewStandingWork(sessionId, { owner, employeeId: employee.id }))
        throw new AccessError(409, "Standing work is busy. Retry with the same session.");
      const current = await workforce.employee(owner, id);
      return json({ renewed: current.work_session_id !== sessionId });
    }
    if (operation === "state" && !child && request.method === "POST") {
      const { state } = await input(request, z.object({ state: z.enum(["paused", "active"]) }));
      return json(employeeSummary(await workforce.changeState(owner, id, state)));
    }
    if (operation === "conversations" && !child && request.method === "POST") {
      const schema = z.object({
        requestId: uuid, title: text.max(512), input: z.union([text, conversationInputParts]),
      });
      let fields: z.infer<typeof schema>;
      let files: WorkspaceFile[] | undefined;
      if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
        const form = await request.formData();
        const raw = form.get("message");
        let decoded: unknown;
        try { decoded = typeof raw === "string" ? JSON.parse(raw) : null; }
        catch { throw new AccessError(400, "The request fields are invalid."); }
        const parsed = schema.safeParse(decoded);
        if (!parsed.success) throw new AccessError(400, "The request fields are invalid.");
        fields = parsed.data;
        const originals = form.getAll("files");
        if (originals.length > 50 || originals.some(file => !(file instanceof File) || !/^[a-zA-Z0-9_-]{1,80}--[a-zA-Z0-9_.-]{1,120}$/.test(file.name))) {
          throw new AccessError(400, "Select valid attachment names.");
        }
        const documents = originals as File[];
        if (new Set(documents.map(file => file.name)).size !== documents.length) throw new AccessError(400, "Attachment names must be distinct.");
        if (new TextEncoder().encode(String(raw)).length + documents.reduce((size, file) => size + file.size, 0) > 4_000_000) {
          throw new AccessError(413, "Combined attachments and message are limited to 4 MB.");
        }
        // Written to the café computer's uploads folder under the same names (uploadsFolder in vercel-desktop).
        files = await Promise.all(documents.map(async file => ({
          path: file.name, data: Buffer.from(await file.arrayBuffer()).toString("base64"),
        })));
      } else {
        fields = await input(request, schema);
      }
      // Successful owner responses only. Expose elapsed time, never
      // credentials, identifiers, content or the names of connected services.
      let previous = start;
      const timings: string[] = [];
      const mark = (phase: string, since?: number) => {
        const now = performance.now();
        timings.push(phase + ";dur=" + Math.round(now - (since ?? previous)));
        if (since === undefined) previous = now;
      };
      mark("admission");
      const session = await workforce.createConversation(owner, id, fields.input, fields.title, fields.requestId, files, mark);
      mark("confirmation");
      const created = { id: session.id, status: session.status };
      // As with every later message, the page can have the first answer on the request that sent the first message.
      const response = request.headers.get("X-AICafe-Stream") !== "sending" ? json(created, 201)
        : eventsResponse(workforce, owner, id, session.id, request, start, undefined, { listening: listen(workforce, session.id), result: created, status: 201, before: true,
          taken: takenMessage(typeof fields.input === "string" ? [{ type: "input_text", text: fields.input }] : fields.input) });
      response.headers.set("Server-Timing", timings.join(", "));
      return response;
    }
    if (operation === "appearance" && !child && request.method === "PATCH") {
      return json(employeeSummary(await workforce.setAppearance(owner, id, await input(request, appearance))));
    }
    if (operation === "routines") {
      const result = await schedules(request, workforce, owner, employee, child);
      if (request.method !== "GET" && result.ok) await workforce.signalActivity(owner);
      return result;
    }
    if (operation === "responsibilities") {
      if (request.method === "GET" && !child) return json(await workforce.responsibilityLibrary(owner, id));
      const change = request.method === "PATCH" && child
        ? { cardId: child, ...await input(request, z.object({ active: z.boolean() })) }
        : request.method === "POST" && !child
          ? await input(request, z.object({ title: text.max(80), instructions: text.max(600), due: howOften.optional() }))
          : undefined;
      if (change) {
        const saved = await workforce.switchResponsibility(owner, id, change);
        await workforce.signalActivity(owner);
        return json(saved, request.method === "POST" ? 201 : 200);
      }
    }
    if (operation === "lessons") {
      if (request.method === "GET" && !child) return json({ lessons: await workforce.nativeLessons(owner, id), missed: await workforce.missedLearning(owner, id) });
      if (request.method === "PATCH" && child) {
        const { revision, scope, replacement } = await input(request, z.object({
          revision: z.number().int().positive(), scope: z.enum(["private", "cafe"]), replacement: z.object({ content: text }).optional(),
        }));
        return json(await workforce.reviseNativeLesson(owner, id, child, scope, revision, replacement?.content));
      }
    }
    throw new AccessError(404, "Employee operation unavailable.");
  } catch (error) {
    return failure(error);
  }
}
