"use client";

import {ShareSource} from "./live-browser";
import { useState, useEffect } from "react";
import { type Report,type FollowUp,workspaceEndpoints, type PlanAction, type ReviewEntry, type BriefObservation, type RoutineSummary, type RoutineDetailSummary } from "../application/workspace-contract";
import { ClipboardCheck } from "lucide-react";
import { ApprovalCard } from "./assistant-ui/elements/approval-card";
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

function ReviewBasis({input}:{input:ReviewEntry["basis"][number]}) {
  const {request} = useWorkspace();
  const [text,setText] = useState<string>();
  const [busy,setBusy] = useState(false);
  async function inspect() {
    setBusy(true);
    try {
      const {knowledge} = await request<{knowledge:{lesson:string;source:string}[]}>(workspaceEndpoints.evidence(input));
      const row = knowledge[0];
      setText(row ? row.lesson+" · "+row.source : "This evidence is no longer available.");
    } catch { setText("Couldn’t verify this evidence."); }
    finally { setBusy(false); }
  }
  return <div>
    <button className="btn" style={{minHeight:44,marginBlock:4}} disabled={busy} onClick={inspect}>{busy ? "Checking…" : "View original evidence · revision "+input.revision}</button>
    {text && <p role="status">{text}</p>}
  </div>;
}

type Brief = {handoffs?:{employee:string;source:string;session:string;id:string;revision:number}[];daily?:{day:string;summary:string;stale:boolean}[];reports?:Report[];observations?:BriefObservation[]; entries:ReviewEntry[]; plans:ReviewEntry[]; timeZone:string};

function CheckSource({employeeId}:{employeeId:string}){
  const nav=useNav();
  const {employees}=useWorkspace();
  const employee=employees.find(e=>e.id===employeeId && e.state==="active");
  if(!employee)return null;
  return <button className="btn sm" onClick={()=>nav.go(employee.conversationId ?
    {name:"thread",id:employee.conversationId} : {name:"home",employee:employee.id})}>Check a source with {employee.name}</button>;
}

function ComparePeriod({item,refresh}:{item:BriefObservation;refresh:()=>void}){
  const {request}=useWorkspace();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  return <>
    <button className="btn" disabled={busy} onClick={async()=>{
      setBusy(true);
      setError(false);
      try{
        await request(workspaceEndpoints.compare,{method:"POST",json:{id:item.id,revision:item.revision}});
        refresh();
      }catch{setError(true);}
      finally{setBusy(false);}
    }}>{busy?"Checking…":"Check previous weekdays in Toast"}</button>
    {error && <><p role="alert">Couldn’t verify the comparison. You can check the original source in chat.</p><CheckSource employeeId={item.employeeId}/></>}
  </>;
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
    {error && <p role="alert">Couldn’t verify this post. Check the connected account and retry.</p>}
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
    }}>Link a private staff request</button>:<label>Staff member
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

function RecordResult({item,brief,refresh}:{item:{id:string;revision?:number;variants?:BriefObservation["variants"];followUps?:FollowUp[]};brief:Brief;refresh:()=>void}) {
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
      <summary>{definition.title}{kind==="measurement" && previous?" · "+previous.values.metric+" · "+previous.values.period:""}{previous?" · "+(previous.stale?"Check source":"Revision "+previous.revision):""}</summary>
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
          toast("Observation saved");
        }catch(e){setError(e instanceof Error?e.message:"Couldn’t save this observation.");}
        finally{setBusy(false);}
      }}>
        <p>Use the same period, scope and units. Leave unknown optional amounts blank. These figures will be shared with the café team.</p>
        <label>Observed on<input name="date" type="date" required defaultValue={previous?.date}/></label>
        <label>Source<input name="source" required defaultValue={previous?.source}/></label>
        {definition.assignment && <StaffLink/>}
        {fields.map(({key,label,type,required,initial})=><label key={key}>{label}{required?"":" (optional)"}
          <input name={key} type={type} step={type==="number"?"any":undefined}
            readOnly={!!previous && kind==="measurement" && ["metric","unit","period"].includes(key)}
            required={required} defaultValue={previous && (kind==="measurement" || previous.basis.revision===item.revision)?previous.values[key]:initial}/>
        </label>)}
        {error && <p role="alert">{error}</p>}
        <button className="btn" disabled={busy}>{previous?"Share correction":"Share observation"}</button>
      </form>
    </details>;
    });
  });
}

