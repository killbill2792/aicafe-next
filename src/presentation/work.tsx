"use client";

import {ShareSource} from "./live-browser";
import { useState, useEffect } from "react";
import { type Report,type FollowUp,workspaceEndpoints, type PlanAction, type ReviewEntry, type RoutineSummary, type RoutineDetailSummary } from "../application/workspace-contract";
import { noteFirst, yesOrNo } from "../application/conversation-contract";
import { ToolFallback } from "./assistant-ui/elements/tool-fallback.aui";
import { PlanFacts } from "./rich";
import { Icon, StatusIcon } from "./icons";
import { describeSchedule, failed, pendingKey, pendingTitle, useWorkspace } from "./workspace-data";
import { EmployeeMark, relativeTime, useNav } from "./ui";

type Row = { key: string; s: "needs" | "progress" | "routine" | "done" | "paused"; title: string; why: string; side: string; employeeId: string; open: () => void };

const weekMs = 7 * 24 * 3600 * 1000;

export function useWorkRows() {
  const data = useWorkspace();
  const nav = useNav();
  const rows: Row[] = [];
  const { actionable, paused: pausedDecisions } = data.decisions;
  for (const p of [...actionable, ...pausedDecisions]) {
    const paused = pausedDecisions.includes(p) ? data.employees.find((e) => e.id === p.employeeId) : undefined;
    const why = paused ? `Waiting · ${paused.name} is paused`
      : p.kind === "approval" ? "Waiting for your approval to continue" : "Waiting for your answer";
    rows.push({ key: "p" + pendingKey(p), s: "needs", title: pendingTitle(p), why, side: "", employeeId: p.employeeId, open: () => nav.go({ name: "thread", id: p.conversationId }) });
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
      rows.push({ key: "d" + c.id, s: "done", title: data.titleOf(c), why: c.status === "failed" ? "Stopped with a problem" : c.status === "budget_reached" ? "Spending limit reached" : c.status === "idle" ? "Idle · review results" : "Review conversation", side: relativeTime(c.lastActiveAt), employeeId: c.employee.id, open: () => nav.go({ name: "thread", id: c.id }) });
    }
  }
  for (const employee of data.employees) {
    const employeeId = employee.id;
    const { routines } = data.routinesOf(employeeId);
    const owner = data.employees.find((e) => e.id === employeeId);
    const ownerPaused = owner?.state === "paused";
    for (const r of routines) {
      rows.push({ key: "r" + r.id, s: r.status === "completed" ? "routine" : r.status === "paused" || ownerPaused ? "paused" : "routine", title: r.name,
        why: r.status === "completed" ? "Schedule completed · review delivery" : ownerPaused ? `${describeSchedule(r)} · ${owner.name} is paused` : describeSchedule(r), side: r.created_by?.type === "agent" || r.set_up_by_employee ? "Set up by " + (data.employees.find((e) => e.id === employeeId)?.name ?? "employee") : "Set up by you", employeeId, open: () => nav.openPanel({ kind: "routine", employeeId, routineId: r.id }) });
    }
  }
  return rows;
}

type Brief = {handoffs?:{employee:string;source:string;session:string;id:string;revision:number}[];daily?:{day:string;summary:string;stale:boolean}[];reports?:Report[]; entries:ReviewEntry[]; plans:ReviewEntry[]; timeZone:string};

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
  const {request}=useWorkspace();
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
            {new Date(m.at).toLocaleDateString()} · {m.body} · {response?.body??"Waiting for reply"}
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

/** One plan the owner can decide or report on, the same on Home and in Work. Assistant UI's own approval controls save a
 * tap at once, with an optional note, and open again if it could not be saved. */
