import { expect, it } from "vitest";
import type { ConversationHistory, ConversationMessage } from "../application/conversation-contract";
import { meetingReply, handoffQuotes, playablePrefix } from "./meeting-call";
import { selectHandoff } from "./meeting-audio";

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

it("streams stable sentences only from the matching native final answer", () => {
  const live = { ...reply, status: "in_progress" as const };
  const read = (phase: ConversationMessage["phase"]) => meetingReply({
    ...saved, status: "in_progress", items: [owner, { ...live, phase }],
  }, new Set(), content)?.replies;
  expect(read(null)).toEqual([]);
  expect(read("commentary")).toEqual([]);
  expect(read("final_answer")).toEqual([{ id: "out", text: "Checking.", complete: false }]);
  const first = playablePrefix("Sales rose. Costs are $1.2", false, "");
  expect(first).toBe("Sales rose. ");
  expect(playablePrefix("Sales rose. Costs are $1.29", false, first)).toBe(first);
  expect(playablePrefix("Sales rose. Costs are $1.29", true, first).slice(first.length)).toBe("Costs are $1.29");
  expect(playablePrefix("Sales", false, first)).toBe(first);
  expect(() => playablePrefix("Correction.", true, first)).toThrow("revised");
});

it("passes only attributed words heard with the recipient present, excluding revoked speakers", () => {
  const team = ["a", "b", "c", "new"].map(id => ({ id, name: id, role: "Custom" }));
  const voice = (speaker: string, text: string) => ({ speaker, name: speaker, text, audience: ["a", "b", "c"] });
  const heard = [voice("a", "Opening."), voice("b", "Sales fell."), voice("a", "Awaiting approval for $1.50")];
  const quotes = handoffQuotes(heard, "c", team);
  expect(quotes).toEqual(["b — Sales fell.", "a — Awaiting approval for $1.50"]);
  expect(handoffQuotes(heard, "new", team)).toEqual([]);
  expect(handoffQuotes(heard, "a", team)).toEqual([]);
  expect(handoffQuotes(heard, "c", team.slice(1))).toEqual(["b — Sales fell."]);
  expect(selectHandoff(quotes, "b — Sales fell.")).toBe(quotes[0]);
  expect(selectHandoff(quotes, "a — Sent $150")).toBe(quotes[1]);
});
