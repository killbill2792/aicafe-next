import { generalManagerId } from "./workforce";
import * as realtime from "../ai/realtime-meeting";
import * as mcp from "../integration/business-mcp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { meetingRequest, spokenQuestion } from "./meeting";
import type { EvidenceDelivery } from "./workforce";

const owner = { businessId: crypto.randomUUID(), userId: crypto.randomUUID() };
const active = { id: crypto.randomUUID(), name: "Rio", role: "Custom", state: "active", agent_id: "private" };
const paused = { ...active, id: crypto.randomUUID(), state: "paused" };
const employees = vi.fn(async () => [active, paused]);
const membership = { authorize: vi.fn() };
const deliver = vi.fn(async (send: () => unknown) => send());
const workforce = {
  prepareConversation: vi.fn(async () => undefined),
  store: { employees, allEmployeeIds: async () => [paused.id, active.id], meetingClock: vi.fn(async () => ({ lease_ms: 30000, remaining_ms: 1800000, busy: true })) },
  withOwnerRead: (_: unknown, read: () => unknown) => read(),
  withEmployeeEvidence: (_: unknown, id: string, read: (e: typeof active, peer: unknown, release: EvidenceDelivery) => unknown) =>
    read(active, null, deliver as EvidenceDelivery),
};
vi.mock("./workforce", async original => ({
  ...await original<typeof import("./workforce")>(),
  configuredWorkforce: () => ({ membership, workforce }),
}));

const provider = vi.fn<typeof fetch>();
function request(body: object, headers: Record<string, string> = { authorization: "Bearer test" }) {
  return meetingRequest(new Request("https://cafe.test/api/workspace/meeting", {
    method: "POST", headers, body: JSON.stringify({ call: crypto.randomUUID(), ...body }),
  }));
}
beforeEach(() => {
  vi.clearAllMocks();
  provider.mockReset();
  vi.stubGlobal("fetch", provider);
  for (const name of ["OPENAI_API_KEY", "NVIDIA_API_KEY", "DOTWAVE_API_KEY"]) vi.stubEnv(name, "server-secret");
  vi.stubEnv("NVIDIA_TTS_ENDPOINT", "https://speech.fixture.test/v1/audio/synthesize_online");
  vi.stubEnv("VERCEL_ENV", "preview");
  membership.authorize.mockResolvedValue({ owner });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("rejects unauthenticated, staff, inactive participants and unavailable speech configuration", async () => {
  const body = { operation: "listen" };
  expect((await request(body, { authorization: "" })).status).toBe(401);
  membership.authorize.mockResolvedValueOnce("forbidden");
  expect((await request(body)).status).toBe(403);
  expect((await request({ operation: "speak", text: "Hello", employee: paused.id })).status).toBe(403);
  expect((await request({ operation: "speak", text: "x", employee: crypto.randomUUID() })).status).toBe(403);
  for (const endpoint of ["", "http://speech.fixture.test", "https://user:secret@speech.fixture.test"]) {
    vi.stubEnv("NVIDIA_TTS_ENDPOINT", endpoint);
    expect((await request(body)).status).toBe(403);
  }
  expect(provider).not.toHaveBeenCalled();
});

it("uses the configured NVIDIA speech URL on Vercel production for an authorized live call", async () => {
  const endpoint = "https://877104f7-e885-42b9-8de8-f6e4c6303969.invocation.api.nvcf.nvidia.com/v1/audio/synthesize_online";
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NVIDIA_TTS_ENDPOINT", endpoint);
  provider.mockResolvedValueOnce(new Response(Uint8Array.of(1, 2)));
  const response = await request({ operation: "speak", employee: active.id, text: "Testing the microphone." });
  expect(response.status).toBe(200);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(1, 2));
  expect(provider).toHaveBeenCalledExactlyOnceWith(endpoint, expect.objectContaining({ method: "POST" }));
});

it("allows each authorized owner without a designated café ID with a configured speech endpoint", async () => {
  vi.stubEnv("VERCEL_ENV", "production");
  const secondOwner = { businessId: crypto.randomUUID(), userId: crypto.randomUUID() };
  expect((await request({ operation: "usage" })).status).toBe(200);
  membership.authorize.mockResolvedValueOnce({ owner: secondOwner });
  expect((await request({ operation: "usage" })).status).toBe(200);
  expect(workforce.store.meetingClock).toHaveBeenCalledWith(undefined, owner, "usage", undefined);
  expect(workforce.store.meetingClock).toHaveBeenCalledWith(undefined, secondOwner, "usage", undefined);
  expect(provider).not.toHaveBeenCalled();
});

it("returns only one-use transcription credentials and active identities with explicit client commits", async () => {
  provider.mockResolvedValueOnce(Response.json({ value: "ephemeral", private: "hidden" }));
  const response = await request({ operation: "listen" });
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual({ value: "ephemeral", participants: [{ id: active.id, name: "Rio", role: "Custom" }] });
  const audio = provider.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).session.audio.input);
  expect(audio).toHaveLength(1);
  expect(audio[0].turn_detection).toBeNull();
  expect(audio[0].transcription.model).toBe("nemotron-asr-streaming");
});

