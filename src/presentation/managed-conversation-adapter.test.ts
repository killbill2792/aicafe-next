import { expect, it } from "vitest";
import type { ConversationHistory, ConversationItem } from "../application/conversation-contract";
import { applyConversationEvent, readConversationEvents, toAssistantMessages } from "./managed-conversation-adapter";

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
    { id: "art-1", content: [{ type: "text", text: "Four found." }, { type: "generative-ui" }] },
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
