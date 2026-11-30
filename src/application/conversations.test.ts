import { expect, it, vi } from "vitest";
import { AccessError } from "./workforce";
import { authorized } from "./http";
import { conversationHistory, managedConversationRequest } from "./conversations";

vi.mock("./http", async (load) => ({
  ...await load<typeof import("./http")>(),
  authorized: vi.fn(),
}));

it.each([
  ["a new turn", "membership"], ["an idle refresh", "membership"],
  ["a new turn", "employee removal"], ["an idle refresh", "employee removal"],
])("stops an event stream after %s checks %s", async (boundary, authority) => {
  const session = { id: "native-session", status: "idle", environment: { type: "none" } };
  const owner = { businessId: "fixture-business", userId: "fixture-owner" };
  const employee = { id: "fixture-employee" };
  let allowNewTurn: () => void = () => {};
  const waitForNewTurn = new Promise<void>((resolve) => { allowNewTurn = resolve; });
  let revoked = false;
  const workforce = {
    readConversation: async (_owner: unknown, _id: string, read: (session: unknown, employee: unknown) => unknown) => read(session, employee),
    withEmployeeRead: async (_owner: unknown, _employeeId: string, read: () => unknown) => read(),
    employee: async () => {
      if (revoked && authority === "employee removal") throw new AccessError(404, "Employee unavailable.");
      return employee;
    },
    agents: {
      async *subscribe() {
        await waitForNewTurn;
        yield { type: "agent.session.turn.in_progress", turn_id: "new-work", turn: { subagent_id: null } };
        yield { type: "agent.session.turn.output_text.delta", turn_id: "new-work", item_id: "reply", content_index: 0, delta: "Private forecast" };
      },
      session: async () => session,
      async *items() {},
      async *turns() {},
    },
  } as unknown as Awaited<ReturnType<typeof authorized>>["workforce"];
  vi.mocked(authorized).mockImplementation(async () => {
    if (revoked && authority === "membership") throw new AccessError(403, "Membership revoked.");
    return { owner, workforce } as Awaited<ReturnType<typeof authorized>>;
  });

  vi.useFakeTimers();
  const response = await managedConversationRequest(new Request("https://example.test/events"), [session.id, "events"]);
  const reader = response.body!.getReader();
  const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
  try {
    expect(decode((await reader.read()).value)).toContain("aicafe.session.snapshot");
    revoked = true;
    if (boundary === "a new turn") allowNewTurn();
    else await vi.advanceTimersByTimeAsync(30_000);
    const event = Promise.race([
      reader.read(),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1_000)),
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(decode((await event)?.value)).toContain("aicafe.stream.access_revoked");
    expect(await reader.read()).toMatchObject({ done: true });
  } finally {
    allowNewTurn();
    await reader.cancel();
    vi.useRealTimers();
  }
});

it.each([false, true])("recovers partial output with native saved progress %s", async (advanced) => {
  const session = { id: "partial", status: "idle", environment: { type: "none" } };
  const owner = { businessId: "fixture-business", userId: "fixture-owner" };
  const employee = { id: "fixture-employee" };
  const turn_id = "turn";
  const textEvent = (id: string, delta: string) => ({
    type: "agent.session.turn.output_text.delta", turn_id, item_id: id, content_index: 0, delta,
  });
  const workforce = {
    readConversation: async (_owner: unknown, _id: string, read: (session: unknown, employee: unknown) => unknown) => read(session, employee),
    withEmployeeRead: async (_owner: unknown, _id: string, read: () => unknown) => read(),
    agents: {
      async *subscribe() {
        yield textEvent("existing", "Repeated fragment");
        yield textEvent("new", "First new fragment");
        yield { type: "agent.session.turn.output_text.done", turn_id, item_id: "existing", content_index: 0, text: "Repeated fragment and more" };
      },
      session: async () => session,
      async *turns() {},
      async *items(_id: string, _signal?: AbortSignal, order?: "asc" | "desc") {
        yield { id: "existing", type: "message", role: "assistant", turn_id, status: "in_progress",
          content: [{ type: "output_text", text: advanced && order === "desc" ? "Repeated fragment and new text" : "Repeated fragment" }] };
      },
    },
  } as unknown as Awaited<ReturnType<typeof authorized>>["workforce"];
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  const response = await managedConversationRequest(new Request("https://example.test/events"), [session.id, "events"]);
  const frames = (await response.text()).trim().split("\n\n").map((data) => JSON.parse(data.slice(6)));
  expect(frames.map(({ type }) => type)).toEqual([
    "aicafe.session.snapshot", ...(advanced ? ["aicafe.session.saved_text"] : []),
    "agent.session.turn.output_text.delta", "agent.session.turn.output_text.done",
  ]);
  if (advanced) expect(frames[1]).toMatchObject({ item_id: "existing", text: "Repeated fragment and new text" });
  expect(frames.at(-2)).toMatchObject({ item_id: "new", text: "First new fragment" });
  expect(frames.at(-1)).toMatchObject({ item_id: "existing", text: "Repeated fragment and more" });
});

