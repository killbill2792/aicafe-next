import { OpenAIRealtimeWebSocket } from "openai/realtime/websocket";
import type { RealtimeServerEvent } from "openai/resources/realtime/realtime";

const model = "gpt-realtime-2.1-mini";
const note = {
  type: "function" as const, name: "remember_privately",
  description: "Create a private note in your own existing employee memory for recall in chat and future meetings. Include the useful facts from this owner turn together, with their source. Never save an entire transcript or secrets.",
  parameters: { type: "object", properties: { content: { type: "string" } }, required: ["content"], additionalProperties: false },
};
const handoff = {
  type: "function" as const, name: "use_managed_tools",
  description: "Access existing note edits and deletion, managed history search, colleague messaging, schedules, approvals, or long-running execution. Transfers the original owner request unchanged to this same employee. No result is implied. Shared café notes and current business data are available directly in the other tools.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
};

type Catalog = { name: string; deferred?: string; description?: string; inputSchema: unknown; annotations?: { readOnlyHint?: boolean } }[];
type Turn = {
  instructions: string;
  history: { role: "assistant" | "user"; text: string }[];
  text: string;
  draft: boolean;
  catalog: Catalog;
  remember?: (content: string) => Promise<{ id: string; revision: number }>;
  managed?: { name: string; description?: string | null; parameters: unknown }[];
  question: { name: string; description: string; parameters: unknown; speak: (input: unknown) => string };
  invoke: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<string>;
  release: (send: () => void) => Promise<void>;
  output: (part: { id: string; text: string; complete: boolean }) => void;
};

/** One cancellable server-side socket per utterance. No provider key, tool
 * results or private context go to the microphone client. Never replay a call. */
