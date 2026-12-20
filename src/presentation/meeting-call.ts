import { openOwnerRequests, ownerMessage, type ConversationHistory, type ConversationInput } from "../application/conversation-contract";
import type { ConversationSummary, EmployeeSummary, MeetingEvent } from "../application/workspace-contract";
import {
  applyConversationEvent, conversationEndpoint, matchingNativeInput, quotedInput, readConversationEvents, readServerEvents, submitConversationInput,
} from "./managed-conversation-adapter";
import { MeetingAudio, meetingTransport, speechPhrases } from "./meeting-audio";
import { MeetingTurn, turnWindow } from "./meeting-turn";
import type { AuthorizedFetch, WorkspaceData } from "./workspace-data";

type Participant = Pick<EmployeeSummary, "id" | "name" | "role">;
export type Caption = { self: boolean; name: string; text: string; at: number; interrupted?: boolean; textOnly?: boolean; device?: boolean };
export type CallState = {
  captions: Caption[];
  working?: string[];
  ownerAt?: number;
  talking?: string;
  started?: number;
  ends?: number;
  status: string;
  team: Participant[];
  listening: boolean;
  muted: boolean;
  partial?: boolean;
  skipContext?: boolean;
  hasContext?: boolean;
  speaker?: string;
  owner?: string;
  thread?: string;
  error?: string;
};

// Keep the last, possibly partial sentence until a following sentence
// or native completion establishes its boundary. Never replay a prefix
// from a reconnect or splice in a correction after speech has started.
export function playablePrefix(text: string, complete: boolean, previous: string) {
  if (!text.startsWith(previous)) {
    if (!complete && previous.startsWith(text)) return previous;
    throw new Error("The spoken answer was revised. Check the original chat.");
  }
  if (complete) return text;
  const phrases = [...speechPhrases(text.slice(previous.length))];
  return previous + phrases.slice(0, -1).join("");
}

const words = new Intl.Segmenter(undefined, { granularity: "word" });

// A streaming delta can be just the first letter of a name. Use a
// boundary for speculative reads only, never for captions or submission.
export function hasWordBoundary(text: string) {
  for (const word of words.segment(text)) {
    if (word.isWordLike) return word.index + word.segment.length < text.length;
  }
  return false;
}

type Heard = { speaker: string; request?: string; name: string; audience: string[]; text: string };

export function handoffQuotes(heard: Heard[], employee: string, team: Participant[], reference?: string | null) {
  // Use each active speaker's most recent contribution in this call.
  // A newcomer never receives statements made before they joined.
  const recent = new Map<string, string>();
  for (const entry of heard) {
    if (!entry.audience.includes(employee) || !team.some(p => p.id === entry.speaker)) continue;
    recent.delete(entry.speaker);
    recent.set(entry.speaker, entry.name + " — " + entry.text);
  }
  if (reference !== undefined) {
    const quote = reference && reference !== employee && recent.get(reference);
    return quote ? [quote] : [];
  }
  if (Array.from(recent.keys()).at(-1) === employee) return [];
  recent.delete(employee);
  return [...recent.values()];
}

// Scope speech to the newly echoed input and its own root turn, including
// after a reconnect. Never read a previous answer, peer history or tool trace.
export function meetingReply(history: ConversationHistory, known: Set<string>, content: ConversationInput["content"]) {
  const id = matchingNativeInput(history, known, content);
  const index = history.items.findIndex(item => item.id === id && ownerMessage(item));
  if (index < 0) return;
  const turn = history.items[index].turn_id;
  const items = history.items.slice(index + 1);
  if (items.some(ownerMessage) || history.subagentTurns?.[turn]) return { replies: [], waiting: false, done: true };
  // Only native delivery receipts can give a colleague the floor. Their
  // replies already went to the session, never post them as owner input.
  const outgoing = items.flatMap(item => item.type === "mcp_call" && item.turn_id === turn &&
    item.colleague && !item.failed ? [item.colleague] : []);
  const peers = items.flatMap(item => {
    if (item.type !== "message" || item.role !== "user" || item.colleague?.status !== "delivered") return [];
    const peer = item.colleague;
    return outgoing.some(sent => sent.messageId === peer.replyTo && sent.senderId === peer.recipientId &&
      sent.recipientId === peer.senderId) ? [{ ...peer, turn: item.turn_id, itemId: item.id }] : [];
  });
  const replies = items.flatMap<{ id: string; employee?: string; text: string; complete: boolean; progress?: boolean }>(item => {
    if (item.type !== "message" || known.has(item.id) || history.subagentTurns?.[item.turn_id]) return [];
    const peer = peers.find(p => p.itemId === item.id);
    if (peer) return [{ id: item.id, employee: peer.senderId, text: peer.message, complete: true }];
    if (item.role !== "assistant" ||
      (item.turn_id !== turn && !peers.some(p => p.turn === item.turn_id))) return [];
    if (item.status !== "completed" && (item.status !== "in_progress" || item.phase !== "final_answer")) return [];
    const text = item.content.map(part => part.type === "output_text" ? part.text : "").join("");
    if (item.phase === "commentary") {
      return item.turn_id === turn && item.status === "completed" && history.status === "in_progress"
        ? [{ id: item.id, text, complete: true, progress: true }] : [];
    }
    return [{ id: item.id, text, complete: item.status === "completed" }];
  });
  const waiting = history.status === "requires_action" || openOwnerRequests(history).some(item => item.turn_id === turn);
  const ended = history.latestTurn?.id === turn && history.latestTurn.status === "completed";
  const pending = outgoing.some(sent => !["rejected", "replied"].includes(sent.status) &&
    !peers.some(peer => peer.replyTo === sent.messageId));
  // When already subscribed, the native echo can precede turn.in_progress.
  // The prior idle snapshot cannot close the newly received owner turn.
  const idle = history.status === "idle" && (history.latestTurn?.id === turn || replies.some(r => r.complete));
  return { replies, waiting, done: waiting || (!pending && (ended || idle)) };
}

