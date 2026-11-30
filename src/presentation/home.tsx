"use client";

import { useEffect, useMemo, useState } from "react";
import { resolveLook } from "./avatar";
import { Icon } from "./icons";
import { ChoiceCard, DraftCard, FallbackCard, PresentationHostContext, type PresentationHost } from "./rich";
import { decisionSummary, pendingKey, pendingTitle, useWorkspace } from "./workspace-data";
import { EmployeeMark, relativeTime, useNav } from "./ui";
import { ConversationComposer } from "./thread";
import { useConversationRuntime } from "./conversation-runtime";

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function lastVisitKey() { return "aicafe:last-home-visit"; }

export function Home({ preselect }: { preselect?: string }) {
  const data = useWorkspace();
  const nav = useNav();
  const active = data.employees.filter((e) => e.state === "active");
  // Home is the native thread list's new thread; its composer starts a conversation with the chosen employee.
  const { employee: selected, chooseEmployee } = useConversationRuntime();
  useEffect(() => { if (preselect) chooseEmployee(preselect); }, [preselect, chooseEmployee]);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [since] = useState(() => {
    try { return Number(localStorage.getItem(lastVisitKey())) || 0; } catch { return 0; }
  });
  useEffect(() => () => { try { localStorage.setItem(lastVisitKey(), String(Date.now())); } catch { /* convenience only */ } }, []);

  const deck = data.pending;
  const top = deck[0];
  const topEmployee = top ? data.employees.find((e) => e.id === top.employeeId) : undefined;
  const handled = useMemo(() => data.conversations
    .filter((c) => c.lastActiveAt && c.lastActiveAt * 1000 > since && !deck.some((d) => d.conversationId === c.id))
    .sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0)), [data.conversations, deck, since]);

  const host: PresentationHost | null = top && topEmployee ? {
    employee: { id: topEmployee.id, name: topEmployee.name, appearance: topEmployee.appearance, accent: resolveLook(topEmployee.id, topEmployee.appearance, nav.family).accent },
    family: nav.family,
    inThread: false,
    answered: () => undefined,
    respond: async (interaction) => {
      setLeaving(interaction.presentation);
      try {
        await data.respond(top.conversationId, interaction);
        nav.toast(`${interaction.label ?? "Answered"}. ${topEmployee.name} is on it.`);
      } finally {
        setLeaving(null);
      }
    },
    openDocument: (doc) => nav.openPanel({ kind: "document", ...doc }),
  } : null;

  const header = top && topEmployee ? (
    <div className="choice-who"><EmployeeMark employee={topEmployee} size={28} /><b>{topEmployee.name}</b>
      <span className="tnum">{deck.length > 1 ? `1 of ${deck.length}` : "Needs you"}</span>
      <button className="link" onClick={() => nav.go({ name: "thread", id: top.conversationId })}>Open chat</button></div>
  ) : null;

  // Only confirmed state may say nothing is waiting or that there is no team.
  const summary = decisionSummary(data.decisions, data.catalog, active.length);
  const lede = !data.loaded ? null : {
    waiting: summary.kind === "waiting" && <><b>{summary.count === 1 ? "One decision needs you." : `${summary.count} decisions need you.`}</b>{{
      complete: " Everything else is handled.",
      refreshing: " Checking for the latest from your team.",
      incomplete: " Some conversations couldn't be checked, so there may be more.",
    }[summary.coverage]}</>,
    refreshing: <><b>Checking for the latest from your team.</b> This takes a moment.</>,
    unknown: <><b>Your workspace couldn&apos;t be loaded.</b> Your team keeps working; try again in a moment.</>,
    incomplete: <><b>Some of your workspace couldn&apos;t be checked.</b> There may be decisions waiting.</>,
    paused: summary.kind === "paused" && <><b>Nothing needs you right now.</b> {summary.count === 1 ? "One decision waits" : `${summary.count} decisions wait`} for a paused employee.</>,
    "no-team": <>Add your first employee to get started.</>,
    clear: <><b>You&apos;re all caught up.</b> Your team is handling the rest.</>,
  }[summary.kind];
  const gaps = data.decisions.unchecked.length;

  return (
    <div className="scroll"><div className="col home">
      <h1 className="greet">{greeting()}</h1>
      <p className="lede">{lede ?? <span className="skeleton" style={{ display: "inline-block", width: 280, height: 20 }} />}</p>

      {top && host && (
        <PresentationHostContext.Provider value={host}>
          <div className="deck">
            {deck.length > 2 && <div className="ghost g2" />}{deck.length > 1 && <div className="ghost g1" />}
            {top.kind === "approval"
              ? <div className="rich choice" key={pendingKey(top)}>{header}<b>{topEmployee?.name ?? "Your employee"} needs your approval to continue</b><p>{pendingTitle(top)}</p>
                  <div className="btnrow"><button className="btn primary" onClick={() => nav.go({ name: "thread", id: top.conversationId })}>Review in the conversation</button></div></div>
              : top.item.content.component === "choice"
              ? <ChoiceCard key={top.item.id} props={{ ...top.item.content.props, aicafePresentation: { id: top.item.id, fallback: top.item.content.fallback } }} leaving={leaving === top.item.id} header={header} />
              : top.item.content.component === "draft"
                ? <DraftCard key={top.item.id} props={{ ...top.item.content.props, aicafePresentation: { id: top.item.id, fallback: top.item.content.fallback } }} header={header} />
                : <FallbackCard props={{ aicafePresentation: { id: top.item.id, fallback: top.item.content.fallback } }} />}
          </div>
        </PresentationHostContext.Provider>
      )}

      <div style={{ marginTop: top ? 30 : 0 }}>
        {active.length > 0
          ? <ConversationComposer home={{
              employees: data.employees, selected, onSelect: chooseEmployee, autoFocus: !top,
              placeholder: selected ? `Ask ${selected.name} anything, or give the team a goal` : "Message your team",
            }} />
          : data.catalog === "confirmed" && <div className="notice plain"><Icon n="userplus" /><div><b style={{ fontWeight: 600 }}>No employees yet.</b> Add an employee, or start from a suggested role, to begin. <button style={{ color: "var(--accent)" }} onClick={() => nav.go({ name: "team" })}>Open Team</button></div></div>}
      </div>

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
      {data.failure && <div className="banner bad" role="alert"><Icon n="alert" /><span>{data.failure}</span><button onClick={() => void data.refresh()}>Retry</button></div>}
    </div></div>
  );
}

