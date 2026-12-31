"use client";

import { useState, useEffect } from "react";
import { type Report,type FollowUp,workspaceEndpoints, type ReviewEntry, type Chore, type JobEntry, type MethodEntry, type WorkMeasures, type RoutineSummary, type RoutineDetailSummary } from "../application/workspace-contract";
import { CardPlaceContext } from "./decision-card";
import { cafeWords, dateTime, dayWords } from "../application/cafe-clock";
import { NeedsYou, PlanReview, StillSending, useNeeds } from "./needs-you";
import { PlanFacts } from "./rich";
import { Icon, StatusIcon } from "./icons";
import { describeSchedule, failed, pendingKey, pendingTitle, useWorkspace } from "./workspace-data";
import { EmployeeMark, relativeTime, useNav } from "./ui";

type Row = { key: string; s: "needs" | "progress" | "routine" | "chore" | "done" | "paused"; group?: "open" | "missed"; title: string; why: string; side: string; employeeId: string; open: () => void;
  /** What an employee does once and on its own: a follow-up it scheduled, or something it noted to do. */
  chore?: { from: "schedule" | "note"; at: number; over?: boolean } };

/** What comes next first, then what has no time, then what its time has passed. */
const choreOrder = (row: Row) => row.chore!.over ? 2 : row.chore!.from === "note" ? 1 : 0;
export const byChore = (a: Row, b: Row) => choreOrder(a) - choreOrder(b) || (choreOrder(a) ? b.chore!.at - a.chore!.at : a.chore!.at - b.chore!.at);

const weekMs = 7 * 24 * 3600 * 1000;

export function useWorkRows(noted: readonly Chore[] = [], jobs: readonly JobEntry[] = []) {
  const data = useWorkspace();
  const nav = useNav();
  const rows: Row[] = [];
  const { actionable, paused: pausedDecisions } = data.decisions;
  // What the owner can answer now is a card (NeedsYou). A paused employee's waits, and says so.
  for (const p of pausedDecisions) {
    const why = `Waiting · ${data.employees.find((e) => e.id === p.employeeId)?.name ?? "This employee"} is paused`;
    rows.push({ key: "p" + pendingKey(p), s: "needs", title: pendingTitle(p), why, side: "", employeeId: p.employeeId, open: () => nav.go({ name: "thread", id: p.conversationId }) });
  }
  // What a finished chat came to, from the job it was for: the newest one when it held several.
  const ended = new Map(jobs.filter(job => job.state === "over").toReversed().flatMap(job => job.sessions.map(session => [session, job] as const)));
  for (const job of jobs) if (job.state !== "over" && (job.state === "open" || Date.now() - Date.parse(job.at) < weekMs)) {
    const session = job.sessions.at(-1), listed = data.conversations.some(c => c.id === session);
    if (data.employees.some(e => e.id === job.employeeId)) rows.push({ key: "j" + job.id, s: job.state === "open" ? "chore" : "paused", group: job.state, title: job.title, why: [job.words, job.result].filter(Boolean).join(" · "), side: relativeTime(Date.parse(job.at) / 1000), employeeId: job.employeeId,
      open: () => nav.go(session && listed ? { name: "thread", id: session } : { name: "employee", id: job.employeeId }) });
  }
  // Work spans employees and session types; the shared catalog order is not recency.
  for (const c of data.conversations.toSorted((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0))) {
    // The shared decision list alone identifies owner-required actions.
    // Session requires_action also covers non-human work such as environments.
    const waiting = [...actionable, ...pausedDecisions].some(p => p.conversationId === c.id);
    if (c.status === "requires_action" && waiting) continue;
    if (c.status === "in_progress" || c.status === "requires_action") {
      rows.push({ key: "c" + c.id, s: "progress", title: data.titleOf(c), why: c.status === "requires_action" ? "Required step pending" : "Working now", side: relativeTime(c.lastActiveAt), employeeId: c.employee.id, open: () => nav.go({ name: "thread", id: c.id }) });
    } else if (c.lastActiveAt && Date.now() - c.lastActiveAt * 1000 < weekMs && !waiting) {
      rows.push({ key: "d" + c.id, s: "done", title: data.titleOf(c), why: c.status === "failed" ? "Stopped with a problem" : c.status === "budget_reached" ? "Spending limit reached" : c.status === "idle" ? ended.has(c.id) ? [ended.get(c.id)!.words, ended.get(c.id)!.result].filter(Boolean).join(" · ") : "Idle · review results" : "Review conversation", side: relativeTime(c.lastActiveAt), employeeId: c.employee.id, open: () => nav.go({ name: "thread", id: c.id }) });
    }
  }
  for (const employee of data.employees) {
    const employeeId = employee.id;
    const { routines } = data.routinesOf(employeeId);
    const owner = data.employees.find((e) => e.id === employeeId);
    const ownerPaused = owner?.state === "paused";
    for (const r of routines) {
      const once = r.type === "once", over = r.status === "completed";
      rows.push({ key: "r" + r.id, s: !over && (r.status === "paused" || ownerPaused) ? "paused" : once ? "chore" : "routine", title: r.name, ...(once ? { chore: { from: "schedule", at: (r.run_at ?? 0) * 1000, over } } : {}),
        why: over ? once ? describeSchedule(r, data.business?.timezone) + " · open to see if it ran" : "Schedule completed · review delivery" : ownerPaused ? `${describeSchedule(r, data.business?.timezone)} · ${owner.name} is paused` : describeSchedule(r, data.business?.timezone), side: r.created_by?.type === "agent" || r.set_up_by_employee ? "Set up by " + (data.employees.find((e) => e.id === employeeId)?.name ?? "employee") : "Set up by you", employeeId, open: () => nav.openPanel({ kind: "routine", employeeId, routineId: r.id }) });
    }
  }
  for (const { id, employeeId, title, at } of noted) {
    const employee = data.employees.find((e) => e.id === employeeId);
    if (employee) rows.push({ key: "n" + id, s: "chore", title, why: "Noted " + cafeWords(at, data.business?.timezone, { weekday: "short", month: "short", day: "numeric" }), side: "", employeeId,
      chore: { from: "note", at: Date.parse(at) }, open: () => nav.go(employee.conversationId ? { name: "thread", id: employee.conversationId } : { name: "home", employee: employeeId }) });
  }
  return rows;
}