type Selection = { floor: string; participants?: Participant[]; reference?: string | null };
type Connection = { events: ReturnType<typeof readConversationEvents>; snapshot?: ConversationHistory };
// An opaque correlation ID joins separate monotonic clocks. Never include
// participant, call, speech, tool or notebook data in these measurements.
function turnTiming() {
  const trace = crypto.randomUUID();
  const start = performance.now();
  const seen = new Set<string>();
  const mark = (phase: string) => {
    console.debug("aicafe.meeting", { trace, phase, elapsedMs: Math.round(performance.now() - start) });
  };
  return { trace, mark, once(phase: string) {
    if (seen.has(phase)) return;
    seen.add(phase);
    mark(phase);
  } };
}

type Preparation = {
  text: string;
  controller: AbortController;
  result: Promise<Selection | undefined>;
  employee?: string;
  prediction: AbortController;
  read?: { thread: Promise<string>; connection: Promise<Connection | undefined> };
};

type MeetingDraft = {
  text: string;
  input: string;
  employee: string;
  thread?: Promise<string>;
  controller: AbortController;
  response: Promise<Response | undefined>;
};

// .wave clocks the stream from its first frame. Holding frames until
// Silero detects onset puts transcription behind the commit boundary.
export function appendMeetingFrame(socket: Pick<WebSocket, "send">, data: ArrayBuffer, muted: boolean) {
  const bytes = muted ? new Uint8Array(data.byteLength) : new Uint8Array(data);
  socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio: btoa(String.fromCharCode(...bytes)) }));
}

export class MeetingCall {
  private lifetime = new AbortController();
  private choosing?: AbortController;
  private onset?: ReturnType<typeof Promise.withResolvers<void>>;
  private preparation?: Preparation;
  private readAhead?: MeetingDraft;
  private readAheadTimer?: number;
  private timing = turnTiming();
  private requests = new Map<string, AbortController>();
  private working = new Set<string>();
  private output?: AbortController;
  private waiting = new Map<AbortController, () => void>();
  private ownerAt?: number;
  private participants: Participant[] = [];
  private continuation?: number;
  private playingCaption?: { token: object; caption: Caption; aligned?: boolean };
  private post;
  private audio;
  private mic?: MediaStream;
  private socket?: WebSocket;
  private detector?: import("@ricky0123/vad-web").MicVAD;
  private smartTurn?: MeetingTurn;
  private turnFrames: Float32Array[] = [];
  private turnSilence = 0;
  private turnPrediction?: Promise<boolean | undefined>;
  private turnVersion = 0;
  private turnPause?: number;
  private speaking = false;
  private commits = 0;
  private mutedCommits = 0;
  private threads = new Map<string, Promise<string>>();
  // Finalization may lag behind the start of the next segment. Keep
  // microphone order and wait until all overlapping segments are final.
  private segments = new Map<string, string>();
  private seen = new Set<string>();
  private previous?: string;
  private previousReply?: string;
  private opened = false;
  private openingTimer?: number;
  private heard: Heard[] = [];
  // References to finalized owner words and played replies, in call order.
  private exchanges = new Map<string, { name: string; text: string }[]>();
  private automatic = false;
  private skipContext = false;
  private muted = false;
  private captions: Caption[] = [];
  private callId?: string;
  private expiry?: number;
  private renewal?: number;
  private expires = 0;
  private expiryReason = "Meeting time expired.";

  private caption(name: string, text: string, token?: object, device?: boolean, aligned?: boolean) {
    const previous = this.playingCaption;
    if (token && previous?.token === token) {
      const caption = { ...previous.caption, text };
      this.playingCaption = { ...previous, caption };
      this.captions = this.captions.map(item => item === previous.caption ? caption : item);
    } else if (text) {
      const caption = { name, ...(device && { device }), self: !token, text, at: !token ? this.ownerAt ?? Date.now() : Date.now() };
      if (token) this.playingCaption = { token, caption, aligned };
      this.captions = [...this.captions, caption];
    }
    this.update({ captions: this.captions });
  }

  // The server grants short slices of the same daily balance. Start the
  // local deadline before the round trip so slow responses never add time.
  private async clock(operation: "join" | "renew") {
    const now = Date.now();
    const { signal } = this.lifetime;
    const response = await this.post({ operation }, operation === "join" ? new AbortController().signal : signal);
    const { call, remaining_ms, lease_ms } = await response.json();
    this.callId = call;
    if (signal.aborted) return this.release();
    this.expires = now + lease_ms;
    const duration = this.expires - Date.now();
    window.clearTimeout(this.expiry);
    this.update({ ends: now + remaining_ms, ...(operation === "join" && { started: now }) });
    this.expiryReason = remaining_ms <= lease_ms ? "Today’s meeting time is used up." :
      "Meeting ended. Check today’s remaining time before rejoining.";
    const end = () => this.fail(this.expiryReason);
    if (duration <= 0) return end();
    this.expiry = window.setTimeout(end, duration);
    if (lease_ms < remaining_ms && duration > 10000) {
      this.renewal = window.setTimeout(() => {
        void this.clock("renew").catch(() => this.fail("Lost connection to the meeting."));
      }, 10000);
    }
  }

  private release() {
    if (!this.callId) return;
    void this.post({ operation: "leave" }, new AbortController().signal).catch(() => {});
    this.callId = undefined;
  }

  private live() {
    if (this.lifetime.signal.aborted) return false;
    if (Date.now() < this.expires) return true;
    this.fail(this.expiryReason);
    return false;
  }

  constructor(private fetch: AuthorizedFetch, private workspace: Pick<WorkspaceData, "startConversation" | "refreshCatalog">,
    private update: (state: Partial<CallState>) => void, selected?: ConversationSummary) {
    if (selected) this.threads.set(selected.employee.id, Promise.resolve(selected.id));
    this.post = meetingTransport(fetch, message => this.fail(message), () => this.callId);
    this.audio = new MeetingAudio(new AudioContext({ sampleRate: 24000 }), this.post);
  }