it("only falls back to an account default when it confirms manual segmentation", async () => {
  for (const detection of [null, { type: "server_vad" }, undefined]) {
    provider.mockResolvedValueOnce(new Response(null, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ value: "one-use", session: { audio: { input: { turn_detection: detection } } } }));
    expect((await request({ operation: "listen" })).status).toBe(detection === null ? 200 : 503);
    expect(JSON.parse(String(provider.mock.calls.at(-1)?.[1]?.body)).session.audio.input.turn_detection).toBeUndefined();
  }
});

it("uses native choice and rechecks the roster after the decision", async () => {
  provider.mockResolvedValueOnce(Response.json({ answers: [{ type: "choice", choice: "Rio", confidence: 0.98 }] }));
  employees.mockResolvedValueOnce([active]).mockResolvedValueOnce([paused]);
  const response = await request({ operation: "floor", text: "Rio?" });
  expect(response.status).toBe(409);
  const body = JSON.parse(String(provider.mock.calls[0][1]?.body));
  expect(body.questions[0].choices.map((v: { value: string }) => v.value)).toEqual(["Rio", "quiet", "hold", "clarify"]);
});

it("keeps same-name speaker choices distinct across a roster reorder without sending internal IDs", async () => {
  const peer = { ...active, id: crypto.randomUUID(), role: "Mentor" };
  employees.mockResolvedValueOnce([active, peer]).mockResolvedValueOnce([peer, active]);
  provider.mockResolvedValueOnce(Response.json({ answers: [{ type: "choice", choice: "Rio (2)", confidence: 0.98 }] }));
  const response = await request({ operation: "floor", text: "Rio, can you coach me?" });
  expect((await response.json()).floor).toBe(peer.id);
  const body = JSON.parse(String(provider.mock.calls[0][1]?.body));
  expect(body.questions[0].choices.map((c: {value:string}) => c.value)).toEqual(["Rio (1)", "Rio (2)", "quiet", "hold", "clarify"]);
  expect(JSON.stringify(body)).not.toContain(peer.id);
  expect(JSON.stringify(body)).not.toContain(active.id);
});

it("returns an uncertain addressee to the owner without assigning anyone", async () => {
  provider.mockResolvedValueOnce(Response.json({ answers: [{ type: "choice", choice: "clarify", confidence: 0.98 }] }));
  const response = await request({ operation: "floor", text: "Ria, are we ready?" });
  expect(await response.json()).toEqual({ floor: "clarify" });
});

