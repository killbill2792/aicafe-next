"use client";

import { useEffect, useMemo, useState, type ReactNode, type CSSProperties } from "react";
import { Icon } from "./icons";
import { resolveLook } from "./avatar";
import { Thread, type ThreadComponents } from "./assistant-ui/elements/thread.aui";
import { renderGenerativeUI } from "@assistant-ui/generative-ui/react";
import { ownerComponentLibrary, PromptContext } from "./rich";
import { ToolFallback } from "./assistant-ui/elements/tool-fallback.aui";
import { promptAnswer, promptControls, promptQuestions } from "../application/conversation-contract";
import { canAnswerDecision, decisionSummary, openPlanAsks, pendingKey, pendingTitle, questionReminders, useWorkspace } from "./workspace-data";
import { EmployeeMark, relativeTime, useNav } from "./ui";
import { useAuiState } from "@assistant-ui/react";
import type { ManagedConversation } from "./managed-conversation-adapter";
import { useConversationRuntime } from "./conversation-runtime";
import { AccessBanner } from "./cafe-opening";
import { PlanReview, plansToDecide, useBrief } from "./work";
import { namesPlan, planAsk } from "../application/workspace-contract";

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

/** An approval the session is waiting on, drawn with the same vocabulary as every other prompt. The gate itself is
 * answered in the conversation, where its native controls are. */
const approvalCard = (employee: string, message: string) => ({
  _type: "Card",
  children: [
    { _type: "Text", value: `${employee} needs your approval to continue`, weight: "semibold" },
    { _type: "Text", value: message, color: "secondary" },
    { _type: "Button", label: "Review in the conversation", buttonStyle: "primary", _action: { type: "open" } },
  ],
});

function lastVisitKey() { return "aicafe:last-home-visit"; }

