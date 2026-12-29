"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { onlyPlan, promptAnswer } from "../application/conversation-contract";
import { namesPlan, planAsk, workspaceEndpoints, type EmployeeSummary, type PlanAction, type ReviewEntry } from "../application/workspace-contract";
import { asQuestion, CardPlaceContext, DecisionCard, DecisionControls, declined, readYesNo, sentTo, useReaction, yesNo, type OwnerResponse, type Said } from "./decision-card";
import { ComputerRequest, EmailRequest, InstagramRequest, needPiece, OwnerApproval, planCard, QuestionCard, RoutineRequest, StaffThread } from "./rich";
import { StatusIcon } from "./icons";
import { EmployeeMark, relativeTime, useNav } from "./ui";
import { openPlanAsks, pendingKey, pendingTitle, plansAskedIn, questionReminders, useWorkspace, type PendingItem } from "./workspace-data";

type Brief = { plans?: ReviewEntry[]; dropped?: string[]; entries: ReviewEntry[]; readAt?: number };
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
    try { await request(workspaceEndpoints.plan, { method: "POST", answer: true, json: { id: entry.id, revision: entry.revision, action, goal, note,
      ...(action === "observed" || action === "unimplemented" ? { reported: entry.reported } : {}) } }); }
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
  let card: ReactNode;
  if (item.kind === "prompt") card = <QuestionCard args={item.call.arguments} id={"prompt:" + item.call.call_id}
    also={item.also?.flatMap(other => { const name = data.employees.find(e => e.id === other.employeeId)?.name; return name ? [{ name, args: other.arguments }] : []; })}
    respond={response => data.respond(conversationId, item.call, promptAnswer(item.call.arguments, response as Parameters<typeof promptAnswer>[1]))} />;
  else {
    const { approval } = item, respondToApproval = (response: OwnerResponse) => data.decide(conversationId, approval, response);
    const props = { args: (approval.arguments ?? {}) as never, result: undefined, approval: { id: approval.id, prompt: approval.message }, respondToApproval };
    card = approval.id.startsWith("desktop:") ? <ComputerRequest {...props} access={{ connected: true,
        desktop: (action, callId, signal) => data.computer(conversationId, approval, action, callId, signal),
        takeOver: () => { nav.go({ name: "thread", id: conversationId }); nav.openPanel({ kind: "computer", conversationId, take: Date.now() }); } }} />
      : approval.tool === "send_email" ? <EmailRequest {...props} /> : approval.tool === "request_instagram" ? <InstagramRequest {...props} />
      : approval.tool === "request_routine" ? <RoutineRequest {...props} />
      : <OwnerApproval {...props as unknown as Parameters<typeof OwnerApproval>[0]} toolName={approval.tool ?? "approval"} />;
  }
  return card;
}

type Need = { key: string; employeeId: string; title: string; note: string; conversationId?: string; item?: PendingItem; plan?: ReviewEntry };

/** Everything that needs the owner, once each: open questions and requests, plans to approve, and plans nobody has said
 * were done. */