it("uses the saved and live root turn outcome when the native session is idle", async () => {
  const session = { id: "outcome", status: "idle", environment: { type: "none" } };
  const owner = { businessId: "fixture-business", userId: "fixture-owner" };
  const employee = { id: "fixture-employee" };
  const child = { id: "subagent", status: "completed", subagent_id: "helper" };
  const root = { id: "root", status: "failed", subagent_id: null, error: { message: "Provider error detail" } };
  const workforce = {
    readConversation: async (_owner: unknown, _id: string, read: (session: unknown, employee: unknown) => unknown) => read(session, employee),
    withEmployeeRead: async (_owner: unknown, _id: string, read: () => unknown) => read(),
    agents: {
      async *subscribe() {
        yield { type: "agent.session.turn.completed", turn: child };
        yield { type: "agent.session.requires_action", session: { required_actions: [
          { type: "mcp_approval_request", request_id: "request", turn_id: "root", request: {
            name: "query_business", server_label: "aicafe", message: "Approve the query?", arguments: "Private SQL",
          } },
        ] } };
        yield { type: "agent.session.turn.failed", turn: root };
      },
      session: async () => session,
      async *items() {},
      async *turns() { yield child; yield root; },
    },
  } as unknown as Awaited<ReturnType<typeof authorized>>["workforce"];
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  const response = await managedConversationRequest(new Request("https://example.test/events"), [session.id, "events"]);
  const frames = (await response.text()).trim().split("\n\n").map((data) => JSON.parse(data.slice(6)));
  expect(frames).toEqual([
    { type: "aicafe.session.snapshot", history: { status: "idle", latestTurn: { id: "root", status: "failed" }, items: [], artifacts: [], approvals: [], unsupportedActions: 0 } },
    { type: "agent.session.requires_action", approvals: [{ id: "request", turnId: "root", tool: "query_business",
      server: "aicafe", message: "Approve the query?" }], unsupportedActions: 0 },
    { type: "agent.session.turn.failed", turn: { id: "root", status: "failed" } },
  ]);
});

it("carries each presentation's server-assigned reference from the native tool output into history", async () => {
  const reference = "0b3c6f2a-1d2e-4f5a-8b9c-0d1e2f3a4b5c";
  const tool = JSON.stringify({ reference });
  const call = (id: string, output: unknown) => ({
    type: "mcp_call", id, turn_id: "turn", server_label: "aicafe", name: "present", status: "completed",
    arguments: JSON.stringify({ component: "choice", props: { question: "Approve?", options: [{ label: "Yes" }] }, fallback: "Approve?" }),
    output,
  });
  const workforce = {
    agents: {
      session: async () => ({ id: "s", status: "idle", environment: { type: "none" } }),
      async *items() {
        yield call("text", tool);
        yield call("content", [{ type: "text", text: tool }]);
        yield call("escaped", JSON.stringify(JSON.stringify([{ type: "text", text: tool }])));
        yield call("none", null);
      },
      async *turns() {},
    },
  } as unknown as Parameters<typeof conversationHistory>[0];
  const history = await conversationHistory(workforce, "s");
  expect(history.items.map((item) => item.type === "presentation" ? [item.id, item.reference] : [])).toEqual([
    ["text", reference], ["content", reference], ["escaped", reference], ["none", undefined],
  ]);
});