export function PlanReview({entry, refresh, within}: {entry:ReviewEntry; refresh:()=>void; within?:"stack"|"record"}) {
  const {request, employees} = useWorkspace();
  const {toast} = useNav();
  const [amount,setAmount] = useState(entry.goal ? String(entry.goal.target) : "");
  const [direction,setDirection] = useState<string>(entry.direction ?? "");
  const [from,setFrom] = useState(entry.period?.from ?? "");
  const [through,setThrough] = useState(entry.period?.through ?? "");
  const name = employees.find(e=>e.id===entry.employeeId)?.name ?? "Your team";
  const passed = entry.state === "Dates have passed", deciding = entry.actions.includes("accept"), pending = !!entry.goal;
  const changed = pending && (amount !== String(entry.goal!.target) || direction !== (entry.direction ?? "") ||
    from !== (entry.period?.from ?? "") || through !== (entry.period?.through ?? ""));
  async function act(action: PlanAction, note?: string) {
    const goal = changed && action === "accept" ? {direction,target:Number(amount),period:{from,through}} : undefined;
    if (goal && (!direction || !amount.trim() || !Number.isFinite(goal.target) || !from || !through || from>through))
      throw new Error("Choose a goal, and the first and last day in order.");
    if (passed && action === "accept" && !goal) throw new Error("Choose new dates first.");
    try {
      await request(workspaceEndpoints.plan,{method:"POST",json:{id:entry.id, revision:entry.revision, action, goal, note:note?.trim() || undefined}});
      toast(action === "accept" ? "Approved. "+name+" is on it." : action === "decline" ? "Declined" : action === "retry" ? "The check is set up" : "Saved");
    } finally { refresh(); }
  }
  const controls = (id: string, options: ReturnType<typeof yesOrNo>, yes: PlanAction, no: PlanAction, prompt?: string) =>
    <ToolFallback.Approval key={id} status={{type:"requires-action",reason:"tool-calls"}} approval={{id, prompt, options, allowFreeform:true}}
      respondToApproval={response => act("optionId" in response && response.optionId === yes ? yes : no, "text" in response ? response.text : undefined)} />;
  const answer = entry.actions.includes("observed") && controls("done:"+entry.id+entry.revision+entry.adoption, yesOrNo("observed",["Yes, it was done","No"]), "observed", "unimplemented");
  return <section className={within ? "plan-review" : "owner-request plan-review"} aria-label={entry.doing}>
    {!within && <p className="owner-ask">{pending ? name+" suggests a plan" : name+" checked a plan"}</p>}
    {within !== "record" && <PlanFacts plan={entry} />}
    {pending && !deciding && <p role="status">{entry.state}</p>}
    {deciding && <>
      <details open={passed || undefined}>
        <summary>{passed ? "The dates have passed. Choose new ones" : "Change the goal or dates"}</summary>
        <fieldset className="review-goal">
          <label>Goal is<select className="input" value={direction} onChange={event=>setDirection(event.target.value)}>
            <option value="">Choose…</option><option value="at_least">At least</option><option value="at_most">At most</option>
          </select></label>
          <label>Number ({entry.goal?.unit})<input className="input" type="number" step="any" value={amount} onChange={event=>setAmount(event.target.value)} /></label>
          <label>First day<input className="input" type="date" value={from} onChange={event=>setFrom(event.target.value)} /></label>
          <label>Last day<input className="input" type="date" min={from || undefined} value={through} onChange={event=>setThrough(event.target.value)} /></label>
        </fieldset>
      </details>
      {controls("plan:"+entry.id+entry.revision, yesOrNo("accept"), "accept", "decline", noteFirst)}
    </>}
    {entry.actions.includes("retry") && <button className="btn" onClick={()=>act("retry").catch((error: unknown)=>toast(error instanceof Error ? error.message : "That wasn’t saved. Try again."))}>Set up the check again</button>}
    {answer && (entry.adoption === "unknown" ? <><p className="owner-title">Did you put this plan in place?</p>{answer}</>
      : <details><summary>Change this answer</summary><p>Was this plan put in place?</p>{answer}</details>)}
  </section>;
}

/** What waits for the owner among plans: those to approve, and those checked without anyone saying they were done. */
export const plansToDecide = (brief: Brief | null | undefined) => ({
  proposals: (brief?.plans ?? []).filter(plan => plan.actions.includes("accept")), asks: (brief?.entries ?? []).filter(entry => entry.ask) });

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
const dayWords=(day:string)=>new Date(day+"T12:00:00Z").toLocaleDateString(undefined,{timeZone:"UTC",weekday:"short",month:"short",day:"numeric"});

/** Plans, reviews and reports waiting or done, as Work and Home both show them. Null when they could not be read. */
export function useBrief(shown = true) {
  const {request,activity} = useWorkspace();
  const [brief,setBrief] = useState<Brief | null | undefined>();
  const [version,setVersion] = useState(0);
  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController();
    request<Brief>(workspaceEndpoints.reviewBrief,{signal:controller.signal})
      .then(value => { if (!controller.signal.aborted) setBrief(value); })
      .catch(() => { if (!controller.signal.aborted) setBrief(null); });
    return () => controller.abort();
  },[request,version,activity,shown]);
  return {brief,refresh:() => setVersion(v=>v+1)};
}