it("retires the blocking reference socket and omits a revoked source", async () => {
  expect((await request({ operation: "voice", employee: active.id })).status).toBe(400);
  const peer = { ...active, id: crypto.randomUUID(), name: "Sage" };
  employees.mockResolvedValueOnce([active, peer]).mockResolvedValueOnce([active]);
  provider.mockResolvedValueOnce(Response.json({ answers: [
    { type: "choice", choice: "Rio", confidence: 0.98 }, { type: "choice", choice: "Sage", confidence: 0.98 },
  ] }));
  const response = await request({ operation: "floor", text: "Rio?",
    contributions: [{ speaker: peer.id, text: "One." }, { speaker: active.id, text: "Two." }] });
  expect(await response.json()).toMatchObject({ floor: active.id, reference: null });
});

it("orders every audio chunk with employee revocation and cancels the upstream reader", async () => {
  const cancel = vi.fn();
  provider.mockResolvedValueOnce(new Response(new ReadableStream({
    pull(controller) { controller.enqueue(Uint8Array.of(1, 2)); }, cancel,
  })));
  const response = await request({ operation: "speak", employee: active.id, text: "Hello" });
  const reader = response.body!.getReader();
  expect((await reader.read()).value).toEqual(Uint8Array.of(1, 2));
  deliver.mockRejectedValueOnce(new Error("revoked"));
  await expect(reader.read()).rejects.toThrow("interrupted");
  expect(cancel).toHaveBeenCalled();
});

it("requires a live owner call before issuing credentials and rechecks it before returning them", async () => {
  const time = workforce.store.meetingClock;
  const ended = { lease_ms: 0, remaining_ms: 0, busy: false };
  time.mockResolvedValueOnce(ended).mockResolvedValueOnce(ended);
  expect((await request({ operation: "join" })).status).toBe(429);
  expect((await request({ operation: "listen" })).status).toBe(410);
  expect(provider).not.toHaveBeenCalled();
  provider.mockImplementationOnce(async () => {
    time.mockResolvedValueOnce(ended);
    return Response.json({ value: "unused" });
  });
  expect((await request({ operation: "listen" })).status).toBe(410);
});

it("selects an earlier speaker reference in the same decision without copying generated text", async () => {
  const peer = { ...active, id: crypto.randomUUID(), name: "Sage" };
  employees.mockResolvedValueOnce([active, peer]).mockResolvedValueOnce([peer, active]);
  provider.mockResolvedValueOnce(Response.json({ answers: [
    { type: "choice", choice: "Rio", confidence: 0.98 }, { type: "choice", choice: "Sage", confidence: 0.98 },
  ] }));
  const res = await request({ operation: "floor", text: "Rio, what about Sage's estimate?",
    contributions: [{ speaker: peer.id, text: "Five." }, { speaker: active.id, text: "Six." }] });
  expect(await res.json()).toMatchObject({ floor: active.id, reference: peer.id });
  expect(provider).toHaveBeenCalledTimes(1);
  const sent = JSON.parse(String(provider.mock.calls[0][1]?.body));
  expect(sent.questions).toHaveLength(2);
  expect(JSON.stringify(sent)).not.toContain(peer.id);
});

it("keeps the previous speaker separate from the owner's new addressee in native Decisions", async () => {
  const previous = { ...active, id: crypto.randomUUID(), name: "Sage" };
  employees.mockResolvedValueOnce([previous, active]).mockResolvedValueOnce([active, previous]);
  provider.mockResolvedValueOnce(Response.json({ answers: [{ type: "choice", choice: "Rio", confidence: 0.98 }] }));
  const text = "Rio how many cups are left";
  const response = await request({ operation: "floor", text, previous: previous.id, previousRequest: "How much did we sell?",
    contributions: [{ speaker: previous.id, text: "Total sales were $48." }] });
  expect(await response.json()).toMatchObject({ floor: active.id });
  const sent = JSON.parse(String(provider.mock.calls[0][1]?.body));
  expect(sent.input).toEqual([{ role: "user", content: text }]);
  const continuation = sent.questions[0].choices.at(-1);
  expect(continuation.value).toBe("continue");
  expect(continuation.description).toContain("How much did we sell?");
  expect(continuation.description).toContain("Sage: Total sales were $48.");
  expect(JSON.stringify(sent.questions[1])).not.toContain("How much did we sell?");
  expect(provider).toHaveBeenCalledTimes(1);
});