/** One native thread surface for both the welcome layout and the running session. */
export function Home({ preselect, showingHome, components, threadWelcome, beforeMessages, afterMessages, threadStatus, threadNote }: {
  preselect?: string; showingHome: boolean; components: ThreadComponents;
  threadWelcome?: ReactNode; beforeMessages?: ReactNode; afterMessages?: ReactNode; threadStatus?: ReactNode; threadNote?: ReactNode;
}) {
  const data = useWorkspace();
  const nav = useNav();
  const active = data.employees.filter((e) => e.state === "active");
  // Home is the native thread list's new thread; its composer starts a conversation with the chosen employee.
  const startFailure = useAuiState(s => s.threadListItem.remoteId ? null : (s.thread.extras as ManagedConversation | undefined)?.failure);
  // Navigation can commit before the remote list selects the requested runtime.
  // Don't let the previous thread accept keystrokes under the new destination.
  // Keep the same composer during native draft promotion, without waiting for history.
  const remoteId = useAuiState(s => s.threadListItem.remoteId);
  const switching = nav.view.name === "thread" ? remoteId !== nav.view.id : showingHome && !!remoteId;
  const { employee: selected, chooseEmployee } = useConversationRuntime();
  useEffect(() => { if (showingHome && preselect) chooseEmployee(preselect); }, [showingHome, preselect, chooseEmployee]);
  const { brief, refresh } = useBrief(showingHome);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [since, setSince] = useState(() => {
    try { return Number(localStorage.getItem(lastVisitKey())) || 0; } catch { return 0; }
  });
  useEffect(() => {
    if (!showingHome) return;
    try { setSince(Number(localStorage.getItem(lastVisitKey())) || 0); } catch { /* convenience only */ }
    return () => { try { localStorage.setItem(lastVisitKey(), String(Date.now())); } catch { /* convenience only */ } };
  }, [showingHome]);

  // Texts the general manager sent staff that haven't been answered: read from saved messages, no model run.
  const [waitingOnStaff, setWaitingOnStaff] = useState<{ id: string; name: string; by: string; body: string; since: string }[]>([]);
  useEffect(() => {
    if (!showingHome) return;
    let live = true;
    const request = data.request;
    request<{ staff: { id: string; name: string | null; email: string | null; requests?: { id: string; by: string; body: string; since: string }[]; waiting: { by: string; body: string; since: string } | null }[] }>("/api/workforce/staff")
      .then(({ staff }) => { if (live) setWaitingOnStaff(staff.flatMap(m =>
        (m.requests ?? (m.waiting ? [{ id: m.id, ...m.waiting }] : [])).map(q => ({ ...q, name: m.name ?? m.email ?? "Staff" })))); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [showingHome, data.request]);

  // Only what this page can show: a question of someone who left the team has no card.
  const deck = data.pending.filter(p => data.employees.some(e => e.id === p.employeeId));
  // A plan an open card already asks about is decided on that card. Whether a checked plan was done is asked here as long
  // as any other question waits, and stays in Work after that.
  const carded = deck.flatMap(p => p.kind === "prompt" ? promptQuestions(p.call.arguments).flatMap(q => (q.options ?? []).flatMap(o => o.proposal ?? [])) : []);
  const waiting = plansToDecide(brief), asked = new Set(openPlanAsks(data.questions).map(q => q.callId));
  const proposals = [...waiting.asks.filter(plan => asked.has(planAsk(plan))), ...waiting.proposals.filter(plan => !carded.some(ref => namesPlan(plan, ref)))];
  // Everything that needs the owner is one stack: one card in view, answered in place, and Next to look at another first.
  const cards = [...deck.map(question => ({ key: pendingKey(question), question, plan: undefined })),
    ...proposals.map(plan => ({ key: "plan:" + plan.id + plan.revision + plan.adoption, question: undefined, plan }))];
  // A card that was answered gives its place to the one behind it.
  const [chosen, setChosen] = useState({ key: "", at: 0 });
  const found = cards.findIndex(card => card.key === chosen.key), at = found < 0 ? Math.max(0, Math.min(chosen.at, cards.length - 1)) : found;
  const card = cards[at], top = card?.question;
  const next = (at + 1) % (cards.length || 1);
  const answerable = top ? canAnswerDecision(top.conversationId, data.decisions, data.catalog) : false;
  const topEmployee = card ? data.employees.find((e) => e.id === (card.question ?? card.plan).employeeId) : undefined;
  // An open question holds its conversation, so the conversation's last activity is when the employee asked;
  // a question asked again by later runs keeps the time it was first asked.
  const topAsked = top?.kind === "prompt" ? top.askedAt : data.conversations.find(c => c.id === top?.conversationId)?.lastActiveAt;
  const topReminded = top?.kind === "prompt" && questionReminders(top.askedAt) > 0;
  const topCopies = top?.kind === "prompt" ? top.copies ?? 1 : 1;
  const topAlso = top?.kind === "prompt" ? (top.also ?? []).flatMap(id => data.employees.find(e => e.id === id)?.name ?? []) : [];
  const handled = useMemo(() => data.conversations
    .filter((c) => c.lastActiveAt && c.lastActiveAt * 1000 > since && !deck.some((d) => d.conversationId === c.id))
    .sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0)), [data.conversations, deck, since]);

  // The deck answers an employee's question outside its conversation: the same question card draws it, and the
  // owner's answer returns as the call's native tool result.
  const answer = async (action: unknown) => {
    if (!top || top.kind !== "prompt" || !topEmployee || !answerable || leaving === pendingKey(top)) return;
    setLeaving(pendingKey(top));
    try {
      await data.respond(top.conversationId, top.call, action);
      nav.toast(`Saved. ${topEmployee.name} is on it.`);
    } catch (error) {
      nav.toast(error instanceof Error ? error.message : "Your answer wasn't saved. Try again.");
      // The question card keeps its controls locked until its send settles; a failure unlocks them to retry.
      throw error;
    } finally {
      setLeaving(null);
    }
  };

  // A saved copy that is behind (its refresh failed, or newer activity hasn't been re-read) may show a question the
  // session has since settled, so it can be read and opened but not answered until the copy is confirmed.

  const header = card && (
    <div className="choice-who">{topEmployee && <EmployeeMark employee={topEmployee} size={28} />}<b>{topEmployee?.name ?? "Your team"}</b>
      <span className="tnum">{cards.length > 1 ? `${at + 1} of ${cards.length}` : "Needs you"}{card.plan ? card.plan.ask ? " · Checked a plan" : " · Suggests a plan" : ""}{topReminded ? " · Reminder" : ""}{topAsked ? ` · since ${relativeTime(topAsked)}` : ""}{topAlso.length ? ` · ${topAlso.join(" and ")} asked too` : topCopies > 1 ? ` · asked ${topCopies} times` : ""}</span>
      {top && <button className="link" onClick={() => nav.go({ name: "thread", id: top.conversationId })}>Open chat</button>}
      {cards.length > 1 && <button className="chip-btn" onClick={() => setChosen({ key: cards[next].key, at: next })}>Next</button>}</div>
  );

  const latest = brief?.entries.filter(entry => entry.result && !entry.ask) ?? [];
  const results = latest.filter(entry => entry.day === latest[0].day);
  // Only confirmed state may say nothing is waiting or that there is no team.
  const summary = decisionSummary(data.decisions, data.catalog, active.length, brief ? proposals.length : brief);
  const recorded = data.recordedQuestions.reduce((sum, group) => sum + group.count, 0);
  const lede = !data.loaded ? null : data.catalog === "unavailable" && !data.failure
    ? <span role="status">{recorded > 0 && <b>{recorded === 1 ? "One saved question." : `${recorded} saved questions.`} </b>}Checking what needs you…</span>
    : {
    waiting: summary.kind === "waiting" && <><b>{summary.count === 1 ? "One decision needs you." : `${summary.count} decisions need you.`}</b>{{
      complete: " Everything else is handled.",
      refreshing: " Checking for the latest from your team.",
      incomplete: " Some of your workspace couldn't be checked, so there may be more.",
    }[summary.coverage]}</>,
    refreshing: <><b>Checking for the latest from your team.</b> This takes a moment.</>,
    unknown: <><b>Your workspace couldn&apos;t be loaded.</b> Your team keeps working; try again in a moment.</>,
    incomplete: <><b>Some of your workspace couldn&apos;t be checked.</b> There may be decisions waiting.</>,
    paused: summary.kind === "paused" && <><b>Nothing needs you right now.</b> {summary.count === 1 ? "One decision waits" : `${summary.count} decisions wait`} for a paused employee.</>,
    "no-team": <>Add your first employee to get started.</>,
    clear: data.startupFailure ? <><b>Your team is saved.</b> Standing work has not finished starting.</> : <><b>You&apos;re all caught up.</b> Your team is handling the rest.</>,
  }[summary.kind];
  const gaps = data.decisions.unchecked.length;

  // Same employee appearance as the existing avatar, passed to the native root as a visual token only.
  const style = selected ? { "--emp": resolveLook(selected.id, selected.appearance, nav.family).accent } as CSSProperties : undefined;
  return <Thread style={style} autoFocus={showingHome && !card} components={{
    ...components,
    WelcomeContent: showingHome ? <div className="home">
      <h1 className="greet">{greeting()}</h1>
      <p className="lede">{lede ?? <span className="skeleton" style={{ display: "inline-block", width: 280, height: 20 }} />}</p>
      <AccessBanner />

      {card && (
        <div className="deck">
          {cards.length > 2 && <div className="ghost g2" />}{cards.length > 1 && <div className="ghost g1" />}
          <div className={"rich choice" + (top?.kind === "prompt" && leaving === pendingKey(top) ? " leaving" : "")} key={card.key}>
            {header}
            {card.plan ? <PlanReview entry={card.plan} refresh={refresh} within="stack" /> : top && topEmployee && <>
              <fieldset className="closed-prompt" disabled={top.kind === "prompt" && (!answerable || leaving === pendingKey(top))}>
                {top.kind === "prompt"
                  // The same Assistant UI controls as in the conversation; the answer is the call's native result.
                  ? <PromptContext args={top.call.arguments}><ToolFallback.Approval status={{ type: "requires-action", reason: "tool-calls" }}
                      approval={{ id: "prompt:" + top.call.call_id, ...promptControls(top.call.arguments) }}
                      respondToApproval={(response) => answer(promptAnswer(top.call.arguments, response))} /></PromptContext>
                  : <div data-aui="root">{renderGenerativeUI(approvalCard(topEmployee.name, pendingTitle(top)), ownerComponentLibrary,
                      { status: "done", imageOrigins: [], dispatch: () => nav.go({ name: "thread", id: top.conversationId }) })}</div>}
              </fieldset>
              {top.kind === "prompt" && !answerable && <p role="status">Refresh this decision before answering.</p>}
            </>}
          </div>
        </div>
      )}

      {results.length > 0 && (
        <ul className="feed" aria-label="Results" style={{ marginTop: 12 }}>
          {results.map((plan) => {
            const e = data.employees.find((x) => x.id === plan.employeeId);
            return (
              <li key={plan.id}><button className="feed-row" onClick={() => nav.go({ name: "work" })}>
                {e ? <EmployeeMark employee={e} size={34} /> : <span />}
                <span style={{ minWidth: 0 }}><span className="who"><b>{plan.state}</b>{plan.doing}</span><span className="what">{plan.result}</span></span>
              </button></li>
            );
          })}
        </ul>
      )}

      {waitingOnStaff.length > 0 && (
        <ul className="feed" aria-label="Waiting on staff" style={{ marginTop: 12 }}>
          {waitingOnStaff.map((w) => {
            const e = data.employees.find((x) => x.id === w.by);
            return (
              <li key={w.id}><button className="feed-row" onClick={() => nav.go({ name: "team" })}>
                {e ? <EmployeeMark employee={e} size={34} /> : <span />}
                <span style={{ minWidth: 0 }}><span className="who"><b>{e?.name ?? "Your manager"}</b>is waiting on {w.name}</span><span className="what">{w.body}</span></span>
                <span className="when">{relativeTime(Date.parse(w.since) / 1000)}</span>
              </button></li>
            );
          })}
        </ul>
      )}

</div> : threadWelcome,
    BeforeMessages: showingHome ? undefined : beforeMessages,
    AfterMessages: afterMessages,
    BeforeComposer: startFailure ? <div className="banner bad" role="alert"><Icon n="alert"/><span>{startFailure}</span></div> : showingHome ? (active.length===0 && data.catalog==="confirmed" && (!data.access || data.access.state==="open") ? <div className="notice plain"><Icon n="userplus"/><div>Add an employee to start. <button className="link" onClick={()=>nav.go({name:"team"})}>Open Team</button></div></div> : undefined) : threadStatus,
    AfterComposer: showingHome ? undefined : threadNote,
    BelowComposer: showingHome ? <div className="home">
      {data.employees.length > 0 && (
        <div className="strip" aria-label="Your team">
          {data.employees.map((e) => (
            <button key={e.id} onClick={() => nav.go({ name: "employee", id: e.id })} aria-label={`${e.name}, ${e.role}`}>
              <EmployeeMark employee={e} size={64} status halo state={data.employeeMood(e)} /><span>{e.name}</span>
            </button>
          ))}
          <button onClick={() => nav.go({ name: "team" })} aria-label="Manage team"><span className="add-tile"><Icon n="userplus" /></span><span>Team</span></button>
        </div>
      )}

      {handled.length > 0 && (
        <>
          <button className="digest" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span className="marks-stack">{[...new Map(handled.map((c) => [c.employee.id, c])).values()].slice(0, 4).map((c) => {
              const e = data.employees.find((x) => x.id === c.employee.id);
              return e ? <EmployeeMark key={c.id} employee={e} size={32} /> : null;
            })}</span>
            <span className="dg-t"><b>{handled.length === 1 ? "1 update" : `${handled.length} updates`}</b> while you were away<small>{handled.slice(0, 4).map((c) => `${c.employee.name}: ${data.titleOf(c)}`).join(" · ")}</small></span>
            <Icon n={open ? "down" : "right"} sm />
          </button>
          {open && (
            <ul className="feed" style={{ marginTop: 8 }}>
              {handled.map((c) => {
                const e = data.employees.find((x) => x.id === c.employee.id);
                return (
                  <li key={c.id}><button className="feed-row" onClick={() => nav.go({ name: "thread", id: c.id })}>
                    {e ? <EmployeeMark employee={e} size={34} /> : <span />}
                    <span style={{ minWidth: 0 }}><span className="who"><b>{c.employee.name}</b>{c.employee.role}</span><span className="what">{data.titleOf(c)}</span></span>
                    <span className="when">{relativeTime(c.lastActiveAt)}</span>
                  </button></li>
                );
              })}
            </ul>
          )}
        </>
      )}
      {gaps > 0 && !data.failure && <div className="banner warn" role="status"><Icon n="alert" /><span>{gaps === 1 ? "1 conversation" : `${gaps} conversations`} couldn&apos;t be checked for decisions.</span><button onClick={() => void data.refresh()}>Retry</button></div>}
      {data.startupFailure && <div className="banner warn" role="alert"><Icon n="alert" /><span>Starter workforce setup: {data.startupFailure}</span><button onClick={() => void data.retryStartup()}>Retry setup</button></div>}
      {data.failure && <div className="banner bad" role="alert"><Icon n="alert" /><span>{data.failure}</span><button onClick={() => void data.refresh()}>Retry</button></div>}
</div> : undefined,
    hideComposer: showingHome ? active.length===0 : !selected,
    composerInert: switching,
    composerLabel: "Message " + (selected?.name ?? "your team"),
    composerPlaceholder: showingHome ? (selected ? "Ask "+selected.name+" anything, or give the team a goal" : "Message your team") : "Ask "+(selected?.name??"your team"),
  }}/>;
}
