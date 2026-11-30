import { z } from "zod";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Owner } from "../business/workforce-store";
import type { AgentSession, AgentSessionEvent, AgentSessionItem } from "../ai/managed-agents";
import { AccessError, type Workforce } from "./workforce";
import { authorized, conversationInputParts, failure, json, noCache } from "./http";
import { presentTool, promptUserTool } from "./generative-ui";
import { pendingPrompt } from "./conversation-contract";
import type {
  ConversationApproval, ConversationArtifact, ConversationEvent, ConversationHistory, ConversationItem, ConversationTurn,
} from "./conversation-contract";

const submittedInput = z.object({
  key: z.string().min(1),
  content: conversationInputParts,
});
const approvalInput = z.object({ requestId: z.string().min(1), decision: z.enum(["approve", "deny", "cancel"]) });

const toolResult = z.object({ callId: z.string().min(1), turnId: z.string().min(1), output: z.json() });

/** The readable text a saved presentation from before the generative UI vocabulary carried for any client. */
const legacyPresentation = z.object({ component: z.string(), props: z.record(z.string(), z.unknown()), fallback: z.string().min(1) });

const parsed = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
};
const object = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const callKey = (turnId: string, callId: string) => JSON.stringify([turnId, callId]);
const callStatus = (status: string | null | undefined) =>
  status === "completed" ? "completed" as const : status === "in_progress" ? "in_progress" as const : "incomplete" as const;

/** A native function call's output: the owner's answer, as submitted. */
function functionOutput(output: unknown) {
  if (typeof output === "string") return parsed(output);
  if (Array.isArray(output)) return parsed(output.map((part) => (part as { text?: string }).text ?? "").join(""));
  return output;
}

function visibleItem(item: AgentSessionItem, index?: number): ConversationItem | undefined {
  if (item.type === "message") {
    const id = item.id ?? (index === undefined ? undefined : `${item.turn_id}:message:${index}`);
    if (!id) return;
    return {
      id, type: "message", role: item.role, turn_id: item.turn_id, content: item.content,
      phase: item.phase,
      status: item.status === "completed" ? "completed" : item.status === "in_progress" ? "in_progress" : "incomplete",
    };
  }
  if (item.type === "mcp_call" && item.server_label === "aicafe" && item.name === presentTool.name) {
    const args = object(parsed(item.arguments));
    if (!args) return;
    const legacy = legacyPresentation.safeParse(args);
    if (legacy.success) {
      return { id: item.id, type: "message", role: "assistant", turn_id: item.turn_id, phase: "final_answer", status: "completed",
        content: [{ type: "output_text", text: legacy.data.fallback }] };
    }
    return { type: "tool_call", id: item.id, turn_id: item.turn_id, name: "present", arguments: args, status: callStatus(item.status),
      ...(item.status === "completed" ? { result: functionOutput(item.output) } : {}) };
  }
  if (item.type === "reasoning" && item.summary.length) {
    return { type: "reasoning", id: item.id, turn_id: item.turn_id, status: callStatus(item.status),
      summary: item.summary.map(({ text }) => text) };
  }
  if (item.type === "mcp_call" && item.server_label === "aicafe") {
    const status = callStatus(item.status);
    const response = CallToolResultSchema.safeParse(parsed(item.output));
    const output = response.success ? response.data : undefined;
    const isError = status === "incomplete" || item.error != null || output?.isError === true;
    const content = output?.content.filter((part) => part.type === "text");
    const result = output?.structuredContent ?? (content?.length ? functionOutput(content) : null);
    return { type: "tool_call", id: item.id, turn_id: item.turn_id, name: item.name, status,
      arguments: object(parsed(item.arguments)) ?? {},
      ...(status === "in_progress" ? {} : {
        result: isError ? null : result,
        isError,
      }),
    };
  }
  if (item.type === "web_search_call" || item.type === "mcp_call" || item.type === "command_execution") {
    return { type: "tool_status", id: item.id, turn_id: item.turn_id, status: callStatus(item.status),
      name: item.type === "web_search_call" ? "search" : item.type === "mcp_call" ? item.name : "command_execution" };
  }
  if (item.type === "function_call" && item.name === promptUserTool.name) {
    const args = object(parsed(item.arguments));
    if (!args) return;
    return { type: "tool_call", id: item.call_id, turn_id: item.turn_id, name: "prompt_user", arguments: args, status: callStatus(item.status) };
  }
  if (item.type === "function_call") {
    return { type: "tool_status", id: item.call_id, turn_id: item.turn_id, status: callStatus(item.status), name: item.name };
  }
}

