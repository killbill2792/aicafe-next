import { z } from "zod";
import { cafeKnowledgeInput, cafeKnowledgeQuery } from "../integration/business-mcp";
import { workforceRoster } from "../../lib/luna/workforce/roster";
import { authorized, conversationInputParts, failure, json, noCache } from "./http";
import { AccessError, employeeDisplay, type Workforce } from "./workforce";
import type { Employee, Owner } from "../business/workforce-store";
import type { Automation, HostedInputFile } from "../ai/managed-agents";

const text = z.string().trim().min(1);
const uuid = z.uuid();
const profile = z.object({ name: text, role: text, objectives: text });
const create = profile.extend({ id: uuid, autonomous: z.boolean().default(true) });
const routine = z.discriminatedUnion("type", [
  z.object({ type: z.literal("once"), name: text, run_at: z.number().int().positive(), instructions: text }),
  z.object({ type: z.literal("periodic"), name: text, expression: text, timezone: text, instructions: text }),
]);
const lesson = z.object({ topic: text, lesson: text, source: text });
const appearance = z.object({
  kind: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
});
const changeLesson = z.object({ revision: z.number().int().positive(), replacement: lesson.optional() });

async function input<T>(request: Request, schema: z.ZodType<T>) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) throw new AccessError(400, "The request fields are invalid.");
  return parsed.data;
}

const employeeSummary = (employee: Employee) => ({
  ...employeeDisplay(employee),
  objectives: employee.objectives,
  state: employee.state,
  autonomous: employee.autonomous,
  conversationId: employee.work_session_id,
  appearance: employee.appearance ?? {},
});

function routineSummary(automation: Automation) {
  const { target, metadata: _metadata, ...schedule } = automation;
  return {
    ...schedule,
    instructions: target.type === "existing_session" ? target.instructions : undefined,
  };
}