type Brief = {handoffs?:{employee:string;source:string;session:string;id:string;revision:number}[];daily?:{day:string;summary:string;stale:boolean}[];reports?:Report[]; entries:ReviewEntry[]; plans:ReviewEntry[]; timeZone:string;
  /** What employees noted to do on their own. */
  chores?:Chore[];
  /** The last four weeks of work, what it came to, and the ways of working behind it. */
  jobs?:JobEntry[]; measures?:WorkMeasures[]; methods?:MethodEntry[];
  /** Plans that were withdrawn. */
  dropped?:string[];
  /** When this page asked for it. */
  readAt?:number};

function CheckSource({employeeId}:{employeeId:string}){
  const nav=useNav();
  const {employees}=useWorkspace();
  const employee=employees.find(e=>e.id===employeeId && e.state==="active");
  if(!employee)return null;
  return <button className="btn sm" onClick={()=>nav.go(employee.conversationId ?
    {name:"thread",id:employee.conversationId} : {name:"home",employee:employee.id})}>Ask {employee.name} about this</button>;
}

function PostMetrics({receipt,refresh}:{receipt:ReviewEntry["deliveries"][number];refresh:()=>void}){
  const {request}=useWorkspace();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  return <>{receipt.metrics && <p>{receipt.metrics}</p>}
    <button className="btn" disabled={busy} onClick={async()=>{
      setBusy(true);
      setError(false);
      try{
        await request(workspaceEndpoints.publicationMetrics,{method:"POST",json:{id:receipt.id,revision:receipt.revision}});
        refresh();
      }catch{setError(true);}
      finally{setBusy(false);}
    }}>{busy?"Checking…":"Check post and replies"}</button>
    {error && <p role="alert">Couldn’t check this post. Try again.</p>}
  </>;
}

