import { openOwnerRequests, ownerMessage, type ConversationHistory, type ConversationInput } from "../application/conversation-contract";
import type { EmployeeSummary } from "../application/workspace-contract";
import {
  applyConversationEvent, conversationEndpoint, matchingNativeInput, readConversationEvents, submitConversationInput,
} from "./managed-conversation-adapter";
import { MeetingAudio, meetingTransport } from "./meeting-audio";
import type { AuthorizedFetch, WorkspaceData } from "./workspace-data";

type Participant = Pick<EmployeeSummary, "id" | "name" | "role">;
export type CallState = {
  status: string;
  team: Participant[];
  listening: boolean;
  muted: boolean;
  speaker?: string;
  owner?: string;
  reply?: string;
  thread?: string;
  error?: string;
};

// Scope speech to the newly echoed input and its own root turn, including
// after a reconnect. Never read a previous answer, peer history or tool trace.
export function meetingReply(history: ConversationHistory, known: Set<string>, content: ConversationInput["content"]) {
  const id = matchingNativeInput(history, known, content);
  const index = history.items.findIndex(item => item.id === id && ownerMessage(item));
  if (index < 0) return;
  const turn = history.items[index].turn_id;
  const items = history.items.slice(index + 1);
  if (items.some(ownerMessage) || history.subagentTurns?.[turn]) return;
  const replies = items.flatMap(item => item.type === "message" && item.role === "assistant" &&
    item.turn_id === turn && item.phase !== "commentary" && !known.has(item.id) ? [item] : []);
  const text = replies.map(item => item.content.map(part => part.type === "output_text" ? part.text : "").join("")).join("\n");
  const waiting = history.status === "requires_action" || openOwnerRequests(history).some(item => item.turn_id === turn);
  const ended = history.latestTurn?.id === turn && history.latestTurn.status === "completed";
  return { text, waiting, done: waiting || ended || history.status === "idle",
    complete: replies.length > 0 && replies.every(item => item.status === "completed") };
}

export class MeetingCall {
  private lifetime = new AbortController();
  private turn = new AbortController();
  private post;
  private audio;
  private mic?: MediaStream;
  private socket?: WebSocket;
  private threads = new Map<string, Promise<string>>();
  private partial = "";
  private previous?: string;
  private muted = false;

  constructor(private fetch: AuthorizedFetch, private workspace: Pick<WorkspaceData, "startConversation" | "refreshCatalog">,
    private update: (state: Partial<CallState>) => void) {
    this.post = meetingTransport(fetch);
    this.audio = new MeetingAudio(new AudioContext({ sampleRate: 24000 }), this.post);
  }