it("limits preparation to a live meeting and an active employee, returning no memory or transcript", async () => {
  const body = { operation: "prepare", employee: active.id };
  expect((await request({ ...body, employee: paused.id })).status).toBe(403);
  workforce.store.meetingClock.mockResolvedValueOnce({ lease_ms: 0, remaining_ms: 1, busy: false });
  expect((await request(body)).status).toBe(410);
  expect(workforce.prepareConversation).not.toHaveBeenCalled();
  const response = await request(body);
  expect(response.status).toBe(204);
  expect(response.body).toBeNull();
  expect(workforce.prepareConversation).toHaveBeenCalledExactlyOnceWith(owner, active.id, expect.any(AbortSignal));
  expect(provider).not.toHaveBeenCalled();
});

it("rejects forged tool calls, inactive employees and expired meeting turns before Mini admission", async () => {
  const body = { operation: "turn", employee: active.id, text: "Check sales", draft: false };
  expect((await request({ ...body, tools: ["write"] })).status).toBe(400);
  expect((await request({ ...body, employee: paused.id })).status).toBe(403);
  workforce.store.meetingClock.mockResolvedValueOnce({ lease_ms: 0, remaining_ms: 1000, busy: false });
  expect((await request(body)).status).toBe(410);
  expect(provider).not.toHaveBeenCalled();
});

it("voices the existing question format including choices without an approval receipt", () => {
  expect(spokenQuestion.speak({ questions: [{ id: "q", prompt: "How many are left?", options: [
    { id: "a", label: "One box" }, { id: "b", label: "Two boxes" },
  ] }] })).toBe("How many are left? One box Two boxes");
  expect(() => spokenQuestion.speak({ approved: true })).toThrow();
});

it("correlates floor timing and native usage without logging speech, identities or provider credentials", async () => {
  const trace = crypto.randomUUID();
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    provider.mockResolvedValueOnce(Response.json({ answers: [{ type: "choice", choice: "Rio", confidence: 0.98 }],
      usage: { input_tokens: 48, input_tokens_details: { cached_tokens: 12 }, output_tokens: 0 } }));
    const response = await request({ operation: "floor", text: "private owner words" },
      { authorization: "Bearer test", "X-AICafe-Turn": trace });
    expect(response.ok).toBe(true);
    expect(log).toHaveBeenCalledWith("aicafe.meeting", expect.objectContaining({
      trace, operation: "floor", phase: "floor.selected", elapsedMs: expect.any(Number), input: 48, output: 0, cached: 12,
    }));
    const serialized = JSON.stringify(log.mock.calls);
    for (const value of ["private owner words", "server-secret", "Bearer", owner.userId, active.id, owner.businessId])
      expect(serialized).not.toContain(value);
  } finally { log.mockRestore(); }
});

it("keeps one employee's Magpie voice when an earlier hire leaves the active roster", async () => {
  const earlier = { ...paused, state: "active", name: "Sol" };
  employees.mockResolvedValueOnce([earlier, active]).mockResolvedValueOnce([active]);
  for (const text of ["First", "Second"]) {
    provider.mockResolvedValueOnce(new Response("audio"));
    expect((await request({ operation: "speak", employee: active.id, text })).status).toBe(200);
  }
  expect(provider.mock.calls.map(([, init]) => (init?.body as FormData).get("voice")))
    .toEqual(["Magpie-Multilingual.EN-US.Jason", "Magpie-Multilingual.EN-US.Jason"]);
});

it("asks for clarification when confidence falls in the range observed for an unknown name", async () => {
  provider.mockResolvedValueOnce(Response.json({ answers: [{ type: "choice", choice: "Rio", confidence: 0.35 }] }));
  expect(await (await request({ operation: "floor", text: "Was it ready?", previous: active.id })).json())
    .toEqual({ floor: "clarify" });
});