// Fetch the owner's existing private thread only when they ask to link it.
// The shared observation carries no staff identifier, message or name.
function StaffLink(){
  const {request,business}=useWorkspace();
  const [members,setMembers]=useState<{id:string;name:string|null;email:string|null}[]>();
  const [member,setMember]=useState("");
  const [messages,setMessages]=useState<{id:string;body:string;author:string;replyTo?:string;at:string}[]>([]);
  const [failure,setFailure]=useState(false);
  useEffect(()=>{
    if(!member)return;
    const controller=new AbortController();
    request<{messages:typeof messages}>("/api/workforce/staff/"+encodeURIComponent(member),{signal:controller.signal})
      .then(value=>{if(!controller.signal.aborted)setMessages(value.messages);})
      .catch(()=>{if(!controller.signal.aborted)setFailure(true);});
    return ()=>controller.abort();
  },[member,request]);
  return <div className="coverage-source">
    {!members?<button type="button" className="btn" onClick={async()=>{
      try{
        setFailure(false);
        setMembers((await request<{staff:NonNullable<typeof members>}>("/api/workforce/staff")).staff);
      }catch{setFailure(true);}
    }}>Link a message to staff</button>:<label>Staff member
      <select value={member} onChange={e=>{setMember(e.target.value);setMessages([]);setFailure(false);}}>
        <option value="">No linked message</option>
        {members.map(person=><option key={person.id} value={person.id}>{person.name??person.email}</option>)}
      </select></label>}
    {member && <label>Assignment and response
      <select name="assignment" required defaultValue="" key={member}>
        <option disabled value="">Choose a request</option>
        {messages.filter(m=>m.author==="manager").map(m=>{
          const response=messages.find(r=>r.author==="staff" && r.replyTo===m.id);
          return <option key={m.id} value={JSON.stringify({member,request:m.id,reply:response?.id})}>
            {cafeWords(m.at, business?.timezone, { month: "short", day: "numeric", year: "numeric" })} · {m.body} · {response?.body??"Waiting for reply"}
          </option>;
        })}
      </select></label>}
    {failure && <p role="alert">Couldn’t verify staff requests.</p>}
  </div>;
}

function RecordResult({item,brief,refresh}:{item:{id:string;revision?:number;followUps?:FollowUp[]};brief:Brief;refresh:()=>void}) {
  const {request}=useWorkspace();
  const {toast}=useNav();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string>();
  return item.followUps?.map(definition=>{
    const {kind,fields}=definition;
    const existing=brief.reports?.filter(r=>r.basis.id===item.id && r.kind===kind)??[];
    const options=kind==="measurement"?[...existing,undefined]:[existing[0]];
    return options.map(previous=>{
    return <details key={[kind,previous?.id,previous?.revision].join("-")} className="work-report">
      <summary>{definition.title}{kind==="measurement" && previous?" · "+previous.values.metric+" · "+previous.values.period:""}{previous?" · "+(previous.stale?"Needs a look":"Saved"):""}</summary>
      {previous && <p>{previous.summary} · {previous.source} · {previous.date}</p>}
      <form onSubmit={async event=>{
        event.preventDefault();
        if(busy)return;
        setBusy(true);
        setError(undefined);
        const form=new FormData(event.currentTarget);
        const values=Object.fromEntries(fields.flatMap(({key,type})=>{
          const text=String(form.get(key)??"").trim();
          return text?[[key,type==="text"?text:Number(text)]]:[];
        }));
        try{
          await request(workspaceEndpoints.report,{method:"POST",json:{basis:{id:item.id,revision:item.revision},
            assignment:form.get("assignment")?JSON.parse(String(form.get("assignment"))):undefined,
            revision:previous?.revision??0,kind,date:form.get("date"),source:form.get("source"),values}});
          refresh();
          toast("Saved");
        }catch(e){setError(e instanceof Error?e.message:"That wasn’t saved. Try again.");}
        finally{setBusy(false);}
      }}>
        <p>Fill in what you know and leave the rest blank. Your team will see these numbers.</p>
        <label>Date<input name="date" type="date" required defaultValue={previous?.date}/></label>
        <label>Where the numbers come from<input name="source" required defaultValue={previous?.source}/></label>
        {definition.assignment && <StaffLink/>}
        {fields.map(({key,label,type,required,initial})=><label key={key}>{label}{required?"":" (optional)"}
          <input name={key} type={type} step={type==="number"?"any":undefined}
            readOnly={!!previous && kind==="measurement" && ["metric","unit","period"].includes(key)}
            required={required} defaultValue={previous && (kind==="measurement" || previous.basis.revision===item.revision)?previous.values[key]:initial}/>
        </label>)}
        {error && <p role="alert">{error}</p>}
        <button className="btn" disabled={busy}>{previous?"Save the change":"Save"}</button>
      </form>
    </details>;
    });
  });
}

