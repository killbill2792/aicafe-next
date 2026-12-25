"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { promptAnswer, promptQuestions } from "../application/conversation-contract";
import { namesPlan, planAsk, workspaceEndpoints, type EmployeeSummary, type PlanAction, type ReviewEntry } from "../application/workspace-contract";
import { asQuestion, CardPlaceContext, DecisionCard, DecisionControls, declined, readYesNo, sentTo, useReaction, yesNo, type OwnerResponse, type Said } from "./decision-card";
import { ComputerRequest, EmailRequest, InstagramRequest, needPiece, OwnerApproval, planCard, QuestionCard, RoutineRequest, StaffThread } from "./rich";
import { EmployeeMark, relativeTime, useNav } from "./ui";
import { canAnswerDecision, openPlanAsks, pendingKey, pendingTitle, questionReminders, useWorkspace, type PendingItem } from "./workspace-data";

type Brief = { plans?: ReviewEntry[]; entries: ReviewEntry[] };
/** What waits for the owner among plans: those to approve, and those checked without anyone saying they were done. */
export const plansToDecide = (brief: Brief | null | undefined) => ({
  proposals: (brief?.plans ?? []).filter(plan => plan.actions.includes("accept")), asks: (brief?.entries ?? []).filter(entry => entry.ask) });

const act = { yes: { words: "Approved", way: "yes" }, done: { words: "Saved", way: "yes" }, not: { words: "Saved", way: "no" } } satisfies Record<string, Said>;

/** One plan the owner can decide, or say whether it was done, the same on Home and in Work. A line written alone goes to
 * the employee and decides nothing. */