function target(entry: ReviewEntry) {
  return (entry.direction === "at_least" ? "At least " : entry.direction === "at_most" ? "At most " : "") + entry.target;
}

function PlanReview({entry, timeZone, refresh, pending = false}: {
  entry:ReviewEntry; timeZone:string; refresh:()=>void; pending?:boolean;
}) {
  const {request, employees} = useWorkspace();
  const {toast} = useNav();
  const [when,setWhen] = useState("");
  const [amount,setAmount] = useState("");
  const [direction,setDirection] = useState("");
  const [from,setFrom] = useState("");
  const [through,setThrough] = useState("");
  const [adoptionDay,setAdoptionDay] = useState("");
  const [note,setNote] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState<string>();
  const employee = employees.find(e=>e.id===entry.employeeId);
  const reviewDate = entry.suggested ? when : entry.due;
  const due = reviewDate && new Date(reviewDate).toLocaleString(undefined,{timeZone,timeZoneName:"short"});
  const displayPeriod=entry.period ?? (from && through ? {from,through} : undefined);
  async function act(action: PlanAction) {
    if (busy) return;
    const period = from || through ? {from,through} : undefined;
    const goal = entry.suggested && action === "accept"
      ? {direction,target:Number(amount),due:Math.floor(Date.parse(when)/1000),period} : undefined;
    if (goal && (!direction || !amount.trim() || !Number.isFinite(goal.target) || !(goal.due > Date.now()/1000)))
      return setError("Choose a target, comparison and future review time.");
    if (goal?.period && (!from || !through || from>through))
      return setError("Choose both trial dates in order.");
    const reporting = action === "observed" || action === "unimplemented";
    if (reporting && !note.trim()) return setError("Describe what happened before recording the result.");
    setBusy(true);
    setError(undefined);
    try {
      await request(workspaceEndpoints.plan,{method:"POST",json:{
        id:entry.id, revision:entry.revision, action, goal, ...(reporting ? {note:note.trim()} : {}),
        adoptionDay:action==="observed" && adoptionDay ? adoptionDay : undefined,
      }});
      toast(action === "accept" ? "Plan approved" : action === "decline" ? "Plan declined"
        : action === "retry" ? "Review scheduled" : "Update recorded");
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Couldn’t confirm this update.";
      setError(message);
      toast(message);
    } finally {
      refresh();
      setBusy(false);
    }
  }
  const canApprove = entry.actions.includes("accept");
  return <div className="aui-kit plan-review">
    {pending && <>
      {entry.suggested && canApprove && <fieldset className="review-goal" disabled={busy}>
        <legend>{entry.proposal}</legend>
        <label>Comparison<select className="input" value={direction} onChange={event=>setDirection(event.target.value)}>
          <option value="">Choose…</option><option value="at_least">At least</option><option value="at_most">At most</option>
        </select></label>
        <label>Target ({entry.suggested.unit})<input className="input" type="number" step="any" value={amount} onChange={event=>setAmount(event.target.value)} /></label>
        <label>Review in your local time<input className="input" type="datetime-local" value={when} onChange={event=>setWhen(event.target.value)} /></label>
        <label>First trial day (optional)<input className="input" type="date" value={from} onChange={event=>setFrom(event.target.value)} /></label>
        <label>Last trial day (optional)<input className="input" type="date" min={from || undefined} value={through} onChange={event=>setThrough(event.target.value)} /></label>
      </fieldset>}
      <ApprovalCard className="max-w-none" icon={<ClipboardCheck size={16}/>}
        title={entry.suggested && canApprove ? "Approve this plan and review" : entry.proposal} subtitle={[employee?.name,entry.state].filter(Boolean).join(" · ")}
        description={entry.method} details={[
          entry.suggested ? {label:entry.metric,value:"Baseline "+entry.suggested.baseline+" "+entry.suggested.unit}
            : {label:entry.metric,value:target(entry)},
          ...(entry.suggested && direction && amount ? [{label:"Target",value:(direction==="at_least"?"At least ":"At most ")+amount+" "+entry.suggested.unit}] : []),
          ...(displayPeriod ? [{label:"Trial days",value:displayPeriod.from+" through "+displayPeriod.through}] : []),
          ...(entry.limitations ? [{label:"Coverage",value:entry.limitations}] : []),
          {label:"Review",value:due || "Choose a time"},
          {label:"Source",value:entry.source},
          {label:"Approval",value:"Shares this plan with the team and schedules the review. Sending or publishing needs separate permission."},
        ]}
        state={busy ? "running" : canApprove ? "request" : "denied"} statusLabel={busy ? "Saving decision…" : entry.state}
        allowOnceLabel="Approve plan" denyLabel="Decline"
        onAllowOnce={()=>act("accept")} onDeny={()=>act("decline")}/>
      {entry.basis.map(input => <ReviewBasis key={input.id} input={input} />)}
    </>}
    {entry.actions.includes("retry") && <button className="btn" disabled={busy} onClick={()=>act("retry")}>Retry scheduling</button>}
    {entry.actions.includes("observed") && <>
      {entry.period && <label>First day in practice (optional)
        <input className="input" type="date" value={adoptionDay} onChange={event=>setAdoptionDay(event.target.value)} disabled={busy} />
      </label>}
      <label>What happened?
        <textarea className="input" value={note} onChange={event=>setNote(event.target.value)} disabled={busy} required />
      </label>
      <ApprovalCard className="max-w-none" icon={<ClipboardCheck size={16}/>} state={busy ? "running" : "request"}
        title="Was this plan put into practice?" subtitle="Your report will be part of the review."
        allowOnceLabel="Applied" denyLabel="Not applied" onAllowOnce={()=>act("observed")} onDeny={()=>act("unimplemented")} />
    </>}
    {error && <p role="alert" className="owner-error">{error}</p>}
  </div>;
}