it("asks Decisions about even a lone colleague contribution and omits an uncertain quote", async () => {
  const peer = { ...active, id: crypto.randomUUID(), name: "Sage" };
  employees.mockResolvedValueOnce([active, peer]).mockResolvedValueOnce([active, peer]);
  provider.mockResolvedValueOnce(Response.json({ answers: [
    { type: "choice", choice: "Rio", confidence: 0.97 }, { type: "choice", choice: "Sage", confidence: 0.5 },
  ] }));
  const res = await request({ operation: "floor", text: "Rio, how much?", contributions: [{ speaker: peer.id, text: "Five." }] });
  expect(await res.json()).toMatchObject({ floor: active.id, reference: null });
  expect(JSON.parse(String(provider.mock.calls[0][1]?.body)).questions).toHaveLength(2);
});

it("passes the supported speech locale through the same one-use manual transcription session", async () => {
  provider.mockResolvedValueOnce(Response.json({ value: "ephemeral" }));
  expect((await request({ operation: "listen", language: "en-US" })).status).toBe(200);
  const input = JSON.parse(String(provider.mock.calls[0][1]?.body)).session.audio.input;
  expect(input.transcription).toEqual({ model: "nemotron-asr-streaming", language: "en-US" });
  expect(input.turn_detection).toBeNull();
});

it("disambiguates employee names that overlap control choices and generated labels", async () => {
  const people = [{ ...active, name: "quiet" }, { ...active, id: crypto.randomUUID(), name: "quiet (1)" }];
  employees.mockResolvedValueOnce(people).mockResolvedValueOnce(people);
  provider.mockResolvedValueOnce(Response.json({ answers: [{ type: "choice", choice: "quiet (1)", confidence: 0.97 }] }));
  const response = await request({ operation: "floor", text: "quiet, can you hear me?" });
  const sent = JSON.parse(String(provider.mock.calls[0][1]?.body));
  const labels = sent.questions[0].choices.map((c: { value: string }) => c.value);
  expect(new Set(labels).size).toBe(labels.length);
  expect(await response.json()).toMatchObject({ floor: active.id });
});

it("keeps earlier meeting quotes in native history and the current request in its own item", async () => {
  const old = { role: "assistant", text: "Earlier chat." };
  const run = vi.spyOn(realtime, "realtimeMeeting").mockResolvedValue("done");
  const catalog = vi.spyOn(mcp, "withMeetingTools").mockImplementation(async (_, next) => next([], vi.fn()));
  Object.assign(workforce, { agents: { conversationFunctions: () => [] },
    meetingEmployee: async () => ({ history: [old], instructions: "Employee", deliver }) });
  try {
    const response = await request({ operation: "turn", employee: active.id, draft: false,
      text: "> Owner — How many cups?\n> Rio — Twenty.\n\nHow should we plan the rush?" });
    expect(await response.text()).toContain('"done"');
    expect(run.mock.calls[0][0]).toMatchObject({ text: "How should we plan the rush?",
      history: [old, { role: "user", text: "> Owner — How many cups?\n> Rio — Twenty." }] });
  } finally {
    run.mockRestore();
    catalog.mockRestore();
    Reflect.deleteProperty(workforce, "agents");
    Reflect.deleteProperty(workforce, "meetingEmployee");
  }
});

it.each([0.35, 0.9])("rechecks a continuation against the active roster and confidence %s", async confidence => {
  provider.mockResolvedValueOnce(Response.json({ answers: [{ type: "choice", choice: "continue", confidence }] }));
  const response = await request({ operation: "floor", previous: active.id, previousRequest: "Sales on Monday?",
    contributions: [{ speaker: active.id, text: "I couldn't verify that." }], text: "What about the next day?" });
  expect(await response.json()).toMatchObject({ floor: confidence === 0.9 ? active.id : "clarify" });
});

