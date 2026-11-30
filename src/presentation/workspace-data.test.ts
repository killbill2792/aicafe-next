import { expect, it } from "vitest";
import { ownerInteractionPrefix, type ConversationHistory } from "../application/conversation-contract";
import {
  HistoryCache, LiveReconciler, answeredInteractions, coalesced, decisionCoverage, decisionSummary, deriveDecisions, describeSchedule, pendingItems, pendingKey, readWorkspace, routineView,
  type Decisions,
} from "./workspace-data";
import type { RoutineSummary } from "../application/workspace-contract";
import { defaultKind, resolveLook } from "./avatar";

const history = (answered: boolean): ConversationHistory => ({
  status: "idle", artifacts: [],
  items: [
    { type: "presentation", id: "p1", turn_id: "t1", content: { component: "choice", props: { question: "Approve?", options: [{ label: "Yes" }] }, fallback: "Approve?" } },
    { type: "presentation", id: "p2", turn_id: "t1", content: { component: "chart", props: {}, fallback: "Chart" } },
    { type: "presentation", id: "p3", turn_id: "t1", content: { component: "draft", props: { to: "Supplier", body: "Hi" }, fallback: "Draft" } },
    // Fallback-only decisions offer no action, so they never wait on the owner.
    { type: "presentation", id: "p4", turn_id: "t1", content: { component: "draft", props: { body: "Hi" }, fallback: "Draft without recipient" } },
    { type: "presentation", id: "p5", turn_id: "t1", content: { component: "choice", props: { question: "Which?", options: [] }, fallback: "Choice without options" } },
    ...(answered ? [{ type: "message" as const, id: "u1", turn_id: "t2", role: "user" as const, status: "completed" as const, phase: null,
      content: [{ type: "input_text" as const, text: ownerInteractionPrefix + JSON.stringify({ presentation: "p1", component: "choice", action: "choose", label: "Yes" }) }] }] : []),
  ],
});

it("derives decisions that still wait for the owner from saved history", () => {
  expect(pendingItems("c1", "e1", history(false)).map(pendingKey)).toEqual(["p1", "p3"]);
  expect(pendingItems("c1", "e1", history(true)).map(pendingKey)).toEqual(["p3"]);
  expect(answeredInteractions(history(true)).get("p1")?.label).toBe("Yes");
  expect(pendingItems("c1", "e1", undefined)).toEqual([]);
});

it("describes native routine schedules in plain language", () => {
  const base = { id: "a", name: "Check", status: "active" as const, created_at: 0 };
  expect(describeSchedule({ ...base, type: "periodic", expression: "40 6 * * *" })).toMatch(/^Every day at 6:40/);
  expect(describeSchedule({ ...base, type: "periodic", expression: "0 15 * * 1,4" })).toMatch(/^Mondays and Thursdays at 3:00/);
  expect(describeSchedule({ ...base, type: "periodic", expression: "0 9 * * 1-5" })).toMatch(/^Weekdays at 9:00/);
  expect(describeSchedule({ ...base, type: "periodic", expression: "*/15 2 1 * *" })).toBe("*/15 2 1 * *");
});

it("gives every employee a stable default look and honours the owner's choice", () => {
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  expect(defaultKind(id)).toBe(defaultKind(id));
  expect(resolveLook(id, {}, "ceramic").kind.family).toBe("ceramic");
  expect(resolveLook(id, { kind: "bean", color: null }).accent).toBe("#5B3726");
  expect(resolveLook(id, { kind: "bean", color: "#12A5C9" })).toMatchObject({ fill: "#12A5C9", custom: true });
  expect(resolveLook(id, { kind: "unknown-kind" }).kindId).toBe(defaultKind(id));
});

