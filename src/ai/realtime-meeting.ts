import { setTimeout as wait } from "node:timers/promises";
import { OpenAIRealtimeWebSocket } from "openai/realtime/websocket";
import type { RealtimeServerEvent } from "openai/resources/realtime/realtime";

const model = "gpt-realtime-2.1-mini";
const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
const note = {
  type: "function" as const, name: "remember_privately",
  description: "Create one private note for new owner facts and their source. Creation cannot correct, replace or delete an existing note. Those operations belong to use_managed_tools. Never save an entire transcript or secrets.",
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
  brief?: boolean;
  catalog: Catalog;
  remember?: (content: string) => Promise<{ id: string; revision: number }>;
  managed?: { name: string; description?: string | null; parameters: unknown }[];
  question: { name: string; description: string; parameters: unknown; speak: (input: unknown) => string };
  invoke: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<string>;
  release: (send: () => void) => Promise<void>;
  output: (part: { id: string; text: string; complete: boolean; progress?: boolean }) => void;
};

type Timing = (phase: string, values?: Record<string, number | null>) => void;

// Open only the transport during authorized context loading. The connection
// is owned by this request, including when setup fails or chat takes over.
export function openMeetingSocket(signal: AbortSignal, mark: Timing = () => {}) {
  signal.throwIfAborted();
  const rt = new OpenAIRealtimeWebSocket({ model });
  rt.socket.addEventListener("open", () => mark("socket.open"), { once: true });
  const disconnected = new AbortController();
  let closed = false;
  const events = new ReadableStream<RealtimeServerEvent>({
    start(controller) {
      rt.on("event", event => {
        if (closed || signal.aborted) return;
        if (event.type === "session.created" || event.type === "session.updated") mark(event.type);
        controller.enqueue(event);
      });
      const fail = () => {
        if (closed || disconnected.signal.aborted) return;
        const error = new Error("Realtime session interrupted.");
        disconnected.abort(error);
        controller.error(error);
      };
      rt.on("error", fail);
      // Without SDK reconnect, close comes from the native WebSocket.
      rt.socket.addEventListener("close", fail, { once: true });
    },
  }).getReader();
  const stop = () => { if (closed) return; closed = true; rt.close(); void events.cancel().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  return { rt, events, stop, mark, disconnected: disconnected.signal };
}

export async function realtimeMeeting(turn: Turn, signal: AbortSignal, socket = openMeetingSocket(signal)) {
  const { rt, events, stop, mark } = socket;
  const release = (send: () => void) => turn.release(() => {
    signal.throwIfAborted();
    socket.disconnected.throwIfAborted();
    send();
  });
  const definition = (t: Catalog[number]) => ({ type: "function" as const, name: t.name, description: t.description, parameters: t.inputSchema });
  const tools = turn.catalog.filter(t => !t.deferred).map(definition);
  const deferred = new Map(turn.catalog.filter(t => t.deferred).map(t => [t.name, t]));
  const load = "load_toast_operations";
  // Advertise each operation once. A loaded schema replaces its discovery
  // entry for subsequent responses on this socket, including retries.
  const transfer = turn.brief ? [] : [handoff];
  const availableTools = () => deferred.size ? [...tools, ...transfer, {
    type: "function" as const, name: load,
    description: "Load the Toast tools you need by name. This returns definitions only.\n" +
      [...deferred.values()].map(t => t.name + " — " + t.deferred).join("\n"),
    parameters: { type: "object", properties: { names: { type: "array", items: { type: "string", enum: [...deferred.keys()] } } },
      required: ["names"], additionalProperties: false },
  }] : [...tools, ...transfer];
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
  let responseId: string | undefined;
  const finished = new Set<string>();
  const parts = new Map<string, string[]>();
  const incomplete = new Set<string>();
  let firstDelta = true;
  let round = 0;
  let resetAt = 0;
  let retried = false;
  try {
    for (;;) {
      const { value: event, done } = await events.read();
      signal.throwIfAborted();
      if (done || !event || event.type === "error") throw new Error("Realtime interrupted.");
      if (event.type === "session.created") {
        await release(() => rt.send({ type: "session.update", session: {
          type: "realtime", model, output_modalities: ["text"], reasoning: { effort: "low" }, tools: availableTools(),
          instructions: [
            turn.instructions,
            "You are speaking live to the owner in a team meeting. Lines beginning with > are earlier conversation for context only. Follow the current unquoted request. Resolve follow-ups against the conversation, including corrections, quantities, dates and who said what. Never repeat an earlier action just because it is quoted.",
            "Keep continuity with your chats. Remember useful new facts and lasting preferences the owner tells you, even without an explicit request to remember. Respect requests for privacy or no retention. Quoted or inferred details are not new owner statements.",
            turn.brief ? "This opening is read-only. Silence provides no consent or owner facts." : turn.remember ? "Use remember_privately for a new private fact or preference. For a correction, replacement or deletion of an existing private note, use_managed_tools transfers the exact request to your chat. Keep personal preferences private and team records in shared café knowledge." : "Private memory requires your managed conversation.",
            "Only confirm saving after a successful tool receipt. Spoken answers do not settle approvals. Use short, natural speech. For slow work, share meaningful progress when it changes. Avoid filler, repeated updates and recaps.",
            "Distinguish missing records from a verified zero. Use the owner's previous answers instead of repeating a question. If there is nothing more to discuss, say so briefly and stop.",
          ].join("\n\n"),
        } }));
      } else if (event.type === "session.updated" && !started) {
        const s = event.session;
        if (s.type !== "realtime" || s.model !== model || s.output_modalities?.length !== 1 ||
            s.output_modalities[0] !== "text" || s.tools?.length !== availableTools().length)
          throw new Error("Unconfirmed meeting model or tools.");
        started = true;
        await release(() => {
          for (const { role, text } of turn.history) rt.send({ type: "conversation.item.create", item: role === "assistant"
            ? { type: "message", role, content: [{ type: "output_text", text }] }
            : { type: "message", role, content: [{ type: "input_text", text }] } });
          // Keep the live speaking objective adjacent to this turn, after
          // any written chat history. The owner's words stay verbatim.
          rt.send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text",
            text: [
              "You’re on a live team call. Speak as yourself, with the same role, judgment and relationship you have with the owner in chat. Use warm, plain language and let short phrases and punctuation give your speech room to breathe.",
              "- Let your tone fit what the owner actually says. Greet them warmly, acknowledge a difficult situation briefly, and share good news with the warmth it deserves. Use calm, direct language for an urgent problem. Don’t assume how someone feels from their wording alone.",
              "- Give the owner room to speak. Ask one useful question when their input is needed. If a teammate is better placed to answer, make the handoff briefly and say what they can help with when it is known.",
              ...(turn.draft && !turn.brief ? ["The owner may still be speaking or correcting this request. Begin authorized reads whose subject and scope are already clear. If a choice still depends on what the owner says next, leave it open. When the requested action is clear, use the existing tool as usual. The meeting will hold your words and defer tool side effects until the request is confirmed."] : []),
              "- Answer the current question. Use facts the owner just supplied directly, including for calculations. A previous gap may now be resolved.",
              "- For business results, verify the period and measure against the actual records. Reconcile each total with its components in the source units, including cents. State the period. If the numbers do not reconcile, say what is uncertain.",
              "- Resolve a follow-up from the most recent relevant owner request, even if its lookup failed. Keep the subject and apply changes such as relative dates or quantities before looking it up. Answer the changed request on its own unless asked for a comparison.",
              "- If you still need something only the owner can supply, ask one short question and wait. When the owner provides it, answer directly. Include when a changing fact was observed.",
              "- Keep the spoken answer to one breath, usually under fifteen words, unless asked for detail. Be thorough in the work behind it.",
              "- For several ideas, give each a short phrase. Return a greeting naturally. If the owner accepts your invitation to a brief, lead with verified priorities. Skip recaps, unrelated caveats and unsolicited advice.",
              "- Answer simple questions directly. For a slow lookup, give one short acknowledgment of what you’re checking. Avoid repeating the request or filling the pause if the answer is ready. Keep working until you have the result or a concrete blocker. Tool discovery alone supplies no records.",
              "- A lookup is not a new owner fact. Private notes are for lasting facts and preferences the owner tells you. Keep provider records, calculations and inferred preferences out of private notes.",
            ].join("\n"),
          }] } });
          if (turn.brief) {
            rt.send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text",
              text: "You already welcomed the owner and offered a brief. They have not spoken. Lead with the most useful verified priority for today and invite their input. If nothing is verified, offer a starting point without inventing an update. Then yield the floor.",
            }] } });
          } else {
            rt.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: turn.text }] } });
          }
          rt.send({ type: "response.create" });
        });
      } else if (!started) {
        continue;
      } else if (event.type === "rate_limits.updated") {
        resetAt = Date.now() + Math.max(0, ...event.rate_limits.filter(r => r.remaining === 0)
          .map(r => (r.reset_seconds ?? 0) * 1000));
      } else if (event.type === "response.created") {
        const id = event.response.id;
        if (id && !finished.has(id)) responseId ??= id;
      } else if (event.type === "response.output_text.delta" || event.type === "response.output_text.done" ||
                 event.type === "response.output_item.done") {
        if (finished.has(event.response_id) || (responseId && event.response_id !== responseId)) continue;
        responseId ??= event.response_id;
        // Both done events can precede a cancellation or a function call.
        // Never give unclassified deltas the floor or put them in a quote.
        if (event.type === "response.output_item.done") {
          const item = event.item;
          if (item.id && "status" in item && item.status && item.status !== "completed") incomplete.add(item.id);
          continue;
        }
        if (firstDelta && event.type === "response.output_text.delta") {
          firstDelta = false;
          mark("first.delta", { round });
        }
        const text = parts.get(event.item_id) ?? [];
        const i = event.content_index ?? 0;
        text[i] = event.type === "response.output_text.done" ? event.text : (text[i] ?? "") + event.delta;
        parts.set(event.item_id, text);
      } else if (event.type === "response.done") {
        const { id, usage } = event.response;
        if (id && (finished.has(id) || (responseId && id !== responseId))) continue;
        if (id) finished.add(id);
        responseId = undefined;
        const input = usage?.input_tokens, output = usage?.output_tokens, cached = usage?.input_token_details?.cached_tokens;
        mark("response.done", { round: round++, input: input ?? null, output: output ?? null, cached: cached ?? null,
          // Published text rates per million tokens. Cache hits are part of input.
          estimatedUsd: input == null || output == null || cached == null ? null :
            ((input - cached) * 0.60 + cached * 0.06 + output * 2.40) / 1e6 });
        firstDelta = true;
        if (event.response.status !== "completed") {
          // Keep provider failures diagnosable without logging speech or tool arguments.
          const code = event.response.status_details?.error?.code;
          // Retry only a rejected generation, once, in this same session.
          // Never replay input, tool calls, writes or partial output.
          if (event.response.status === "failed" && code === "rate_limit_exceeded" && id &&
              !retried && !wrote && !turn.draft && !parts.size && !event.response.output?.length) {
            retried = true;
            const delayMs = Math.max(1000, resetAt - Date.now());
            mark("response.retry", { delayMs });
            const live = AbortSignal.any([signal, socket.disconnected]);
            await wait(delayMs, undefined, { signal: live });
            await release(() => rt.send({ type: "response.create", response: { tools: availableTools() } }));
            continue;
          }
          console.warn("Meeting response incomplete", { status: event.response.status,
            code: code && /^[a-z0-9_.-]{1,64}$/i.test(code) ? code : undefined });
          throw new Error("Incomplete meeting response.");
        }
        const items = event.response.output ?? [];
        const calls = items.filter(item => item.type === "function_call");
        if (items.some(item => (item.id && incomplete.has(item.id)) ||
            ("status" in item && item.status && item.status !== "completed")))
          throw new Error("Incomplete meeting item.");
        const messages = items.flatMap(item => {
          if (item.type !== "message" || item.role !== "assistant" || !item.id) return [];
          const text = item.content.map(p => p.text ?? "").join("") || parts.get(item.id)?.join("");
          return text?.trim() ? [{ id: item.id, text, complete: true }] : [];
        });
        parts.clear();
        incomplete.clear();
        if (!calls.length) {
          if (!messages.length) throw new Error("No meeting answer.");
          await release(() => {
            for (const message of messages) turn.output(message);
          });
          return "done" as const;
        }
        if (calls.some(c => c.name === handoff.name || turn.managed?.some(t => t.name === c.name))) {
          if (wrote) throw new Error("Check the saved change before continuing.");
          return "managed" as const;
        }
        // A spoken clarification is a question only. It neither creates a
        // managed receipt nor settles an existing approval or decision.
        const ask = calls.find(c => c.name === question.name);
        if (ask && calls.length === 1 && ask.call_id && ask.arguments) {
          const text = speak(JSON.parse(ask.arguments));
          await release(() => turn.output({ id: ask.call_id!, text, complete: true }));
          return "done" as const;
        }
        for (const call of calls.filter(c => c.name === load)) {
          if (!call.call_id) throw new Error("Invalid discovery request.");
          const args = JSON.parse(call.arguments || "{}");
          const names = Array.isArray(args.names) ? args.names : [];
          const loaded: string[] = [];
          for (const name of names) {
            const tool = deferred.get(name);
            if (!tool) continue;
            tools.push(definition(tool));
            deferred.delete(name);
            loaded.push(name);
          }
          mark("discovery", { loaded: loaded.length });
          await release(() => rt.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: call.call_id!,
            output: JSON.stringify({ loaded }) } }));
        }
        const batch = calls.filter(c => c.name !== question.name && c.name !== load).map(c => {
          const tool = c.name === note.name && turn.remember ? { name: note.name, annotations: undefined } :
            turn.catalog.find(t => t.name === c.name);
          if (!tool || !c.call_id || used.has(c.call_id)) throw new Error("Invalid meeting tool call.");
          used.add(c.call_id);
          return { id: c.call_id, name: tool.name, read: tool.annotations?.readOnlyHint === true, args: JSON.parse(c.arguments || "{}") };
        });
        // An earlier read cannot establish whether a later write is optional.
        // Stop before any effect or reply and submit the confirmed owner words.
        if ((turn.draft || turn.brief) && batch.some(c => !c.read)) return "confirm" as const;
        if (!ask && batch.every(c => c.read) && messages.length) {
          // A long update can keep the floor after the lookup has finished.
          // Use only its first complete sentence. Answers are never shortened.
          const update = messages[0];
          for (const { segment } of sentences.segment(update.text.trim())) {
            await release(() => turn.output({ ...update, text: segment.trim(), progress: true }));
            break;
          }
        }
        const execute = async (c: typeof batch[number]) => {
          await release(() => {});
          signal.throwIfAborted();
          socket.disconnected.throwIfAborted();
          if (!c.read) wrote = true;
          const start = performance.now();
          const output = c.name === note.name && turn.remember
            ? JSON.stringify(await turn.remember(c.args.content))
            : await turn.invoke(c.name, c.args, signal);
          mark(c.read ? "tool.read" : "tool.effect", { round, durationMs: Math.round(performance.now() - start) });
          signal.throwIfAborted();
          await release(() => rt.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: c.id, output } }));
        };

        // A tool result is owed for every call in a mixed response.
        if (ask?.call_id) {
          await release(() => rt.send({ type: "conversation.item.create", item: { type: "function_call_output",
            call_id: ask.call_id!, output: "Question not presented. Other tools are still pending." } }));
        }
        if (batch.every(c => c.read)) await Promise.all(batch.map(execute));
        else for (const call of batch) await execute(call);
        signal.throwIfAborted();
        await release(() => rt.send({ type: "response.create", response: { tools: availableTools() } }));
      }
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
