import { openMeetingSocket, realtimeMeeting } from "../ai/realtime-meeting";
import { withMeetingTools } from "../integration/business-mcp";
import { chatterboxSpeech, meetingVoice } from "../integration/meeting-voice";
import { promptUserTool } from "./generative-ui";
import { ownerQuestions, readQuote } from "./conversation-contract";
import type { MeetingEvent } from "./workspace-contract";
import OpenAI from "openai";
import { z } from "zod";
import { authorized, failure, json, noCache } from "./http";
import { AccessError, employeeDisplay, generalManagerId, ready, type EvidenceDelivery } from "./workforce";

export function meetingAvailable() {
  return !!(meetingVoice() && process.env.DOTWAVE_API_KEY && process.env.OPENAI_API_KEY);
}

export const spokenQuestion = {
  ...promptUserTool,
  description: "Ask the owner the one question you need answered next, in conversational language. Skip optional form details unless the owner needs them to decide. This does not grant approval. The owner may reply on their next turn.",
  speak(input: unknown) {
    const { title, details, questions } = ownerQuestions.parse(input);
    return [title, ...details?.map(row => row.label + " " + row.value) ?? [],
      ...questions.flatMap(q => [q.prompt, ...q.options?.map(o => [o.label, o.description].filter(Boolean).join(" ")) ?? []])]
      .filter(Boolean).join(" ");
  },
};

const voices = ["Aria", "Jason", "Mia", "Leo", "Sofia", "Ray"];
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("usage") }),
  z.object({ operation: z.literal("join") }),
  z.object({ operation: z.literal("renew"), call: z.uuid() }),
  z.object({ operation: z.literal("leave"), call: z.uuid() }),
  z.object({ operation: z.literal("listen"), call: z.uuid(), language: z.enum(["en-US", "en-GB"]).optional() }),
  z.object({ operation: z.literal("prepare"), call: z.uuid(), employee: z.uuid() }),
  z.object({ operation: z.literal("brief"), call: z.uuid(), employee: z.uuid() }).strict(),
  z.object({ operation: z.literal("turn"), call: z.uuid(), employee: z.uuid(), text: z.string().trim().min(1),
    draft: z.boolean(), thread: z.string().min(1).optional() }).strict(),
  z.object({ operation: z.literal("floor"), call: z.uuid(), text: z.string().trim().min(1), previous: z.string().optional(),
    previousRequest: z.string().optional(), previousReply: z.string().optional(), contributions: z.array(z.object({ speaker: z.uuid(), text: z.string() })).optional() }),
  z.object({ operation: z.literal("checkDelivery"), call: z.uuid(), employee: z.uuid() }).strict(),
  z.object({ operation: z.literal("speak"), call: z.uuid(), employee: z.uuid(), text: z.string().min(1) }),
]);

async function listen(signal: AbortSignal, language?: string, explicit = true) {
  const response = await fetch("https://api.dotwave.ai/v1/realtime/client_secrets", {
    method: "POST", signal,
    headers: { Authorization: "Bearer " + process.env.DOTWAVE_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ session: { type: "transcription", audio: { input: {
      format: { type: "audio/pcm", rate: 24000 }, transcription: { model: "nemotron-asr-streaming", language },
      ...(explicit && { turn_detection: null }),
    } } } }),
  });
  // Some accounts reject the field entirely. Only accept the documented
  // manual mode, never race two independent committers on one buffer.
  if (response.status === 400 && explicit) return listen(signal, language, false);
  if (!response.ok) throw new AccessError(503, "Live transcription is unavailable.");
  const { value, session } = await response.json();
  if (session?.audio?.input?.turn_detection != null ||
    (!explicit && session?.audio?.input?.turn_detection !== null))
    throw new AccessError(503, "Manual speech turns are unavailable.");
  if (!value || typeof value !== "string") throw new AccessError(503, "Live transcription is unavailable.");
  return value;
}

