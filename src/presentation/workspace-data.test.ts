import { expect, it } from "vitest";
import { ownerInteractionPrefix, type ConversationHistory } from "../application/conversation-contract";
import { answeredInteractions, coalesced, describeSchedule, pendingItems, readWorkspace, splitPending } from "./workspace-data";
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

it("counts a plain chat reply as answering the decisions open before it, and only those", () => {
  const choice = (id: string) => ({ type: "presentation" as const, id, turn_id: "t1", content: { component: "choice", props: { question: "Which?", options: [{ label: "A" }] }, fallback: "Which?" } });
  const said = (id: string, text: string) => ({ type: "message" as const, id, turn_id: "t2", role: "user" as const, status: "completed" as const, phase: null, content: [{ type: "input_text" as const, text }] });
  const history: ConversationHistory = { status: "idle", artifacts: [], items: [
    choice("c1"), choice("c2"),
    said("u1", ownerInteractionPrefix + JSON.stringify({ presentation: "c1", component: "choice", action: "choose", label: "A" })),
    said("u2", "Go with the cheaper supplier."),
    choice("c3"),
  ] };
  const answered = answeredInteractions(history);
  expect(answered.get("c1")).toMatchObject({ action: "choose", label: "A" });
  expect(answered.get("c2")).toMatchObject({ action: "reply", label: "Answered in chat" });
  expect(answered.has("c3")).toBe(false);
  expect(pendingItems("conv", "e1", history).map((p) => p.item.id)).toEqual(["c3"]);
});

it("keeps the last confirmed history and routines and reports gaps when a read fails", async () => {
  const history: ConversationHistory = { status: "idle", artifacts: [], items: [] };
  const routine = { id: "r1", name: "Morning check", status: "active" } as unknown as RoutineSummary;
  let fail = false;
  const request = async <T,>(path: string): Promise<T> => {
    if (path.endsWith("/workspace")) return { business: null } as T;
    if (path.endsWith("/routines")) { if (fail) throw new Error("provider unavailable"); return { routines: [routine] } as T; }
    if (path.includes("managed-conversations/")) { if (fail) throw new Error("provider unavailable"); return history as T; }
    if (path.includes("managed-conversations")) return { conversations: [
      { id: "old", employee: { id: "e1" }, lastActiveAt: fail ? 2 : 1 },
      { id: "new", employee: { id: "e1" }, lastActiveAt: 5 },
    ] } as T;
    return { employees: [{ id: "e1", autonomous: true, state: "active" }] } as T;
  };
  const histories: Record<string, { lastActiveAt?: number; history: ConversationHistory }> = {};
  const routines: Record<string, RoutineSummary[]> = {};
  const first = await readWorkspace(request as never, histories, routines);
  expect(first).toMatchObject({ historyGaps: [], routineGaps: [], routines: { e1: [routine] } });
  fail = true;
  // "new" has no change, so it isn't read again; "old" changed and its read fails.
  delete histories.new;
  const second = await readWorkspace(request as never, histories, routines);
  expect(second.routines.e1).toEqual([routine]);
  expect(second.routineGaps).toEqual(["e1"]);
  expect(second.historyGaps.sort()).toEqual(["new", "old"]);
  expect(histories.old.lastActiveAt).toBe(1);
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

it("keeps a paused employee's decisions out of the actionable stack without hiding them", () => {
  const all = pendingItems("c1", "paused", history(false)).concat(pendingItems("c2", "active", history(false)));
  const { pending, pausedPending } = splitPending(all, [{ id: "paused", state: "paused" }, { id: "active", state: "active" }]);
  expect(pending.every((p) => p.employeeId === "active")).toBe(true);
  expect(pausedPending.map((p) => p.employeeId)).toEqual(["paused", "paused"]);
});
