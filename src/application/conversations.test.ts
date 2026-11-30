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
    },
  } as unknown as Parameters<typeof conversationHistory>[0];
  const history = await conversationHistory(workforce, "s");
  expect(history.items.map((item) => item.type === "presentation" ? [item.id, item.reference] : [])).toEqual([
    ["text", reference], ["content", reference], ["escaped", reference], ["none", undefined],
  ]);
});

it("shows native work as labelled steps without arguments or output, and lists the approvals a session waits on", async () => {
  const workforce = {
    agents: {
      session: async () => ({
        id: "s", status: "requires_action", environment: { type: "none" },
        required_actions: [
          { type: "mcp_approval_request", request_id: "req-1", turn_id: "turn", request: { name: "query_business", server_label: "aicafe", message: "Run a query?", arguments: { sql: "select secret" }, type: "mcp_tool_call" } },
          { type: "environment_connection", turn_id: "turn" },
        ],
      }),
      async *items() {
        yield { type: "reasoning", id: "r", turn_id: "turn", status: "completed", summary: [{ type: "summary_text", text: "Comparing weeks" }] };
        yield { type: "mcp_call", id: "m", turn_id: "turn", server_label: "aicafe", name: "query_business", status: "completed", arguments: { sql: "select secret" }, output: "rows" };
        yield { type: "web_search_call", id: "w", turn_id: "turn", status: "completed", action: { type: "search", query: "oat milk prices", queries: null } };
        yield { type: "command_execution", id: "c", turn_id: "turn", status: "failed", command: "python report.py", output: "secret output", cwd: null, duration_ms: 1, exit_code: 1 };
        yield { type: "create_subagent_call", id: "a", turn_id: "turn", status: "in_progress", agent_id: "agent", content: [{ type: "input_text", text: "private brief" }], model: null, reasoning_effort: null };
        yield { type: "reasoning", id: "empty", turn_id: "turn", status: "completed", summary: [] };
      },
      async *turns() { yield { id: "turn", status: "waiting", subagent_id: null }; },
    },
  } as unknown as Parameters<typeof conversationHistory>[0];
  const history = await conversationHistory(workforce, "s");
  expect(history.items).toEqual([
    { type: "work", id: "r", turn_id: "turn", kind: "reasoning", label: "Comparing weeks", status: "completed" },
    { type: "work", id: "m", turn_id: "turn", kind: "tool", label: "query_business", status: "completed" },
    { type: "work", id: "w", turn_id: "turn", kind: "search", label: "oat milk prices", status: "completed" },
    { type: "work", id: "c", turn_id: "turn", kind: "command", label: "python report.py", status: "failed" },
    { type: "work", id: "a", turn_id: "turn", kind: "colleague", label: "create_subagent_call", status: "in_progress" },
  ]);
  expect(JSON.stringify(history)).not.toMatch(/secret|private brief/);
  expect(history).toMatchObject({
    activeTurnId: "turn", unsupportedActions: 1,
    approvals: [{ id: "req-1", turnId: "turn", tool: "query_business", server: "aicafe", message: "Run a query?" }],
  });
});

it("answers an approval only with a valid decision, for an active employee, through the workforce authority", async () => {
  const answerApproval = vi.fn(async () => {});
  const employee = { id: "fixture-employee", state: "active" };
  const workforce = { conversation: async () => ({ session: { id: "s" }, employee }), answerApproval };
  vi.mocked(authorized).mockResolvedValue({ owner: { businessId: "b", userId: "u" }, workforce } as unknown as Awaited<ReturnType<typeof authorized>>);
  const post = (body: unknown) => managedConversationRequest(new Request("https://example.test/s/approvals", { method: "POST", body: JSON.stringify(body) }), ["s", "approvals"]);
  expect((await post({ requestId: "req-1", decision: "approve" })).status).toBe(202);
  expect(answerApproval).toHaveBeenCalledWith({ businessId: "b", userId: "u" }, "fixture-employee", "s", "req-1", "approve");
  expect((await post({ requestId: "req-1", decision: "maybe" })).status).toBe(400);
  employee.state = "paused";
  expect((await post({ requestId: "req-1", decision: "deny" })).status).toBe(409);
  expect(answerApproval).toHaveBeenCalledTimes(1);
});