function requiredActions(session: AgentSession) {
  const approvals: ConversationApproval[] = [];
  let unsupportedActions = 0;
  for (const action of session.required_actions ?? []) {
    if (action.type === "mcp_approval_request") {
      const args = object(parsed(action.request.arguments));
      approvals.push({ id: action.request_id, turnId: action.turn_id, tool: action.request.name,
        server: action.request.server_label, message: action.request.message,
        ...(args && action.request.server_label === "aicafe" ? { arguments: args } : {}),
      });
    } else if (action.type !== "function_call" || action.name !== promptUserTool.name) unsupportedActions++;
  }
  return { approvals, unsupportedActions };
}

export async function conversationHistory(workforce: Workforce, id: string, signal?: AbortSignal): Promise<ConversationHistory> {
  const session = await workforce.agents.session(id, signal);
  const messages: ConversationItem[] = [];
  const files: ConversationArtifact[] = [];
  const results = new Map<string, unknown>();
  let index = 0;
  for await (const item of workforce.agents.items(id, signal)) {
    if (item.type === "function_call_output") {
      if (item.status !== "in_progress") {
        results.set(callKey(item.turn_id, item.call_id), functionOutput(item.output) ?? null);
      }
      continue;
    }
    const visible = visibleItem(item, index++);
    if (visible) messages.push(visible);
  }
  // A `prompt_user` call is answered exactly when the session holds its native result.
  for (const [position, item] of messages.entries()) {
    if (item.type !== "tool_call" || item.name !== "prompt_user") continue;
    const key = callKey(item.turn_id, item.id);
    if (results.has(key)) messages[position] = { ...item, result: results.get(key) };
  }
  if (session.environment.type === "openai_hosted") {
    for await (const file of workforce.agents.artifacts(id, signal)) {
      files.push({ id: file.id, turnId: file.turn_id, name: file.path.split("/").at(-1) || file.id, size: file.size_bytes });
    }
  }
  let latestTurn: ConversationTurn | undefined;
  for await (const turn of workforce.agents.turns(id)) {
    if (turn.subagent_id) continue;
    latestTurn = { id: turn.id, status: turn.status };
    break;
  }
  const active = session.status === "in_progress" || session.status === "requires_action";
  const activeTurnId = active && latestTurn && ["queued", "in_progress", "waiting"].includes(latestTurn.status)
    ? latestTurn.id : undefined;
  return { status: session.status, activeTurnId, latestTurn, items: messages, artifacts: files, ...requiredActions(session) };
}

function visibleEvent(event: AgentSessionEvent): ConversationEvent | undefined {
  switch (event.type) {
    case "agent.session.turn.item.added":
    case "agent.session.turn.item.done": {
      const item = visibleItem(event.item);
      if (item) return { type: event.type, item };
      return;
    }
    case "agent.session.turn.output_text.delta":
    case "agent.session.turn.output_text.done": {
      if (!event.turn_id) return;
      return {
        type: event.type, turn_id: event.turn_id, item_id: event.item_id,
        content_index: event.content_index, text: event.type === "agent.session.turn.output_text.delta" ? event.delta : event.text,
      };
    }
    case "agent.session.turn.in_progress":
      if (!event.turn.subagent_id) return { type: event.type, turn_id: event.turn_id };
      return;
    case "agent.session.turn.completed":
    case "agent.session.turn.failed":
    case "agent.session.turn.cancelled":
      if (!event.turn.subagent_id) return { type: event.type, turn: { id: event.turn.id, status: event.turn.status } };
      return;
    case "agent.session.requires_action":
      return { type: event.type, ...requiredActions(event.session) };
    case "agent.session.idle":
    case "agent.session.failed":
    case "agent.session.budget_reached":
      return { type: event.type };
  }
}

// Bound the time a live connection can rely on an old membership check.
const accessRefreshMs = 30_000;