// Every presentation carries the reference the present tool assigned; the employee settles a decision by naming it.
const decision = (id: string) => ({
  type: "presentation" as const, id, turn_id: "t1", reference: "ref-" + id,
  content: { component: "choice", props: { question: id + "?", options: [{ label: "Approve" }] }, fallback: id + "?" },
});
const resolved = (id: string, decisionId: string, outcome = "Settled") => ({
  type: "presentation" as const, id, turn_id: "t3", reference: "ref-" + id,
  content: { component: "resolved", props: { reference: "ref-" + decisionId, outcome }, fallback: outcome },
});
const said = (id: string, text: string) => ({
  type: "message" as const, id, turn_id: "t2", role: "user" as const, status: "completed" as const, phase: null,
  content: [{ type: "input_text" as const, text }],
});
const chose = (id: string, presentation: string) => said(id, ownerInteractionPrefix + JSON.stringify({ presentation, component: "choice", action: "choose", label: "Approve" }));
const historyOf = (...items: ConversationHistory["items"]): ConversationHistory => ({ status: "idle", artifacts: [], items });
const open = (history: ConversationHistory) => pendingItems("conv", "e1", history).map(pendingKey);

it("keeps every decision open when the owner asks a question or says something unrelated", () => {
  const history = historyOf(decision("supplier"), decision("campaign"),
    said("u1", "How much will the supplier charge?"), said("u2", "Thanks, back in an hour."));
  expect(open(history)).toEqual(["supplier", "campaign"]);
});

it("settles only the decision its employee explicitly resolves, or the owner answers", () => {
  const history = historyOf(decision("supplier"), decision("campaign"), decision("hours"),
    said("u1", "Go with the cheaper supplier."), resolved("r1", "supplier", "Cheaper supplier chosen"));
  expect(open(history)).toEqual(["campaign", "hours"]);
  expect(answeredInteractions(history).get("supplier")).toMatchObject({ action: "resolved", label: "Cheaper supplier chosen" });
  // A typed answer settles its own decision only.
  expect(open(historyOf(...history.items, chose("u2", "hours")))).toEqual(["campaign"]);
  // A resolution can't settle a decision presented after it, or one it doesn't reference.
  expect(open(historyOf(resolved("r0", "later"), decision("later"), resolved("r2", "missing")))).toEqual(["later"]);
  // A decision whose tool output carried no reference can still be answered on its card.
  const unreferenced = { ...decision("old"), reference: undefined };
  expect(open(historyOf(unreferenced, resolved("r3", "old")))).toEqual(["old"]);
  expect(open(historyOf(unreferenced, chose("u3", "old")))).toEqual([]);
});

const employees = [{ id: "e1", state: "active" }, { id: "e2", state: "paused" }] as never[];
const conversations = [
  { id: "c1", employee: { id: "e1" } }, { id: "c2", employee: { id: "e2" } },
] as never[];
const histories = { c1: { history: historyOf(decision("a")) }, c2: { history: historyOf(decision("b")) } };

it("lists a paused employee's decisions without letting them block actionable ones", () => {
  const decisions = deriveDecisions({ catalog: "confirmed", historyGaps: [], superseded: [], conversations, employees, histories });
  expect(decisions.actionable.map(pendingKey)).toEqual(["a"]);
  expect(decisions.paused.map(pendingKey)).toEqual(["b"]);
  expect(decisions.complete).toBe(true);
});

it("never reports that nothing is waiting unless every source was confirmed", () => {
  const none: Decisions = { actionable: [], paused: [], complete: true, unchecked: [], reconciling: [] };
  expect(decisionSummary(none, "confirmed", 2)).toEqual({ kind: "clear" });
  expect(decisionSummary(none, "confirmed", 0)).toEqual({ kind: "no-team" });
  // First load failed: nothing is known, including whether there is a team.
  expect(decisionSummary({ ...none, complete: false }, "unavailable", 0)).toEqual({ kind: "unknown" });
  // The whole workspace failed after an earlier success: the last copy is not current.
  const stale = deriveDecisions({ catalog: "stale", historyGaps: [], superseded: [], conversations: [], employees, histories: {} });
  expect(decisionSummary(stale, "stale", 1)).toEqual({ kind: "incomplete" });
  // A partial failure: one conversation couldn't be read.
  const partial = deriveDecisions({ catalog: "confirmed", historyGaps: ["c3"], superseded: [], conversations: [], employees, histories: {} });
  expect(decisionSummary(partial, "confirmed", 1)).toEqual({ kind: "incomplete" });
  // Known decisions still show while others couldn't be checked, flagged as possibly incomplete.
  const some = deriveDecisions({ catalog: "confirmed", historyGaps: ["c3"], superseded: [], conversations, employees, histories });
  expect(decisionSummary(some, "confirmed", 1)).toEqual({ kind: "waiting", count: 1, coverage: "incomplete" });
});