async function speech(text: string, index: number, signal: AbortSignal, deliver: EvidenceDelivery,
  mark: (phase: string, values?: Record<string, number>) => void) {
  const voice = meetingVoice();
  if (!voice) throw new AccessError(503, "Voice playback is unavailable.");
  if (voice.provider === "deepinfra") {
    const deadline = AbortSignal.timeout(4000);
    const result = await chatterboxSpeech(voice, index, text, AbortSignal.any([signal, deadline]), mark)
      .catch(() => undefined);
    signal.throwIfAborted();
    return deliver(() => {
      if (!result) {
        mark(deadline.aborted ? "voice.timeout" : "voice.unavailable");
        return json({ code: "voice_unavailable" }, 503);
      }
      mark("voice.first");
      return new Response(result.audio, { headers: { ...noCache, "Content-Type": "audio/wav",
        ...(result.ends && { "X-AICafe-Word-Ends": JSON.stringify(result.ends) }) } });
    });
  }
  const form = new FormData();
  form.set("text", text);
  form.set("language", "en-US");
  form.set("voice", "Magpie-Multilingual.EN-US." + voices[index % voices.length]);
  form.set("encoding", "LINEAR_PCM");
  form.set("sample_rate_hz", "22050");
  // A stalled gateway held every reply for 62s. Bound only startup, never
  // the duration of a healthy stream or the employee's underlying work.
  const startup = new AbortController();
  const timeout = setTimeout(() => startup.abort(), 4000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let first: Uint8Array | undefined;
  try {
    const upstream = await fetch(voice.endpoint, {
      method: "POST", signal: AbortSignal.any([signal, startup.signal]), body: form,
      headers: { Authorization: "Bearer " + voice.key },
    });
    mark("voice.headers", { status: upstream.status });
    if (upstream.ok && upstream.body) {
      reader = upstream.body.getReader();
      const chunk = await reader.read();
      if (chunk.value?.length && !startup.signal.aborted) first = chunk.value;
    } else void upstream.body?.cancel().catch(() => {});
  } catch {
    signal.throwIfAborted();
  } finally {
    clearTimeout(timeout);
  }
  signal.throwIfAborted();
  if (!reader || !first) {
    void reader?.cancel().catch(() => {});
    mark(startup.signal.aborted ? "voice.timeout" : "voice.unavailable");
    // Distinguish provider failure from lost access. Only the former may
    // reveal already generated text in the call.
    await deliver(() => {});
    return json({ code: "voice_unavailable" }, 503);
  }
  mark("voice.first");
  const audio = reader;
  // No database connection is held while waiting for the provider or client.
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const chunk = first ? { done: false, value: first } : await audio.read();
        first = undefined;
        if (chunk.done) return controller.close();
        await deliver(() => controller.enqueue(chunk.value));
      } catch {
        controller.error(new Error("Voice stream interrupted."));
        await audio.cancel().catch(() => {});
      }
    },
    cancel: () => audio.cancel(),
  }, { highWaterMark: 0 });
  return new Response(stream, { headers: { ...noCache, "Content-Type": "application/octet-stream" } });
}