async function schedules(request: Request, workforce: Workforce, owner: Owner, employee: Employee, scheduleId?: string) {
  if (!employee.autonomous) throw new AccessError(404, "Routines are unavailable for this employee.");
  if (request.method === "POST" && !scheduleId) {
    const { requestId, instructions, ...timing } = await input(request, routine.and(z.object({ requestId: uuid })));
    return json(routineSummary(await workforce.createRoutine(owner, employee.id, requestId, timing, instructions)), 201);
  }
  if (request.method === "GET" && !scheduleId) {
    return workforce.withEmployeeRead(owner, employee.id, async (current, connection) => {
      const routines = [];
      for await (const sessionId of workforce.employeeSessionIds(current, connection)) {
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
    return workforce.withEmployeeRead(owner, employee.id, async (current) => {
      const existing = await workforce.agents.routine(scheduleId);
      if (existing.target.type !== "existing_session") throw new AccessError(404, "Routine unavailable.");
      await workforce.verifyRoutineSession(current, existing.target.session_id);
      const delivery = await workforce.agents.latestRoutineDelivery(existing.id);
      // Native invocation session_id identifies the receiving session, not a
      // particular completed turn. Never link a session outside this scope.
      const deliveredSessionId = delivery?.session_id === existing.target.session_id
        ? existing.target.session_id : null;
      return json({ ...routineSummary(existing), latestDelivery: delivery ? {
        id: delivery.id, sessionId: deliveredSessionId,
        status: delivery.status, createdAt: delivery.created_at, scheduledAt: delivery.scheduled_at,
        source: delivery.source.type,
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
    await workforce.verifyRoutineSession(current, sessionId);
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
        if (workforce.nativeLearning) {
          const session = await workforce.agents.session(sessionId);
          await workforce.restoreNativeLearning(current, session, async () => {
            if (!await workforce.store.authorizedEmployee(owner, employee.id, connection)) throw new AccessError(403, "Employee authority changed.");
          });
        }
        return json(routineSummary(await workforce.agents.resumeRoutine(existing.id)));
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
    const { owner, workforce } = await authorized(request);
    const [id, operation, child, ...rest] = path;
    if (!id) {
      if (request.method === "GET") return await workforce.withOwnerRead(owner, async (connection) => json({
        employees: (await workforce.store.employees(owner, connection, true)).map(employeeSummary),
      }));
      if (request.method === "POST") {
        const { id, ...requestProfile } = await input(request, create);
        return json(employeeSummary(await workforce.provision(owner, id, requestProfile)), 201);
      }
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
      if (!operation && request.method === "GET") {
        const params = new URL(request.url).searchParams;
        const reference = ["referenceSystem","referenceScope","referenceKind","referenceId"].some(key=>params.has(key))
          ? {system:params.get("referenceSystem"),scope:params.get("referenceScope"),
             kind:params.get("referenceKind"),id:params.get("referenceId")} : undefined;
        const parsed = cafeKnowledgeQuery.safeParse({
          reference,
          subject: params.get("subject") ?? undefined,
          search: params.get("search") ?? undefined,
          asOf: params.get("asOf") ?? undefined,
          pageSize: params.has("pageSize") ? Number(params.get("pageSize")) : undefined,
          offset: params.has("offset") ? Number(params.get("offset")) : undefined,
        });
        if (!parsed.success) throw new AccessError(400, "The request fields are invalid.");
        return await workforce.withOwnerRead(owner, async connection => {
          const discovered = await workforce.store.cafeKnowledge(owner.businessId, parsed.data, connection);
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
      await workforce.edit(owner, id, await input(request, profile)),
    ));
    if (operation === "state" && !child && request.method === "POST") {
      const { state } = await input(request, z.object({ state: z.enum(["paused", "active"]) }));
      return json(employeeSummary(await workforce.changeState(owner, id, state)));
    }
    if (operation === "conversations" && !child && request.method === "POST") {
      const schema = z.object({
        requestId: uuid, title: text.max(512), input: z.union([text, conversationInputParts]).optional(), hosted: z.boolean().default(false),
      });
      let fields: z.infer<typeof schema>;
      let files: HostedInputFile[] | undefined;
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
        files = await Promise.all(documents.map(async file => ({
          type: "inline" as const, path: "/workspace/" + file.name, data: Buffer.from(await file.arrayBuffer()).toString("base64"),
        })));
      } else {
        fields = await input(request, schema);
      }
      const session = await workforce.createConversation(owner, id, fields.input, fields.title, fields.hosted, fields.requestId, files);
      return json({ id: session.id, status: session.status }, 201);
    }
    if (operation === "appearance" && !child && request.method === "PATCH") {
      return json(employeeSummary(await workforce.setAppearance(owner, id, await input(request, appearance))));
    }
    if (operation === "routines") return await schedules(request, workforce, owner, employee, child);
    if (operation === "lessons") {
      if (workforce.nativeLearning) {
        if (request.method === "GET" && !child) return json({ lessons: await workforce.nativeLessons(owner, id) });
        if (request.method === "PATCH" && child) {
          const { revision, scope, replacement } = await input(request, z.object({
            revision: z.number().int().positive(), scope: z.enum(["private", "cafe"]), replacement: z.object({ content: text }).optional(),
          }));
          return json(await workforce.reviseNativeLesson(owner, id, child, scope, revision, replacement?.content));
        }
      }
      if (!workforce.nativeLearning && request.method === "GET" && !child) {
        return await workforce.withEmployeeRead(owner, id, async (current, connection) =>
          json({ lessons: await workforce.store.lessons(current, connection) }));
      }
      if (!workforce.nativeLearning && request.method === "PATCH" && uuid.safeParse(child).success) {
        const { revision, replacement } = await input(request, changeLesson);
        const result = await workforce.withEmployeeRead(owner, id, (current, connection) =>
          workforce.store.reviseLesson(current, child, revision, "owner", replacement, connection));
        if (!result) throw new AccessError(409, "That lesson has already changed or is unavailable.");
        return json(replacement ? result : { id: child, revision: result.revision, retired: true });
      }
    }
    throw new AccessError(404, "Employee operation unavailable.");
  } catch (error) {
    return failure(error);
  }
}
