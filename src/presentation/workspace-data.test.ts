import { expect, it } from "vitest";
import { ownerInteractionPrefix, type ConversationHistory } from "../application/conversation-contract";
import { answeredInteractions, describeSchedule, pendingItems } from "./workspace-data";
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
