"use client";

import { useState, useEffect } from "react";
import { workspaceEndpoints, type ReviewEntry, type RoutineSummary, type RoutineDetailSummary } from "../application/workspace-contract";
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

export function Work() {
  const data = useWorkspace();
  const nav = useNav();
  const [filter, setFilter] = useState<string>("all");
  const [brief,setBrief] = useState<{entries:ReviewEntry[];timeZone:string} | null | undefined>();
  const {request} = data;
  useEffect(() => {
    const controller = new AbortController();
    request<{entries:ReviewEntry[];timeZone:string}>(workspaceEndpoints.reviewBrief,{signal:controller.signal})
      .then(value => { if (!controller.signal.aborted) setBrief(value); })
      .catch(() => { if (!controller.signal.aborted) setBrief(null); });
    return () => controller.abort();
  },[request]);
  const reviews = brief?.entries.filter(entry => filter === "all" || entry.employeeId === filter) ?? [];
  const days = Map.groupBy(reviews,entry=>entry.day);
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
      {brief === null && <p role="status">Couldn’t load the latest reviews.</p>}
      {brief && [...days].map(([day,entries]) => (
        <section key={day} aria-label={"Daily brief "+day} style={{overflowWrap:"anywhere",paddingInline:8}}>
          <h2 className="group-h">Daily brief · {day}</h2>
          <ul className="row-list">{entries.map(entry => (
            <li key={entry.id}>
              <details>
                <summary style={{cursor:"pointer", padding:"14px 0"}}>
                  <b>{entry.proposal}</b> · {entry.state}
                  <span style={{display:"block",color:"var(--fg-2)",marginTop:4}}>{entry.metric} · Target {entry.target}{entry.actual && " · Reported "+entry.actual}</span>
                </summary>
                <p>{entry.finding ?? entry.method}</p>
                <p>Adoption {entry.adoption} · Review due {new Date(entry.due).toLocaleString(undefined,{timeZone:brief.timeZone,timeZoneName:"short"})}</p>
                {entry.comparison && <p>{entry.comparison}</p>}
                {entry.limitations && <p>{entry.limitations}</p>}
                <p>Source · {entry.source}</p>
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
      {data.loaded && !rows.length && brief && !reviews.length && confirmed && <div className="empty"><b>Nothing to show yet</b>Work appears here as your team investigates, follows up and sets up routines.</div>}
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
