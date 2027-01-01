import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ConversationSummary } from "../application/workspace-contract";
import { EmployeeStatus } from "./thread";
import { NavContext, type Nav } from "./ui";
import { byChore, useWorkRows, Work } from "./work";
import { useNeeds } from "./needs-you";
import { useWorkspace, type CardAnswer, type PendingItem } from "./workspace-data";

vi.mock(import("./workspace-data"), async (importOriginal) => ({
  ...await importOriginal(),
  useWorkspace: vi.fn(),
}));

it("shows the most recently active conversations first in Work", () => {
  const now = Math.floor(Date.now() / 1000);
  const conversations: ConversationSummary[] = [
    { id: "a", title: "Oldest update", employee: { id: "a", name: "Leo", role: "Finance" }, kind: "work", status: "idle", lastActiveAt: now - 3600 },
    { id: "b", title: "Newest update", employee: { id: "b", name: "Maya", role: "Operations" }, kind: "work", status: "idle", lastActiveAt: now - 60 },
    { id: "c", title: "Middle update", employee: { id: "a", name: "Leo", role: "Finance" }, kind: "conversation", status: "idle", lastActiveAt: now - 600 },
  ];
  vi.mocked(useWorkspace, { partial: true }).mockReturnValue({
    loaded: true,
    catalog: "confirmed",
    recordedQuestions: [],
    questions: [],
    conversations,
    answers: new Map(), decisions: { actionable: [], paused: [], unchecked: [], reconciling: [], complete: true },
    employees: [],
    pending: [],
    titleOf: (conversation) => conversation.title ?? "Conversation",
  });
  const nav: Nav = { view: { name: "work" }, panel: null, family: "pantry", go: vi.fn(), openPanel: vi.fn(), toast: vi.fn(), openSettings: vi.fn(), openSearch: vi.fn() };

  const html = renderToStaticMarkup(<NavContext.Provider value={nav}><Work /></NavContext.Provider>);
  const recentActivity = html.split('aria-label="Finished"')[1];

  expect(recentActivity?.match(/(?:Oldest|Newest|Middle) update/g)).toEqual([
    "Newest update", "Middle update", "Oldest update",
  ]);
  expect(conversations.map(({ id }) => id)).toEqual(["a", "b", "c"]);
});

it("shows what employees do once as chores, the next one first, apart from the routines that come back", () => {
  const luna = { id: "a", name: "Luna", role: "General manager", state: "active" as const, autonomous: true, conversationId: null, appearance: {} };
  const at = Date.parse("2026-12-28T17:00:00Z") / 1000, once = (id: string, name: string, run_at: number, status: "active" | "completed" = "active") => ({ id, name, type: "once" as const, status, run_at, created_at: at });
  vi.mocked(useWorkspace, { partial: true }).mockReturnValue({ conversations: [], decisions: { actionable: [], paused: [], unchecked: [], reconciling: [], complete: true }, employees: [luna],
    routinesOf: () => ({ certainty: "confirmed", routines: [once("over", "Check the holiday hours", at - 9, "completed"), once("later", "Recheck Sunday cover", at + 90), once("next", "Recheck Saturday cover", at + 9),
      { id: "weekly", name: "Weekly owner briefing", type: "periodic", status: "active", expression: "0 8 * * 1", created_at: at }] }) });
  const nav = { view: { name: "work" }, panel: null, family: "pantry", go: vi.fn(), openPanel: vi.fn() } as unknown as Nav;
  let rows: ReturnType<typeof useWorkRows> = [];
  const Probe = () => { rows = useWorkRows([{ id: "note", employeeId: "a", title: "Keep the deposit question open", at: "2026-12-27T17:00:00Z" }, { id: "gone", employeeId: "removed", title: "Nobody's", at: "2026-12-27T17:00:00Z" }]); return null; };
  renderToStaticMarkup(<NavContext.Provider value={nav}><Probe /></NavContext.Provider>);
  expect(rows.filter(row => row.s === "routine").map(row => row.title)).toEqual(["Weekly owner briefing"]);
  expect(rows.filter(row => row.s === "chore").sort(byChore).map(row => row.title)).toEqual(["Recheck Saturday cover", "Recheck Sunday cover", "Keep the deposit question open", "Check the holiday hours"]);
});