const routine = { id: "r1", name: "Morning check", status: "active" } as unknown as RoutineSummary;
function fixture() {
  let fail = false;
  let duringHistory: (() => void) | undefined;
  const request = async <T,>(path: string): Promise<T> => {
    if (path.endsWith("/workspace")) return { business: null } as T;
    if (path.endsWith("/routines")) { if (fail) throw new Error("provider unavailable"); return { routines: [routine] } as T; }
    if (path.includes("managed-conversations/")) {
      duringHistory?.();
      if (fail) throw new Error("provider unavailable");
      return historyOf(decision("polled")) as T;
    }
    if (path.includes("managed-conversations")) return { conversations: [{ id: "c1", employee: { id: "e1" }, lastActiveAt: fail ? 2 : 1 }] } as T;
    return { employees: [{ id: "e1", autonomous: true, state: "active" }] } as T;
  };
  return { request: request as never, fail: (value: boolean) => { fail = value; }, during: (run?: () => void) => { duringHistory = run; } };
}

it("keeps the last confirmed history and routines, and says when they couldn't be read", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  const confirmed: Record<string, RoutineSummary[]> = {};
  const first = await readWorkspace(api.request, cache, confirmed);
  expect(routineView(first, "e1")).toEqual({ certainty: "confirmed", routines: [routine] });
  api.fail(true);
  const second = await readWorkspace(api.request, cache, confirmed);
  expect(second.historyGaps).toEqual(["c1"]);
  expect(cache.entries.c1.lastActiveAt).toBe(1);
  expect(routineView(second, "e1")).toEqual({ certainty: "stale", routines: [routine] });
});

it("reports routines as unavailable, not empty, when the first read fails", async () => {
  const api = fixture();
  api.fail(true);
  const read = await readWorkspace(api.request, new HistoryCache(), {});
  expect(routineView(read, "e1")).toEqual({ certainty: "unavailable", routines: [] });
});

it("never lets an older read replace a newer one", () => {
  const cache = new HistoryCache();
  const older = cache.begin();
  const newer = cache.begin();
  const answeredHistory = historyOf(decision("a"), chose("u1", "a"));
  expect(cache.commit("c1", newer, 2, answeredHistory)).toBe(true);
  // The older read finishes last and is refused.
  expect(cache.commit("c1", older, 1, historyOf(decision("a")))).toBe(false);
  expect(open(cache.entries.c1.history)).toEqual([]);
});

// What the owner would be told about decisions after a read, given the saved histories it produced.
const told = (read: Awaited<ReturnType<typeof readWorkspace>>, cache: HistoryCache) => {
  const decisions = deriveDecisions({ ...read, histories: cache.snapshot() });
  return decisionSummary(decisions, read.catalog, 1);
};

it("reconciles the first live snapshot even when the catalog timestamp is unchanged", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  await readWorkspace(api.request, cache, {});
  // The saved copy is fresh by timestamp, but the owner opens the conversation and the stream connects
  // with an authoritative snapshot holding a decision the saved copy lacks.
  expect(cache.needsRead("c1", 1)).toBe(false);
  const live = new LiveReconciler();
  const firstSnapshot = historyOf(decision("polled"), decision("raised-just-now"));
  expect(live.observe(true, firstSnapshot)).toBe(true);
  cache.invalidate("c1");
  expect(cache.needsRead("c1", 1)).toBe(true);
  // Streaming text alone doesn't supersede it again; a completed item or new status does; a reconnect starts over.
  const streaming = historyOf(...firstSnapshot.items, { ...said("a1", "…"), role: "assistant" as const, status: "in_progress" as const });
  expect(live.observe(true, streaming)).toBe(false);
  expect(live.observe(true, { ...streaming, status: "in_progress" })).toBe(true);
  expect(live.observe(false, streaming)).toBe(false);
  expect(live.observe(true, streaming)).toBe(true);
});

