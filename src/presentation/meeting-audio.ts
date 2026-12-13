import type { OpenAIRealtimeWebSocket } from "openai/realtime/websocket";
import { workspaceEndpoints } from "../application/workspace-contract";
import type { AuthorizedFetch } from "./workspace-data";

export function meetingTransport(fetchAuthorized: AuthorizedFetch, revoked: () => void) {
  return async (body: object, signal: AbortSignal) => {
    signal.throwIfAborted();
    const response = await fetchAuthorized(workspaceEndpoints.meeting, {
      method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, signal,
    });
    if (response.status === 401 || response.status === 403) revoked();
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

  async speak(employee: string, original: string, signal: AbortSignal) {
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
          source.onended = () => this.playing.delete(source);
          const at = Math.max(this.context.currentTime, this.next);
          source.start(at);
          this.next = at + buffer.duration;
        }
      }
    }
    signal.throwIfAborted();
    const last = Array.from(this.playing).at(-1);
    if (last) await new Promise<void>(resolve => last.addEventListener("ended", () => resolve(), { once: true }));
  }

  stop() {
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