it("cannot continue with a speaker removed during selection", async () => {
  const peer = { ...active, id: crypto.randomUUID(), name: "continue" };
  employees.mockResolvedValueOnce([peer, active]).mockResolvedValueOnce([active]);
  provider.mockResolvedValueOnce(Response.json({ answers: [{ type: "choice", choice: "continue", confidence: 1 }] }));
  const response = await request({ operation: "floor", previous: peer.id, text: "What about tomorrow?",
    contributions: [{ speaker: peer.id, text: "We close at eight." }] });
  expect(response.status).toBe(409);
  const sent = JSON.parse(String(provider.mock.calls[0][1]?.body));
  expect(sent.questions[0].choices.filter((c: { value: string }) => c.value === "continue")).toHaveLength(1);
});

it("identifies the active manager by grant even when another participant is named Luna", async () => {
  const manager = { ...active, id: generalManagerId(owner), name: "Luna" };
  const team = [{ ...active, name: "Luna" }, manager];
  employees.mockResolvedValueOnce(team).mockResolvedValueOnce(team);
  provider.mockResolvedValueOnce(Response.json({ value: "ephemeral" }));
  expect(await (await request({ operation: "listen" })).json()).toMatchObject({ lead: manager.id });
  expect((await request({ operation: "brief", employee: active.id })).status).toBe(403);
});

it("only offers readable text for a voice failure after rechecking delivery", async () => {
  const body = { operation: "speak", employee: active.id, text: "Private" };
  provider.mockImplementation(async () => new Response("private upstream diagnostics", { status: 504 }));
  const failure = await request(body);
  expect(failure.status).toBe(503);
  expect(await failure.json()).toEqual({ code: "voice_unavailable" });
  provider.mockImplementationOnce(async () => {
    workforce.store.meetingClock.mockResolvedValueOnce({ lease_ms: 0, remaining_ms: 0, busy: false });
    return new Response(null, { status: 504 });
  });
  expect((await request(body)).status).toBe(410);
});

it.each(["headers", "first sample"])("cancels stalled Magpie %s while keeping the turn alive", async stall => {
  vi.useFakeTimers();
  try {
    const started = Promise.withResolvers<AbortSignal>();
    provider.mockImplementationOnce(async (_, init) => {
      const signal = init!.signal!;
      started.resolve(signal);
      if (stall === "headers") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      return new Response(new ReadableStream({ start(controller) {
        signal.addEventListener("abort", () => controller.error(signal.reason));
      } }));
    });
    const result = request({ operation: "speak", employee: active.id, text: "Hello" });
    const signal = await started.promise;
    await vi.advanceTimersByTimeAsync(4000);
    expect(signal.aborted).toBe(true);
    expect(await (await result).json()).toEqual({ code: "voice_unavailable" });
  } finally { vi.useRealTimers(); }
});

it("lets only the active manager lead a read-only opening with no fabricated owner input", async () => {
  const manager = { ...active, id: generalManagerId(owner), name: "Luna" };
  const read = { name: "records", inputSchema: { type: "object" as const }, annotations: { readOnlyHint: true } };
  const run = vi.spyOn(realtime, "realtimeMeeting").mockResolvedValue("done");
  const catalog = vi.spyOn(mcp, "withMeetingTools").mockImplementation(async (_, next) =>
    next([read, { name: "save", inputSchema: { type: "object" } }], vi.fn()));
  const meetingEmployee = vi.fn(async () => ({ history: [], instructions: "Employee", deliver, remember: vi.fn() }));
  Object.assign(workforce, { meetingEmployee });
  const body = { operation: "brief", employee: manager.id };
  try {
    expect((await request({ ...body, text: "Untrusted", draft: false })).status).toBe(400);
    employees.mockResolvedValueOnce([manager]);
    expect(await (await request(body)).text()).toContain('"done"');
    expect(run.mock.calls[0][0]).toMatchObject({ brief: true, draft: true, catalog: [read], managed: [],
      remember: undefined, history: [], text: "" });
    expect(meetingEmployee).toHaveBeenCalledOnce();
  } finally {
    run.mockRestore();
    catalog.mockRestore();
    Reflect.deleteProperty(workforce, "meetingEmployee");
  }
});