it("keeps a superseded history unconfirmed until a later read reconciles it", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  await readWorkspace(api.request, cache, {});
  // Native activity is seen while a read is already in flight: that read commits an older snapshot.
  cache.invalidate("c1");
  api.during(() => cache.invalidate("c1"));
  const during = await readWorkspace(api.request, cache, {});
  expect(during.superseded).toEqual(["c1"]);
  expect(told(during, cache)).toEqual({ kind: "waiting", count: 1, coverage: "refreshing" });
  // A read that began after the activity reconciles it and restores completeness.
  api.during(undefined);
  const after = await readWorkspace(api.request, cache, {});
  expect(after.superseded).toEqual([]);
  expect(told(after, cache)).toEqual({ kind: "waiting", count: 1, coverage: "complete" });
});

it("reports a failed reconciling read as incomplete, not as current", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  await readWorkspace(api.request, cache, {});
  cache.invalidate("c1");
  api.fail(true);
  const failedRead = await readWorkspace(api.request, cache, {});
  expect(failedRead).toMatchObject({ historyGaps: ["c1"], superseded: ["c1"] });
  expect(told(failedRead, cache)).toEqual({ kind: "waiting", count: 1, coverage: "incomplete" });
  // Still superseded, so the next read retries it.
  expect(cache.needsRead("c1", 2)).toBe(true);
});

it("never publishes a catalog read that began before the owner's change as current", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  // The owner pauses a routine while a refresh is in flight.
  api.during(() => cache.invalidateCatalog());
  const during = await readWorkspace(api.request, cache, {});
  expect(during.catalog).toBe("refreshing");
  expect(routineView(during, "e1").certainty).toBe("refreshing");
  expect(decisionCoverage(deriveDecisions({ ...during, histories: cache.snapshot() }), during.catalog)).toBe("refreshing");
  api.during(undefined);
  const after = await readWorkspace(api.request, cache, {});
  expect(after.catalog).toBe("confirmed");
  expect(routineView(after, "e1").certainty).toBe("confirmed");
});

it("treats an acknowledged answer as no longer waiting, separately from confirmed history", () => {
  const state = { catalog: "confirmed" as const, historyGaps: [], superseded: [], conversations, employees, histories };
  expect(deriveDecisions(state).actionable.map(pendingKey)).toEqual(["a"]);
  expect(deriveDecisions(state, new Set(["a"])).actionable).toEqual([]);
  // Confirmed history is unchanged: the answer is not written into it.
  expect(open(histories.c1.history)).toEqual(["a"]);
});

it("runs refreshes one at a time and coalesces calls made during a run", async () => {
  const order: string[] = [];
  let release!: () => void;
  let runs = 0;
  const load = coalesced(async () => {
    const run = ++runs;
    order.push("start " + run);
    if (run === 1) await new Promise<void>((resolve) => { release = resolve; });
    order.push("end " + run);
  });
  const a = load();
  const b = load();
  const c = load();
  release();
  await Promise.all([a, b, c]);
  expect(order).toEqual(["start 1", "end 1", "start 2", "end 2"]);
});


it("lists native approval requests as waiting for the owner until the session moves on", () => {
  const waiting: ConversationHistory = {
    status: "requires_action", artifacts: [], items: [],
    approvals: [{ id: "req_1", turnId: "t1", tool: "query_business", server: "aicafe", message: "Allow a business query?" }],
  };
  expect(pendingItems("c1", "e1", waiting).map(pendingKey)).toEqual(["approval:req_1"]);
  expect(pendingItems("c1", "e1", { ...waiting, status: "in_progress", approvals: [] })).toEqual([]);
  const reconciler = new LiveReconciler();
  reconciler.observe(true, { ...waiting, approvals: [] });
  expect(reconciler.observe(true, waiting)).toBe(true);
});
