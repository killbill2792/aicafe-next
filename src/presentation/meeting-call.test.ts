import { expect, it, vi } from "vitest";
import type { ConversationHistory, ConversationMessage } from "../application/conversation-contract";
import { appendMeetingFrame, MeetingCall, meetingReply, handoffQuotes, playablePrefix, hasWordBoundary } from "./meeting-call";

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


const team = [{ id: "a", name: "Río", role: "Buyer" }, { id: "b", name: "Sage", role: "Partner" }];
function fixture() {
  vi.stubGlobal("AudioContext", class {});
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const update = vi.fn();
  const start = vi.fn(async () => "session");
  const transport = vi.fn(async () => new Response('data: {"type":"managed"}\n\n'));
  const call = new MeetingCall(transport, { startConversation: start, refreshCatalog: vi.fn() }, update);
  const select = vi.fn(async (text: string): Promise<{participants: typeof team; floor: string; reference?: string | null}> =>
    ({ participants: team, floor: text.startsWith("Sage") ? "b" : "a" }));
  const state = Object.assign(call as object, { participants: team, expires: Date.now()+1800000, select,
    openConversation: vi.fn(async () => { throw Error("fixture ends after submission"); }) }) as unknown as {
    respond(text: string, automatic?: boolean): Promise<void>; interrupt(): void; pending: string; segments: Map<string, string>; prepare(): void;
    post: ReturnType<typeof vi.fn>; discardSpeech(): void;
  };
  return { state, start, update, select, transport };
}

it("retains an isolated roster name through the next pause and sends exactly one complete question", async () => {
  const { state, start } = fixture();
  try {
    await state.respond("RÍO,");
    expect(start).not.toHaveBeenCalled();
    await state.respond("How many deliveries?");
    expect(start).toHaveBeenCalledExactlyOnceWith("a", [{ type: "input_text", text: "RÍO, How many deliveries?" }]);
  } finally { vi.unstubAllGlobals(); }
});

it("expires a hold and never relays it to the next employee, even before expiry", async () => {
  vi.useFakeTimers();
  const { state, start, select, update } = fixture();
  try {
    select.mockResolvedValueOnce({ participants: team, floor: "hold" });
    await state.respond("What was the delivery code?");
    await vi.advanceTimersByTimeAsync(2500);
    expect(state.pending).toBe("");
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringMatching(/repeat/i) }));
    await state.respond("Río");
    await state.respond("Sage, how much?");
    expect(start).toHaveBeenCalledExactlyOnceWith("b", [{ type: "input_text", text: "Sage, how much?" }]);
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it("starts a new employee's read before finalization without sending interim words", async () => {
  const { state, start, select } = fixture();
  try {
    select.mockResolvedValueOnce({ participants: team, floor: "hold" });
    state.post = vi.fn(async () => new Response());
    state.segments.set("partial", "Río, how many");
    state.prepare();
    await Promise.resolve();
    await Promise.resolve();
    expect(state.post).toHaveBeenCalledWith({ operation: "prepare", employee: "a" }, expect.any(AbortSignal));
    expect(start).not.toHaveBeenCalled();
    state.discardSpeech();
    expect(state.post.mock.calls[0][1].aborted).toBe(true);
  } finally { vi.unstubAllGlobals(); }
});

it("only considers completed, visible progress from the selected active root", () => {
  const update = { ...reply, phase: "commentary" as const };
  const updates = (status: ConversationHistory["status"], item: ConversationMessage) =>
    meetingReply({ ...saved, status, items: [owner, item] }, new Set(), content)?.replies;
  expect(updates("in_progress", update)).toMatchObject([{ id: "out", progress: true, text: "Checking." }]);
  expect(updates("idle", update)).toEqual([]);
  expect(updates("in_progress", { ...update, status: "in_progress" })).toEqual([]);
  expect(updates("in_progress", { ...update, turn_id: "other" })).toEqual([]);
});