/** The browser submits speech only. Employee authority and tool invocation stay server-side. */
export async function meetingRequest(request: Request) {
  const started = performance.now();
  const trace = z.uuid().safeParse(request.headers.get("X-AICafe-Turn")).data;
  try {
    const { owner, workforce } = await authorized(request);
    if (!meetingAvailable()) throw new AccessError(403, "Meetings are unavailable for this workspace.");
    const parsed = input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AccessError(400, "Invalid meeting request.");
    const data = parsed.data;
    const mark = (phase: string, values?: Record<string, number | null>) => {
      if (trace) console.info("aicafe.meeting", { trace, operation: data.operation,
        draft: data.operation === "turn" && data.draft, phase, elapsedMs: Math.round(performance.now() - started), ...values });
    };
    mark("authorized");
    const clock = (op: "usage" | "join" | "renew" | "leave" | "check", id?: string) =>
      workforce.withOwnerRead(owner, c => workforce.store.meetingClock(c, owner, op, id));
    if (data.operation === "usage") return json(await clock("usage"));
    if (data.operation === "leave") return json(await clock("leave", data.call));
    if (data.operation === "join" || data.operation === "renew") {
      const call = data.operation === "join" ? crypto.randomUUID() : data.call;
      const time = await clock(data.operation, call);
      if (!time.remaining_ms) throw new AccessError(429, "Today’s meeting time is used up.");
      if (!time.lease_ms) throw new AccessError(409, data.operation === "join" ?
        "A meeting is already open. Close it or wait a few seconds." : "This meeting has ended.");
      return json({ ...time, call });
    }
    const check = async () => {
      if (!(await clock("check", data.call)).lease_ms) throw new AccessError(410, "This meeting has ended.");
    };
    const roster = () => workforce.withOwnerRead(owner, async connection =>
      (await workforce.store.employees(owner, connection, true)).filter(ready).map(employeeDisplay));
    const [team] = await Promise.all([roster(), check()]);
    mark("roster.lease");
    if (!team.length) throw new AccessError(409, "No active participants.");
    const { signal } = request;
    if (data.operation === "listen") {
      const value = await listen(signal, data.language);
      const [participants] = await Promise.all([roster(), check()]);
      if (!participants.length) throw new AccessError(409, "No active participants.");
      const manager = generalManagerId(owner);
      const lead = participants.find(p => p.id === manager)?.id;
      return json({ value, participants, lead });
    }
    if (data.operation === "floor") {
      const previous = team.find(person => person.id === data.previous);
      // Decisions reads choice values as part of the prompt. Bind readable,
      // unique labels to this snapshot before rechecking access by stable ID.
      const labels = new Set(["hold", "quiet", "clarify", "none", "continue"]);
      const lead = generalManagerId(owner);
      const speakers = team.map((person, i) => {
        // Use the spoken name directly unless it collides with a control
        // or another name. Never assume names or roles are unique.
        let value = person.name;
        if (team.some(p => p.id !== person.id && p.name === value)) value += " (" + (i + 1) + ")";
        while (labels.has(value)) value += " (" + (i + 1) + ")";
        labels.add(value);
        const description = person.id === lead
          ? person.role + ". Meeting lead for greetings to the room or an invitation to start the brief."
          : person.role;
        return { id: person.id, value, description };
      });
      const contributions = new Map(data.contributions?.map(c => [c.speaker, c.text]));
      const recent = speakers.filter(s => contributions.has(s.id));
      // A prior name in the input can compete with a new direct address.
      // Offer the previous exchange as a distinct choice. Only the current
      // utterance is input, and only heard replies are eligible for quotes.
      const reply = data.previousReply ?? (previous && contributions.get(previous.id));
      const continuation = previous && reply ? [{
        value: "continue", description: "A follow-up to the previous exchange." +
          (data.previousRequest ? " Earlier owner request: " + data.previousRequest : "") +
          " Reply: " + previous.name + ": " + reply,
      }] : [];
      const reference = recent.length > 0 ? [{
        type: "choice" as const,
        instructions: "Whose previous answer is the user referring to? Choose the source of the information requested, even if the question is addressed to someone else. Choose none if no earlier reply is needed.",
        choices: [{ value: "none", description: "A separate request." },
          ...recent.map(s => ({ value: s.value, description: contributions.get(s.id)! }))],
      }] : [];
      const decision = await new OpenAI({
        onRetry: ({ attempt, plannedDelayMs }) => mark("floor.retry", { attempt, plannedDelayMs }),
      }).decisions.create({
        model: "gpt-6-luna", input: [{ role: "user", content: data.text }],
        questions: [{ type: "choice", instructions: continuation.length
          ? "Who is addressed? Prefer a name in direct address, even without punctuation. Choose continue for an unnamed follow-up to the previous exchange. Choose clarify for unknown names or unclear addressees."
          : "Who is addressed by the user's last utterance? Prefer a name in direct address, even without punctuation. Choose clarify for unknown names or unclear addressees.",
          choices: [
            ...speakers.map(({ value, description }) => ({ value, description })),
            { value: "quiet", description: "No reply wanted." },
            { value: "hold", description: "The speaker paused mid-thought." },
            { value: "clarify", description: "Missing, unknown or ambiguous addressee." },
            ...continuation,
          ] }, ...reference],
      }, { signal });
      const answer = decision.answers[0];
      const source = decision.answers[1];
      mark("floor.selected", { confidence: answer?.type === "choice" ? answer.confidence : null,
        referenceConfidence: source?.type === "choice" ? source.confidence : null,
        input: decision.usage?.input_tokens ?? null, output: decision.usage?.output_tokens ?? null,
        cached: decision.usage?.input_tokens_details?.cached_tokens ?? null });
      if (answer?.type !== "choice") throw new AccessError(503, "Unable to choose a speaker.");
      const [current] = await Promise.all([roster(), check()]);
      if (answer.choice === "hold" || answer.choice === "quiet" || answer.choice === "clarify") return json({ floor: answer.choice });
      // Calibrated with labeled meeting utterances. Confidence is distinct
      // from choice probability. Prefer clarification to guessing a name.
      if (!(answer.confidence >= 0.4)) return json({ floor: "clarify" });
      const selected = answer.choice === "continue" && continuation.length ? previous : speakers.find(s => s.value === answer.choice);
      const person = current.find(p => p.id === selected?.id);
      if (!person) throw new AccessError(409, "That employee is unavailable.");
      const id = source?.type === "choice" && source.confidence > 0.5 ? recent.find(s => s.value === source.choice)?.id : undefined;
      const referenceId = id && current.some(p => p.id === id) ? id : null;
      return json({ floor: person.id, participants: current, ...(reference.length && { reference: referenceId }) });
    }
    if (!team.some(p => p.id === data.employee)) throw new AccessError(403, "That employee is unavailable.");
    if (data.operation === "turn" || data.operation === "brief") {
      const brief = data.operation === "brief";
      if (brief && data.employee !== generalManagerId(owner)) throw new AccessError(403, "Meeting lead unavailable.");
      const text = brief ? "" : data.text;
      const cancel = new AbortController();
      const live = AbortSignal.any([signal, cancel.signal]);
      let socket: ReturnType<typeof openMeetingSocket> | undefined;
      const employee = await workforce.meetingEmployee(owner, data.employee, data.call, text, live, brief ? undefined : data.thread, () => {
        mark("grant");
        socket = openMeetingSocket(live, mark);
      }).catch(error => {
        cancel.abort();
        throw error;
      });
      mark("context");
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          const emit = (event: MeetingEvent) => {
            live.throwIfAborted();
            controller.enqueue(encoder.encode("data: " + JSON.stringify(event) + "\n\n"));
          };
          try {
            const { history, instructions, deliver } = employee;
            const type = history === null ? "managed" : await withMeetingTools(employee.tools, (catalog, invoke) => {
              mark("catalog");
              // Use chat's quote boundary. The current request must be its
              // own native item, even when an old answer has the same topic.
              const current = readQuote(text);
              const prior = current.quote && current.text && text.slice(0, -current.text.length).trimEnd();
              return realtimeMeeting({ history: prior ? [...history, { role: "user", text: prior }] : history,
                instructions, invoke, brief,
                catalog: brief ? catalog.filter(tool => tool.annotations?.readOnlyHint === true) : catalog,
                remember: brief ? undefined : employee.remember, managed: brief ? [] : workforce.agents.conversationFunctions(),
                question: spokenQuestion, release: async send => {
                  const start = performance.now();
                  await deliver(send);
                  mark("grant.check", { durationMs: Math.round(performance.now() - start) });
                },
                output: part => emit({ type: "speech", ...part }), text: current.text || text, draft: brief || data.draft }, live, socket);
            });
            await deliver(() => emit({ type }));
            mark(type);
          } catch (error) {
            mark(live.aborted ? "cancelled" : "failed");
            if (!live.aborted) emit({ type: error instanceof AccessError ? "revoked" : "failed" });
          } finally {
            if (!live.aborted) controller.close();
            cancel.abort();
          }
        },
        cancel: () => cancel.abort(),
      });
      return new Response(body, { headers: { ...noCache, "Content-Type": "text/event-stream" } });
    }
    if (data.operation === "prepare") {
      await workforce.prepareConversation(owner, data.employee, signal);
      return new Response(null, { status: 204, headers: noCache });
    }
    if (data.operation === "checkDelivery") {
      return await workforce.withEmployeeEvidence(owner, data.employee, async (employee, _, deliver) => {
        if (!ready(employee)) throw new AccessError(409, "That employee is unavailable.");
        await check();
        return deliver(() => new Response(null, { status: 204, headers: noCache }));
      });
    }
    // Paused and removed employees keep their place in hire order. Only
    // the active employee checked above and at delivery can use a voice.
    const ids = await workforce.withOwnerRead(owner, connection => workforce.store.allEmployeeIds(owner, connection));
    const index = ids.indexOf(data.employee);
    if (index < 0) throw new AccessError(403, "That employee is unavailable.");
    return await workforce.withEmployeeEvidence(owner, data.employee, async (employee, _, deliver) => {
      if (!ready(employee)) throw new AccessError(409, "That employee is unavailable.");
      return speech(data.text, index, signal, async send => {
        await check();
        return deliver(send);
      }, mark);
    });
  } catch (error) {
    return failure(error);
  }
}