it("shows work that waits, is blocked or never ran with its reason, and what a finished chat came to", () => {
  const now = Date.now(), at = new Date(now - 3_600_000).toISOString(), chat = (id: string) => ({ id, title: id, employee: { id: "a", name: "Leo", role: "Buyer" }, kind: "conversation" as const, status: "idle" as const, lastActiveAt: now / 1000 - 60 });
  vi.mocked(useWorkspace, { partial: true }).mockReturnValue({ conversations: [chat("cups"), chat("plain")], decisions: { actionable: [], paused: [], unchecked: [], reconciling: [], complete: true },
    employees: [{ id: "a", name: "Leo", role: "Buyer", state: "active", autonomous: true, conversationId: null, appearance: {} }], routinesOf: () => ({ certainty: "confirmed", routines: [] }), titleOf: (conversation) => conversation.title ?? "" });
  const go = vi.fn(), nav = { view: { name: "work" }, panel: null, family: "pantry", go, openPanel: vi.fn() } as unknown as Nav;
  const job = (id: string, state: "open" | "missed" | "over", words: string, more = {}) => ({ id, employeeId: "a", title: id, state, words, at, day: "2026-12-30", sessions: [], ...more });
  let rows: ReturnType<typeof useWorkRows> = [];
  const Probe = () => { rows = useWorkRows([], [job("Reorder", "open", "Blocked · A new sign-in"), job("Daily work", "missed", "Refused by the AI service"), job("Old", "missed", "Never started", { at: new Date(now - 9 * 86_400_000).toISOString() }),
    job("Cups", "over", "Done", { result: "Ordered 12.", sessions: ["cups"] }), job("Gone", "open", "Blocked", { employeeId: "removed" })]); return null; };
  renderToStaticMarkup(<NavContext.Provider value={nav}><Probe /></NavContext.Provider>);
  expect(rows.map(row => [row.group ?? row.s, row.title, row.why])).toEqual([["open", "Reorder", "Blocked · A new sign-in"], ["missed", "Daily work", "Refused by the AI service"],
    ["done", "cups", "Done · Ordered 12."], ["done", "plain", "Idle · review results"]]);
  rows[0].open();
  expect(go).toHaveBeenCalledWith({ name: "employee", id: "a" });
});

it("asks about a saved plan once: as it is now, and not again while its answer is being saved", () => {
  const plan = { id: "7d4a3a0e-5f0e-4a35-9f0c-0e9a4c1f2b6d", revision: 1, employeeId: "a", doing: "Put a second shelf by the door", actions: ["accept", "decline"] };
  const ask = { kind: "prompt", conversationId: "c", employeeId: "a", call: { type: "function_call", id: "q", call_id: "q", turn_id: "t", name: "prompt_user", status: "completed",
    arguments: { questions: [{ id: "q", prompt: "Shall we try it?", options: [{ id: "yes", label: "Accept", proposal: { id: plan.id, revision: 1 } }] }] } } } as unknown as PendingItem;
  const shown = (pending: PendingItem[], revision: number, answers: [string, CardAnswer][] = [], dropped: string[] = []) => {
    vi.mocked(useWorkspace, { partial: true }).mockReturnValue({ pending, answers: new Map(answers), questions: [], conversations: [], markAnswer: vi.fn(),
      employees: [{ id: "a", name: "Leo", role: "Finance", state: "active", autonomous: true, conversationId: null, appearance: {} }] });
    let needs: string[] = [];
    const Probe = () => { needs = useNeeds({ plans: (revision ? [{ ...plan, revision }] : []) as never, dropped, entries: [], readAt: 5 }).needs.map(need => need.plan ? "plan " + need.plan.revision : "question"); return null; };
    renderToStaticMarkup(<Probe />);
    return needs;
  };
  expect(shown([ask], 1)).toEqual(["question"]);
  // The employee has changed the plan since the question: the owner decides on the plan as it is now.
  expect(shown([ask], 2)).toEqual(["plan 2"]);
  // Dropped by the employee: there is nothing left to answer. One the list just does not have, such as a plan without a goal
  // yet, is still asked.
  expect(shown([ask], 0, [], [plan.id])).toEqual([]);
  expect(shown([ask], 0, [], ["another plan"])).toEqual(["question"]);
  // Answered in the chat: neither the question nor the plan it was about asks again, unless the answer was refused.
  expect(shown([], 1, [["c/t/q", { left: true, saved: 9, plans: [plan] }]])).toEqual([]);
  expect(shown([], 1, [["c/t/q", { returned: "This plan has changed.", plans: [plan] }]])).toEqual(["plan 1"]);
});

it("says in a chat why the café's team is paused, and only Paused when the owner paused the employee", () => {
  const luna = { id: "a", name: "Luna", role: "General manager", state: "paused" as const, autonomous: true, workSessionId: null, conversationId: null, appearance: {} };
  const shown = (state: "open" | "limit" | "ended") => {
    vi.mocked(useWorkspace, { partial: true }).mockReturnValue({ employeeStatePending: {}, access: { state, until: "2026-12-28", packageCents: null, priceCents: null, used: state === "limit" ? 100 : 10 } });
    return renderToStaticMarkup(<EmployeeStatus employee={luna} />);
  };
  expect(shown("limit")).toContain("so your team is paused. It starts again on December 28.");
  expect(shown("ended")).toContain("Your free days have ended, so your team is paused.");
  expect(shown("open")).toBe('<div class="status-line working-pill" role="status">Paused</div>');
});