  async join() {
    const { signal } = this.lifetime;
    try {
      // Prime asynchronous voice discovery without waiting on device speech.
      try { window.speechSynthesis?.getVoices(); } catch { /* Optional device feature. */ }
      await this.audio.context.resume();
      signal.throwIfAborted();
      this.mic = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      if (signal.aborted) return this.mic.getTracks().forEach(t => t.stop());
      this.mic.getAudioTracks()[0].onended = () => this.fail("Microphone disconnected.");
      const stream = this.mic;
      const { MicVAD } = await import("@ricky0123/vad-web");
      signal.throwIfAborted();
      try { this.smartTurn = new MeetingTurn(); } catch { /* Silero remains available. */ }
      const assets = new URL("/meeting-vad/", location.origin).href;
      // Silero resamples its own branch to 16 kHz. Only the original
      // continuous 24 kHz branch goes to .wave, including speech onset.
      this.detector = await MicVAD.new({
        model: "v6", processorType: "AudioWorklet", audioContext: this.audio.context,
        getStream: async () => stream, pauseStream: async () => {}, resumeStream: async () => stream,
        baseAssetPath: assets, onnxWASMBasePath: assets,
        ortConfig: ort => { ort.env.wasm.numThreads = 1; },
        minSpeechMs: 96, redemptionMs: 448, preSpeechPadMs: 160,
        negativeSpeechThreshold: 0.25,
        onSpeechStart: () => {
          if (!this.muted && this.live()) {
            this.cancelTurnPause();
            this.onset ??= Promise.withResolvers<void>();
          }
        },
        onVADMisfire: () => {
          this.resolveOnset();
          if (this.speaking) this.commit(true);
        },
        onSpeechRealStart: () => {
          if (this.muted || this.socket?.readyState !== WebSocket.OPEN || !this.live()) return;
          window.clearTimeout(this.continuation);
          if (this.speaking) {
            this.resolveOnset();
            return;
          }
          this.speaking = true;
          this.interrupt();
          if (!this.ownerAt) this.timing = turnTiming();
          this.ownerAt ??= Date.now();
          this.update({ talking: "owner", ownerAt: this.ownerAt, partial: true, speaker: undefined, error: undefined });
        },
        onFrameProcessed: (probability, frame) => this.analyzeSpeechFrame(probability.isSpeech, frame),
        onSpeechEnd: audio => { void this.endOfSpeech(audio); },
      });
      if (signal.aborted) return void this.detector.destroy();
      await this.detector.pause();
      signal.throwIfAborted();
      await this.audio.context.audioWorklet.addModule("/meeting-mic.js");
      const mic = new AudioWorkletNode(this.audio.context, "meeting-mic", { numberOfOutputs: 0 });
      this.audio.context.createMediaStreamSource(this.mic).connect(mic);
      mic.port.onmessage = ({ data }) => {
        if (this.socket?.readyState === WebSocket.OPEN && this.live()) {
          appendMeetingFrame(this.socket, data, this.muted);
        }
      };
      signal.throwIfAborted();
      await this.clock("join");
      signal.throwIfAborted();
      await this.connect(true);
    } catch {
      this.fail("Couldn’t join. Check microphone permission and your connection.");
    }
  }