export function Work() {
  const data = useWorkspace();
  const nav = useNav();
  const [filter, setFilter] = useState<string>("all");
  const {brief,refresh} = useBrief();
  const plans = brief?.plans?.filter(entry => filter === "all" || entry.employeeId === filter) ?? [];
  const reviews = brief?.entries.filter(entry => filter === "all" || entry.employeeId === filter) ?? [];
  const byDay = Map.groupBy(reviews,entry=>entry.day);
  const delivered=new Map((filter==="all"?brief?.daily??[]:[]).map(d=>[d.day,d]));
  const days = [...new Set([...byDay.keys(),...delivered.keys()])].sort().reverse();
  const saved = data.recordedQuestions.filter(q => filter === "all" || filter === q.employeeId);
  const rows = useWorkRows().filter((r) => filter === "all" || r.employeeId === filter);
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
  const groups: Array<[Row["s"], string]> = [["needs", "Needs you"], ["progress", "In progress"], ["routine", "Routines"], ["done", "Recent activity"], ["paused", "Paused routines"]];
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
          <ShareSource handoff={h} refresh={refresh}/>
        </section>)}
      {brief && plans.length > 0 && <section aria-label="Plans to approve">
        <h2 className="group-h">Plans to approve</h2>
        {plans.map(entry=><PlanReview key={entry.id+entry.revision} entry={entry} refresh={refresh} />)}
      </section>}
      {brief && days.map(day => (
        <section key={day} aria-label={"Daily brief "+day} style={{overflowWrap:"anywhere",paddingInline:8}}>
          <h2 className="group-h">Daily brief · {dayWords(day)}</h2>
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
                {entry.actions.length > 0 && <PlanReview key={entry.revision+entry.adoption} entry={entry} refresh={refresh} within="record"/>}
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
      {data.loaded && !rows.length && brief && !days.length && !plans.length && confirmed && <div className="empty"><b>Nothing to show yet</b>Work appears here as your team investigates, follows up and sets up routines.</div>}
      {groups.map(([g, label]) => {
        const list = rows.filter((r) => r.s === g);
        if (!list.length) return null;
        return (
          <section key={g} aria-label={label}>
            <div className="group-h"><StatusIcon s={g} />{label}<span className="n">{list.length}</span></div>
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
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}><StatusIcon s={routine.status === "paused" ? "paused" : "routine"} /><span style={{ fontSize: 13, color: "var(--fg-2)" }}>{routine.status === "completed" ? "Schedule completed" : routine.status === "paused" ? "Paused" : "Routine"}</span></div>
      <h2 style={{ fontSize: 20, letterSpacing: "-.015em", margin: "0 0 14px" }}>{routine.name}</h2>
      <dl className="kv">
        <dt>Owner</dt><dd><EmployeeMark employee={employee} size={22} />{employee.name}</dd>
        <dt>Schedule</dt><dd>{describeSchedule(routine)}</dd>
        {routine.timezone && <><dt>Time zone</dt><dd>{routine.timezone}</dd></>}
        <dt>Set up by</dt><dd>{routine.created_by?.type === "agent" ? `${employee.name}, within their authority` : "You"}</dd>
        {routine.pause_reason && <><dt>Note</dt><dd>Paused because its conversation stopped with a problem.</dd></>}
      </dl>
      <div className="p-sect">Latest delivery</div>
      {delivery?.routineId === routineId && (
        <p className="foot">{delivery.value
          ? `${delivery.value.status === "completed" ? "Delivered" : delivery.value.status === "queued" ? "Queued" : delivery.value.status === "failed" ? "Delivery failed" : "Skipped"} · ${new Date(delivery.value.createdAt * 1000).toLocaleString()}. Delivery does not confirm work completion.`
          : "No delivery recorded by OpenAI."}</p>
      )}
      {delivery?.routineId === routineId && delivery.value?.sessionId && (
        <button className="btn sm" onClick={() => { nav.openPanel(null); nav.go({ name: "thread", id: delivery.value!.sessionId! }); }}>Open receiving conversation</button>
      )}
      {deliveryError && <p className="foot" role="alert">{deliveryError}</p>}
      <div className="btnrow"><button className="btn sm" disabled={deliveryBusy} onClick={() => void checkDelivery()}>{deliveryBusy ? "Checking…" : "Check latest delivery"}</button></div>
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