function DailySummary({reviews}:{reviews:ReviewEntry[]}){
  const attention=reviews.filter(r=>r.ask || r.needsSource || r.actions.includes("retry") || r.deliveries.some(d=>d.state==="unknown"));
  const results=reviews.filter(r=>r.result && !r.ask);
  const parts=[
    results.length===1 && results[0].state+": "+results[0].result,
    results.length>1 && results.length+" plans have a result.",
    attention.length>0 && (attention.length===1 ? "1 plan needs a look." : attention.length+" plans need a look."),
  ].filter(Boolean);
  return parts.length ? <p className="brief-summary">{parts.join(" ")}</p> : null;
}

/** A day as the owner reads it, such as "Wed, Dec 23". */

/** Plans, reviews and reports waiting or done, as Work and Home both show them. Null when they could not be read. */
export function useBrief(shown = true) {
  const {request,activity,answeredAt} = useWorkspace();
  const [brief,setBrief] = useState<Brief | null | undefined>();
  const [version,setVersion] = useState(0);
  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController(), readAt = Date.now();
    request<Brief>(workspaceEndpoints.reviewBrief,{signal:controller.signal})
      .then(value => { if (!controller.signal.aborted) setBrief({...value,readAt}); })
      .catch(() => { if (!controller.signal.aborted) setBrief(null); });
    return () => controller.abort();
  },[request,version,activity,answeredAt,shown]);
  return {brief,refresh:() => setVersion(v=>v+1)};
}

