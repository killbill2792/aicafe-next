import { expect, it } from "vitest";
import type { ConversationHistory, ConversationInput, ConversationItem } from "../application/conversation-contract";
import { ownerInteractionPrefix } from "../application/conversation-contract";
import { applyConversationEvent, parseOwnerInteraction, readConversationEvents, retryConversationInput, submitConversationInput, toAssistantMessages } from "./managed-conversation-adapter";

const initial: ConversationHistory = { status: "idle", items: [], artifacts: [] };
const presentation: ConversationItem = {
  id: "art-1", type: "presentation", turn_id: "t1",
  content: { component: "UnknownControl", props: { value: 4 }, fallback: "Four found." },
};
const completed: ConversationItem = {
  id: "m1", type: "message", turn_id: "t1", status: "completed", role: "assistant",
  phase: "final_answer", content: [{ type: "output_text", text: "Stock **verified**." }],
};

it("recovers proactive text and structured content by native ID without resubmitting input", async () => {
  const events = [
    { type: "agent.session.turn.in_progress", turn_id: "t1" },
    { type: "agent.session.turn.output_text.delta", item_id: "m1", turn_id: "t1", content_index: 0, text: "Stock " },
    { type: "agent.session.turn.item.done", item: presentation },
    { type: "agent.session.turn.output_text.done", item_id: "m1", turn_id: "t1", content_index: 0, text: "Stock **verified**." },
  ];
  const read = readConversationEvents(new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")));
  let history = initial;
  for await (const event of read) history = applyConversationEvent(history, event);
  expect(history.activeTurnId).toBe("t1");
  expect(toAssistantMessages(history)).toMatchObject([
    { id: "m1", content: [{ type: "text", text: "Stock **verified**." }] },
    { id: "art-1", content: [{ type: "generative-ui", spec: { root: { component: "UnknownControl", props: { value: 4, aicafePresentation: { id: "art-1", fallback: "Four found." } } } } }] },
  ]);

  history = applyConversationEvent(history, {
    type: "aicafe.session.snapshot", history: { ...initial, items: [completed, presentation] },
  });
  history = applyConversationEvent(history, {
    type: "agent.session.turn.output_text.delta", item_id: "m1", turn_id: "t1", content_index: 0, text: "verified again",
  });
  expect(history.items).toEqual([completed, presentation]);
  expect(history.status).toBe("idle");
});

it("reuses the native input key when retrying an ambiguous send after reload", async () => {
  const pending = new Map<string, string>();
  const storage = () => ({
    getItem: (key: string) => pending.get(key) ?? null,
    setItem: (key: string, value: string) => { pending.set(key, value); },
    removeItem: (key: string) => { pending.delete(key); },
  });
  const content: ConversationInput["content"] = [{ type: "input_text", text: "Check the revised delivery window." }];
  const requests: ConversationInput[] = [];
  const fetchAuthorized = async (_endpoint: string, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    if (requests.length === 1) throw new Error("Connection lost after acceptance");
    return new Response(null, { status: 202 });
  };
  const send = (id: string) => submitConversationInput(fetchAuthorized, id, content, storage());
  await expect(send("/first")).rejects.toThrow("Connection lost");
  await send("/second");
  await send("/first");
  expect(requests[2].key).not.toBe(requests[0].key);
  await retryConversationInput(fetchAuthorized, "/first", requests[0].key, storage());
  expect(requests[3]).toEqual(requests[0]);
  expect(pending.size).toBe(0);
});

it("shows commentary as working steps and round-trips owner interactions", () => {
  const commentary: ConversationItem = {
    id: "c1", type: "message", turn_id: "t2", status: "completed", role: "assistant",
    phase: "commentary", content: [{ type: "output_text", text: "Checking supplier invoices." }],
  };
  expect(toAssistantMessages({ ...initial, items: [commentary] })).toMatchObject([
    { id: "c1", content: [{ type: "reasoning", text: "Checking supplier invoices." }] },
  ]);
  const interaction = { presentation: "p1", component: "choice", action: "choose", label: "Approve" };
  expect(parseOwnerInteraction(ownerInteractionPrefix + JSON.stringify(interaction))).toEqual(interaction);
  expect(parseOwnerInteraction("Owner interaction: not json")).toBeNull();
  expect(parseOwnerInteraction("Approve")).toBeNull();
});

it("reads standard SSE frames across chunk boundaries", async () => {
  const input = new ReadableStream<Uint8Array>({ start(controller) {
    const encoder = new TextEncoder();
    for (const chunk of [": keepalive\r", "\ndata: {\r\nda", 'ta: "type":"agent.session.idle"}\r\n\r', "\n"]) {
      controller.enqueue(encoder.encode(chunk));
    }
    controller.close();
  } });
  const decoded = [];
  for await (const event of readConversationEvents(new Response(input))) decoded.push(event);
  expect(decoded).toEqual([{ type: "agent.session.idle" }]);
});
