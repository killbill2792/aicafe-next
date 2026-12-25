import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ConversationSummary } from "../application/workspace-contract";
import { EmployeeStatus } from "./thread";
import { NavContext, type Nav } from "./ui";
import { Work } from "./work";
import { useWorkspace } from "./workspace-data";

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
