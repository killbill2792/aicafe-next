import { workspaceEndpoints } from "../application/workspace-contract";
import type { AuthorizedFetch } from "./workspace-data";

class VoiceUnavailable extends Error {}

export function meetingTransport(fetchAuthorized: AuthorizedFetch, revoked: (message: string) => void, call?: () => string | undefined) {
  return async (body: { operation: string } & Record<string, unknown>, signal: AbortSignal, trace?: string) => {
    signal.throwIfAborted();
    const response = await fetchAuthorized(workspaceEndpoints.meeting, {
      method: "POST", body: JSON.stringify({ ...body, call: call?.() }), keepalive: body.operation === "leave", headers: { "Content-Type": "application/json", ...(trace && { "X-AICafe-Turn": trace }) }, signal,
    });
    signal.throwIfAborted();
    if (response.status === 401 || response.status === 403) revoked("Meeting access changed.");
    if (response.status === 410 || (!response.ok && ["join", "renew"].includes(body.operation))) {
      const reason = await response.json().catch(() => null);
      revoked(reason?.error ?? "Meeting unavailable.");
    }
    if (body.operation === "speak" && response.status === 503 &&
      (await response.json().catch(() => null))?.code === "voice_unavailable") throw new VoiceUnavailable();
    if (!response.ok) throw new Error("Meeting service unavailable.");
    return response;
  };
}

type Transport = ReturnType<typeof meetingTransport>;
type Cue = (text?: string, token?: object, device?: boolean, aligned?: boolean) => void;

function timedWords(text: string, header: string | null, duration: number) {
  if (!header) return;
  try {
    const ends = JSON.parse(header);
    const words = [...text.matchAll(/\S+/gu)];
    if (!Array.isArray(ends) || ends.length !== words.length || !ends.length ||
      !ends.every((end, i) => Number.isFinite(end) && end >= (ends[i - 1] ?? 0) && end <= duration * 1000 + 100)) return;
    return words.map((word, i) => ({
      time: Math.min(duration, ends[i] / 1000),
      text: text.slice(0, word.index + word[0].length),
    }));
  } catch { return; }
}

// Use natural clause boundaries for long utterances. A space and the
// following word must both have arrived. Never split a formatted number.
export function* speechPhrases(text: string) {
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text)) {
    let start = 0;
    for (const boundary of segment.matchAll(/[,;:，；：—]\s+(?=\S)/gu)) {
      const end = boundary.index + boundary[0].length;
      // Leave short introductory words attached to their sentence.
      if (end - start < 32) continue;
      yield segment.slice(start, end);
      start = end;
    }
    yield segment.slice(start);
  }
}

function* pieces(text: string) {
  for (const segment of speechPhrases(text)) {
    // NIM accepts up to 2,000 normalized characters, including unbroken text.
    const points = Array.from(segment);
    for (let i = 0; i < points.length; i += 2000) {
      const piece = points.slice(i, i + 2000).join("").trim();
      if (piece) yield piece;
    }
  }
}

export class MeetingAudio {
  private playing = new Set<AudioBufferSourceNode>();
  private next = 0;
  private deviceVoices = new Map<string, SpeechSynthesisVoice>();
  constructor(readonly context: AudioContext, private post: Transport) {}

  // Streaming PCM carries no word timestamps. Reveal each original phrase
  // when its first buffer reaches the audio clock, never on text arrival.
  private cues: { at: number; show: () => void }[] = [];
  private timer?: number;
  private flush = () => {
    window.clearTimeout(this.timer);
    while (this.cues.length && this.cues[0].at <= this.context.currentTime) this.cues.shift()!.show();
    const next = this.cues[0];
    if (next) this.timer = window.setTimeout(this.flush, Math.max(5, (next.at - this.context.currentTime) * 1000));
  };