export function PlanReview({ entry, refresh, record }: { entry: ReviewEntry; refresh: () => void; record?: boolean }) {
  const { request, employees, refresh: refreshAsked } = useWorkspace();
  const asker = employees.find(e => e.id === entry.employeeId);
  const said = useReaction();
  const passed = entry.state === "Dates have passed", deciding = entry.actions.includes("accept"), pending = !!entry.goal;
  const [changing, setChanging] = useState(passed);
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const [amount, setAmount] = useState(entry.goal ? String(entry.goal.target) : "");
  const [direction, setDirection] = useState<string>(entry.direction ?? "");
  const [from, setFrom] = useState(entry.period?.from ?? "");
  const [through, setThrough] = useState(entry.period?.through ?? "");
  const changed = pending && (amount !== String(entry.goal!.target) || direction !== (entry.direction ?? "") ||
    from !== (entry.period?.from ?? "") || through !== (entry.period?.through ?? ""));
  const save = async (action: PlanAction, note?: string, goal?: object) => {
    try { await request(workspaceEndpoints.plan, { method: "POST", json: { id: entry.id, revision: entry.revision, action, goal, note } }); }
    // Whether a plan still waits for the owner is in the records of what they were asked.
    finally { refresh(); void refreshAsked(); }
  };
  const answer = (yes: PlanAction, no: PlanAction, words: [Said, Said]) => (response: OwnerResponse) => {
    const { choice, note } = readYesNo(response);
    if (choice === "words") return said.answer(sentTo(asker), () => save("reply", note));
    const accept = choice === "yes" && yes === "accept";
    const goal = changed && accept ? { direction, target: Number(amount), period: { from, through } } : undefined;
    if (goal && (!direction || !amount.trim() || !Number.isFinite(goal.target) || !from || !through || from > through))
      return Promise.reject(new Error("Choose a goal, and the first and last day in order."));
    if (passed && accept && !goal) return Promise.reject(new Error("Choose new dates first."));
    return said.answer(words[choice === "yes" ? 0 : 1], () => save(choice === "yes" ? yes : no, note, goal));
  };
  if (pending) {
    const { children, ...card } = planCard(entry, asker?.name);
    return <DecisionCard ask="suggests a plan" said={said} {...card}
      links={deciding && <>
        {!passed && <button type="button" aria-expanded={changing} onClick={() => setChanging(open => !open)}>Change goal</button>}
        {entry.material && !entry.image && <button type="button" onClick={() => setDraft(needPiece(entry.material!))}>I need a {entry.material}</button>}
      </>}
      controls={deciding && <DecisionControls approval={yesNo("plan:" + entry.id + entry.revision, "Approve")} draft={draft}
        placeholder="Add a note, or ask for a change" respond={answer("accept", "decline", [act.yes, declined])} />}>
      {children}
      {!deciding && <p role="status">{entry.state}</p>}
      {deciding && changing && <fieldset className="review-goal">
        <legend>{passed ? "The dates have passed. Choose new ones" : "Change the goal or dates"}</legend>
        <label>Goal is<select className="input" value={direction} onChange={event => setDirection(event.target.value)}>
          <option value="">Choose…</option><option value="at_least">At least</option><option value="at_most">At most</option>
        </select></label>
        <label>Number ({entry.goal?.unit})<input className="input" type="number" step="any" value={amount} onChange={event => setAmount(event.target.value)} /></label>
        <label>First day<input className="input" type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
        <label>Last day<input className="input" type="date" min={from || undefined} value={through} onChange={event => setThrough(event.target.value)} /></label>
      </fieldset>}
    </DecisionCard>;
  }
  const { who } = entry, answerable = entry.actions.includes("observed");
  const done = answerable && <DecisionControls approval={yesNo("done:" + entry.id + entry.revision + entry.adoption, "Yes, it was done", true, "No")}
    placeholder="Add a note, or write your own answer" respond={answer("observed", "unimplemented", [act.done, act.not])} />;
  const retry = entry.actions.includes("retry") && <><button type="button" className="btn" onClick={() => { setError(undefined); save("retry").catch((failure: unknown) =>
    setError(failure instanceof Error ? failure.message : "That wasn’t saved. Try again.")); }}>Set up the check again</button>{error && <p role="alert">{error}</p>}</>;
  const question = who ? who.kind === "owner" ? "Did you do this?" : `Did ${who.name} do this?` : "Was this done?";
  if (!record || entry.adoption === "unknown") return <>{retry}{done && <DecisionCard ask="checked a plan" said={said} question={question} sub={entry.doing}
    figure={entry.figure?.value} figureNote={entry.figure?.note} controls={done}><StaffThread plan={entry} asker={asker?.name} /></DecisionCard>}</>;
  return <>{retry}{done && <details><summary>Change this answer</summary>
    <DecisionCard ask="checked a plan" said={said} question={question} sub={entry.doing} controls={done} /></details>}</>;
}

/** One waiting item as the same card its conversation shows, answered here. */
function PendingCard({ item }: { item: PendingItem }) {
  const data = useWorkspace(), nav = useNav();
  const { conversationId } = item;
  // A saved copy that is behind may show a question the session has since settled: it can be read and opened, but not
  // answered until the copy is confirmed.
  const answerable = canAnswerDecision(conversationId, data.decisions, data.catalog);
  let card: ReactNode;
  if (item.kind === "prompt") card = <QuestionCard args={item.call.arguments} id={"prompt:" + item.call.call_id}
    respond={response => data.respond(conversationId, item.call, promptAnswer(item.call.arguments, response as Parameters<typeof promptAnswer>[1]))} />;
  else {
    const { approval } = item, respondToApproval = (response: OwnerResponse) => data.decide(conversationId, approval, response);
    const props = { args: (approval.arguments ?? {}) as never, result: undefined, approval: { id: approval.id, prompt: approval.message }, respondToApproval };
    card = approval.id.startsWith("desktop:") ? <ComputerRequest {...props} access={{ connected: answerable,
        desktop: (action, callId, signal) => data.computer(conversationId, approval, action, callId, signal),
        takeOver: () => { nav.go({ name: "thread", id: conversationId }); nav.openPanel({ kind: "computer", conversationId, take: Date.now() }); } }} />
      : approval.tool === "send_email" ? <EmailRequest {...props} /> : approval.tool === "request_instagram" ? <InstagramRequest {...props} />
      : approval.tool === "request_routine" ? <RoutineRequest {...props} />
      : <OwnerApproval {...props as unknown as Parameters<typeof OwnerApproval>[0]} toolName={approval.tool ?? "approval"} />;
  }
  return <><fieldset className="closed-prompt" disabled={!answerable}>{card}</fieldset>
    {!answerable && <p role="status">Refresh this decision before answering.</p>}</>;
}