function DailySummary({measures,reviews}:{measures:BriefObservation[];reviews:ReviewEntry[]}){
  const comparable=measures.filter(m=>m.previous);
  const lead=comparable[0];
  const attention=reviews.filter(r=>r.actions.length || r.needsSource || r.deliveries.some(d=>d.state==="unknown"));
  const results=reviews.filter(r=>r.comparison);
  const parts=[
    lead && lead.label+" · "+lead.comparison,
    results.length===1 && results[0].comparison,
    results.length>1 && results.length+" reviews reported.",
    attention.length>0 && attention.length+" awaiting a decision or verification.",
  ].filter(Boolean);
  return parts.length ? <p className="brief-summary">{parts.join(" ")}</p> : null;
}

export function Work() {
  const data = useWorkspace();
  const nav = useNav();
  const [filter, setFilter] = useState<string>("all");
  const [brief,setBrief] = useState<Brief | null | undefined>();
  const [version,setVersion] = useState(0);
  const refresh = () => setVersion(v=>v+1);
  const {request} = data;
  useEffect(() => {
    const controller = new AbortController();
    request<Brief>(workspaceEndpoints.reviewBrief,{signal:controller.signal})
      .then(value => { if (!controller.signal.aborted) setBrief(value); })
      .catch(() => { if (!controller.signal.aborted) setBrief(null); });
    return () => controller.abort();
  },[request,version,data.activity]);
  const plans = brief?.plans?.filter(entry => filter === "all" || entry.employeeId === filter) ?? [];
  const reviews = brief?.entries.filter(entry => filter === "all" || entry.employeeId === filter) ?? [];
  const observations = brief?.observations?.filter(item=>filter==="all" || item.employeeId===filter) ?? [];
  const measures = Map.groupBy(observations,item=>item.day);
  const byDay = Map.groupBy(reviews,entry=>entry.day);
  const delivered=new Map((filter==="all"?brief?.daily??[]:[]).map(d=>[d.day,d]));
  const days = [...new Set([...byDay.keys(),...measures.keys(),...delivered.keys()])].sort().reverse();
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
      {brief === null && <p role="status">Couldn’t load the latest reviews. <button className="btn" onClick={refresh}>Retry</button></p>}
      {brief?.handoffs?.filter(h=>filter==="all" || h.employee===filter).map(h=>
        <section key={h.id+h.revision} aria-label="Interrupted work" className="work-report">
          <h2 className="group-h">{data.employees.find(e=>e.id===h.employee)?.name} needs a source check</h2>
          <p>{h.source} · Check for a receipt before repeating any action.</p>
          <button className="btn" onClick={()=>nav.go({name:"thread",id:h.session})}>Open original work</button>
          <ShareSource handoff={h} refresh={refresh}/>
        </section>)}
      {brief && plans.length > 0 && <section aria-label="Proposed plans">
        <h2 className="group-h">Proposed plans</h2>
        {plans.map(entry=><PlanReview key={entry.id+entry.revision} entry={entry} timeZone={brief.timeZone} refresh={refresh} pending />)}
      </section>}
      {brief && days.map(day => (
        <section key={day} aria-label={"Daily brief "+day} style={{overflowWrap:"anywhere",paddingInline:8}}>
          <h2 className="group-h">Daily brief · {day}</h2>
          {delivered.has(day) ? <p className="brief-summary">{delivered.get(day)?.stale ?
            "Evidence changed since delivery. Check the updated figures below." : delivered.get(day)?.summary}</p> :
          <DailySummary measures={measures.get(day)??[]} reviews={byDay.get(day)??[]}/>}
          <ul className="row-list review-list">
            {measures.get(day)?.map(item=><li key={item.id}>
              <details>
                <summary><b>{item.amount.toLocaleString(undefined,{maximumFractionDigits:12})} {item.unit}</b> · {item.label}
                  <span style={{display:"block",color:"var(--fg-2)",marginTop:4}}>{item.period} · {item.status}</span>
                </summary>
                {item.comparison && <p>{item.comparison}</p>}
                {item.canCompare && <ComparePeriod item={item} refresh={refresh}/>}
                <p>{item.detail}</p>
                {item.status!=="Closed" && <CheckSource employeeId={item.employeeId}/>}
                <ReviewBasis input={item}/>
                <RecordResult item={item} brief={brief} refresh={refresh}/>
                {item.previous && <ReviewBasis input={item.previous}/>}
              </details>
            </li>)}
            {byDay.get(day)?.map(entry => (
            <li key={entry.id}>
              <details>
                <summary>
                  <b>{entry.proposal}</b> · {entry.state}
                  <span style={{display:"block",color:"var(--fg-2)",marginTop:4}}>{entry.metric} · {target(entry)}{entry.actual && " · Reported "+entry.actual}</span>
                </summary>
                <p>{entry.finding ?? entry.comparison ?? entry.method}</p>
                {entry.state !== "Declined" && <p>{entry.comparison ? "Scheduled for " : "Review due "}
                  {new Date(entry.due).toLocaleString(undefined,{timeZone:brief.timeZone,timeZoneName:"short"})}</p>}
                {entry.implementation && <p>Owner report · {entry.adoption === "observed" ? "Applied" : "Not applied"} · {entry.implementation}</p>}
                {entry.deliveries.map(receipt=><div key={receipt.id}><p>{receipt.channel??"Gmail"} · {receipt.state === "unknown" ? "Delivery unconfirmed" : receipt.state}{receipt.receipt && " · Receipt "+receipt.receipt}</p>{!receipt.post && receipt.metrics && <p>{receipt.metrics}</p>}{receipt.post && <PostMetrics receipt={receipt} refresh={refresh}/>}<RecordResult item={receipt} brief={brief} refresh={refresh}/></div>)}
                <RecordResult item={entry} brief={brief} refresh={refresh}/>
                {entry.actions.length > 0 && <PlanReview entry={entry} timeZone={brief.timeZone} refresh={refresh}/>}
                {entry.comparison && entry.finding && !entry.finding.includes(entry.comparison) && <p>{entry.comparison}</p>}
                {entry.limitations && <p>{entry.limitations}</p>}
                <p>Source · {entry.source}</p>
                {entry.needsSource && <CheckSource employeeId={entry.employeeId}/>}
                {entry.basis.map(input => <ReviewBasis key={input.id} input={input} />)}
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