  // Browser defaults may send the reply to a remote service. Only use
  // an explicitly local voice, and never displace another reader's queue.
  private async deviceSpeech(employee: string, text: string, signal: AbortSignal,
    cue: Cue, heard: (text: string, token: object) => void) {
    try {
      const synth = window.speechSynthesis;
      if (!synth || synth.speaking || synth.pending || synth.paused) return false;
      const local = synth.getVoices().filter(v => v.localService && /^en(-|$)/i.test(v.lang));
      if (!local.length) return false;
      const previous = this.deviceVoices.get(employee);
      const voice = local.find(v => v === previous) ?? local[this.deviceVoices.size % local.length];
      this.deviceVoices.set(employee, voice);
      const line = new SpeechSynthesisUtterance(text);
      line.voice = voice;
      line.lang = voice.lang;
      const token = {};
      return await new Promise<boolean>(resolve => {
        let started = false, settled = false;
        const finish = (complete: boolean, cancel = false) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          signal.removeEventListener("abort", stop);
          line.onstart = line.onend = line.onerror = null;
          if (started && !signal.aborted) {
            if (complete) heard(text, token);
            cue();
          }
          resolve(complete && started);
          if (cancel) synth.cancel();
        };
        const stop = () => finish(false, true);
        // Some browsers block synthesis without ever dispatching start.
        const timer = window.setTimeout(stop, 1500);
        line.onstart = () => {
          if (settled || signal.aborted) return;
          window.clearTimeout(timer);
          started = true;
          cue(text, token, true);
        };
        line.onend = () => finish(true);
        line.onerror = () => finish(false);
        signal.addEventListener("abort", stop, { once: true });
        try { synth.speak(line); } catch { finish(false); }
      });
    } catch { return false; }
  }

  private schedule(buffer: AudioBuffer, signal: AbortSignal, cue: Cue) {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    this.playing.add(source);
    source.onended = () => {
      if (!this.playing.delete(source) || signal.aborted) return;
      this.flush();
      if (!this.playing.size) cue();
    };
    const at = Math.max(this.context.currentTime, this.next);
    this.next = at + buffer.duration;
    source.start(at);
    return { source, at };
  }

  async speak(employee: string, original: string, signal: AbortSignal, cue: Cue,
    heard: (text: string, token: object) => void, timing?: { trace: string; mark: (phase: string) => void }) {
    // One phrase of lookahead overlaps the network with streamed playback.
    // Keep the reader ordered even when a shorter second request wins.
    const phrases = pieces(original);
    const fetchNext = () => {
      const piece = phrases.next().value;
      if (!piece) return;
      timing?.mark("synthesis");
      const response = this.post({ operation: "speak", employee, text: piece }, signal, timing?.trace);
      // Cancellation or failure can precede the current reader reaching EOF.
      void response.catch(() => {});
      return { piece, response };
    };
    let pending = fetchNext();
    while (pending) {
      const { piece } = pending;
      let response: Response;
      let decoded: AudioBuffer | undefined;
      try {
        response = await pending.response;
        signal.throwIfAborted();
        if (response.headers.get("Content-Type") === "audio/wav") {
          try { decoded = await this.context.decodeAudioData(await response.arrayBuffer()); }
          catch { throw new VoiceUnavailable(); }
        }
      } catch (error) {
        if (!(error instanceof VoiceUnavailable)) throw error;
        // Earlier phrases can still be on the audio clock. Don't hide them
        // or attribute the unread remainder to the spoken conversation.
        await this.drain(signal);
        signal.throwIfAborted();
        const remaining = [piece, ...phrases];
        const check = () => this.post({ operation: "checkDelivery", employee }, signal, timing?.trace);
        for (const [index, text] of remaining.entries()) {
          await check();
          signal.throwIfAborted();
          const complete = await this.deviceSpeech(employee, text, signal, cue, heard);
          signal.throwIfAborted();
          if (!complete) {
            // The device can fail after playback started. Text needs current
            // authority at release, even when an earlier check succeeded.
            await check();
            signal.throwIfAborted();
            return remaining.slice(index).join(" ");
          }
        }
        return;
      }
      signal.throwIfAborted();
      if (decoded) {
        pending = fetchNext();
        timing?.mark("audio.bytes");
        const token = {};
        const { source, at } = this.schedule(decoded, signal, cue);
        const timeline = timedWords(piece, response.headers.get("X-AICafe-Word-Ends"), decoded.duration);
        const show = (text: string, time: number) => this.cues.push({ at: at + time,
          show: () => { if (!signal.aborted) cue(text, token, undefined, !!timeline); } });
        show(timeline ? "" : piece, 0);
        for (const word of timeline ?? []) show(word.text, word.time);
        source.addEventListener("ended", () => { if (!signal.aborted) heard(piece, token); }, { once: true });
        this.flush();
        continue;
      }
      if (!response.body) throw new Error("Missing audio.");
      const reader = response.body.getReader();
      pending = fetchNext();
      let carry: number | undefined;
      let first = true;
      const token = {};
      let tail: AudioBufferSourceNode | undefined;
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        let bytes = value;
        if (carry !== undefined) {
          bytes = new Uint8Array(value.length + 1);
          bytes[0] = carry;
          bytes.set(value, 1);
        }
        carry = bytes.length % 2 ? bytes.at(-1) : undefined;
        const length = Math.floor(bytes.length / 2);
        if (!length) continue;
        if (first) timing?.mark("audio.bytes");
        const samples = new DataView(bytes.buffer, bytes.byteOffset);
        const buffer = this.context.createBuffer(1, length, 22050);
        const channel = buffer.getChannelData(0);
        for (let n = 0; n < length; n++) channel[n] = samples.getInt16(n * 2, true) / 32768;
        const { source, at } = this.schedule(buffer, signal, cue);
        tail = source;
        if (first) {
          this.cues.push({ at, show: () => { if (!signal.aborted) cue(piece, token); } });
          this.flush();
          first = false;
        }
      }
      if (carry !== undefined) throw new Error("Incomplete audio sample.");
      if (!tail) throw new Error("Empty audio.");
      // A caption starts at onset. Only a fully played phrase can be
      // quoted to another employee, even when several buffers are queued.
      const finish = () => { if (!signal.aborted) heard(piece, token); };
      if (!this.playing.has(tail)) finish();
      else tail.addEventListener("ended", finish, { once: true });
    }
  }

  async drain(signal: AbortSignal) {
    signal.throwIfAborted();
    const last = Array.from(this.playing).at(-1);
    if (last) await new Promise<void>(resolve => {
      const done = () => {
        last.removeEventListener("ended", done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      last.addEventListener("ended", done);
      signal.addEventListener("abort", done);
    });
  }

  stop() {
    window.clearTimeout(this.timer);
    this.cues = [];
    for (const sound of this.playing) sound.stop();
    this.playing.clear();
    this.next = 0;
  }

  close() {
    this.stop();
    void this.context.close();
  }
}