function eventsResponse(workforce: Workforce, owner: Owner, employeeId: string, id: string, request: Request) {
  const reader = new AbortController();
  const signal = AbortSignal.any([request.signal, reader.signal]);
  const encoder = new TextEncoder();
  let accessTimer: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      function emit(event: ConversationEvent) {
        if (!signal.aborted) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      let checking: Promise<void> | undefined;

      function finish(event?: ConversationEvent) {
        clearInterval(accessTimer);
        if (!signal.aborted) {
          if (event) emit(event);
          controller.close();
        }
        reader.abort();
      }

      function stopOnFailure(error: unknown) {
        const status = error instanceof AccessError ? error.status : undefined;
        finish(status === 401 || status === 403 || status === 404
          ? { type: "aicafe.stream.access_revoked", status: status === 401 ? 401 : 403 }
          : { type: "aicafe.stream.interrupted" });
      }

      function reauthorize() {
        checking ??= (async () => {
          try {
            const { owner: current } = await authorized(request);
            if (current.userId !== owner.userId || current.businessId !== owner.businessId) {
              throw new AccessError(403, "This conversation is unavailable.");
            }
            await workforce.employee(current, employeeId);
          } catch (error) {
            stopOnFailure(error);
          }
        })().finally(() => { checking = undefined; });
        return checking;
      }

      accessTimer = setInterval(() => {
        if (signal.aborted) clearInterval(accessTimer);
        else void reauthorize();
      }, accessRefreshMs);
      try {
        // Subscribe before reading persisted state. The provider does not replay deltas.
        const { stream, snapshot } = await workforce.withEmployeeRead(owner, employeeId, async () => {
          const stream = await workforce.agents.subscribe(id, signal);
          const snapshot = await conversationHistory(workforce, id, signal);
          emit({ type: "aicafe.session.snapshot", history: snapshot });
          return { stream, snapshot };
        });
        if (snapshot.status === "failed") return;
        const complete = new Set(snapshot.items.filter((item) => item.status !== "in_progress").map((item) => item.id));
        // A native delta has no snapshot-relative offset. Recover an ambiguous
        // part from saved items or the provider's full-text completion event.
        const snapshotText = new Map(snapshot.items.flatMap((item) => item.type === "message" && item.status === "in_progress"
          ? [[item.id, new Map(item.content.flatMap((part, index) => part?.type === "output_text" && part.text ? [[index, part.text] as const] : []))] as const]
          : []));
        let nextSavedRead = 0;
        for await (const event of stream) {
          if (signal.aborted) break;
          if (event.type === "agent.session.turn.in_progress" && !event.turn.subagent_id) await reauthorize();
          else await checking;
          if (signal.aborted) break;
          const visible = visibleEvent(event);
          if (visible) {
            const itemId = "item" in visible ? visible.item.id : "item_id" in visible ? visible.item_id : undefined;
            if (itemId && complete.has(itemId)) continue;
            if (visible.type === "agent.session.turn.output_text.delta") {
              const parts = snapshotText.get(visible.item_id);
              const confirmed = parts?.get(visible.content_index);
              if (parts && confirmed !== undefined) {
                if (Date.now() >= nextSavedRead) {
                  await workforce.withEmployeeRead(owner, employeeId, async () => {
                    for await (const item of workforce.agents.items(id, signal, "desc")) {
                      if (item.id !== visible.item_id || item.type !== "message") continue;
                      const part = item.content[visible.content_index];
                      if (part?.type === "output_text" && part.text.length > confirmed.length && part.text.startsWith(confirmed)) {
                        parts.set(visible.content_index, part.text);
                        emit({ ...visible, type: "aicafe.session.saved_text", text: part.text });
                      }
                      break;
                    }
                  });
                  // Coalesce native evidence reads during a burst of UI deltas.
                  nextSavedRead = Date.now() + 500;
                }
                continue;
              }
            }
            if (visible.type === "agent.session.turn.item.done") complete.add(visible.item.id);
            await workforce.withEmployeeRead(owner, employeeId, async () => emit(visible));
          }
          if (event.type === "agent.session.idle") {
            // The durable snapshot includes completed files and input that had no live item ID.
            await workforce.withEmployeeRead(owner, employeeId, async () => {
              const history = await conversationHistory(workforce, id, signal);
              emit({ type: "aicafe.session.snapshot", history });
            });
          }
          if (event.type === "agent.session.failed") break;
        }
      } catch (error) {
        stopOnFailure(error);
      } finally {
        finish();
      }
    },
    cancel() {
      clearInterval(accessTimer);
      reader.abort();
    },
  });
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "private, no-store, no-transform" },
  });
}

