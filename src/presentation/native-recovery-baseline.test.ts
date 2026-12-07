// Upstream-only baseline: no AI Cafe application, reducer, auth or stream adapter imports.
// The transport is a synthetic recording; this does not establish live OpenAI persistence timing.
import { expect, it } from "vitest";
import OpenAI from "openai";
import { ExternalStoreThreadRuntimeCore } from "@assistant-ui/core/internal";
import type { ThreadMessageLike } from "@assistant-ui/core";

it("native External Store consumes the supplied text, including a shorter same-ID update", () => {
  const convertMessage = (raw: { id: string; text: string }): ThreadMessageLike =>
    ({ id: raw.id, role: "assistant", content: [{ type: "text", text: raw.text }] });
  const store = (text: string, isRunning: boolean) => ({
    messages: [{ id: "native-item", text }], convertMessage, isRunning, onNew: async () => {},
  });
  const runtime = new ExternalStoreThreadRuntimeCore({ getModelContext: () => ({}) }, store("Stock verified and counted.", true));
  const assertText = (text: string) => {
    expect(runtime.messages).toHaveLength(1);
    expect(runtime.messages[0]).toMatchObject({ id: "native-item", content: [{ type: "text", text }] });
  };
  assertText("Stock verified and counted.");
  runtime.__internal_setAdapter(store("Stock verified", true));
  assertText("Stock verified");
  runtime.__internal_setAdapter(store("Stock", false));
  assertText("Stock");
});

it("native Managed Sessions SDK streams live events and retrieves saved items without an app connector", async () => {
  const calls: string[] = [];
  let subscriptions = 0;
  const identity = { session_id: "native-session", turn_id: "native-turn", item_id: "native-item", content_index: 0, output_index: 0 };
  const delta = { ...identity, type: "agent.session.turn.output_text.delta", event_id: "event-1", delta: "Stock verified and counted." };
  const done = { ...identity, type: "agent.session.turn.output_text.done", event_id: "event-2", text: "Stock" };
  const sdk = new OpenAI({
    apiKey: "synthetic-not-a-secret", baseURL: "https://fixture.invalid/v1", maxRetries: 0,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      calls.push((init?.method ?? "GET") + " " + url.pathname);
      if (url.pathname.endsWith("/events")) {
        const event = subscriptions++ === 0 ? delta : done;
        return new Response("data: " + JSON.stringify(event) + "\n\n", { headers: { "Content-Type": "text/event-stream" } });
      }
      if (url.pathname.endsWith("/items")) {
        return Response.json({ object: "list", has_more: false, first_id: "native-item", last_id: "native-item", data: [{
          type: "message", id: "native-item", turn_id: "native-turn", role: "assistant", status: "in_progress",
          content: [{ type: "output_text", text: "Stock verified" }],
        }] });
      }
      throw new Error("Unexpected native SDK request: " + url.pathname);
    },
  });
  const session = sdk.beta.agents.sessions;
  const first = await session.events.stream("native-session", { include_obfuscation: false }, {});
  const observed = [];
  for await (const event of first) observed.push(event);
  expect(observed).toEqual([delta]);
  // Native recovery order: renew subscription before reading saved items.
  const renewed = await session.events.stream("native-session", { include_obfuscation: false }, {});
  const items = await session.items.list("native-session", { order: "desc" });
  expect(items.data).toMatchObject([{ id: "native-item", content: [{ text: "Stock verified" }] }]);
  const after = [];
  for await (const event of renewed) after.push(event);
  expect(after).toEqual([done]);
  expect(calls).toEqual([
    "GET /v1/agents/sessions/native-session/events",
    "GET /v1/agents/sessions/native-session/events",
    "GET /v1/agents/sessions/native-session/items",
  ]);
});