it("uses one exact pause prediction and never submits a Mini answer to managed chat", async () => {
  const { state, transport, start } = fixture();
  const speak = vi.fn(async () => {});
  Object.assign(state, { audio: { speak, drain: async () => {} } });
  try {
    transport.mockImplementation(async () => new Response('data: {"type":"speech","id":"a","text":"Four.","complete":true}\n\ndata: {"type":"done"}\n\n'));
    state.segments.set("partial", "Río, how many?");
    state.prepare();
    const answer = state.respond("Río, how many?", true);
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
    expect(speak).not.toHaveBeenCalled();
    await answer;
    expect(speak).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(start).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it("drops an obsolete Mini draft and hands off only the confirmed owner request", async () => {
  const { state, transport, start } = fixture();
  try {
    state.segments.set("partial", "Río, save this");
    Object.assign(state, { audio: { stop: vi.fn() } });
    state.prepare();
    const pending = state.respond("Río, save this", true);
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
    state.interrupt();
    await state.respond("Sage, schedule my review");
    await pending;
    expect(start).toHaveBeenCalledExactlyOnceWith("b", [{ type: "input_text", text: "Sage, schedule my review" }]);
  } finally { vi.unstubAllGlobals(); }
});

it("sends each microphone frame immediately through a long pause and substitutes silence on mute", () => {
  const send = vi.fn();
  for (let i = 0; i < 625; i++) {
    const frame = Uint16Array.of(i);
    appendMeetingFrame({ send }, frame.buffer, false);
    expect(send).toHaveBeenCalledTimes(i + 1);
    expect(JSON.parse(send.mock.lastCall![0])).toEqual({ type: "input_audio_buffer.append",
      audio: btoa(String.fromCharCode(...new Uint8Array(frame.buffer))) });
  }
  appendMeetingFrame({ send }, Uint16Array.of(42).buffer, true);
  expect(JSON.parse(send.mock.lastCall![0]).audio).toBe("AAA=");
});

it.each([false, true])("plays the stockroom update once after selection and quotes only the final question (automatic %s)", async automatic => {
  const { state, transport } = fixture();
  const heard: { text: string }[] = [];
  const speak = vi.fn(async (_id, text, _signal, cue, finish) => {
    const token = {};
    cue(text, token);
    finish(text, token);
  });
  Object.assign(state, { heard, audio: { speak, drain: async () => {} } });
  const progress = { type: "speech", id: "stock", text: "I’ll check the stockroom.", complete: true, progress: true };
  const answer = { type: "speech", id: "answer", text: "What was the last count?", complete: true };
  try {
    const events = [{ ...progress, complete: false }, progress, { ...progress, id: "another" }, answer, { type: "done" }];
    transport.mockImplementation(async () => new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("")));
    await state.respond("Río, how many cups?", automatic);
    expect(speak.mock.calls.map(args => args[1])).toEqual([progress.text, answer.text]);
    expect(heard.map(h => h.text)).toEqual([answer.text]);
  } finally { vi.unstubAllGlobals(); }
});

it.each(["Río, actually today", "Sage, check yesterday", "Río, do not check yesterday"])(
  "waits for speech end to draft and cancels it on correction to %s", async final => {
    vi.useFakeTimers();
    const { state, start } = fixture();
    const speak = vi.fn(async () => {});
    Object.assign(state, { audio: { speak, stop: vi.fn(), drain: async () => {} } });
    state.post = vi.fn(async body => new Response([
      { type: "speech", id: "m", complete: true, text: body.draft ? "Old count." : "Current answer." }, { type: "done" },
    ].map(e => "data: " + JSON.stringify(e) + "\n\n").join("")));
    try {
      state.segments.set("p", "Río, check");
      state.prepare();
      await vi.advanceTimersByTimeAsync(100);
      state.segments.set("p", "Río, check yesterday");
      state.prepare();
      await vi.advanceTimersByTimeAsync(500);
      expect(state.post.mock.calls.some(([b]) => b.operation === "turn")).toBe(false);
      const pending = state.respond("Río, check yesterday", true);
      await vi.advanceTimersByTimeAsync(200);
      const drafts = state.post.mock.calls.filter(([b]) => b.draft);
      expect(drafts).toHaveLength(1);
      expect(drafts[0][0].text).toBe("Río, check yesterday");
      expect(speak).not.toHaveBeenCalled();
      state.interrupt();
      await vi.advanceTimersByTimeAsync(200);
      await pending;
      expect(speak).not.toHaveBeenCalled();
      expect(drafts[0][1].aborted).toBe(true);
      await state.respond(final);
      expect(state.post.mock.calls.at(-1)![0]).toMatchObject({ draft: false, text: final,
        employee: final.startsWith("Sage") ? "b" : "a" });
      expect(speak).toHaveBeenCalledExactlyOnceWith(expect.any(String), "Current answer.", expect.any(AbortSignal),
        expect.any(Function), expect.any(Function), expect.any(Object));
      expect(start).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

it.each(["confirm", "failed", "done"])("keeps a complete prediction silent until %s and only reuses success", async terminal => {
  const { state, start } = fixture();
  const speak = vi.fn(async () => {});
  Object.assign(state, { audio: { speak, drain: async () => {} } });
  const text = "Río, remember this";
  state.post = vi.fn(async body => new Response([
    { type: "speech", id: "m", complete: true, text: body.draft ? "Predicted." : "Verified." },
    { type: body.draft ? terminal : "done" },
  ].map(e => "data: " + JSON.stringify(e) + "\n\n").join("")));
  try {
    state.segments.set("p", text);
    state.prepare();
    await state.respond(text, true);
    expect(state.post.mock.calls.filter(([b]) => b.operation === "turn").map(([b]) => b.draft)).toEqual(terminal === "done" ? [true] : [true, false]);
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0]).toContain(terminal === "done" ? "Predicted." : "Verified.");
    expect(start).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it.each([false, true])("clears discarded speech after the last commit and before detection resumes (still muted %s)", async stillMuted => {
  class Socket {
    static OPEN = 1;
    readyState = Socket.OPEN;
    send = vi.fn();
    onmessage?: (e: { data: string }) => void;
    complete(item_id: string) {
      this.onmessage?.({ data: JSON.stringify({ item_id, transcript: "Ignore this", type: "conversation.item.input_audio_transcription.completed" }) });
    }
  }
  vi.stubGlobal("WebSocket", Socket);
  const { state, start, select } = fixture();
  const detector = { pause: vi.fn(), start: vi.fn(async () => {}) };
  const call = Object.assign(state, { detector, commits: 2, speaking: true, post: vi.fn(async () => Response.json({ participants: team })) }) as unknown as {
    mute(): void; connect(reconnect: boolean): Promise<void>; socket: Socket;
  };
  try {
    await call.connect(false);
    state.segments.set("first", "Discard");
    call.mute();
    if (!stillMuted) call.mute();
    call.socket.complete("first");
    call.socket.complete("first");
    expect(detector.start).not.toHaveBeenCalled();
    expect(call.socket.send).not.toHaveBeenCalled();
    call.socket.complete("second");
    expect(call.socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "input_audio_buffer.clear" }));
    if (stillMuted) {
      expect(detector.start).not.toHaveBeenCalled();
      call.mute();
    }
    expect(detector.start).toHaveBeenCalledOnce();
    expect(call.socket.send).toHaveBeenCalledBefore(detector.start);
    expect(select).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it("joins a resumed question after an automatic final without submitting the opening fact", async () => {
  vi.useFakeTimers();
  const { state, start, select } = fixture();
  Object.assign(state, { audio: { stop: vi.fn() } });
  try {
    const first = state.respond("Río, we had forty at noon.", true);
    await vi.advanceTimersByTimeAsync(248);
    expect(select).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    state.interrupt();
    const second = state.respond("How many more to reach sixty?", true);
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([first, second]);
    expect(start).toHaveBeenCalledExactlyOnceWith("a", [{ type: "input_text", text: "Río, we had forty at noon. How many more to reach sixty?" }]);
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it.each([false, true])("keeps heard quantities as quotes in one managed request unless skipped (%s)", async skipContext => {
  const { state, start } = fixture();
  const speak = vi.fn(async (_id, text, _signal, cue, finish) => {
    const token = {};
    cue(text, token);
    finish(text, token);
  });
  Object.assign(state, { audio: { speak, drain: async () => {} } });
  const events = [
    { type: "speech", id: "progress", text: "Let me check.", complete: true, progress: true },
    { type: "speech", id: "answer", text: "Twenty more cups.", complete: true },
    { type: "done" },
  ];
  state.post = vi.fn()
    .mockResolvedValueOnce(new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("")))
    .mockResolvedValueOnce(new Response('data: {"type":"managed"}\n\n'));
  try {
    const earlier = "Río, we counted forty cups. How many more to reach sixty?";
    const current = "Río, remind me tomorrow to buy that many cups.";
    await state.respond(earlier);
    expect(start).not.toHaveBeenCalled();
    Object.assign(state, { skipContext });
    await state.respond(current);
    const text = skipContext ? current : "> Owner — " + earlier + "\n> Río — Twenty more cups.\n\n" + current;
    expect(state.post.mock.calls[1][0].text).toBe(text);
    expect(start).toHaveBeenCalledExactlyOnceWith("a", [{ type: "input_text", text }]);
  } finally { vi.unstubAllGlobals(); }
});

it("keeps confirmed facts through a failed answer and a follow-up, isolated by employee and context toggle", async () => {
  const { state } = fixture();
  const turns: string[] = [];
  state.post = vi.fn(async body => {
    turns.push(body.text);
    return new Response('data: {"type":"failed"}\n\n');
  });
  try {
    await state.respond("Río, the target is sixty.");
    await state.respond("We counted forty.");
    await state.respond("How many more?");
    expect(turns[2]).toBe("> Owner — Río, the target is sixty.\n> Owner — We counted forty.\n\nHow many more?");
    await state.respond("Sage, what time is it?");
    expect(turns[3]).toBe("Sage, what time is it?");
    Object.assign(state, { skipContext: true });
    await state.respond("Start over.");
    expect(turns[4]).toBe("Start over.");
  } finally { vi.unstubAllGlobals(); }
});

it.each(["", "."])("asks for a repeat after a wordless final %j without assigning the prior speaker", async final => {
  const { state, start, select, update } = fixture();
  Object.assign(state, { previous: "b" });
  try {
    await state.respond(final);
    expect(select).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringMatching(/repeat/i) }));
  } finally { vi.unstubAllGlobals(); }
});

it("cancels the automatic resumption window on mute, even after a fast floor selection", async () => {
  vi.useFakeTimers();
  const { state, start, select, transport } = fixture();
  try {
    const pending = state.respond("Río, send the update.", true);
    await vi.advanceTimersByTimeAsync(100);
    expect(select).toHaveBeenCalledOnce();
    state.discardSpeech();
    await vi.advanceTimersByTimeAsync(500);
    await pending;
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      body: expect.stringContaining('"draft":true'), signal: expect.objectContaining({ aborted: true }),
    }));
    expect(start).not.toHaveBeenCalled();
    expect(state.pending).toBe("");
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it("starts a silent read at the boundary even with a previous speaker and a pending Decisions request", async () => {
  const { state, select } = fixture();
  const speak = vi.fn(async () => {});
  Object.assign(state, { heard: [{ speaker: "b", audience: ["a"], name: "Sage", text: "Unrelated." }],
    exchanges: new Map([["a", [{ name: "Owner", text: "Sales on Monday?" }]]]),
    audio: { speak, drain: async () => {} } });
  const decision = Promise.withResolvers<{ participants: typeof team; floor: string; reference: null }>();
  select.mockReturnValueOnce(decision.promise);
  state.post = vi.fn(async () => new Response('data: {"type":"speech","id":"a","text":"Four.","complete":true}\n\ndata: {"type":"done"}\n\n'));
  try {
    const text = "Río, what about the next day?";
    const answer = state.respond(text, true);
    await Promise.resolve();
    const turns = () => state.post.mock.calls.filter(([b]) => b.operation === "turn");
    expect(turns()).toHaveLength(1);
    expect(turns()[0][0]).toMatchObject({ draft: true, text: expect.stringContaining("Sales on Monday?") });
    expect(turns()[0][0].text).not.toContain("Unrelated.");
    expect(speak).not.toHaveBeenCalled();
    decision.resolve({ participants: team, floor: "a", reference: null });
    await answer;
    expect(speak).toHaveBeenCalledTimes(1);
    expect(turns()).toHaveLength(1);
  } finally { vi.unstubAllGlobals(); }
});

it("discards a named draft when Decisions selects an earlier colleague quote", async () => {
  const { state, select } = fixture();
  const speak = vi.fn(async () => {});
  Object.assign(state, { heard: [{ speaker: "b", audience: ["a"], name: "Sage", text: "Six." }],
    audio: { speak, drain: async () => {} } });
  select.mockResolvedValueOnce({ participants: team, floor: "a", reference: "b" });
  state.post = vi.fn(async body => new Response([
    { type: "speech", id: "m", complete: true, text: body.draft ? "Guess." : "Six." }, { type: "done" },
  ].map(e => "data: " + JSON.stringify(e) + "\n\n").join("")));
  try {
    await state.respond("Río, what was Sage’s estimate?", true);
    expect(state.post.mock.calls.map(([b]) => b.draft)).toEqual([true, false]);
    expect(state.post.mock.calls[0][1].aborted).toBe(true);
    expect(state.post.mock.calls[1][0].text).toContain("Sage — Six.");
    expect(speak).toHaveBeenCalledOnce();
    expect(speak.mock.calls[0]).toContain("Six.");
  } finally { vi.unstubAllGlobals(); }
});

it.each(["resumed", "misfire", "mute"])("waits for Silero to resolve speech already starting at the end of the pause (%s)", async outcome => {
  vi.useFakeTimers();
  const { state, start } = fixture();
  const onset = Promise.withResolvers<void>();
  Object.assign(state, { audio: { stop: vi.fn() } });
  try {
    const first = state.respond("Río, we counted forty at noon.", true);
    await vi.advanceTimersByTimeAsync(285);
    Object.assign(state, { onset });
    await vi.advanceTimersByTimeAsync(64);
    expect(start).not.toHaveBeenCalled();
    if (outcome === "resumed") state.interrupt();
    if (outcome === "mute") state.discardSpeech();
    if (outcome === "misfire") onset.resolve();
    await first;
    if (outcome === "resumed") {
      await state.respond("How many more to reach sixty?");
      expect(start).toHaveBeenCalledExactlyOnceWith("a", [{ type: "input_text", text: "Río, we counted forty at noon. How many more to reach sixty?" }]);
    } else if (outcome === "misfire") expect(start).toHaveBeenCalledOnce();
    else expect(start).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it("allows fresh progress after a long gap and keeps repeated updates out of the answer", async () => {
  vi.useFakeTimers();
  const { state, transport } = fixture();
  const speak = vi.fn(async (_speaker: string, _text: string) => {});
  Object.assign(state, { audio: { speak, drain: async () => {} } });
  const progress = { type: "speech", text: "Checking.", complete: true, progress: true };
  const frames = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (data: object) => controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(data) + "\n\n"));
      send({ ...progress, id: "first" });
      send({ ...progress, id: "too-soon", text: "Still checking." });
      await new Promise(resolve => setTimeout(resolve, 9000));
      send({ ...progress, id: "duplicate" });
      send({ ...progress, id: "changed", text: "I found the invoice." });
      send({ type: "speech", id: "answer", complete: true, text: "Four boxes." });
      send({ type: "done" });
      controller.close();
    },
  });
  transport.mockImplementation(async () => new Response(frames));
  try {
    const pending = state.respond("Río, how many boxes?");
    await vi.advanceTimersByTimeAsync(9100);
    await pending;
    expect(speak.mock.calls.map(args => args[1])).toEqual(["Checking.", "I found the invoice.", "Four boxes."]);
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it("does not turn a colleague name into a quote when the source decision is empty", async () => {
  const { state, select } = fixture();
  Object.assign(state, { heard: [{ speaker: "b", audience: ["a"], name: "Sage", text: "Six." }],
    audio: { speak: vi.fn(), drain: async () => {} } });
  select.mockResolvedValueOnce({ participants: team, floor: "a", reference: null });
  state.post = vi.fn(async () => new Response('data: {"type":"done"}\n\n'));
  try {
    const request = "Río, when is Sage back?";
    await state.respond(request);
    expect(state.post.mock.calls[0][0].text).toBe(request);
  } finally { vi.unstubAllGlobals(); }
});

it("shows only an authorized voice failure as text and never marks it as played", async () => {
  const { MeetingAudio, meetingTransport } = await import("./meeting-audio");
  const revoked = vi.fn();
  const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
    JSON.parse(String(init?.body)).operation === "checkDelivery" ? new Response(null, { status: 204 }) :
      Response.json({ code: "voice_unavailable" }, { status: 503 }));
  const audio = new MeetingAudio({} as AudioContext, meetingTransport(fetch, revoked));
  const cue = vi.fn(), heard = vi.fn();
  const read = () => audio.speak("lead", "The total is $73. Next day, $126.", new AbortController().signal, cue, heard);
  expect(await read()).toBe("The total is $73. Next day, $126.");
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).operation))
    .toEqual(["speak", "checkDelivery", "checkDelivery"]);
  fetch.mockResolvedValueOnce(Response.json({ error: "No access." }, { status: 403 }));
  await expect(read()).rejects.toThrow();
  expect(revoked).toHaveBeenCalledOnce();
  fetch.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  await expect(read()).rejects.toThrow();
  expect(heard).not.toHaveBeenCalled();
  expect(cue).not.toHaveBeenCalled();
});

it.each(["interrupted", "reconnected", "quiet", "answer", "ended"])("opens once with the verified lead and yields on %s", async scenario => {
  vi.useFakeTimers();
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onopen?: () => void;
    onclose?: () => void;
    close = vi.fn();
  }
  vi.stubGlobal("WebSocket", Socket);
  const { state, start, update } = fixture();
  const speak = vi.fn(async (_id, text, _signal, cue, finish) => {
    const token = {};
    cue(text, token);
    finish(text, token);
  });
  const post = vi.fn(async body => {
    if (body.operation === "listen") return Response.json({ participants: team, lead: "b" });
    if (body.operation === "brief") return new Response('data: {"type":"speech","id":"m","text":"One priority.","complete":true}\n\ndata: {"type":"done"}\n\n');
    return new Response('data: {"type":"done"}\n\n');
  });
  const call = Object.assign(state, { post, audio: { speak, stop: vi.fn(), drain: async () => {}, close: vi.fn() } }) as unknown as {
    connect(reconnect: boolean): Promise<void>; socket: Socket; close(): void; heard: unknown[];
  };
  try {
    await call.connect(true);
    call.socket.onopen!();
    await vi.advanceTimersByTimeAsync(0);
    expect(speak.mock.calls[0][0]).toBe("b");
    expect(speak.mock.calls[0][1]).toMatch(/ready for a quick brief/i);
    expect(call.heard).toEqual([]);
    if (scenario === "interrupted") state.interrupt();
    if (scenario === "ended") call.close();
    if (scenario === "reconnected") {
      call.socket.onclose!();
      await vi.advanceTimersByTimeAsync(0);
      call.socket.onopen!();
    }
    if (scenario === "answer") {
      Object.assign(state, { select: async () => ({ participants: team, floor: "b" }) });
      state.interrupt();
      await state.respond("Yes");
      const turn = post.mock.calls.find(([b]) => b.operation === "turn")![0];
      expect(turn.text).toMatch(/ready for a quick brief.*\n\nYes$/);
    }
    await vi.advanceTimersByTimeAsync(30000);
    const quiet = scenario === "quiet";
    expect(post.mock.calls.filter(([b]) => b.operation === "brief")).toHaveLength(quiet ? 1 : 0);
    expect(speak).toHaveBeenCalledTimes(quiet ? 2 : 1);
    expect(start).not.toHaveBeenCalled();
    expect(update.mock.calls.some(([s]) => s.captions?.some((c: {self: boolean}) => c.self))).toBe(scenario === "answer");
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it.each(["end", "abort", "blocked", "remote"])("uses only an on-device voice during an authorized outage and respects %s", async outcome => {
  const { MeetingAudio, meetingTransport } = await import("./meeting-audio");
  const voice = { name: "Device", lang: "en-US", localService: true };
  const synth = { speak: vi.fn(), cancel: vi.fn(), getVoices: () => [
    { name: "Network", lang: "en-US", localService: false }, ...(outcome === "remote" ? [] : [voice]),
  ] };
  vi.useFakeTimers();
  vi.stubGlobal("window", { speechSynthesis: synth, setTimeout, clearTimeout });
  vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
  try {
    const fallback = vi.fn(async (_url: string, init?: RequestInit) =>
      JSON.parse(String(init?.body)).operation === "checkDelivery" ? new Response(null, { status: 204 }) :
        Response.json({ code: "voice_unavailable" }, { status: 503 }));
    const audio = new MeetingAudio({} as AudioContext, meetingTransport(fallback, vi.fn()));
    const controller = new AbortController();
    const cue = vi.fn(), heard = vi.fn();
    const result = audio.speak("lead", "Welcome.", controller.signal, cue, heard);
    await vi.advanceTimersByTimeAsync(0);
    if (outcome === "remote") {
      expect(await result).toBe("Welcome.");
      expect(synth.speak).not.toHaveBeenCalled();
      return;
    }
    expect(synth.speak).toHaveBeenCalledOnce();
    const u = synth.speak.mock.calls[0][0];
    expect(u.voice).toBe(voice);
    expect(cue).not.toHaveBeenCalled();
    if (outcome === "blocked") {
      await vi.advanceTimersByTimeAsync(2500);
      expect(await result).toBe("Welcome.");
      expect(synth.cancel).toHaveBeenCalledOnce();
      return;
    }
    u.onstart();
    expect(cue.mock.calls[0][0]).toBe("Welcome.");
    expect(heard).not.toHaveBeenCalled();
    const late = u.onend;
    if (outcome === "abort") {
      controller.abort();
      late();
      await expect(result).rejects.toThrow();
      expect(synth.cancel).toHaveBeenCalledOnce();
      expect(heard).not.toHaveBeenCalled();
    } else {
      u.onend();
      expect(await result).toBeUndefined();
      expect(heard).toHaveBeenCalledExactlyOnceWith("Welcome.", cue.mock.calls[0][1]);
    }
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it("reveals only played Chatterbox words and stops timed captions on interruption", async () => {
  const { MeetingAudio } = await import("./meeting-audio");
  vi.useFakeTimers();
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const source = Object.assign(new EventTarget(), { connect() {}, start() {}, stop: vi.fn() });
  const context = {
    currentTime: 0,
    decodeAudioData: async () => ({ duration: 0.8 }),
    createBufferSource: () => source,
  };
  const audio = new MeetingAudio(context as unknown as AudioContext, async () =>
    new Response(new Uint8Array(50), { headers: { "Content-Type": "audio/wav", "X-AICafe-Word-Ends": "[250,600]" } }));
  const cue = vi.fn(), heard = vi.fn();
  const controller = new AbortController();
  try {
    await audio.speak("a", "Hello, team.", controller.signal, cue, heard);
    expect(cue).toHaveBeenLastCalledWith("", expect.any(Object), undefined, true);
    context.currentTime = 0.26;
    await vi.advanceTimersByTimeAsync(260);
    expect(cue).toHaveBeenLastCalledWith("Hello,", expect.any(Object), undefined, true);
    controller.abort();
    audio.stop();
    context.currentTime = 1;
    source.dispatchEvent(new Event("ended"));
    await vi.runAllTimersAsync();
    expect(source.stop).toHaveBeenCalled();
    expect(cue).toHaveBeenCalledTimes(2);
    expect(heard).not.toHaveBeenCalled();
  } finally {
    audio.stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("waits through an unfinished phrase and invalidates a late turn decision when speech resumes", async () => {
  vi.useFakeTimers();
  try {
    const { state: call } = fixture();
    vi.stubGlobal("WebSocket", { OPEN: 1 });
    const answer = Promise.withResolvers<boolean>();
    const send = vi.fn();
    const state = Object.assign(call, {
      socket: { readyState: 1, send }, speaking: true,
      smartTurn: { predict: vi.fn().mockResolvedValueOnce(false).mockReturnValueOnce(answer.promise) },
    }) as unknown as { endOfSpeech: (audio: Float32Array) => Promise<void>; cancelTurnPause: () => void; commit: () => void };
    await state.endOfSpeech(Float32Array.of(0.2));
    expect(send).not.toHaveBeenCalled();
    state.cancelTurnPause();
    await vi.advanceTimersByTimeAsync(700);
    expect(send).not.toHaveBeenCalled();

    const thinking = state.endOfSpeech(Float32Array.of(0.4));
    state.cancelTurnPause();
    answer.resolve(true);
    await thinking;
    expect(send).not.toHaveBeenCalled();
    state.commit();
    expect(send).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("keeps authorized text readable when the browser cannot decode Chatterbox audio", async () => {
  const { MeetingAudio } = await import("./meeting-audio");
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const context = { decodeAudioData: async () => { throw new Error("Undecodable audio"); } };
  const audio = new MeetingAudio(context as unknown as AudioContext, async body =>
    body.operation === "checkDelivery" ? new Response(null, { status: 204 }) :
      new Response(new Uint8Array(50), { headers: { "Content-Type": "audio/wav" } }));
  const cue = vi.fn(), heard = vi.fn();
  try {
    await expect(audio.speak("a", "Hello, team.", new AbortController().signal, cue, heard)).resolves.toBe("Hello, team.");
    expect(cue).not.toHaveBeenCalled();
    expect(heard).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("stops the device fallback before the next phrase when employee access is revoked", async () => {
  const { MeetingAudio, meetingTransport } = await import("./meeting-audio");
  type Utterance = { text: string; onstart(): void; onend(): void };
  const spoken = vi.fn<(line: Utterance) => void>();
  const synth = { speak: spoken, cancel: vi.fn(), getVoices: () => [{ lang: "en-US", localService: true }] };
  vi.stubGlobal("window", { speechSynthesis: synth, setTimeout, clearTimeout });
  vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
  let allowed = true;
  const revoked = vi.fn();
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    const { operation } = JSON.parse(String(init?.body));
    if (operation === "speak") return Response.json({ code: "voice_unavailable" }, { status: 503 });
    return new Response(null, { status: allowed ? 204 : 403 });
  });
  const cue = vi.fn(), heard = vi.fn();
  const audio = new MeetingAudio({} as AudioContext, meetingTransport(fetch, revoked));
  try {
    const result = audio.speak("lead", "First phrase. Second phrase.", new AbortController().signal, cue, heard);
    const failed = expect(result).rejects.toThrow("Meeting service unavailable");
    await vi.waitFor(() => expect(spoken).toHaveBeenCalledOnce());
    const [line] = spoken.mock.calls[0];
    line.onstart();
    allowed = false;
    line.onend();
    await failed;
    expect(spoken.mock.calls.map(([utterance]) => utterance.text)).toEqual(["First phrase."]);
    expect(heard).toHaveBeenCalledOnce();
    expect(revoked).toHaveBeenCalledOnce();
    expect(JSON.stringify(cue.mock.calls)).not.toContain("Second phrase");
  } finally { vi.unstubAllGlobals(); }
});

it("reads during speech, cancels on a correction and only plays the matching final draft", async () => {
  vi.useFakeTimers();
  const { state, start } = fixture();
  const speak = vi.fn(async () => undefined);
  const post = vi.fn(async (body: { operation: string; draft?: boolean; text?: string }, _signal: AbortSignal) => {
    if (body.operation === "prepare") return new Response(null, { status: 204 });
    const reply = body.text?.includes("yesterday") ? "Yesterday was $126." : "Today was $73.";
    return new Response('data: ' + JSON.stringify({ type: "speech", id: "draft", text: reply, complete: true }) +
      '\n\ndata: {"type":"done"}\n\n');
  });
  Object.assign(state, { speaking: true, post, audio: { speak, drain: async () => {} } });
  const first = "Río, check today’s sales";
  const final = "Río, check today’s sales, actually yesterday’s";
  try {
    state.segments.set("partial", first);
    state.prepare();
    await vi.advanceTimersByTimeAsync(240);
    const call = post.mock.calls.find(([b]) => b.operation === "turn")!;
    expect(call?.[0]).toMatchObject({ draft: true, text: first });
    expect(speak).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();

    state.segments.set("partial", final);
    state.prepare();
    expect(call[1].aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(240);
    expect(post.mock.calls.filter(([b]) => b.operation === "turn").map(([b]) => b.text)).toEqual([first, final]);
    expect(speak).not.toHaveBeenCalled();
    Object.assign(state, { speaking: false });
    const settled = state.respond(final, true);
    await vi.advanceTimersByTimeAsync(320);
    await settled;
    expect(speak).toHaveBeenCalledOnce();
    expect(speak).toHaveBeenCalledWith("a", "Yesterday was $126.", expect.anything(), expect.anything(), expect.anything(), expect.anything());
    expect(post.mock.calls.filter(([b]) => b.operation === "turn")).toHaveLength(2);
    expect(start).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it("does not submit a proposed write from partial speech until the owner confirms the turn", async () => {
  vi.useFakeTimers();
  const { state, start } = fixture();
  const post = vi.fn(async (body: { operation: string; draft?: boolean }) => {
    if (body.operation === "prepare") return new Response(null, { status: 204 });
    return new Response('data: ' + JSON.stringify({ type: body.draft ? "confirm" : "done" }) + '\n\n');
  });
  Object.assign(state, { speaking: true, post });
  const request = "Río, remember the delivery code is 42";
  try {
    state.segments.set("partial", request);
    state.prepare();
    await vi.advanceTimersByTimeAsync(240);
    expect(post.mock.calls.filter(([b]) => b.operation === "turn").map(([b]) => b.draft)).toEqual([true]);
    expect(start).not.toHaveBeenCalled();
    Object.assign(state, { speaking: false });
    const confirmed = state.respond(request, true);
    await vi.advanceTimersByTimeAsync(320);
    await confirmed;
    expect(post.mock.calls.filter(([b]) => b.operation === "turn").map(([b]) => b.draft)).toEqual([true, false]);
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});