function artifactResponse(file: Response, workforce: Workforce, owner: Owner, employeeId: string) {
  const source = file.body?.getReader();
  const body = source ? new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const part = await source.read();
        if (part.done) controller.close();
        // Wait for network bytes outside the transaction. Authorize their release in PostgreSQL.
        else await workforce.withEmployeeRead(owner, employeeId, async () => controller.enqueue(part.value));
      } catch (error) {
        controller.error(error);
        void source.cancel().catch(() => {});
      }
    },
    cancel: () => source.cancel(),
  }, { highWaterMark: 0 }) : null;
  return new Response(body, {
    headers: {
      ...noCache,
      "Content-Type": "application/octet-stream",
      "Content-Disposition": "attachment",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function managedConversationRequest(request: Request, path: string[]) {
  try {
    const { owner, workforce } = await authorized(request);
    const [id, operation, artifact, ...rest] = path;
    if (rest.length || (artifact && operation !== "artifacts")) throw new AccessError(404, "Conversation unavailable.");
    if (!id && request.method === "GET") return json({ conversations: await workforce.conversations(owner, request.signal) });
    if (!id) throw new AccessError(405, "Select a conversation.");
    if (request.method === "GET") {
      return await workforce.readConversation(owner, id, async (session, employee) => {
        if (operation === "events") return eventsResponse(workforce, owner, employee.id, session.id, request);
        if (operation === "artifacts" && artifact) {
          const file = await workforce.agents.artifact(session.id, artifact, request.signal);
          return artifactResponse(file, workforce, owner, employee.id);
        }
        if (!operation) return json(await conversationHistory(workforce, session.id, request.signal));
        throw new AccessError(404, "Conversation unavailable.");
      }, request.signal);
    }
    const { session, employee } = await workforce.conversation(owner, id, request.signal);
    if (request.method === "POST" && operation === "tool-results") {
      if (employee.state !== "active") throw new AccessError(409, "This employee is paused.");
      const decoded = toolResult.safeParse(await request.json().catch(() => null));
      if (!decoded.success) throw new AccessError(400, "Send a valid answer.");
      const { callId, turnId, output } = decoded.data;
      const history = await conversationHistory(workforce, session.id, request.signal);
      if (!history.items.some((item) => item.id === callId && item.turn_id === turnId && pendingPrompt(item, history.activeTurnId))) {
        throw new AccessError(409, "This question is no longer waiting for an answer.");
      }
      await workforce.submitToolResult(owner, employee.id, session.id, { callId, turnId, output: JSON.stringify(output) });
      return new Response(null, { status: 202, headers: noCache });
    }
    if (request.method === "POST" && operation === "approvals") {
      if (employee.state !== "active") throw new AccessError(409, "This employee is paused.");
      const decoded = approvalInput.safeParse(await request.json().catch(() => null));
      if (!decoded.success) throw new AccessError(400, "Send a valid approval decision.");
      await workforce.answerApproval(owner, employee.id, session.id, decoded.data.requestId, decoded.data.decision);
      return new Response(null, { status: 202, headers: noCache });
    }
    if (request.method === "POST" && operation === "cancel") {
      await workforce.cancelConversation(owner, employee.id, session.id);
      return new Response(null, { status: 202, headers: noCache });
    }
    if (request.method === "POST" && !operation) {
      if (employee.state !== "active") throw new AccessError(409, "This employee is paused.");
      const decoded = submittedInput.safeParse(await request.json().catch(() => null));
      if (!decoded.success) throw new AccessError(400, "Send a valid message.");
      await workforce.submitConversation(owner, employee.id, session.id, decoded.data.content, decoded.data.key);
      return new Response(null, { status: 202, headers: noCache });
    }
    throw new AccessError(404, "Conversation unavailable.");
  } catch (error) {
    return failure(error);
  }
}
