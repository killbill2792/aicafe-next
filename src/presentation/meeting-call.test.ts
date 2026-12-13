import { expect, it } from "vitest";
import type { ConversationHistory, ConversationMessage } from "../application/conversation-contract";
import { meetingReply } from "./meeting-call";
import { spokenText } from "./meeting-audio";

const content = [{ type: "input_text" as const, text: "Any update?" }];
const owner: ConversationMessage = { id: "in", type: "message", turn_id: "turn", status: "completed", role: "user", phase: null, content };
const reply: ConversationMessage = { ...owner, id: "out", role: "assistant", content: [{ type: "output_text", text: "Checking." }] };
const saved: ConversationHistory = { status: "idle", artifacts: [], items: [
  { ...owner, id: "old" }, { ...reply, id: "private" }, owner,
  { ...reply, id: "child", turn_id: "delegated" }, { ...reply, id: "trace", phase: "commentary" }, reply,
] };

it("only speaks the matching root response, even with identical earlier input and subagent output", () => {
  expect(meetingReply(saved, new Set(["old"]), content)?.replies.map(r => r.id)).toEqual(["out"]);
  expect(meetingReply(saved, new Set(["old", "in"]), content)).toBeUndefined();
});

it("only attributes peer speech to a confirmed reply to this turn's native coworker message", () => {
  const sent = { messageId: "msg", senderId: "a", senderName: "A", recipientId: "b", recipientName: "B", message: "Update?", status: "delivered" as const };
  const incoming = { ...sent, messageId: "answer", senderId: "b", recipientId: "a", replyTo: sent.messageId, message: "Here it is." };
  const history: ConversationHistory = { ...saved, items: [
    owner, { type: "mcp_call", id: "send", turn_id: "turn", status: "completed", colleague: sent },
    { ...owner, id: "other", colleague: { ...incoming, senderId: "c" } },
    { ...owner, id: "delivered", colleague: incoming },
  ] };
  expect(meetingReply(history, new Set(), content)?.replies).toEqual([
    { id: "delivered", employee: "b", text: "Here it is.", complete: true },
  ]);
});

it("preserves the employee's words if the voice model changes an amount or claims an effect", () => {
  expect(spokenText("Awaiting approval for $1.50", "Sent $150")).toBe("Awaiting approval for $1.50");
});
