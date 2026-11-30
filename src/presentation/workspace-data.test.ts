import { expect, it } from "vitest";
import { ownerInteractionPrefix, type ConversationHistory } from "../application/conversation-contract";
import {
  HistoryCache, answeredInteractions, coalesced, decisionSummary, deriveDecisions, describeSchedule, pendingItems, readWorkspace, routineView,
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
  expect(pendingItems("c1", "e1", history(false)).map((p) => p.item.id)).toEqual(["p1", "p3"]);
  expect(pendingItems("c1", "e1", history(true)).map((p) => p.item.id)).toEqual(["p3"]);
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

const decision = (id: string, key?: string) => ({
  type: "presentation" as const, id, turn_id: "t1",
  content: { component: "choice", props: { question: id + "?", options: [{ label: "Approve" }], ...(key ? { key } : {}) }, fallback: id + "?" },
});
const resolved = (id: string, key: string, outcome = "Settled") => ({
  type: "presentation" as const, id, turn_id: "t3", content: { component: "resolved", props: { key, outcome }, fallback: outcome },
});
const said = (id: string, text: string) => ({
  type: "message" as const, id, turn_id: "t2", role: "user" as const, status: "completed" as const, phase: null,
  content: [{ type: "input_text" as const, text }],
});
const chose = (id: string, presentation: string) => said(id, ownerInteractionPrefix + JSON.stringify({ presentation, component: "choice", action: "choose", label: "Approve" }));
const historyOf = (...items: ConversationHistory["items"]): ConversationHistory => ({ status: "idle", artifacts: [], items });
const open = (history: ConversationHistory) => pendingItems("conv", "e1", history).map((p) => p.item.id);

it("keeps every decision open when the owner asks a question or says something unrelated", () => {
  const history = historyOf(decision("supplier", "supplier"), decision("campaign", "campaign"),
    said("u1", "How much will the supplier charge?"), said("u2", "Thanks, back in an hour."));
  expect(open(history)).toEqual(["supplier", "campaign"]);
});

it("settles only the decision its employee explicitly resolves, or the owner answers", () => {
  const history = historyOf(decision("supplier", "supplier"), decision("campaign", "campaign"), decision("hours"),
    said("u1", "Go with the cheaper supplier."), resolved("r1", "supplier", "Cheaper supplier chosen"));
  expect(open(history)).toEqual(["campaign", "hours"]);
  expect(answeredInteractions(history).get("supplier")).toMatchObject({ action: "resolved", label: "Cheaper supplier chosen" });
  // A typed answer settles its own decision only.
  expect(open(historyOf(...history.items, chose("u2", "hours")))).toEqual(["campaign"]);
  // A resolution can't settle a decision without its key, one in the future, or an unknown key.
  expect(open(historyOf(resolved("r0", "later"), decision("later", "later"), resolved("r2", "missing")))).toEqual(["later"]);
});

const employees = [{ id: "e1", state: "active" }, { id: "e2", state: "paused" }] as never[];
const conversations = [
  { id: "c1", employee: { id: "e1" } }, { id: "c2", employee: { id: "e2" } },
] as never[];
const histories = { c1: { history: historyOf(decision("a")) }, c2: { history: historyOf(decision("b")) } };

it("lists a paused employee's decisions without letting them block actionable ones", () => {
  const decisions = deriveDecisions({ catalog: "confirmed", historyGaps: [], conversations, employees, histories });
  expect(decisions.actionable.map((p) => p.item.id)).toEqual(["a"]);
  expect(decisions.paused.map((p) => p.item.id)).toEqual(["b"]);
  expect(decisions.complete).toBe(true);
});

it("never reports that nothing is waiting unless every source was confirmed", () => {
  const none: Decisions = { actionable: [], paused: [], complete: true, unchecked: [] };
  expect(decisionSummary(none, "confirmed", 2)).toEqual({ kind: "clear" });
  expect(decisionSummary(none, "confirmed", 0)).toEqual({ kind: "no-team" });
  // First load failed: nothing is known, including whether there is a team.
  expect(decisionSummary({ ...none, complete: false }, "unavailable", 0)).toEqual({ kind: "unknown" });
  // The whole workspace failed after an earlier success: the last copy is not current.
  const stale = deriveDecisions({ catalog: "stale", historyGaps: [], conversations: [], employees, histories: {} });
  expect(decisionSummary(stale, "stale", 1)).toEqual({ kind: "incomplete" });
  // A partial failure: one conversation couldn't be read.
  const partial = deriveDecisions({ catalog: "confirmed", historyGaps: ["c3"], conversations: [], employees, histories: {} });
  expect(decisionSummary(partial, "confirmed", 1)).toEqual({ kind: "incomplete" });
  // Known decisions still show while others couldn't be checked, flagged as possibly incomplete.
  const some = deriveDecisions({ catalog: "confirmed", historyGaps: ["c3"], conversations, employees, histories });
  expect(decisionSummary(some, "confirmed", 1)).toEqual({ kind: "waiting", count: 1, complete: false });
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
  expect(routineView({ catalog: "confirmed", ...first }, "e1")).toEqual({ certainty: "confirmed", routines: [routine] });
  api.fail(true);
  const second = await readWorkspace(api.request, cache, confirmed);
  expect(second.historyGaps).toEqual(["c1"]);
  expect(cache.entries.c1.lastActiveAt).toBe(1);
  expect(routineView({ catalog: "confirmed", ...second }, "e1")).toEqual({ certainty: "stale", routines: [routine] });
});

it("reports routines as unavailable, not empty, when the first read fails", async () => {
  const api = fixture();
  api.fail(true);
  const read = await readWorkspace(api.request, new HistoryCache(), {});
  expect(routineView({ catalog: "confirmed", ...read }, "e1")).toEqual({ certainty: "unavailable", routines: [] });
});

it("keeps newer live history when an older snapshot finishes after it", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  const live = historyOf(decision("polled"), chose("u1", "polled"));
  // The live stream records the owner's answer while the snapshot read is in flight.
  api.during(() => cache.live("c1", live));
  await readWorkspace(api.request, cache, {});
  expect(cache.entries.c1.history).toBe(live);
  expect(open(cache.entries.c1.history)).toEqual([]);
  // A snapshot that starts after the live write is committed normally.
  api.during(undefined);
  const token = cache.begin("c1");
  expect(cache.commit("c1", token, 3, historyOf())).toBe(true);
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

