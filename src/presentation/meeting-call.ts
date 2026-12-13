import { openOwnerRequests, ownerMessage, type ConversationHistory, type ConversationInput } from "../application/conversation-contract";
import type { ConversationSummary, EmployeeSummary } from "../application/workspace-contract";
import {
  applyConversationEvent, conversationEndpoint, matchingNativeInput, quotedInput, readConversationEvents, submitConversationInput,
} from "./managed-conversation-adapter";
import { MeetingAudio, meetingTransport } from "./meeting-audio";
import type { AuthorizedFetch, WorkspaceData } from "./workspace-data";

type Participant = Pick<EmployeeSummary, "id" | "name" | "role">;
export type CallState = {
  status: string;
  team: Participant[];
  listening: boolean;
  muted: boolean;
  partial?: boolean;
  quoting?: boolean;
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
  const replies = items.flatMap<{ id: string; employee?: string; text: string; complete: boolean }>(item => {
    if (item.type !== "message" || known.has(item.id) || history.subagentTurns?.[item.turn_id]) return [];
    const peer = peers.find(p => p.itemId === item.id);
    if (peer) return [{ id: item.id, employee: peer.senderId, text: peer.message, complete: true }];
    if (item.role !== "assistant" || item.phase === "commentary" ||
      (item.turn_id !== turn && !peers.some(p => p.turn === item.turn_id))) return [];
    const text = item.content.map(part => part.type === "output_text" ? part.text : "").join("");
    return [{ id: item.id, text, complete: item.status === "completed" }];
  });
  const waiting = history.status === "requires_action" || openOwnerRequests(history).some(item => item.turn_id === turn);
  const ended = history.latestTurn?.id === turn && history.latestTurn.status === "completed";
  const pending = outgoing.some(sent => !["rejected", "replied"].includes(sent.status) &&
    !peers.some(peer => peer.replyTo === sent.messageId));
  return { replies, waiting, done: waiting || (!pending && (ended || history.status === "idle")) };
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
    private update: (state: Partial<CallState>) => void, selected?: ConversationSummary) {
    if (selected) this.threads.set(selected.employee.id, Promise.resolve(selected.id));
    this.post = meetingTransport(fetch, () => this.fail("Meeting access changed."));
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
    socket.onopen = () => {
      if (signal.aborted) return;
      reconnect = true;
      this.update({ status: "Listening", listening: true, team: participants });
    };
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
          this.update({ partial: true, owner: [this.pending, this.partial + event.delta].filter(Boolean).join(" ") });
          this.partial += event.delta;
          break;
        case "conversation.item.input_audio_transcription.completed":
          if (seen.has(event.item_id)) break;
          seen.add(event.item_id);
          this.partial = "";
          this.update({ partial: false });
          if (event.transcript.trim()) void this.respond(event.transcript.trim());
          break;
      }
    };
    socket.onclose = () => {
      if (signal.aborted) return;
      this.interrupt();
      this.pending = this.partial = "";
      if (!reconnect) return this.fail("Disconnected. Check your conversation before rejoining.");
      this.update({ partial: false, listening: false, status: "Reconnecting…", error: "Check chat for the last request. Unfinished speech was discarded." });
      void this.connect(false).catch(() => this.fail("Couldn’t reconnect."));
    };
  }

  commit() {
    if (this.partial && this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
  }

  private quote?: string;
  quoteNext(quote?: string) {
    this.quote = quote;
    this.update({ quoting: !!quote });
  }

  private pending = "";
  private async respond(segment: string) {
    this.interrupt();
    const { signal } = this.turn = new AbortController();
    const text = this.pending = [this.pending, segment].filter(Boolean).join(" ");
    this.partial = "";
    this.update({ owner: text, reply: undefined, speaker: undefined, status: "Listening" });
    try {
      const { floor, participants } = await (await this.post({ operation: "floor", previous: this.previous, text }, signal)).json();
      signal.throwIfAborted();
      if (participants) this.update({ team: participants });
      if (floor === "hold") return;
      this.pending = "";
      if (floor === "quiet") {
        this.update({ status: "No speaker selected" });
        return;
      }
      this.previous = floor;
      this.update({ speaker: floor, status: "Sending…", thread: undefined });
      // Share an audible reply with a different employee only when the
      // owner explicitly quotes it, just as in the text composer.
      const message = this.quote ? quotedInput(this.quote, text) : text;
      this.quoteNext();
      const content: ConversationInput["content"] = [{ type: "input_text", text: message }];
      const previous = this.threads.get(floor);
      const known = new Set<string>();
      // Keep rapid follow-ups in microphone order per employee. Only wait for
      // the POST acknowledgement, never for the employee's work to finish.
      const thread = previous ? previous.then(async id => {
        const endpoint = conversationEndpoint(id);
        const saved = await this.fetch(endpoint, { signal: this.lifetime.signal });
        if (saved.status === 401 || saved.status === 403) this.fail("Workspace access changed.");
        if (!saved.ok) throw new Error("Conversation unavailable.");
        for (const item of (await saved.json() as ConversationHistory).items) known.add(item.id);
        this.lifetime.signal.throwIfAborted();
        await submitConversationInput(this.fetch, endpoint, content, sessionStorage);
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
      this.update({ status: "Working…", thread: id });
      const events = conversationEndpoint(id) + "/events";
      let history: ConversationHistory = { items: [], artifacts: [], status: "idle" };
      const spoken = new Set<string>();
      while (!signal.aborted) {
        const response = await this.fetch(events, { signal });
        if (response.status === 401 || response.status === 403) return this.fail("Workspace access changed.");
        for await (const event of readConversationEvents(response)) {
          signal.throwIfAborted();
          if (event.type === "aicafe.stream.access_revoked") return this.fail("Workspace access changed.");
          if (event.type === "aicafe.stream.interrupted" || event.type === "error") break;
          history = applyConversationEvent(history, event);
          const answer = meetingReply(history, known, content);

          if (history.status === "failed" || history.status === "budget_reached" ||
            history.latestTurn?.status === "failed" || history.latestTurn?.status === "cancelled") {
            this.update({ status: "Check the conversation for details." });
            return;
          }
          if (!answer) continue;
          for (const reply of answer.replies) {
            if (spoken.has(reply.id) || !reply.text) continue;
            const speaker = reply.employee ?? floor;
            if (reply.employee && !participants?.some((p: Participant) => p.id === speaker)) continue;
            this.update({ speaker, reply: reply.text });
            if (!reply.complete) continue;
            spoken.add(reply.id);
            this.previous = speaker;
            this.update({ status: "Speaking" });
            await this.audio.speak(speaker, reply.text, signal);
            signal.throwIfAborted();
            this.update({ status: "Listening" });
          }
          if (!answer.done) continue;
          this.update({ status: answer.waiting ? "Your response is needed in chat." : spoken.size ? "Listening" : "See the result in chat." });
          return;
        }
        // Reattach only the read stream, never resubmit on a disconnect.
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    } catch {
      if (!signal.aborted) {
        this.interrupt();
        this.pending = "";
        this.update({ status: "Listening", error: "Couldn’t finish this turn. Check chat before repeating the request." });
      }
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
    this.update({ error, listening: false, quoting: false, partial: false, speaker: undefined, reply: undefined, thread: undefined, status: "Call ended" });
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