export function useNeeds(brief: Brief | null | undefined) {
  const data = useWorkspace();
  const waiting = plansToDecide(brief), asked = new Set(openPlanAsks(data.questions).map(q => q.callId));
  // Only what can be shown: a question of someone who left the team has no card. One about a plan its employee has changed
  // or dropped since can't be answered any more. A changed plan is asked as it is now, and deciding it answers the old question.
  const outdated = (p: PendingItem) => {
    const ref = p.kind === "prompt" ? onlyPlan(p.call.arguments)?.yes.proposal : undefined;
    if (!ref || !brief?.plans) return false;
    const plan = brief.plans.find(saved => saved.id === ref.id);
    // Only what the records say: a plan can be missing from the list for other reasons, such as having no goal yet.
    return !!brief.dropped?.includes(ref.id) || !!plan && plan.revision > ref.revision && !namesPlan(plan, ref) && plan.actions.includes("accept");
  };
  const items = data.pending.filter(p => data.employees.some(e => e.id === p.employeeId) && !outdated(p));
  // A plan an open card already asks about is decided on that card. Whether a checked plan was done is asked for as long
  // as any other question waits, and a plan the owner wrote about is with its employee until they have finished with it; both stay in Work.
  // A card that was answered stands for its plan until the plans are read again.
  const { answers, markAnswer } = data;
  const carded = [...items.flatMap(plansAskedIn), ...[...answers.values()].flatMap(answer => answer.returned === undefined ? answer.plans ?? [] : [])];
  const written = new Map(data.questions.flatMap(q => q.employeeId && q.settledAt !== undefined ? [[q.callId, { at: q.settledAt, session: q.session }] as const] : []));
  const wroteAbout = (plan: ReviewEntry) => [plan.revision, plan.of].flatMap(revision => (revision && written.get(planAsk({ id: plan.id, revision }))) || []).sort((a, b) => b.at - a.at)[0];
  // The employee has it until the conversation the words went to has moved on since and its work ended. One that waits, for
  // an approval or an answer, is still theirs. How it ended is in that conversation: here it only says that they wrote.
  const chatAbout = (plan: ReviewEntry) => { const session = wroteAbout(plan)?.session; return session ? data.conversations.find(c => c.id === session) : undefined; };
  const withEmployee = (plan: ReviewEntry) => {
    const wrote = wroteAbout(plan), chat = chatAbout(plan);
    return !!wrote && (chat ? !chat.status || chat.status === "in_progress" || chat.status === "requires_action" || (chat.lastActiveAt ?? 0) < Math.floor(wrote.at / 1000) : data.catalog !== "confirmed");
  };
  const plans = [...waiting.asks.filter(plan => asked.has(planAsk(plan))),
    ...waiting.proposals.filter(plan => !carded.some(ref => namesPlan(plan, ref)) && !withEmployee(plan))];
  // A plan that is back after the owner wrote about it waits for a new answer: the last one is not the answer to it.
  const planKey = (plan: ReviewEntry) => "plan:" + plan.id + plan.revision + plan.adoption + (wroteAbout(plan)?.at ?? "");
  // An answered card stays away while the app sends the answer, on every page. Once its decision is gone, so is the note of it.
  const answered = (key: string) => { const answer = answers.get(key); return !!answer && answer.returned === undefined; };
  const waitingKeys = [...items.map(pendingKey), ...plans.map(planKey)];
  useEffect(() => {
    if (brief) answers.forEach((answer, key) => { if (((answer.saved && answer.left && (!answer.plans?.length || (brief.readAt ?? 0) >= answer.saved)) || answer.returned !== undefined) && !waitingKeys.includes(key)) markAnswer(key, null); });
  }, [answers, brief, waitingKeys.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  // What is still counted as waiting for the owner: an answer that takes long is the app's to finish, and it says so.
  const counted = (key: string) => !answers.get(key)?.late;
  return { items, plans, count: { items: items.filter(item => counted(pendingKey(item))), plans: plans.filter(plan => counted(planKey(plan))).length }, needs: [...items.map((item): Need => {
    // An open question holds its conversation, so the conversation's last activity is when the employee asked;
    // a question asked again by later runs keeps the time it was first asked.
    const at = item.kind === "prompt" ? item.askedAt : data.conversations.find(c => c.id === item.conversationId)?.lastActiveAt;
    const also = item.kind === "prompt" ? (item.also ?? []).flatMap(other => data.employees.find(e => e.id === other.employeeId)?.name ?? []) : [];
    const copies = item.kind === "prompt" ? item.copies ?? 1 : 1;
    return { key: pendingKey(item), employeeId: item.employeeId, title: pendingTitle(item), conversationId: item.conversationId, item,
      note: [item.kind === "prompt" && questionReminders(item.askedAt) > 0 && "Reminder", at && "since " + relativeTime(at),
        also.length ? also.join(" and ") + " asked too" : copies > 1 && `asked ${copies} times`].filter(Boolean).join(" · ") };
  }), ...plans.map((plan): Need => ({ key: planKey(plan), employeeId: plan.employeeId, plan,
    ...(!plan.ask && chatAbout(plan) ? { conversationId: chatAbout(plan)?.id, note: "You wrote to " + (data.employees.find(e => e.id === plan.employeeId)?.name ?? "your team") + " about this" } : { note: "" }),
    title: plan.ask ? "Was this done? " + plan.doing : asQuestion(plan.doing) }))].filter(need => !answered(need.key)) };
}

/** Answers the app is still sending after a while, wherever the owner is now. It keeps trying by itself. */
export function StillSending() {
  const late = [...useWorkspace().answers.values()].filter(answer => answer.late && answer.left && !answer.saved && answer.returned === undefined);
  if (!late.length) return null;
  const to = [...new Set(late.flatMap(answer => answer.to ?? []))];
  return <p className="foot" role="status">Still sending your {late.length > 1 ? "answers" : "answer"}{to.length > 0 && " to " + to.join(" and ")}. There is nothing for you to do.</p>;
}

/** The owner's open decisions, one card in view: a stack on Home, a list in Work. A tapped card leaves for the one behind
 * it, and stays mounted until its answer is saved, so it can come back as it was. */
export function NeedsYou({ needs, refresh, list }: { needs: Need[]; refresh: () => void; list?: boolean }) {
  const data = useWorkspace(), nav = useNav();
  const [chosen, setChosen] = useState({ key: "", at: 0 });
  const { answers, markAnswer } = data;
  // The cards answered here: one stays mounted until its answer is saved, so it can come back as it was.
  const [mine] = useState(() => new Map<string, Need>());
  const [arrived] = useState(() => new Map<string, number>());
  const deck = useRef<HTMLDivElement>(null);
  useEffect(() => () => mine.forEach((_need, key) => markAnswer(key, { left: true })), [mine, markAnswer]);
  // In the order they arrived here: decisions that load or come later go behind the ones already shown.
  needs.forEach(need => { if (!arrived.has(need.key)) arrived.set(need.key, arrived.size); });
  const going = [...mine.values()].flatMap(need => { const answer = answers.get(need.key); return answer && answer.returned === undefined ? [{ need, answer }] : []; });
  const open = needs.toSorted((a, b) => arrived.get(a.key)! - arrived.get(b.key)!), leaving = going.find(entry => !entry.answer.left);
  const found = open.findIndex(need => need.key === chosen.key), at = found < 0 ? Math.max(0, Math.min(chosen.at, open.length - 1)) : found;
  const shown = leaving?.need ?? open[at], next = (at + 1) % (open.length || 1), count = open.length + (leaving ? 1 : 0);
  // The card in view stays when another is answered elsewhere: nobody taps one decision and answers another.
  useEffect(() => { if (shown && !leaving && shown.key !== chosen.key) setChosen({ key: shown.key, at }); }, [shown?.key, leaving, chosen.key, at]); // eslint-disable-line react-hooks/exhaustive-deps
  const mounted = [...new Map([...going.filter(({ answer }) => !answer.left || !answer.saved).map(entry => entry.need), ...shown ? [shown] : []].map(need => [need.key, need])).values()];
  if (!mounted.length) return null;
  const chat = (need: Need, employee: EmployeeSummary | undefined) => nav.go(need.conversationId ? { name: "thread", id: need.conversationId }
    : employee?.conversationId ? { name: "thread", id: employee.conversationId } : { name: "home", employee: need.employeeId });
  const cards = <>
    <div className={list ? "needs-list" : "deck"} ref={deck} tabIndex={-1}>
      {!list && count > 2 && <div className="ghost g2" />}{!list && count > 1 && <div className="ghost g1" />}
      {mounted.map(need => {
        const employee = data.employees.find(e => e.id === need.employeeId), visible = need.key === shown?.key;
        return <div className={"rich needs-card" + (going.length && !going.some(entry => entry.need.key === need.key) ? " next-up" : "")} key={need.key} hidden={!visible}>
          <CardPlaceContext.Provider value={{ employee, openChat: () => chat(need, employee),
            top: <span className="tnum">{[!list && count > 1 && `${(leaving ? 0 : at) + 1} of ${count}`, need.note].filter(Boolean).join(" · ")}</span>,
            next: !list && open.length > 1 ? () => setChosen({ key: open[next].key, at: next }) : undefined,
            onStart: () => { mine.set(need.key, need); setChosen({ key: need.key, at }); markAnswer(need.key, { to: employee?.name, ...(need.item ? { plans: plansAskedIn(need.item) } : {}) }, true); },
            onLeave: () => {
              // Whoever answers by keyboard or screen reader goes on to the next card.
              if (deck.current?.contains(document.activeElement) || document.activeElement === document.body) deck.current?.focus({ preventScroll: true });
              markAnswer(need.key, { left: true });
            },
            onLate: () => markAnswer(need.key, { late: true }), onDone: () => markAnswer(need.key, { saved: Date.now() }),
            onReturn: reason => { markAnswer(need.key, { returned: reason }); setChosen({ key: need.key, at }); } }}>
            {need.plan ? <PlanReview entry={need.plan} refresh={refresh} /> : <PendingCard item={need.item!} />}
          </CardPlaceContext.Provider>
          {!mine.has(need.key) && answers.get(need.key)?.returned && <p role="alert">Your answer wasn’t saved. {answers.get(need.key)!.returned}</p>}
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
  return !list ? cards : <section aria-label="Needs you" hidden={!count}>
    <h2 className="group-h"><StatusIcon s="needs" />Needs you<span className="n">{count}</span></h2>{cards}
  </section>;
}