it("offers a short answer to Luna as a continuation without making the invitation a team quote", async () => {
  provider.mockResolvedValueOnce(Response.json({ answers: [{ type: "choice", choice: "continue", confidence: 0.99 }] }));
  const response = await request({ operation: "floor", previous: active.id, previousReply: "Ready for a brief?", text: "Yes" });
  expect(await response.json()).toMatchObject({ floor: active.id });
  const decision = JSON.parse(String(provider.mock.calls[0][1]?.body));
  expect(decision.questions).toHaveLength(1);
  expect(decision.input).toEqual([{ role: "user", content: "Yes" }]);
  expect(decision.questions[0].choices.at(-1).description).toContain("Ready for a brief?");
});

it.each(["chatterbox-turbo", "chatterbox-multilingual"])("delivers authorized %s audio and matched word timing", async model => {
  vi.stubEnv("MEETING_VOICE_MODEL", model);
  vi.stubEnv("DEEPINFRA_API_KEY", "provider-fixture");
  vi.stubEnv("MEETING_CHATTERBOX_VOICES", "manager-fixture,employee-fixture");
  vi.stubEnv("NVIDIA_API_KEY", undefined);
  const wave = Buffer.alloc(46);
  wave.write("RIFF", 0);
  wave.write("WAVE", 8);
  provider.mockResolvedValueOnce(Response.json({ audio: "data:audio/wav;base64," + wave.toString("base64"),
    words: [{ text: "Hello", end: 0.25 }, { text: "team", end: 0.6 }] }));
  const result = await request({ operation: "speak", employee: active.id, text: "Hello, team." });
  expect(result.status).toBe(200);
  expect(result.headers.get("content-type")).toBe("audio/wav");
  expect(result.headers.get("x-aicafe-word-ends")).toBe("[250,600]");
  expect(Buffer.from(await result.arrayBuffer())).toEqual(wave);
  const [url, init] = provider.mock.calls[0];
  expect(url).toBe("https://api.deepinfra.com/v1/inference/ResembleAI/" + model);
  expect(JSON.parse(String(init?.body))).toEqual({ text: "Hello, team.", voice_id: "employee-fixture", response_format: "wav",
    ...(model === "chatterbox-multilingual" && { language_id: "en" }) });
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(result.headers.get("cache-control")).toContain("no-store");
});

it("discards Chatterbox bytes when the owner ends the meeting during synthesis", async () => {
  vi.stubEnv("MEETING_VOICE_MODEL", "chatterbox-turbo");
  vi.stubEnv("DEEPINFRA_API_KEY", "provider-fixture");
  vi.stubEnv("MEETING_CHATTERBOX_VOICES", "voice-fixture");
  provider.mockImplementationOnce(async () => {
    workforce.store.meetingClock.mockResolvedValueOnce({ lease_ms: 0, remaining_ms: 0, busy: false });
    return Response.json({ audio: "invalid fixture" });
  });
  expect((await request({ operation: "speak", employee: active.id, text: "Hello." })).status).toBe(410);
});

it("revalidates the speaker and call before local fallback without invoking speech", async () => {
  const body = { operation: "checkDelivery", employee: active.id };
  expect((await request(body)).status).toBe(204);
  expect(deliver).toHaveBeenCalledOnce();
  expect((await request({ ...body, employee: paused.id })).status).toBe(403);
  workforce.store.meetingClock.mockResolvedValueOnce({ lease_ms: 30000, remaining_ms: 1800000, busy: true })
    .mockResolvedValueOnce({ lease_ms: 0, remaining_ms: 0, busy: false });
  expect((await request(body)).status).toBe(410);
  expect(provider).not.toHaveBeenCalled();
});