export function Work() {
  const data = useWorkspace();
  const nav = useNav();
  const [filter, setFilter] = useState<string>("all");
  const {brief,refresh} = useBrief();
  const waiting = useNeeds(brief), needs = waiting.needs.filter(need => filter === "all" || need.employeeId === filter);
  const plans = brief?.plans?.filter(entry => (filter === "all" || entry.employeeId === filter) && !waiting.plans.includes(entry)) ?? [];
  const reviews = brief?.entries.filter(entry => filter === "all" || entry.employeeId === filter) ?? [];
  const byDay = Map.groupBy(reviews,entry=>entry.day);
  const delivered=new Map((filter==="all"?brief?.daily??[]:[]).map(d=>[d.day,d]));
  const days = [...new Set([...byDay.keys(),...delivered.keys()])].sort().reverse();
  const saved = data.recordedQuestions.filter(q => filter === "all" || filter === q.employeeId);
  const rows = useWorkRows(brief?.chores, brief?.jobs).filter((r) => filter === "all" || r.employeeId === filter);
  // Say what couldn't be confirmed; never show "nothing to show" on top of unknown state.
  // Routines not read yet are loading; only a read that failed, or a stale catalog, is unconfirmed.
  const scheduled = data.employees.filter((e) => e.autonomous && (e.state === "active" || e.state === "paused"));
  const unconfirmedRoutines = scheduled.filter((e) => data.routinesOf(e.id).certainty === "stale");
  const routinesLoading = scheduled.some((e) => data.routinesOf(e.id).certainty === "unavailable");
  const unchecked = data.decisions.unchecked.length;
  const loading = data.catalog === "unavailable" && !data.failure;
  const notices = [
    data.catalog === "unavailable" ? (data.failure ? "Your team's work couldn't be loaded." : rows.length ? "Checking conversations for owner questions…" : "Loading your team's work…") : data.catalog === "stale" ? "Work couldn't be refreshed. This is the last known state." : "",
    !failed(data.catalog) && unchecked ? `${unchecked === 1 ? "1 conversation" : `${unchecked} conversations`} couldn't be checked for decisions.` : "",
    !failed(data.catalog) && routinesLoading ? "Loading your team's routines…" : "",
    !failed(data.catalog) && unconfirmedRoutines.length ? `Routines for ${unconfirmedRoutines.map((e) => e.name).join(", ")} couldn't be confirmed; any that exist keep running.` : "",
  ].filter(Boolean);
  // "Nothing to show" is a claim of absence, so it needs confirmed, complete state.
  const confirmed = notices.length === 0 && data.catalog === "confirmed" && data.decisions.complete;
  const groups: Array<[Row["s"] | NonNullable<Row["group"]>, string]> = [["needs", "Waiting for a paused employee"], ["progress", "Working now"], ["open", "Waiting or blocked"], ["missed", "Didn't run or finish"], ["routine", "Regular work"], ["chore", "Chores"], ["done", "Finished"], ["paused", "Paused"]];
  return (
    <div className="scroll"><div className="col mgmt" style={{ maxWidth: 880 }}>
      <div className="mgmt-h"><h1>Work</h1><p>Everything your team is doing on its own, including routines they set up themselves. Pause or change any of it.</p></div>
      <div className="filters" role="toolbar" aria-label="Filter by employee">
        <button aria-pressed={filter === "all"} onClick={() => setFilter("all")}>Everyone</button>
        {data.employees.map((e) => <button key={e.id} aria-pressed={filter === e.id} onClick={() => setFilter(e.id)}><EmployeeMark employee={e} size={20} />{e.name}</button>)}
      </div>
      {!data.loaded && <div className="skeleton" style={{ height: 160, marginTop: 16 }} />}
      {data.loaded && notices.length > 0 && (
        <div className={"banner" + (!loading && failed(data.catalog) ? " bad" : " warn")} role={!loading && failed(data.catalog) ? "alert" : "status"} style={{ marginTop: 16 }}><Icon n="alert" />
          <span>{notices.join(" ")}</span>
          {!loading && <button onClick={() => void data.refresh()}>Retry</button>}</div>
      )}
      {brief === null && <p role="status">Couldn’t load your plans. <button className="btn" onClick={refresh}>Retry</button></p>}
      {brief?.handoffs?.filter(h=>filter==="all" || h.employee===filter).map(h=>
        <section key={h.id+h.revision} aria-label="Interrupted work" className="work-report">
          <h2 className="group-h">{data.employees.find(e=>e.id===h.employee)?.name} was interrupted</h2>
          <p>Something they started may not have finished. Open the work to check before asking for it again.</p>
          <button className="btn" onClick={()=>nav.go({name:"thread",id:h.session})}>Open the work</button>
        </section>)}
      <NeedsYou needs={needs} refresh={refresh} list />
      <StillSending />
      {plans.length > 0 && <section aria-label="Plans">
        <h2 className="group-h">Plans</h2>
        <ul className="row-list review-list">{plans.map(entry=>{
          const employee=data.employees.find(e=>e.id===entry.employeeId);
          return <li key={entry.id+entry.revision}><details>
            <summary><b>{entry.doing}</b> · {entry.actions.includes("accept") ? "With "+(employee?.name ?? "your team") : entry.state}</summary>
            <CardPlaceContext.Provider value={{employee}}><PlanReview entry={entry} refresh={refresh}/></CardPlaceContext.Provider>
          </details></li>;
        })}</ul>
      </section>}
      {brief && days.map(day => (
        <section key={day} aria-label={"Daily brief "+day} style={{overflowWrap:"anywhere",paddingInline:8}}>
          <h2 className="group-h">Daily brief · {dayWords(day,{weekday:"short",month:"short",day:"numeric"})}</h2>
          {delivered.has(day) ? <p className="brief-summary">{delivered.get(day)?.stale ?
            "Something changed after this was written. The latest is below." : delivered.get(day)?.summary}</p> :
          <DailySummary reviews={byDay.get(day)??[]}/>}
          <ul className="row-list review-list">
            {byDay.get(day)?.map(entry => (
            <li key={entry.id}>
              <details>
                <summary>
                  <b>{entry.doing}</b> · {entry.state}
                  {entry.goalWords && <span style={{display:"block",color:"var(--fg-2)",marginTop:4}}>{entry.goalWords}</span>}
                </summary>
                <PlanFacts plan={entry} />
                {entry.deliveries.map(receipt=><div key={receipt.id}><p>{receipt.channel??"Gmail"} · {receipt.state === "unknown" ? "We couldn’t confirm this was sent" : receipt.state === "sent" ? "Sent" : "Not sent"}</p>{!receipt.post && receipt.metrics && <p>{receipt.metrics}</p>}{receipt.post && <PostMetrics receipt={receipt} refresh={refresh}/>}<RecordResult item={receipt} brief={brief} refresh={refresh}/></div>)}
                {entry.actions.length > 0 && <CardPlaceContext.Provider value={{employee:data.employees.find(e=>e.id===entry.employeeId)}}><PlanReview key={entry.revision+entry.adoption} entry={entry} refresh={refresh} record/></CardPlaceContext.Provider>}
                <RecordResult item={entry} brief={brief} refresh={refresh}/>
                {entry.needsSource && <CheckSource employeeId={entry.employeeId}/>}
              </details>
            </li>
          ))}</ul>
        </section>
      ))}
      {saved.length > 0 && (
        <section aria-label="Saved questions">
          <div className="group-h">Saved questions</div>
          <ul className="row-list">{saved.map(({ employeeId, count }) => {
            const employee = data.employees.find(e => e.id === employeeId);
            if (!employee) return null;
            return <li className="lrow" key={employeeId}>
              <EmployeeMark employee={employee} size={22} />
              <span className="tt"><b>{employee.name}</b><small>{count === 1 ? "One question" : `${count} questions`} · Checking for updates…</small></span>
            </li>;
          })}</ul>
        </section>
      )}
      {data.loaded && !rows.length && brief && !days.length && !plans.length && !needs.length && confirmed && <div className="empty"><b>Nothing to show yet</b>Work appears here as your team investigates, follows up and sets up routines.</div>}
      {groups.map(([g, label]) => {
        const list = rows.filter((r) => (r.group ?? r.s) === g);
        if (g === "chore") list.sort(byChore);
        if (!list.length) return null;
        return (
          <section key={g} aria-label={label}>
            <div className="group-h"><StatusIcon s={g === "open" ? "chore" : g === "missed" ? "paused" : g} />{label}<span className="n">{list.length}</span></div>
            <ul className="row-list">{list.map((r) => {
              const e = data.employees.find((x) => x.id === r.employeeId);
              const current = nav.panel?.kind === "routine" && "r" + nav.panel.routineId === r.key;
              return (
                <li key={r.key}><button className="lrow" aria-current={current ? "true" : undefined} onClick={r.open}>
                  <StatusIcon s={r.s} /><span className="tt"><b>{r.title}</b><small>{r.why}</small></span>
                  <span className="side hide-sm">{r.side}</span>
                  {e ? <EmployeeMark employee={e} size={22} /> : <span />}
                </button></li>
              );
            })}</ul>
          </section>
        );
      })}
    </div></div>
  );
}