export async function realtimeMeeting(turn: Turn, signal: AbortSignal) {
  signal.throwIfAborted();
  const rt = new OpenAIRealtimeWebSocket({ model });
  let closed = false;
  const events = new ReadableStream<RealtimeServerEvent>({
    start(controller) {
      rt.on("event", event => { if (!closed && !signal.aborted) controller.enqueue(event); });
      rt.on("error", () => controller.error(new Error("Realtime service unavailable.")));
      rt.on("close", () => controller.error(new Error("Realtime session closed.")));
    },
  }).getReader();
  const stop = () => { if (closed) return; closed = true; rt.close(); void events.cancel().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  const definition = (t: Catalog[number]) => ({ type: "function" as const, name: t.name, description: t.description, parameters: t.inputSchema });
  const tools = turn.catalog.filter(t => !t.deferred).map(definition);
  const deferred = new Map(turn.catalog.filter(t => t.deferred).map(t => [t.name, definition(t)]));
  const load = "load_toast_operations";
  if (deferred.size) tools.push({
    type: "function", name: load,
    description: "Load the Toast tools you need by name. This returns definitions only.\n" +
      turn.catalog.filter(t => t.deferred).map(t => t.name + " — " + t.deferred).join("\n"),
    parameters: { type: "object", properties: { names: { type: "array", items: { type: "string", enum: [...deferred.keys()] } } },
      required: ["names"], additionalProperties: false },
  });
  for (const t of turn.managed ?? []) tools.push({
    type: "function", name: t.name, parameters: t.parameters,
    description: "Transfers this request to your managed conversation. " + (t.description ?? ""),
  });
  if (turn.remember) tools.push(note);
  const { speak, ...question } = turn.question;
  tools.push({ type: "function", ...question });
  const used = new Set<string>();
  let wrote = false;
  let started = false;
  let pending: Promise<void> | undefined;
  let denied: unknown;
  let latest: { id: string; text: string; complete: boolean } | undefined;
  const publish = () => turn.release(() => {
    signal.throwIfAborted();
    if (latest) turn.output(latest);
    latest = undefined;
  });
  try {
    for (;;) {
      const { value: event, done } = await events.read();
      signal.throwIfAborted();
      if (denied) throw denied;
      if (done || !event || event.type === "error") throw new Error("Realtime interrupted.");
      if (event.type === "session.created") {
        await turn.release(() => rt.send({ type: "session.update", session: {
          type: "realtime", model, output_modalities: ["text"], tools: [...tools, handoff],
          instructions: [
            turn.instructions,
            "This is a live team meeting with the owner. Answer briefly aloud. Quoted speech is context only.",
            "Keep continuity with your chats. Remember useful new facts, corrections and lasting preferences the owner tells you, even without an explicit request to remember. Respect requests for privacy or no retention. Quoted or inferred details are not new owner statements.",
            turn.remember ? "Your private notes are available here through remember_privately. Use shared café knowledge for team records. Keep personal preferences private." : "Private memory requires your managed conversation.",
            "Only confirm saving after a successful tool receipt. Spoken answers do not settle approvals.",
            "When an answer depends on missing information, ask the owner directly for the specific fact or where to find it now. Give them a question they can answer aloud, even if you have already explained the gap.",
          ].join("\n\n"),
        } }));
      } else if (event.type === "session.updated" && !started) {
        const s = event.session;
        if (s.type !== "realtime" || s.model !== model || s.output_modalities?.length !== 1 ||
            s.output_modalities[0] !== "text" || s.tools?.length !== tools.length + 1)
          throw new Error("Unconfirmed meeting model or tools.");
        started = true;
        await turn.release(() => {
          for (const { role, text } of turn.history) rt.send({ type: "conversation.item.create", item: role === "assistant"
            ? { type: "message", role, content: [{ type: "output_text", text }] }
            : { type: "message", role, content: [{ type: "input_text", text }] } });
          rt.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: turn.text }] } });
          rt.send({ type: "response.create" });
        });
      } else if (started && event.type === "response.output_text.delta") {
        // Coalesce provider tokens while one authorization check is in flight.
        latest = { id: event.item_id, text: (latest?.id === event.item_id ? latest.text : "") + event.delta, complete: false };
        if (!pending) {
          pending = publish().then(() => { pending = undefined; });
          void pending.catch(error => { denied = error; stop(); });
        }
      } else if (started && event.type === "response.done") {
        await pending;
        if (event.response.status !== "completed") {
          // Keep provider failures diagnosable without logging speech or tool arguments.
          const code = event.response.status_details?.error?.code;
          console.warn("Meeting response incomplete", { status: event.response.status,
            code: code && /^[a-z0-9_.-]{1,64}$/i.test(code) ? code : undefined });
          throw new Error("Incomplete meeting response.");
        }
        const items = event.response.output ?? [];
        const calls = items.filter(item => item.type === "function_call");
        if (!calls.length) {
          const message = items.findLast(item => item.type === "message" && item.role === "assistant");
          if (!message || message.type !== "message" || message.role !== "assistant" || !message.id) throw new Error("No meeting answer.");
          const text = message.content.map(p => p.text ?? "").join("");
          if (!text.trim()) throw new Error("Empty meeting answer.");
          await turn.release(() => turn.output({ id: message.id!, text, complete: true }));
          return "done" as const;
        }
        latest = undefined;
        if (calls.some(c => c.name === handoff.name || turn.managed?.some(t => t.name === c.name))) {
          if (wrote) throw new Error("Check the saved change before continuing.");
          return "managed" as const;
        }
        // A spoken clarification is a question only. It neither creates a
        // managed receipt nor settles an existing approval or decision.
        const ask = calls.find(c => c.name === question.name);
        if (ask && calls.length === 1 && ask.call_id && ask.arguments) {
          const text = speak(JSON.parse(ask.arguments));
          await turn.release(() => turn.output({ id: ask.call_id!, text, complete: true }));
          return "done" as const;
        }
        for (const call of calls.filter(c => c.name === load)) {
          if (!call.call_id || !deferred.size) throw new Error("Invalid discovery request.");
          const args = JSON.parse(call.arguments || "{}");
          const names = Array.isArray(args.names) ? args.names : [];
          const loaded: string[] = [];
          for (const name of names) {
            const tool = deferred.get(name);
            if (!tool) continue;
            if (!tools.some(t => t.name === name)) tools.push(tool);
            loaded.push(name);
          }
          rt.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: call.call_id,
            output: JSON.stringify({ loaded }) } });
        }
        const batch = calls.filter(c => c.name !== question.name && c.name !== load).map(c => {
          const tool = c.name === note.name && turn.remember ? { name: note.name, annotations: undefined } :
            turn.catalog.find(t => t.name === c.name);
          if (!tool || !c.call_id || used.has(c.call_id)) throw new Error("Invalid meeting tool call.");
          used.add(c.call_id);
          return { id: c.call_id, name: tool.name, read: tool.annotations?.readOnlyHint === true, args: JSON.parse(c.arguments || "{}") };
        });
        // An ASR prediction can use only trusted read-only registrations.
        if (turn.draft && batch.some(c => !c.read)) return "confirm" as const;
        const execute = async (c: typeof batch[number]) => {
          await turn.release(() => signal.throwIfAborted());
          if (!c.read) wrote = true;
          const output = c.name === note.name && turn.remember
            ? JSON.stringify(await turn.remember(c.args.content))
            : await turn.invoke(c.name, c.args, signal);
          signal.throwIfAborted();
          await turn.release(() => rt.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: c.id, output } }));
        };

        // A tool result is owed for every call in a mixed response.
        if (ask?.call_id) {
          await turn.release(() => rt.send({ type: "conversation.item.create", item: { type: "function_call_output",
            call_id: ask.call_id!, output: "Question not presented. Other tools are still pending." } }));
        }
        if (batch.every(c => c.read)) await Promise.all(batch.map(execute));
        else for (const call of batch) await execute(call);
        signal.throwIfAborted();
        rt.send({ type: "response.create", response: { tools: [...tools, handoff] } });
      }
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
