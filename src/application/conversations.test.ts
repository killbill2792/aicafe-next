import { expect, it, vi } from "vitest";
import { AccessError } from "./workforce";
import { authorized } from "./http";
import { managedConversationRequest } from "./conversations";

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
