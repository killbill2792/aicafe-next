import { expect, it, vi } from "vitest";
import { AccessError } from "./workforce";
import { authorized } from "./http";
import { managedConversationRequest } from "./conversations";

vi.mock("./http", async (load) => ({
  ...await load<typeof import("./http")>(),
  authorized: vi.fn(),
}));

it.each(["a new turn", "an idle refresh"])("stops a revoked event stream during %s", async (boundary) => {
  const session = { id: "native-session", status: "idle", environment: { type: "none" } };
  const owner = { businessId: "fixture-business", userId: "fixture-owner" };
  let allowNewTurn: () => void = () => {};
  const waitForNewTurn = new Promise<void>((resolve) => { allowNewTurn = resolve; });
  let revoked = false;
  const workforce = {
    conversation: async () => ({ session }),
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
    if (revoked) throw new AccessError(403, "Membership revoked.");
    return { owner, workforce };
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
    expect(decode((await reader.read()).value)).toContain("aicafe.stream.access_revoked");
    expect(await reader.read()).toMatchObject({ done: true });
  } finally {
    allowNewTurn();
    await reader.cancel();
    vi.useRealTimers();
  }
});