type Need = { key: string; employeeId: string; title: string; note: string; conversationId?: string; item?: PendingItem; plan?: ReviewEntry };

/** Everything that needs the owner, once each: open questions and requests, plans to approve, and plans nobody has said
 * were done. */
export function useNeeds(brief: Brief | null | undefined) {
  const data = useWorkspace();
  // Only what can be shown: a question of someone who left the team has no card.
  const items = data.pending.filter(p => data.employees.some(e => e.id === p.employeeId));
  // A plan an open card already asks about is decided on that card. Whether a checked plan was done is asked for as long
  // as any other question waits, and a plan the owner wrote about is with its employee; both stay in Work.
  const carded = items.flatMap(p => p.kind === "prompt" ? promptQuestions(p.call.arguments).flatMap(q => (q.options ?? []).flatMap(o => o.proposal ?? [])) : []);
  const waiting = plansToDecide(brief), asked = new Set(openPlanAsks(data.questions).map(q => q.callId));
  const written = new Set(data.questions.flatMap(q => q.employeeId && q.settledAt !== undefined ? [q.callId] : []));
  const plans = [...waiting.asks.filter(plan => asked.has(planAsk(plan))),
    ...waiting.proposals.filter(plan => !carded.some(ref => namesPlan(plan, ref)) && ![plan.revision, plan.of].some(revision => revision && written.has(planAsk({ id: plan.id, revision }))))];
  return { items, plans, needs: [...items.map((item): Need => {
    // An open question holds its conversation, so the conversation's last activity is when the employee asked;
    // a question asked again by later runs keeps the time it was first asked.
    const at = item.kind === "prompt" ? item.askedAt : data.conversations.find(c => c.id === item.conversationId)?.lastActiveAt;
    const also = item.kind === "prompt" ? (item.also ?? []).flatMap(id => data.employees.find(e => e.id === id)?.name ?? []) : [];
    const copies = item.kind === "prompt" ? item.copies ?? 1 : 1;
    return { key: pendingKey(item), employeeId: item.employeeId, title: pendingTitle(item), conversationId: item.conversationId, item,
      note: [item.kind === "prompt" && questionReminders(item.askedAt) > 0 && "Reminder", at && "since " + relativeTime(at),
        also.length ? also.join(" and ") + " asked too" : copies > 1 && `asked ${copies} times`].filter(Boolean).join(" · ") };
  }), ...plans.map((plan): Need => ({ key: "plan:" + plan.id + plan.revision + plan.adoption, employeeId: plan.employeeId, plan, note: "",
    title: plan.ask ? "Was this done? " + plan.doing : asQuestion(plan.doing) }))] };
}

/** The owner's open decisions, one card in view: a stack on Home, a list in Work. A tapped card leaves for the one behind
 * it, and stays mounted until its answer is saved, so it can come back as it was. */