export function RoutineDetail({ employeeId, routineId }: { employeeId: string; routineId: string }) {
  const data = useWorkspace();
  const nav = useNav();
  const routine = data.routinesOf(employeeId).routines.find((r) => r.id === routineId);
  const employee = data.employees.find((e) => e.id === employeeId);
  const [instructions, setInstructions] = useState(routine?.instructions ?? "");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [delivery, setDelivery] = useState<{ routineId: string; value: RoutineDetailSummary["latestDelivery"] } | null>(null);
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [deliveryError, setDeliveryError] = useState<string | null>(null);
  if (!routine || !employee) return <div className="panel-body"><p className="empty">This routine is no longer available.</p></div>;
  const path = `/api/workforce/${encodeURIComponent(employeeId)}/routines/${encodeURIComponent(routineId)}`;
  async function checkDelivery() {
    setDeliveryBusy(true);
    setDeliveryError(null);
    try {
      const result = await data.request<RoutineDetailSummary>(path);
      setDelivery({ routineId, value: result.latestDelivery });
    } catch {
      setDeliveryError("The latest OpenAI delivery could not be confirmed.");
    } finally {
      setDeliveryBusy(false);
    }
  }
  async function run(label: string, init: RequestInit & { json?: unknown }) {
    setBusy(true);
    try {
      await data.changeRoutine(employeeId, routineId, init);
      nav.toast(label);
      return true;
    } catch (error) {
      nav.toast(error instanceof Error ? error.message : "That didn't work. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  const schedule = (r: RoutineSummary) => r.type === "periodic"
    ? { type: "periodic", name: r.name, expression: r.expression, timezone: r.timezone, instructions }
    : { type: "once", name: r.name, run_at: r.run_at, instructions };
  return (
    <div className="panel-body">
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}><StatusIcon s={routine.status === "paused" ? "paused" : routine.type === "once" ? "chore" : "routine"} /><span style={{ fontSize: 13, color: "var(--fg-2)" }}>{routine.status === "completed" ? delivery?.routineId === routineId && delivery.value?.refused ? "Didn’t run" : routine.type === "once" ? "Its time has passed" : "Schedule completed" : routine.status === "paused" ? "Paused" : routine.type === "once" ? "Chore" : "Routine"}</span></div>
      <h2 style={{ fontSize: 20, letterSpacing: "-.015em", margin: "0 0 14px" }}>{routine.name}</h2>
      <dl className="kv">
        <dt>Owner</dt><dd><EmployeeMark employee={employee} size={22} />{employee.name}</dd>
        <dt>Schedule</dt><dd>{describeSchedule(routine, data.business?.timezone)}</dd>
        {routine.timezone && <><dt>Time zone</dt><dd>{routine.timezone}</dd></>}
        <dt>Set up by</dt><dd>{routine.created_by?.type === "agent" ? `${employee.name}, within their authority` : "You"}</dd>
        {routine.pause_reason && <><dt>Note</dt><dd>Paused because its conversation stopped with a problem.</dd></>}
      </dl>
      <div className="p-sect">Latest delivery</div>
      {delivery?.routineId === routineId && (
        <p className="foot">{delivery.value?.refused
          ? `Didn’t run. It was due ${cafeWords(delivery.value.createdAt * 1000, data.business?.timezone, dateTime)}, but the AI service couldn’t take on work then.${delivery.value.refused.again ? ` ${employee.name} gets it again after their next finished work.` : ""}`
          : delivery.value
          ? `${delivery.value.status === "completed" ? "Delivered" : delivery.value.status === "queued" ? "Queued" : delivery.value.status === "failed" ? "Delivery failed" : "Skipped"} · ${cafeWords(delivery.value.createdAt * 1000, data.business?.timezone, dateTime)}. Delivery does not confirm work completion.`
          : "No delivery recorded by OpenAI."}</p>
      )}
      {delivery?.routineId === routineId && delivery.value?.sessionId && (
        <button className="btn sm" onClick={() => { nav.openPanel(null); nav.go({ name: "thread", id: delivery.value!.sessionId! }); }}>Open receiving conversation</button>
      )}
      {deliveryError && <p className="foot" role="alert">{deliveryError}</p>}
      <div className="btnrow"><button className="btn sm" disabled={deliveryBusy} onClick={() => void checkDelivery()}>{deliveryBusy ? "Checking…" : routine.type === "once" && routine.status === "completed" ? "Check if it ran" : "Check latest delivery"}</button></div>
      {employee.state === "paused" ? (
        // Routines can't change while their employee is paused; say how to continue instead of offering controls that fail.
        <p className="empty" style={{ padding: 0 }}>{employee.name} is paused. Resume {employee.name} from their profile to change this routine.</p>
      ) : <>
      <div className="btnrow">
        {routine.status === "paused"
          ? <button className="btn" disabled={busy} onClick={() => run("Routine resumed", { method: "PATCH", json: { operation: "resume" } })}><Icon n="play" sm />Resume</button>
          : routine.status === "active" ? <button className="btn" disabled={busy} onClick={() => run("Paused. Future scheduled deliveries are on hold.", { method: "PATCH", json: { operation: "pause" } })}><Icon n="pause" sm />Pause</button> : null}
        {confirm
          ? <><button className="btn danger sm" disabled={busy} onClick={async () => { if (await run("Routine deleted", { method: "DELETE" })) nav.openPanel(null); }}>Delete routine</button><button className="btn sm ghost" onClick={() => setConfirm(false)}>Cancel</button></>
          : <button className="btn danger ghost" onClick={() => setConfirm(true)}>Delete</button>}
      </div>
      {routine.status !== "completed" && routine.instructions !== undefined && (
        <>
          <div className="p-sect">Instructions</div>
          <textarea className="input" id={"routine-" + routine.id} aria-label="Instructions for this routine" value={instructions} onChange={(e) => setInstructions(e.target.value)} />
          <div className="btnrow" style={{ marginTop: 10 }}>
            <button className="btn emp" style={{ "--emp": "var(--ink)" } as React.CSSProperties} disabled={busy || !instructions.trim() || instructions === routine.instructions}
              onClick={() => run("Instructions saved", { method: "PATCH", json: { operation: "edit", schedule: schedule(routine) } })}>Save instructions</button>
          </div>
        </>
      )}
      </>}
    </div>
  );
}
