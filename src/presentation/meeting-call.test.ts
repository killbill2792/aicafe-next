import { expect, it, vi } from "vitest";
import type { ConversationHistory, ConversationMessage } from "../application/conversation-contract";
import { meetingReply, handoffQuotes, playablePrefix, hasWordBoundary } from "./meeting-call";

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
});

it("starts a confirmed clause before the rest of the sentence and preserves numbers", () => {
  const first = "With the invoice for $1,240.50 confirmed, ";
  expect(playablePrefix(first + "we can", false, "")).toBe(first);
  expect(playablePrefix("With the invoice for $1,240.", false, "")).toBe("");
});

it("does not end an incoming turn on the idle state retained from the previous snapshot", () => {
  const echo: ConversationHistory = { ...saved, items: [owner], latestTurn: { id: "prior", status: "completed" } };
  expect(meetingReply(echo, new Set(), content)).toMatchObject({ replies: [], done: false });
});

it("selects only played, eligible words of a referenced colleague", () => {
  const team = ["a", "b", "c", "new"].map(id => ({ id, name: id, role: "Custom" }));
  const heard = ["a", "b"].map(speaker => ({ speaker, text: speaker + " answer", name: speaker, audience: ["a", "b", "c"] }));
  expect(handoffQuotes(heard, "c", team, "a")).toEqual(["a — a answer"]);
  expect(handoffQuotes(heard, "c", team, "Fabricated success")).toEqual([]);
  expect(handoffQuotes(heard, "c", team, null)).toEqual([]);
  expect(handoffQuotes(heard, "new", team, "b")).toEqual([]);
  expect(handoffQuotes(heard, "c", team.slice(1), "a")).toEqual([]);
});

it("overlaps synthesis with the current stream while keeping audio, captions and completions in order", async () => {
  const { MeetingAudio } = await import("./meeting-audio");
  const prepared: string[] = [], visible: string[] = [], heard: string[] = [];
  const sources: Array<AudioBufferSourceNode> = [];
  let release!: () => void;
  const first = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(2));
      release = () => controller.close();
    },
  });
  const context = {
    currentTime: 0,
    createBuffer: () => ({ getChannelData: () => new Float32Array(1), duration: 1 }),
    createBufferSource: () => {
      const source = Object.assign(new EventTarget(), { connect() {}, start() {}, stop() {} }) as unknown as AudioBufferSourceNode;
      sources.push(source);
      return source;
    },
  };
  const audio = new MeetingAudio(context as unknown as AudioContext, async body => {
    prepared.push(String(body.text));
    return new Response(prepared.length === 1 ? first : new Uint8Array(2));
  });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const speaking = audio.speak("a", "First. Second.", new AbortController().signal,
    phrase => { if (phrase) visible.push(phrase); }, phrase => heard.push(phrase));
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(prepared).toEqual(["First.", "Second."]);
    expect(visible).toEqual(["First."]);
    expect(heard).toEqual([]);
    release();
    await speaking;
    expect(visible).toEqual(["First."]);
    context.currentTime = 1;
    const end = new Event("ended");
    sources[0].onended?.(end);
    sources[0].dispatchEvent(end);
    expect(visible).toEqual(["First.", "Second."]);
    expect(heard).toEqual(["First."]);
  } finally {
    audio.stop();
    vi.unstubAllGlobals();
  }
});

it("reserves early preparation for a word boundary, even with a one-letter name", () => {
  expect(hasWordBoundary("M")).toBe(false);
  expect(hasWordBoundary("Ma")).toBe(false);
  expect(hasWordBoundary("Maya,")).toBe(true);
  expect(hasWordBoundary("Q ")).toBe(true);
  expect(hasWordBoundary("مها هل")).toBe(true);
});