export function NeedsYou({ needs, refresh, list }: { needs: Need[]; refresh: () => void; list?: boolean }) {
  const data = useWorkspace(), nav = useNav();
  const [chosen, setChosen] = useState({ key: "", at: 0 });
  const [answered, setAnswered] = useState<ReadonlyMap<string, { need: Need; left: boolean; saved: boolean }>>(new Map());
  const [arrived] = useState(() => new Map<string, number>());
  const deck = useRef<HTMLDivElement>(null);
  const mark = (need: Need, change: Partial<{ left: boolean; saved: boolean }> | undefined) => setAnswered(current => {
    const next = new Map(current);
    if (change) next.set(need.key, { need, left: false, saved: false, ...current.get(need.key), ...change });
    else next.delete(need.key);
    return next;
  });
  // In the order they arrived here: decisions that load or come later go behind the ones already shown.
  needs.forEach(need => { if (!arrived.has(need.key)) arrived.set(need.key, arrived.size); });
  const open = needs.filter(need => !answered.has(need.key)).sort((a, b) => arrived.get(a.key)! - arrived.get(b.key)!), leaving = [...answered.values()].find(entry => !entry.left);
  const found = open.findIndex(need => need.key === chosen.key), at = found < 0 ? Math.max(0, Math.min(chosen.at, open.length - 1)) : found;
  const shown = leaving?.need ?? open[at], next = (at + 1) % (open.length || 1), count = open.length + (leaving ? 1 : 0);
  // The card in view stays when another is answered elsewhere: nobody taps one decision and answers another.
  useEffect(() => { if (shown && !leaving && shown.key !== chosen.key) setChosen({ key: shown.key, at }); }, [shown?.key, leaving, chosen.key, at]); // eslint-disable-line react-hooks/exhaustive-deps
  // An answer still being saved keeps its card, out of sight.
  const mounted = [...new Map([...[...answered.values()].filter(entry => !entry.left || !entry.saved).map(entry => entry.need), ...shown ? [shown] : []].map(need => [need.key, need])).values()];
  if (!mounted.length) return null;
  const chat = (need: Need, employee: EmployeeSummary | undefined) => nav.go(need.conversationId ? { name: "thread", id: need.conversationId }
    : employee?.conversationId ? { name: "thread", id: employee.conversationId } : { name: "home", employee: need.employeeId });
  return <>
    <div className={list ? "needs-list" : "deck"} ref={deck} tabIndex={-1}>
      {!list && count > 2 && <div className="ghost g2" />}{!list && count > 1 && <div className="ghost g1" />}
      {mounted.map(need => {
        const employee = data.employees.find(e => e.id === need.employeeId), visible = need.key === shown?.key;
        return <div className={"rich needs-card" + (answered.size && !answered.has(need.key) ? " next-up" : "")} key={need.key} hidden={!visible}>
          <CardPlaceContext.Provider value={{ employee, openChat: () => chat(need, employee),
            top: <span className="tnum">{[!list && count > 1 && `${(leaving ? 0 : at) + 1} of ${count}`, need.note].filter(Boolean).join(" · ")}</span>,
            next: !list && open.length > 1 ? () => setChosen({ key: open[next].key, at: next }) : undefined,
            onStart: () => { setChosen({ key: need.key, at }); mark(need, {}); }, onDone: () => mark(need, { saved: true }),
            onLeave: () => {
              // Whoever answers by keyboard or screen reader goes on to the next card.
              if (deck.current?.contains(document.activeElement) || document.activeElement === document.body) deck.current?.focus({ preventScroll: true });
              mark(need, { left: true });
            },
            onReturn: () => { mark(need, undefined); setChosen({ key: need.key, at }); } }}>
            {need.plan ? <PlanReview entry={need.plan} refresh={refresh} /> : <PendingCard item={need.item!} />}
          </CardPlaceContext.Provider>
        </div>;
      })}
    </div>
    {list && open.some(need => need.key !== shown?.key) && <ul className="row-list">{open.filter(need => need.key !== shown?.key).map(need => {
      const employee = data.employees.find(e => e.id === need.employeeId);
      return <li key={need.key}><button type="button" className="lrow" onClick={() => { setChosen({ key: need.key, at: 0 }); deck.current?.scrollIntoView({ block: "nearest" }); }}>
        {employee ? <EmployeeMark employee={employee} size={34} /> : <span />}
        <span className="tt"><b>{need.title}</b><small>{[employee?.name, need.note].filter(Boolean).join(" · ")}</small></span>
      </button></li>;
    })}</ul>}
  </>;
}