  private async connect(reconnect: boolean) {
    const { signal } = this.lifetime;
    // Keep automatic detection for multilingual preferences and unknown
    // locales. .wave accepts language tags but ignores transcription prompts.
    const language = navigator.language;
    const english = (language === "en-US" || language === "en-GB") &&
      navigator.languages.every(tag => tag.split("-")[0] === "en");
    const { value, participants, lead } = await (await this.post({ operation: "listen",
      ...(english && { language }) }, signal)).json();
    signal.throwIfAborted();
    const socket = this.socket = new WebSocket("wss://api.dotwave.ai/v1/realtime?token=" + encodeURIComponent(value));
    this.mutedCommits = 0;
    this.seen.clear();
    this.segments.clear();
    socket.onopen = () => {
      if (!this.live() || this.socket !== socket) return;
      if (!this.muted) void this.detector?.start().catch(() => this.fail("Microphone unavailable."));
      reconnect = true;
      this.participants = participants;
      this.update({ status: "Listening", listening: true, team: participants });
      if (!this.opened) {
        this.opened = true;
        const manager = this.participants.find(person => person.id === lead);
        if (manager) void this.openFloor(manager, false);
      }
    };
    socket.onmessage = ({ data }) => {
      if (!this.live() || this.socket !== socket) return;
      const event = JSON.parse(data);
      if (event.type === "session.updated" && event.session?.audio?.input?.turn_detection != null)
        return this.fail("Manual speech turns are unavailable.");
      if (event.type === "error") return this.fail("Live transcription stopped. Check the conversation before repeating a request.");
      // This account emits no speech_started/stopped events. Associate
      // delayed or out-of-order finals by the native item IDs, once only.
      if (!["input_audio_buffer.committed", "conversation.item.input_audio_transcription.delta",
        "conversation.item.input_audio_transcription.completed"].includes(event.type)) return;
      const id = event.item_id;
      // A commit sent before mute can finish after unmute. Drain each
      // discarded item once before restarting VAD on this same socket.
      if (this.mutedCommits) {
        if (id && !this.seen.has(id) && event.type === "conversation.item.input_audio_transcription.completed") {
          this.seen.add(id);
          this.mutedCommits--;
          // Audio following the last commit may belong to an utterance the
          // owner muted mid-sentence. Discard it even if still muted.
          if (!this.mutedCommits && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "input_audio_buffer.clear" }));
            if (!this.muted) void this.detector?.start().catch(() => this.fail("Microphone unavailable."));
          }
        }
        return;
      }
      if (this.muted) this.seen.add(id);
      if (!id || this.seen.has(id) || (!this.speaking && !this.commits)) return;
      if (!this.segments.has(id)) this.segments.set(id, "");
      if (event.type === "conversation.item.input_audio_transcription.delta") {
        this.timing.once("partial");
        this.segments.set(id, this.segments.get(id) + event.delta);
      }
      if (event.type === "conversation.item.input_audio_transcription.completed") {
        this.seen.add(id);
        this.segments.set(id, event.transcript.trim());
        if (this.commits) this.commits--;
      }
      const text = [...this.segments.values()].filter(Boolean).join(" ");
      // Start read-only employee work on a word boundary, including first chats.
      if (event.type === "conversation.item.input_audio_transcription.delta") {
        if (this.speaking) this.prepare();
        else {
          const partial = [this.pending, text].filter(Boolean).join(" ").trim();
          if (this.preparation && this.preparation.text !== partial) this.preparation.prediction.abort();
          if (this.readAhead && this.readAhead.text !== partial) this.cancelReadAhead();
        }
      }
      this.update({ owner: [this.pending, text].filter(Boolean).join(" ") });
      if (!this.speaking && !this.commits && [...this.segments.keys()].every(key => this.seen.has(key))) {
        this.timing.mark("final");
        this.segments.clear();
        void this.respond(text, this.automatic);
      }
    };
    socket.onclose = () => {
      if (signal.aborted || this.socket !== socket) return;
      for (const request of this.requests.values()) request.abort();
      this.interrupt();
      this.discardSpeech();
      if (!reconnect) return this.fail("Disconnected. Check your conversation before rejoining.");
      this.update({ partial: false, owner: undefined, listening: false, status: "Reconnecting…", error: "Check chat for the last request. Unfinished speech was discarded." });
      void this.connect(false).catch(() => this.fail("Couldn’t reconnect."));
    };
  }

  private analyzeSpeechFrame(probability: number, frame: Float32Array) {
    if (!this.smartTurn || this.muted || !this.live()) return;
    this.turnFrames.push(frame);
    const limit = this.speaking ? 250 : 5;
    if (this.turnFrames.length > limit) this.turnFrames.splice(0, this.turnFrames.length - limit);
    if (!this.speaking) return;
    if (probability >= 0.25) {
      this.turnSilence = 0;
      this.turnPrediction = undefined;
      return;
    }
    this.turnSilence += frame.length;
    // Start at 160 ms of acoustic silence, during Silero's existing
    // 448 ms pause. Resumed speech invalidates the result before commit.
    if (this.turnSilence >= 2560 && !this.turnPrediction)
      this.turnPrediction = this.smartTurn.predict(turnWindow(this.turnFrames));
  }

  private cancelTurnPause() {
    this.turnVersion++;
    this.turnPrediction = undefined;
    this.turnSilence = 0;
    window.clearTimeout(this.turnPause);
  }

  private async endOfSpeech(audio: Float32Array) {
    if (!this.speaking || this.muted || !this.live()) return;
    const version = this.turnVersion;
    const prediction = this.turnPrediction ?? this.smartTurn?.predict(this.turnFrames.length ? turnWindow(this.turnFrames) : audio);
    const complete = prediction && await prediction;
    if (version !== this.turnVersion) return;
    if (complete !== false) return this.commit(true);
    this.timing.mark("speech.paused");
    // Allow a natural mid-thought pause and still submit if the owner goes
    // quiet. Resumed speech, Finish, mute and End invalidate this deadline.
    this.turnPause = window.setTimeout(() => this.commit(true), 650);
  }

  commit(automatic = false) {
    // Manual Finish and the VAD boundary can race. Claim the buffer
    // synchronously, even when the recognizer has sent zero deltas.
    if (!this.speaking || this.muted || this.socket?.readyState !== WebSocket.OPEN || !this.live()) return;
    this.cancelTurnPause();
    window.clearTimeout(this.readAheadTimer);
    this.turnFrames = [];
    this.automatic = automatic;
    this.timing.mark("speech.end");
    this.speaking = false;
    this.commits++;
    this.socket.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
    this.update({ talking: undefined, partial: false });
  }

  private resolveOnset() {
    this.onset?.resolve();
    this.onset = undefined;
  }

  private discardSpeech() {
    this.cancelTurnPause();
    this.turnFrames = [];
    this.resolveOnset();
    window.clearTimeout(this.continuation);
    this.cancelPreparation();
    this.choosing?.abort();
    this.choosing = undefined;
    this.ownerAt = undefined;
    void this.detector?.pause();
    this.speaking = false;
    this.commits = 0;
    if (!this.mutedCommits) for (const id of this.segments.keys()) this.seen.add(id);
    this.segments.clear();
    this.pending = "";
  }

  toggleContext() {
    this.cancelPreparation();
    this.skipContext = !this.skipContext;
    this.update({ skipContext: this.skipContext });
  }

  private pending = "";

  // A VAD boundary can fall between a person's name and the request.
  // Only combine adjacent speech. Never carry a fragment into a new address.
  private hold() {
    window.clearTimeout(this.continuation);
    if (this.speaking || this.commits) return;
    this.continuation = window.setTimeout(() => {
      if (!this.pending || this.speaking || this.commits || this.lifetime.signal.aborted) return;
      this.pending = "";
      this.ownerAt = undefined;
      this.update({ owner: undefined, ownerAt: undefined, status: "Listening",
        error: "I missed part of that. Please repeat the full question." });
      this.releaseSpeaker();
    }, 1600);
  }

  private addressed(text: string, exact = false) {
    const tokens = (s: string) => Array.from(words.segment(s.normalize("NFKC").toLowerCase()))
      .filter(w => w.isWordLike).map(w => w.segment);
    const input = tokens(text);
    return this.participants.filter(p => {
      const name = tokens(p.name);
      return name.length > 0 && (!exact || input.length === name.length) &&
        name.every((word, i) => word === input[i]);
    });
  }

  private select(text: string, signal: AbortSignal): Promise<Selection> {
    const recent = new Map<string, Heard>();
    if (!this.skipContext) for (const entry of this.heard) {
      recent.delete(entry.speaker);
      recent.set(entry.speaker, entry);
    }
    const timing = this.timing;
    timing.mark("floor.start");
    return this.post({ operation: "floor", previous: this.previous, text,
      previousRequest: !this.previousReply && this.previous ? recent.get(this.previous)?.request : undefined,
      previousReply: this.skipContext ? undefined : this.previousReply,
      contributions: Array.from(recent.values(), ({ speaker, text }) => ({ speaker, text })),
    }, signal, timing.trace).then(async response => {
      const selection = await response.json();
      timing.mark("floor.end");
      return selection;
    });
  }

  private cancelReadAhead() {
    window.clearTimeout(this.readAheadTimer);
    this.readAhead?.controller.abort();
    this.readAhead = undefined;
  }

  private startDraft(text: string, employee: string, input: string, timing: ReturnType<typeof turnTiming>): MeetingDraft {
    const controller = new AbortController();
    timing.mark("draft.start");
    return { text, input, employee, thread: this.threads.get(employee), controller,
      response: this.mini(employee, input, true, controller.signal, timing).catch(() => undefined) };
  }

  private stageReadAhead(text: string) {
    if (this.readAhead?.text === text) return;
    this.cancelReadAhead();
    // Wait for a stable partial rather than dispatching on every ASR delta.
    // An explicit address fixes the provisional employee independently of
    // any later floor decision. The browser keeps the entire draft quiet.
    const names = this.addressed(text);
    if (names.length !== 1 || this.addressed(text, true).length) return;
    const employee = names[0].id;
    this.readAheadTimer = window.setTimeout(() => {
      if (!this.speaking || this.commits || this.muted || !this.live()) return;
      this.timing.mark("draft.partial");
      this.readAhead = this.startDraft(text, employee, this.spokenInput(text, employee, this.participants, null), this.timing);
    }, 240);
  }

  private prepare() {
    const prior = this.preparation;
    if (this.commits || this.muted || !this.live()) return;
    const partial = [this.pending, ...this.segments.values()].filter(Boolean).join(" ");
    const text = partial.trim();
    if (!text || text === this.pending || !hasWordBoundary(partial)) {
      this.cancelReadAhead();
      return;
    }
    this.stageReadAhead(text);
    if (prior) {
      if (prior.text !== text) prior.prediction.abort();
      return;
    }
    const controller = new AbortController();
    const prediction = new AbortController();
    const signal = AbortSignal.any([controller.signal, prediction.signal]);
    const prepared: Preparation = { text, controller, prediction,
      result: this.select(text, signal).catch(() => undefined) };
    this.preparation = prepared;
    const begin = (id: string) => {
      if (prepared.employee || controller.signal.aborted || this.preparation !== prepared) return;
      prepared.employee = id;
      const thread = this.threads.get(id);
      if (thread) prepared.read = { thread, connection: thread.then(session =>
        this.openConversation(session, controller.signal, true)).catch(() => undefined) };
      else void this.post({ operation: "prepare", employee: id }, controller.signal).catch(() => {});
    };
    // An unambiguous roster prefix is enough to pre-read, never to submit.
    const names = this.addressed(text);
    if (names.length === 1) begin(names[0].id);
    void prepared.result.then(choice => {
      if (!signal.aborted && choice?.participants?.some(p => p.id === choice.floor)) begin(choice.floor);
    });
  }

  private spokenInput(text: string, id: string, team: Participant[], reference?: string | null) {
    if (this.skipContext) return text;
    const quote = handoffQuotes(this.heard, id, team, reference).at(-1);
    const history = this.exchanges.get(id) ?? [];
    const context = [...history.map(entry => entry.name + " — " + entry.text), quote].filter(Boolean).join("\n");
    return context ? quotedInput(context, text) : text;
  }

  private async mini(employee: string, text: string, draft: boolean, signal: AbortSignal, timing: ReturnType<typeof turnTiming>) {
    const thread = await this.threads.get(employee);
    signal.throwIfAborted();
    if (!this.live()) throw new Error("Call ended.");
    timing.mark(draft ? "draft.request" : "confirmed.request");
    return this.post({ operation: "turn", employee, text, draft, thread }, signal, timing.trace);
  }

  // Use chat's admission handshake. Keep consuming this subscriber so a
  // fast native reply cannot disappear between history and submission.
  private async openConversation(id: string, signal: AbortSignal, sending = false): Promise<Connection> {
    signal.throwIfAborted();
    const response = await this.fetch(conversationEndpoint(id) + "/events", {
      signal, headers: { "X-AICafe-History": "recent", ...(sending && { "X-AICafe-Stream": "sending" }) },
    });
    if ([401, 403].includes(response.status)) this.fail("Workspace access changed.");
    const events = readConversationEvents(response);
    const { value: first } = await events.next();
    if (sending && first?.type === "aicafe.stream.subscribed") return { events };
    if (first?.type === "aicafe.stream.access_revoked") this.fail("Workspace access changed.");
    if (first?.type !== "aicafe.session.snapshot") {
      await events.return(undefined);
      throw new Error("Cannot confirm conversation history.");
    }
    return { events, snapshot: first.history };
  }

  private cancelPreparation() {
    this.cancelReadAhead();
    this.preparation?.controller.abort();
    this.preparation = undefined;
  }

  // One microphone floor for all employees. A pending investigation has
  // no claim to the floor until its authorized stream has words to say.
  private releaseSpeaker(request?: AbortController) {
    if (request && this.output === request) this.output = undefined;
    if (this.output || this.speaking || this.commits || this.pending || this.choosing || this.lifetime.signal.aborted) return;
    const next = this.waiting.keys().next().value;
    if (next) {
      this.output = next;
      this.waiting.get(next)!();
    }
  }

  private takeFloor(request: AbortController) {
    request.signal.throwIfAborted();
    if (this.output === request) return;
    return new Promise<void>(resolve => {
      const done = () => {
        this.waiting.delete(request);
        request.signal.removeEventListener("abort", done);
        resolve();
      };
      this.waiting.set(request, done);
      request.signal.addEventListener("abort", done);
      this.releaseSpeaker();
    });
  }

  // Keep text delivered privately to the owner available for a follow-up,
  // without turning it into a played quote for a different employee.
  private rememberReply(person: Participant, text: string) {
    this.previous = person.id;
    this.previousReply = text;
    const history = this.exchanges.get(person.id) ?? [];
    history.push({ name: person.name, text });
    this.exchanges.set(person.id, history);
  }

  private async present(person: Participant, text: string, signal: AbortSignal, timing: ReturnType<typeof turnTiming>,
    progress: boolean, heard: (text: string) => void, thread?: string) {
    const speaker = person.id;
    if (!this.playingCaption) this.update({ speaker, status: "Preparing audio…", thread });
    const unread = await this.audio.speak(speaker, text, signal, (phrase, token, device, aligned) => {
      if (!this.live() || signal.aborted) return;
      if (phrase === undefined) return this.update({ talking: undefined, status: "Preparing audio…" });
      timing.once("playback");
      timing.once(progress ? "progress.playback" : "answer.playback");
      this.previous = speaker;
      this.previousReply = undefined;
      this.caption(person.name, phrase, token, device, aligned);
      this.update({ status: "Speaking", talking: speaker, speaker });
    }, (phrase, token) => {
      if (!this.live() || signal.aborted) return;
      if (this.playingCaption?.token === token) this.playingCaption = undefined;
      heard(phrase);
    }, timing);
    if (!unread || signal.aborted || !this.live()) return;
    // A device voice may have started, then failed mid-phrase.
    this.interruptCaption();
    if (!progress) this.rememberReply(person, unread);
    this.captions = [...this.captions, { name: person.name, self: false, at: Date.now(), text: unread, textOnly: true }];
    this.update({ captions: this.captions, talking: undefined, status: "Voice unavailable" });
  }

  // Only the initial socket can open the meeting. One short invitation,
  // then one read-only lead if the owner has not taken the floor.
  private async openFloor(manager: Participant, brief: boolean) {
    if (this.onset) await this.onset.promise;
    if (!this.live() || this.speaking || this.output || this.choosing || this.ownerAt || this.commits ||
      this.socket?.readyState !== WebSocket.OPEN) return;
    const request = this.output = new AbortController();
    const { signal } = request;
    const timing = turnTiming();
    try {
      let text = "Hi, it’s Luna — ready for a quick brief on today’s priorities?";
      if (brief) {
        this.update({ status: "Preparing your brief…", speaker: manager.id });
        const response = await this.post({ operation: "brief", employee: manager.id }, signal, timing.trace);
        const answers: string[] = [];
        let done = false;
        for await (const event of readServerEvents<MeetingEvent>(response)) {
          signal.throwIfAborted();
          if (event.type === "revoked") return this.fail("Meeting access changed.");
          if (event.type === "speech" && event.complete && !event.progress) answers.push(event.text);
          if (event.type === "done") done = true;
        }
        text = answers.join(" ");
        if (!done || !text.trim()) throw new Error("No completed brief.");
      }
      signal.throwIfAborted();
      if (!this.live()) return;
      await this.present(manager, text, signal, timing, false, phrase => this.rememberReply(manager, phrase));
      await this.audio.drain(signal);
      if (!brief && !signal.aborted && this.live()) {
        this.openingTimer = window.setTimeout(() => void this.openFloor(manager, true), 7000);
      }
    } catch {
      if (!signal.aborted && this.live()) this.update({ error: "Luna couldn’t finish the opening. You can still speak." });
    } finally {
      if (this.output === request) {
        this.releaseSpeaker(request);
        if (!this.output) this.update({ status: "Listening", speaker: undefined, talking: undefined });
      }
    }
  }

  private async respond(segment: string, automatic = false) {
    if (!Array.from(words.segment(segment)).some(word => word.isWordLike)) {
      this.cancelPreparation();
      if (this.pending) return this.hold();
      this.ownerAt = undefined;
      this.update({ owner: undefined, ownerAt: undefined, status: "Listening",
        error: "I missed that. Please repeat your request." });
      return this.releaseSpeaker();
    }
    // Overlap selection with a brief resumption window after an automatic
    // final. A manual Finish is explicit. New speech aborts this selection
    // while preserving the pending words for the complete question.
    const settle = automatic ? new Promise<void>(resolve => window.setTimeout(resolve, 320)) : undefined;
    const request = new AbortController();
    const { signal } = this.choosing = request;
    window.clearTimeout(this.continuation);
    if (this.pending && this.addressed(segment).length) this.pending = "";
    const text = this.pending = [this.pending, segment].filter(Boolean).join(" ");
    this.update({ owner: text, speaker: undefined, status: "Listening" });
    let employee: string | undefined;
    let initial: Connection | undefined;
    const timing = this.timing;
    const prepared = this.preparation;
    this.preparation = undefined;
    if (prepared && prepared.text !== text) prepared.prediction.abort();
    const reader = new AbortController();
    window.clearTimeout(this.readAheadTimer);
    let draft = this.readAhead;
    this.readAhead = undefined;
    const rejectDraft = () => {
      if (!draft) return;
      draft.controller.abort();
      draft = undefined;
      timing.mark("draft.discard");
    };
    const discard = () => { rejectDraft(); prepared?.controller.abort(); };
    signal.addEventListener("abort", discard, { once: true });
    try {
      if (this.addressed(text, true).length) return this.hold();
      // Reuse the in-flight read only when final words, employee, context
      // and chat all match. Otherwise a fresh draft can overlap the remaining
      // selection wait, using the finalized ASR segment.
      const names = this.addressed(text);
      const candidate = names.length === 1 ? names[0].id : undefined;
      const messageForDraft = candidate && this.spokenInput(text, candidate, this.participants, null);
      if (draft && (draft.text !== text || draft.employee !== candidate || draft.input !== messageForDraft ||
        draft.thread !== this.threads.get(draft.employee))) rejectDraft();
      if (automatic && !draft && candidate && messageForDraft) draft = this.startDraft(text, candidate, messageForDraft, timing);
      // Never wait for a stale prediction. A changed final gets its
      // own decision and can reuse only a read of the exact same thread.
      const early = prepared?.text === text && !prepared.prediction.signal.aborted ? await prepared.result : undefined;
      signal.throwIfAborted();
      const { floor, participants, reference } = early ?? await this.select(text, signal);
      signal.throwIfAborted();
      if (participants) {
        this.participants = participants;
        this.update({ team: participants });
      }
      if (floor !== candidate || (reference && reference !== floor)) rejectDraft();
      if (floor === "hold") return this.hold();
      if (settle) {
        await settle;
        // Silero can already have heard the next syllable while it waits
        // for enough positive frames to distinguish speech from noise.
        // A real start interrupts this choice. A misfire releases it.
        if (this.onset) await this.onset.promise;
      }
      signal.throwIfAborted();
      this.caption("You", text);
      this.pending = "";
      this.ownerAt = undefined;
      this.update({ owner: undefined, ownerAt: undefined });
      if (floor === "quiet" || floor === "clarify") {
        // Silence also applies to answers still in flight. This closes
        // meeting delivery only. The chat owns any accepted work.
        if (floor === "quiet") for (const pending of this.requests.values()) pending.abort();
        this.update({ status: "Listening",
          error: floor === "clarify" ? "Who did you mean? Say their name and repeat your request." : undefined });
        return;
      }
      if (!this.live() || !participants?.some(p => p.id === floor)) throw new Error("Participant unavailable.");
      this.previous = floor;
      this.previousReply = undefined;
      const spokenInput = this.spokenInput(text, floor, participants, reference);
      const exchange = this.exchanges.get(floor) ?? [];
      exchange.push({ name: "Owner", text });
      this.exchanges.set(floor, exchange);
      this.skipContext = false;
      this.choosing = undefined;
      // Supersede this employee’s earlier delivery. Accepted durable work outlives the call.
      employee = floor;
      this.requests.get(floor)?.abort();
      this.requests.set(floor, request);
      this.update({ speaker: floor, thread: undefined, skipContext: false });
      this.releaseSpeaker();
      const spoken = new Map<string, string>();
      const heard = new Map<string, Heard>();
      let playback = Promise.resolve();
      let sequence = 0;
      const updates = new Set<string>();
      let lastUpdate = -Infinity;
      const play = (reply: { id: string; text: string; complete: boolean; employee?: string; progress?: boolean }, id?: string) => {
        const speaker = reply.employee ?? floor;
        const person = participants.find((p: Participant) => p.id === speaker);
        if (!person) return;
        if (reply.progress) {
          // Mini, its confirmed fallback and managed work share one turn.
          // Never queue a follow-up update over an active conversation.
          const now = performance.now();
          const text = reply.text.trim();
          if (!reply.complete || !text || updates.has(text) || now - lastUpdate < 8000 ||
              (updates.size && (this.output || this.speaking || this.choosing || this.pending))) return;
          lastUpdate = now;
          updates.add(text);
        }
        const prior = spoken.get(reply.id) ?? "";
        const prefix = playablePrefix(reply.text, reply.complete, prior);
        const next = prefix.slice(prior.length);
        if (!next.trim()) return;
        timing.mark(reply.progress ? "progress.release" : "answer.release");
        spoken.set(reply.id, prefix);
        // Reading native events never waits on synthesis. Queue
        // phrases in order and release the floor across work gaps.
        const position = ++sequence;
        playback = playback.then(async () => {
          await this.takeFloor(request);
          signal.throwIfAborted();
          if (!this.live()) return;
          await this.present(person, next, signal, timing, !!reply.progress, phrase => {
            if (reply.progress) return;
            let entry = heard.get(reply.id);
            if (!entry) {
              entry = { speaker, request: speaker === floor ? text : undefined, name: person.name, audience: participants.map(p => p.id), text: "" };
              heard.set(reply.id, entry);
              this.heard.push(entry);
              const replies = this.exchanges.get(speaker) ?? [];
              replies.push(entry);
              this.exchanges.set(speaker, replies);
              this.update({ hasContext: true });
            }
            entry.text = [entry.text, phrase].filter(Boolean).join(" ");
          }, id);
          if (position === sequence) void this.audio.drain(signal).then(() => {
            if (position !== sequence || signal.aborted) return;
            this.releaseSpeaker(request);
            if (!this.output) this.update({ status: "Listening", talking: undefined, speaker: undefined });
          });
        }).catch(() => {
          if (!signal.aborted) this.turnError(request);
        });
      };
      this.working.add(floor);
      this.update({ status: "Working…", working: [...this.working] });
      if (draft && (draft.input !== spokenInput || draft.thread !== this.threads.get(floor))) rejectDraft();
      const speculative = await draft?.response;
      signal.throwIfAborted();
      const receiveMini = async (response: Response, predicted: boolean) => {
        const parts = new Map<string, string>();
        const answers: Extract<MeetingEvent, { type: "speech" }>[] = [];
        for await (const event of readServerEvents<MeetingEvent>(response)) {
          signal.throwIfAborted();
          if (!this.live()) throw new Error("Call ended.");
          if (event.type === "revoked") {
            this.fail("Meeting access changed.");
            throw new Error("Meeting ended.");
          }
          // Only predictions are guaranteed effect-free. A failed confirmed
          // request may have written already and must never be replayed.
          if (event.type === "failed" && predicted) return "confirm";
          if (event.type === "failed") throw new Error("Meeting turn interrupted.");
          if (event.type !== "speech") {
            if (predicted && event.type === "done") {
              timing.mark("draft.hit");
              for (const answer of answers) play(answer);
            }
            return event.type;
          }
          if (event.progress) {
            // The predicted stream is only read after speaker, words
            // and context match. A write fallback shares the same guard.
            play(event);
            continue;
          }
          const full = event.complete ? event.text : (parts.get(event.id) ?? "") + event.text;
          parts.set(event.id, full);
          // A draft may still request a write. Wait for a complete answer
          // before using it so confirmation cannot cause duplicate speech.
          if (!predicted) play({ ...event, text: full });
          else if (event.complete) answers.push(event);
        }
        throw new Error("Meeting answer interrupted.");
      };
      const first = speculative && await receiveMini(speculative, true);
      if (first === "done") draft = undefined;
      else rejectDraft();
      const result = !first || first === "confirm"
        ? await receiveMini(await this.mini(floor, spokenInput, false, signal, timing), false) : first;
      if (result === "done") {
        await playback;
        signal.throwIfAborted();
        if (this.output === request) await this.audio.drain(signal);
        if (!signal.aborted) timing.mark("answer.completed");
        return;
      }
      if (result !== "managed" || !this.live()) throw new Error("Unconfirmed handoff.");
      // Keep the same confirmed input on both paths. Earlier exchanges are
      // composer quotes. Only the current owner request is unquoted.
      signal.throwIfAborted();
      const content: ConversationInput["content"] = [{ type: "input_text", text: spokenInput }];
      const previous = this.threads.get(floor);
      const known = new Set<string>();
      const read = prepared?.read;
      if (prepared?.employee !== floor || read?.thread !== previous) discard();
      // Keep rapid follow-ups in microphone order per employee. Only wait for
      // the POST acknowledgement, never for the employee's work to finish.
      const thread = previous ? previous.then(async id => {
        this.lifetime.signal.throwIfAborted();
        const endpoint = conversationEndpoint(id);
        // The accepted owner's input remains ordered even if a later
        // question supersedes its audio before this request is acknowledged.
        initial = (read?.thread === previous ? await read.connection : undefined)
          ?? await this.openConversation(id, AbortSignal.any([this.lifetime.signal, reader.signal]), true);
        this.lifetime.signal.throwIfAborted();
        if (!this.live()) throw new Error("Call ended.");
        await submitConversationInput((url, init) => this.fetch(url, {
          ...init, headers: { ...init?.headers, "X-AICafe-Employee-Id": floor },
        }), endpoint, content, sessionStorage);
        return id;
      }) : this.workspace.startConversation(floor, content);
      this.threads.set(floor, thread);
      thread.catch(() => {
        if (this.threads.get(floor) !== thread) return;
        if (!previous) this.threads.delete(floor);
        else previous.then(id => this.threads.set(floor, Promise.resolve(id)), () => this.threads.delete(floor));
      });
      const id = await thread;
      signal.throwIfAborted();
      signal.addEventListener("abort", () => reader.abort(), { once: true });
      if (!this.output && !this.speaking && !this.choosing && this.previous === floor)
        this.update({ status: "Working…", thread: id });

      let history: ConversationHistory = { items: [], artifacts: [], status: "idle" };
      let baseline = !!previous;
      while (!signal.aborted) {
        const connection = initial ?? await this.openConversation(id, signal);
        initial = undefined;
        const receive = async function* () {
          try {
            if (connection.snapshot) yield { type: "aicafe.session.snapshot" as const, history: connection.snapshot };
            yield* connection.events;
          } finally {
            await connection.events.return(undefined);
          }
        };
        for await (const event of receive()) {
          signal.throwIfAborted();
          if (event.type === "aicafe.stream.access_revoked") return this.fail("Workspace access changed.");
          if (event.type === "aicafe.stream.interrupted" || event.type === "error") break;
          // The first snapshot can already include our own input. Only a
          // native live echo can disambiguate it from old identical messages.
          if (baseline && event.type === "aicafe.session.snapshot") {
            for (const item of event.history.items) if (ownerMessage(item)) known.add(item.id);
            baseline = false;
          }
          if (event.type === "agent.session.turn.item.added" && event.item.type === "message" && ownerMessage(event.item))
            known.delete(event.item.id);
          history = applyConversationEvent(history, event);
          const answer = meetingReply(history, known, content);

          if (history.status === "failed" || history.status === "budget_reached" ||
            history.latestTurn?.status === "failed" || history.latestTurn?.status === "cancelled") {
            throw new Error("Check the conversation for details.");
          }
          if (!answer) continue;
          for (const reply of answer.replies) {
            // Speak fresh, complete, owner-visible updates only while
            // the job is running. Never voice old commentary on recovery.
            if (reply.progress) {
              if (answer.done || answer.replies.some(r => !r.progress) ||
                  event.type !== "agent.session.turn.item.done" || event.item.id !== reply.id) continue;
            }
            // A saved preview can change on recovery. Stream only actual
            // native final-answer deltas, or a completed message/receipt.
            if (!reply.complete && (event.type !== "agent.session.turn.output_text.delta" || event.item_id !== reply.id)) continue;
            play(reply, id);
          }
          if (!answer.done) continue;
          await playback;
          signal.throwIfAborted();
          if (this.output === request) await this.audio.drain(signal);
          if (!signal.aborted && spoken.size) timing.mark("answer.completed");
          if (!signal.aborted && !this.output && !this.speaking && !this.choosing && (answer.waiting || !spoken.size))
            this.update({ status: answer.waiting ? "Your response is needed in chat." : "See the result in chat." });
          return;
        }
        timing.mark("chat.retry");
        // Reattach only the read stream, never resubmit on a disconnect.
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    } catch {
      if (!signal.aborted) this.turnError(request);
    } finally {
      discard();
      reader.abort();
      if (initial) void initial.events.return(undefined);
      if (this.choosing === request) this.choosing = undefined;
      if (employee && this.requests.get(employee) === request) {
        this.requests.delete(employee);
        this.working.delete(employee);
        this.update({ working: [...this.working] });
      }
      this.releaseSpeaker(request);
      if (employee && this.threads.has(employee) && !this.lifetime.signal.aborted) void this.workspace.refreshCatalog();
    }
  }

  private turnError(request: AbortController) {
    if (this.choosing === request) {
      this.pending = "";
      this.ownerAt = undefined;
      this.update({ owner: undefined });
    }
    if (this.output === request) this.interrupt();
    else request.abort();
    this.update({ ...(!this.output && !this.speaking && { status: "Listening" }),
      error: "Couldn’t finish this turn. Check chat and “Learned from you” before repeating the request." });
  }

  mute() {
    this.muted = !this.muted;
    for (const track of this.mic?.getAudioTracks() ?? []) track.enabled = !this.muted;
    if (this.muted) {
      if (this.speaking) this.update({ talking: undefined });
      this.mutedCommits += this.commits;
      this.discardSpeech();
      this.releaseSpeaker();
      if (!this.mutedCommits && this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "input_audio_buffer.clear" }));
    } else if (!this.mutedCommits && this.socket?.readyState === WebSocket.OPEN) {
      void this.detector?.start().catch(() => this.fail("Microphone unavailable."));
    }
    this.update({ muted: this.muted, owner: undefined, partial: false });
  }

  private interruptCaption() {
    const current = this.playingCaption;
    if (current) {
      this.playingCaption = undefined;
      this.captions = this.captions.map(c => c === current.caption ? { ...c, text: current.aligned ? c.text : "", interrupted: true } : c);
      this.update({ captions: this.captions });
    }
  }

  interrupt() {
    window.clearTimeout(this.openingTimer);
    this.resolveOnset();
    this.cancelPreparation();
    this.choosing?.abort();
    this.choosing = undefined;
    this.output?.abort();
    this.output = undefined;
    this.interruptCaption();
    this.audio.stop();
    if (!this.lifetime.signal.aborted) this.update({ status: "Listening", talking: undefined, speaker: undefined });
    this.releaseSpeaker();
  }

  private fail(error: string) {
    if (this.lifetime.signal.aborted) return;
    this.update({ error, talking: undefined, ends: undefined, owner: undefined, listening: false, hasContext: false, partial: false, speaker: undefined, thread: undefined, status: "Call ended" });
    this.close();
  }

  close() {
    if (this.lifetime.signal.aborted) return;
    window.clearTimeout(this.continuation);
    this.lifetime.abort();
    for (const request of this.requests.values()) request.abort();
    this.requests.clear();
    this.working.clear();
    this.heard = [];
    this.exchanges.clear();
    window.clearTimeout(this.expiry);
    window.clearTimeout(this.renewal);
    this.release();
    this.interrupt();
    this.socket?.close(1000);
    this.cancelTurnPause();
    this.smartTurn?.close();
    void this.detector?.destroy();
    this.mic?.getTracks().forEach(track => track.stop());
    this.audio.close();
  }
}