  async join() {
    const { signal } = this.lifetime;
    try {
      await this.audio.context.resume();
      signal.throwIfAborted();
      this.mic = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      if (signal.aborted) return this.mic.getTracks().forEach(t => t.stop());
      this.mic.getAudioTracks()[0].onended = () => this.fail("Microphone disconnected.");
      await this.audio.context.audioWorklet.addModule("/meeting-mic.js");
      const mic = new AudioWorkletNode(this.audio.context, "meeting-mic", { numberOfOutputs: 0 });
      this.audio.context.createMediaStreamSource(this.mic).connect(mic);
      mic.port.onmessage = ({ data }) => {
        if (this.socket?.readyState === WebSocket.OPEN && !signal.aborted) {
          const audio = btoa(String.fromCharCode(...new Uint8Array(data)));
          this.socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio }));
        }
      };
      await this.connect(true);
    } catch {
      this.fail("Couldn’t join. Check microphone permission and your connection.");
    }
  }

  private async connect(reconnect: boolean) {
    const { signal } = this.lifetime;
    const { value, participants } = await (await this.post({ operation: "listen" }, signal)).json();
    signal.throwIfAborted();
    const socket = this.socket = new WebSocket("wss://api.dotwave.ai/v1/realtime?token=" + encodeURIComponent(value));
    const seen = new Set<string>();
    socket.onopen = () => this.update({ status: "Listening", listening: true, team: participants });
    socket.onmessage = ({ data }) => {
      if (signal.aborted || this.socket !== socket) return;
      const event = JSON.parse(data);
      switch (event.type) {
        case "error": return this.fail("Live transcription stopped. Check the conversation before repeating a request.");
        case "input_audio_buffer.speech_started":
          this.interrupt();
          this.update({ status: "Listening", speaker: undefined, reply: undefined, error: undefined });
          break;
        case "conversation.item.input_audio_transcription.delta":
          this.update({ owner: this.partial + event.delta });
          this.partial += event.delta;
          break;
        case "conversation.item.input_audio_transcription.completed":
          if (seen.has(event.item_id)) break;
          seen.add(event.item_id);
          if (event.transcript.trim()) void this.respond(event.transcript.trim());
          break;
      }
    };
    socket.onclose = () => {
      if (signal.aborted) return;
      this.interrupt();
      this.partial = "";
      if (!reconnect) return this.fail("Disconnected. Check your conversation before rejoining.");
      this.update({ listening: false, status: "Reconnecting…", error: "Check chat for the last request. Unfinished speech was discarded." });
      void this.connect(false).catch(() => this.fail("Couldn’t reconnect."));
    };
  }

  private pending = "";
  private async respond(segment: string) {
    this.interrupt();
    const { signal } = this.turn = new AbortController();
    const text = this.pending = [this.pending, segment].filter(Boolean).join(" ");
    this.partial = "";
    this.update({ owner: text, reply: undefined, speaker: undefined, status: "Listening" });
    try {
      const { floor } = await (await this.post({ operation: "floor", previous: this.previous, text }, signal)).json();
      signal.throwIfAborted();
      if (floor === "hold") return;
      this.pending = "";
      if (floor === "quiet") return;
      this.previous = floor;
      this.update({ speaker: floor, status: "Sending…", thread: undefined });
      const content: ConversationInput["content"] = [{ type: "input_text", text }];
      let thread = this.threads.get(floor);
      const known = new Set<string>();
      if (!thread) {
        // First message uses the same native creation receipt as the composer.
        thread = this.workspace.startConversation(floor, content);
        this.threads.set(floor, thread);
        thread.catch(() => this.threads.delete(floor));
      } else {
        const endpoint = conversationEndpoint(await thread);
        const saved = await this.fetch(endpoint, { signal });
        if (!saved.ok) throw new Error("Conversation unavailable.");
        for (const item of (await saved.json() as ConversationHistory).items) known.add(item.id);
        signal.throwIfAborted();
        // Do not attach the playback abort signal to durable submissions.
        await submitConversationInput(this.fetch, endpoint, content, sessionStorage);
      }
      const id = await thread;
      signal.throwIfAborted();
      this.update({ status: "Working…", thread: id });
      const events = conversationEndpoint(id) + "/events";
      let history: ConversationHistory = { items: [], artifacts: [], status: "idle" };
      while (!signal.aborted) {
        const response = await this.fetch(events, { signal });
        for await (const event of readConversationEvents(response)) {
          signal.throwIfAborted();
          if (event.type === "aicafe.stream.access_revoked") return this.fail("Workspace access changed.");
          if (event.type === "aicafe.stream.interrupted" || event.type === "error") break;
          history = applyConversationEvent(history, event);
          const answer = meetingReply(history, known, content);
          if (answer?.text) this.update({ reply: answer.text });
          if (history.status === "failed" || history.status === "budget_reached" ||
            history.latestTurn?.status === "failed" || history.latestTurn?.status === "cancelled") {
            this.update({ status: "Check the conversation for details." });
            return;
          }
          if (!answer?.done) continue;
          if (answer.complete && answer.text) {
            this.update({ status: "Speaking" });
            await this.audio.speak(floor, answer.text, signal);
            signal.throwIfAborted();
          }
          this.update({ status: answer.waiting ? "Your response is needed in chat." : answer.text ? "Listening" : "See the result in chat." });
          return;
        }
        // Reattach only the read stream, never resubmit on a disconnect.
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    } catch {
      if (!signal.aborted) this.update({ status: "Listening", error: "Couldn’t finish this turn. Check chat before repeating the request." });
    } finally {
      if (!this.lifetime.signal.aborted) void this.workspace.refreshCatalog();
    }
  }

  mute() {
    this.muted = !this.muted;
    for (const track of this.mic?.getAudioTracks() ?? []) track.enabled = !this.muted;
    this.update({ muted: this.muted });
  }

  interrupt() {
    this.turn.abort();
    this.audio.stop();
  }

  private fail(error: string) {
    if (this.lifetime.signal.aborted) return;
    this.update({ error, listening: false, status: "Call ended" });
    this.close();
  }

  close() {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    this.interrupt();
    this.socket?.close();
    this.mic?.getTracks().forEach(track => track.stop());
    this.audio.close();
  }
}
