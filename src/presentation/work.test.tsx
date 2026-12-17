import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ConversationSummary } from "../application/workspace-contract";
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
    conversations,
    decisions: { actionable: [], paused: [], unchecked: [], reconciling: [], complete: true },
    employees: [],
    pending: [],
    titleOf: (conversation) => conversation.title ?? "Conversation",
  });
  const nav: Nav = { view: { name: "work" }, panel: null, family: "pantry", go: vi.fn(), openPanel: vi.fn(), toast: vi.fn(), openSettings: vi.fn(), openSearch: vi.fn() };

  const html = renderToStaticMarkup(<NavContext.Provider value={nav}><Work /></NavContext.Provider>);
  const recentActivity = html.split('aria-label="Recent activity"')[1];

  expect(recentActivity?.match(/(?:Oldest|Newest|Middle) update/g)).toEqual([
    "Newest update", "Middle update", "Oldest update",
  ]);
  expect(conversations.map(({ id }) => id)).toEqual(["a", "b", "c"]);
});
