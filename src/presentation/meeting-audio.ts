import type { OpenAIRealtimeWebSocket } from "openai/realtime/websocket";
import { workspaceEndpoints } from "../application/workspace-contract";
import type { AuthorizedFetch } from "./workspace-data";

export function meetingTransport(fetchAuthorized: AuthorizedFetch, revoked: (message: string) => void, call?: () => string | undefined) {
  return async (body: { operation: string } & Record<string, unknown>, signal: AbortSignal) => {
    signal.throwIfAborted();
    const response = await fetchAuthorized(workspaceEndpoints.meeting, {
      method: "POST", body: JSON.stringify({ ...body, call: call?.() }), keepalive: body.operation === "leave", headers: { "Content-Type": "application/json" }, signal,
    });
    if (response.status === 401 || response.status === 403) revoked("Meeting access changed.");
    if (response.status === 410 || (!response.ok && ["join", "renew"].includes(body.operation))) {
      const reason = await response.json().catch(() => null);
      revoked(reason?.error ?? "Meeting unavailable.");
    }
    if (!response.ok) throw new Error("Meeting service unavailable.");
    return response;
  };
}

type Transport = ReturnType<typeof meetingTransport>;

// Keep the complete original words, amounts and symbols even if a delivery
// model attempts to answer a question, paraphrase, or add a confirmation.
export function spokenText(original: string, phrased: string) {
  const words = (s: string) => s.replace(/[,;](?=\s)/g, "").replace(/\s+/g, " ").trim();
  return words(original) === words(phrased) ? phrased : original;
}

// Browser sessions carry no tools, history, credentials for MCP, or audio.
// Each out-of-band response only receives the current employee's own words.
export class MeetingAudio {
  private voices = new Map<string, OpenAIRealtimeWebSocket>();
  private playing = new Set<AudioBufferSourceNode>();
  private next = 0;
  constructor(readonly context: AudioContext, private post: Transport) {}

  private async phrase(employee: string, text: string, signal: AbortSignal) {
    signal.throwIfAborted();
    let voice = this.voices.get(employee);
    if (!voice || voice.socket.readyState !== WebSocket.OPEN) {
      const [{ OpenAIRealtimeWebSocket }, { value }] = await Promise.all([
        import("openai/realtime/websocket"),
        this.post({ operation: "voice", employee }, signal).then(r => r.json()),
      ]);
      signal.throwIfAborted();
      voice = new OpenAIRealtimeWebSocket({ model: "gpt-realtime-2.1-mini" },
        { apiKey: value, baseURL: "https://api.openai.com/v1" });
      this.voices.set(employee, voice);
      const connection = voice;
      connection.on("error", () => connection.close());
    }
    const session = voice;
    return new Promise<string>((resolve, reject) => {
      let result = "";
      const delta = (event: { delta: string }) => { result += event.delta; };
      const cleanup = () => {
        signal.removeEventListener("abort", abort);
        session.off("response.output_text.delta", delta).off("response.done", done).off("close", closed);
        session.socket.removeEventListener("open", send);
      };
      const closed = () => { cleanup(); resolve(text); };
      const done = () => { cleanup(); resolve(spokenText(text, result)); };
      const abort = () => {
        cleanup();
        if (session.socket.readyState === WebSocket.OPEN) session.send({ type: "response.cancel" });
        session.close();
        reject(signal.reason);
      };
      const send = () => session.send({ type: "response.create", response: {
        conversation: "none", output_modalities: ["text"],
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text }] }],
      } });
      session.on("response.output_text.delta", delta).once("response.done", done).once("close", closed);
      signal.addEventListener("abort", abort, { once: true });
      if (session.socket.readyState === WebSocket.OPEN) send();
      else session.socket.addEventListener("open", send, { once: true });
    });
  }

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

  async speak(employee: string, original: string, signal: AbortSignal, cue: (text?: string) => void) {
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(original)) {
      // NIM accepts up to 2,000 normalized characters. Preserve even unbroken input.
      const points = Array.from(segment);
      for (let i = 0; i < points.length; i += 2000) {
        const piece = points.slice(i, i + 2000).join("").trim();
        if (!piece) continue;
        const text = await this.phrase(employee, piece, signal);
        const response = await this.post({ operation: "speak", employee, text }, signal);
        if (!response.body) throw new Error("Missing audio.");
        const reader = response.body.getReader();
        let carry: number | undefined;
        let first = true;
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
          const samples = new DataView(bytes.buffer, bytes.byteOffset);
          const buffer = this.context.createBuffer(1, length, 22050);
          const channel = buffer.getChannelData(0);
          for (let n = 0; n < length; n++) channel[n] = samples.getInt16(n * 2, true) / 32768;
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
          source.start(at);
          if (first) {
            this.cues.push({ at, show: () => { if (!signal.aborted) cue(piece); } });
            this.flush();
            first = false;
          }
          this.next = at + buffer.duration;
        }
        if (first) throw new Error("Empty audio.");
      }
    }
    signal.throwIfAborted();
    const last = Array.from(this.playing).at(-1);
    if (last) await new Promise<void>(resolve => last.addEventListener("ended", () => resolve(), { once: true }));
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
    for (const voice of this.voices.values()) voice.close();
    void this.context.close();
  }
}
