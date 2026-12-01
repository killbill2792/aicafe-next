import { z } from "zod";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Employee, Owner, WorkforceConnection } from "../business/workforce-store";
import type { AgentSession, AgentSessionEvent, AgentSessionItem } from "../ai/managed-agents";
import { AccessError, type Workforce } from "./workforce";
import { authorized, conversationInputParts, failure, json, noCache } from "./http";
import { presentTool, promptUserTool } from "./generative-ui";
import { pendingPrompt } from "./conversation-contract";
import type {
  ConversationApproval, ConversationArtifact, ConversationEvent, ConversationHistory, ConversationItem,
  ConversationMessage, ConversationTurn, NativeTraceItem, NativeExecutionError,
} from "./conversation-contract";

const submittedInput = z.object({
  key: z.string().min(1),
  content: conversationInputParts,
});
const approvalInput = z.object({ requestId: z.string().min(1), decision: z.enum(["approve", "deny", "cancel"]) });
// Authentication values go directly to OpenAI, never to chat history or logs.
const browserAuthInput = z.object({ requestId: z.string().min(1), response: z.discriminatedUnion("action", [
  z.object({ type: z.literal("browser_authentication"), action: z.literal("cancel") }),
  z.object({ type: z.literal("browser_authentication"), action: z.literal("submit"), selected_option: z.string().optional(),
    fields: z.array(z.object({ field_id: z.string().min(1), value: z.string().max(16384) })).max(6) }),
]) });
const threadChange = z.object({ title: z.string().trim().min(1).max(512).optional(), status: z.enum(["regular", "archived"]).optional() })
  .refine((change) => change.title !== undefined || change.status !== undefined);
const feedbackInput = z.object({ messageId: z.string().min(1), rating: z.enum(["positive", "negative"]), comment: z.string().nullable().optional() });
const pageInput = z.object({ after: z.string().min(1).optional(), limit: z.coerce.number().int().positive().optional() });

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
// Project only the SDK's customer-safe error fields, irrespective of error code.
function nativeError(error: NativeExecutionError | null | undefined) {
  if (!error) return undefined;
  return { code: error.code, message: error.message, type: error.type, param: error.param };
}
function nativeTurn(turn: Omit<ConversationTurn, "error"> & { error?: NativeExecutionError | null }): ConversationTurn {
  return { id: turn.id, status: turn.status, ...(turn.error ? { error: nativeError(turn.error) } : {}) };
}
// The beta session's legacy error is a string, not a customer-safe structured
// object. Avoid exposing arbitrary configuration text; use the native turn.
function sessionError(error: string | null | undefined): NativeExecutionError | undefined {
  return error && /^[a-z][a-z0-9_]{0,127}$/.test(error)
    ? { code: error, message: error } : undefined;
}
const callStatus = (status: string | null | undefined) =>
  status === "completed" ? "completed" as const : status === "in_progress" ? "in_progress" as const : "incomplete" as const;

/** A native function call's output: the owner's answer, as submitted. */
function functionOutput(output: unknown) {
  if (typeof output === "string") return parsed(output);
  if (Array.isArray(output)) return parsed(output.map((part) => (part as { text?: string }).text ?? "").join(""));
  return output;
}

function visibleItem(item: AgentSessionItem, index?: number, hostedDetails = false): ConversationItem | undefined {
  if (item.type === "message") {
    const id = item.id ?? (index === undefined ? undefined : `${item.turn_id}:message:${index}`);
    if (!id) return;
    return {
      id, type: "message", role: item.role, turn_id: item.turn_id, content: item.content,
      phase: item.phase,
      status: item.status === "completed" ? "completed" : item.status === "in_progress" ? "in_progress" : "incomplete",
    };
  }
  if (item.type === "reasoning") return { type: item.type, id: item.id, turn_id: item.turn_id,
    status: callStatus(item.status), summary: item.summary.map(({ type, text }) => ({ type, text })) };
  if (item.type === "function_call_output") return;
  // Every native activity has a timeline entry. Forward the original kind,
  // identity and owner-visible fields without serializing provider secrets.
  const native: NativeTraceItem = {
    type: item.type, id: item.id, turn_id: item.turn_id,
    status: "status" in item ? callStatus(item.status) : "completed",
  };
  switch (item.type) {
    case "mcp_call": {
      const { name, server_label } = item;
      if (server_label !== "aicafe") return { ...native, name, server_label, failed: item.error != null };
      const args = object(parsed(item.arguments));
      const legacy = name === presentTool.name && legacyPresentation.safeParse(args);
      if (legacy && legacy.success) {
        return { id: item.id, type: "message", role: "assistant", turn_id: item.turn_id, phase: "final_answer", status: "completed",
          content: [{ type: "output_text", text: legacy.data.fallback }] };
      }
      const raw = parsed(item.output);
      const response = CallToolResultSchema.safeParse(raw);
      const output = response.success ? response.data : undefined;
      const text = output?.content.filter((part) => part.type === "text");
      const failed = item.error != null || output?.isError === true;
      const result = output?.structuredContent ?? (text?.length ? functionOutput(text) : typeof item.output === "string" ? raw : undefined);
      return { ...native, name, server_label, arguments: args, failed,
        ...(native.status !== "in_progress" && !failed ? { output: result } : {}),
      };
    }
    case "function_call":
      return { ...native, name: item.name, call_id: item.call_id, arguments: object(parsed(item.arguments)) };
    case "web_search_call":
      return { ...native, action: item.action };
    case "command_execution":
      return { ...native, exit_code: item.exit_code, duration_ms: item.duration_ms,
        ...(hostedDetails ? { command: item.command, cwd: item.cwd, output: item.output ?? undefined } : {}),
        failed: item.exit_code != null && item.exit_code !== 0 };
    case "computer_use_call": {
      const screenshot = item.output?.type === "computer_screenshot" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(item.output.image_url)
        ? item.output : undefined;
      return { ...native, title: item.title, ...(hostedDetails && screenshot ? { output: screenshot } : {}) };
    }
    case "create_subagent_call":
      return { ...native, agent_id: item.agent_id, model: item.model, reasoning_effort: item.reasoning_effort,
        content: item.content.filter((part) => part.type === "output_text") };
    case "send_subagent_input_call":
    case "agent_message":
      return { ...native, sender_agent_id: item.sender_agent_id, recipient_agent_id: item.recipient_agent_id,
        content: item.content.filter((part) => part.type === "output_text") };
    case "wait_for_subagents_call":
      return { ...native, sender_agent_id: item.sender_agent_id, recipient_agent_ids: item.recipient_agent_ids };
    case "resume_subagent_call":
    case "interrupt_subagent_call":
    case "close_subagent_call":
      return { ...native, sender_agent_id: item.sender_agent_id, recipient_agent_id: item.recipient_agent_id };
    default:
      return native;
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
    } else if (action.type === "computer_use_approval_request") {
      const request = action.request;
      if (request.type === "browser_origin_access") {
        approvals.push({ id: action.request_id, turnId: action.turn_id, tool: request.type, server: request.origin,
          message: request.reason ?? "Allow the browser to access this website?", arguments: { origin: request.origin } });
      } else {
        approvals.push({ id: action.request_id, turnId: action.turn_id, tool: request.type, server: request.credential_origin ?? "Website",
          message: request.reason ?? "Sign in to continue", browserAuthentication: {
            credentialOrigin: request.credential_origin, fields: request.fields.map(({ id, label, required, type }) => ({ id, label, required, type })),
            options: request.options.map(({ id, label, field_ids }) => ({ id, label, field_ids })),
          } });
      }
    } else if (action.type !== "function_call" || action.name !== promptUserTool.name) unsupportedActions++;
  }
  return { approvals, unsupportedActions };
}

export async function conversationHistory(
  workforce: Workforce, id: string, signal?: AbortSignal,
  scope?: { employee: Employee; connection: WorkforceConnection }, hostedDetails = false,
): Promise<ConversationHistory> {
  const session = await workforce.agents.session(id, signal);
  const messages: ConversationItem[] = [];
  const files: ConversationArtifact[] = [];
  const results = new Map<string, { output: unknown; failed: boolean }>();
  let index = 0;
  for await (const item of workforce.agents.items(id, signal)) {
    if (item.type === "function_call_output") {
      if (item.status !== "in_progress") {
        results.set(callKey(item.turn_id, item.call_id),
          { output: item.error == null ? functionOutput(item.output) ?? null : null, failed: item.error != null });
      }
      continue;
    }
    const visible = visibleItem(item, index++, hostedDetails);
    if (visible) messages.push(visible);
  }
  // A `prompt_user` call is answered exactly when the session holds its native result.
  for (const [position, item] of messages.entries()) {
    if (item.type !== "function_call" || !item.call_id) continue;
    const result = results.get(callKey(item.turn_id, item.call_id));
    if (result) messages[position] = { ...item, output: result.output, failed: result.failed };
  }
  if (session.environment.type === "openai_hosted") {
    for await (const file of workforce.agents.artifacts(id, signal)) {
      files.push({ id: file.id, turnId: file.turn_id, name: file.path.split("/").at(-1) || file.id, size: file.size_bytes, path: file.path });
    }
  }
  let latestTurn: ConversationTurn | undefined;
  const delegations = messages.filter((item): item is NativeTraceItem =>
    item.type === "send_subagent_input_call" || item.type === "wait_for_subagents_call");
  const agentsByTurn = new Map<string, string | null>();
  for await (const turn of workforce.agents.turns(id)) {
    agentsByTurn.set(turn.id, turn.subagent_id ?? null);
    if (!turn.subagent_id && !latestTurn) latestTurn = nativeTurn(turn);
    if (latestTurn && !delegations.length) break;
  }
  const parentByAgent = new Map<string, NativeTraceItem>();
  for (const call of delegations) {
    if (agentsByTurn.get(call.turn_id) !== null) continue;
    for (const agent of call.recipient_agent_ids ?? (call.recipient_agent_id ? [call.recipient_agent_id] : [])) {
      if (!parentByAgent.has(agent)) parentByAgent.set(agent, call);
    }
  }
  const items = messages.filter((item) => {
    if (item.type !== "message") return true;
    const agent = agentsByTurn.get(item.turn_id);
    const parent = agent ? parentByAgent.get(agent) : undefined;
    if (!parent) return true;
    (parent.messages ??= []).push(item);
    return false;
  });
  if (scope) {
    const peers = new Map<string, ConversationMessage[]>();
    for (const item of items) {
      if (item.type !== "mcp_call" || item.server_label !== "aicafe" || item.status !== "completed" || item.failed) continue;
      const peerId = item.name === "ask_coworker" ? object(item.output)?.sessionId
        : item.name === "coworker_result" ? item.arguments?.sessionId : undefined;
      if (typeof peerId !== "string") continue;
      let messages = peers.get(peerId);
      if (!messages) {
        messages = [];
        const peer = await workforce.readPeerSession(scope.employee, peerId, scope.connection, signal);
        if (peer) {
          for await (const native of workforce.agents.items(peer.id, signal)) {
            if (native.type !== "message") continue;
            const message = visibleItem(native, messages.length);
            if (message?.type === "message") messages.push(message);
          }
        }
        peers.set(peerId, messages);
      }
      if (messages.length) item.messages = messages;
    }
  }
  const active = session.status === "in_progress" || session.status === "requires_action";
  const activeTurnId = active && latestTurn && ["queued", "in_progress", "waiting"].includes(latestTurn.status)
    ? latestTurn.id : undefined;
  const executionError = sessionError(session.error);
  return { status: session.status, activeTurnId, latestTurn, ...(executionError ? { executionError } : {}), items, artifacts: files, ...requiredActions(session), ...(session.environment.type === "openai_hosted" ? { computer: {
    desktop: session.environment.desktop?.enabled === true, size: session.environment.container_size,
  } } : {}) };
}

function visibleEvent(event: AgentSessionEvent): ConversationEvent | undefined {
  switch (event.type) {
    case "agent.session.turn.item.added":
    case "agent.session.turn.item.done": {
      const item = visibleItem(event.item, undefined, true);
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
    case "agent.output.command_execution_output.delta":
      if (event.turn_id) return { type: event.type, turn_id: event.turn_id, item_id: event.item_id, delta: event.delta };
      return;
    case "agent.session.environment.connected":
    case "agent.session.environment.disconnected":
    case "agent.session.environment.expired":
    case "agent.session.environment.pending":
    case "agent.session.environment.ready":
    case "agent.session.environment.suspended":
      return { type: "aicafe.environment.status", status: event.environment.status };
    case "agent.session.environment.reset":
      return { type: "aicafe.environment.status", status: "reset" };
    case "agent.session.turn.in_progress":
      if (!event.turn.subagent_id) return { type: event.type, turn_id: event.turn_id };
      return;
    case "agent.session.turn.completed":
    case "agent.session.turn.failed":
    case "agent.session.turn.cancelled":
      if (!event.turn.subagent_id) return { type: event.type, turn: nativeTurn(event.turn) };
      return;
    case "agent.session.requires_action":
      return { type: event.type, ...requiredActions(event.session) };
    case "agent.session.failed":
      return { type: event.type, error: sessionError(event.session.error) };
    case "error":
      return { type: event.type, error: nativeError(event.error)! };
    case "agent.session.environment.failed":
      if (event.environment.error) return { type: event.type, error: nativeError(event.environment.error)! };
      return;
    case "agent.session.idle":
    case "agent.session.budget_reached":
      return { type: event.type };
  }
}

// Bound the time a live connection can rely on an old membership check.
const accessRefreshMs = 30_000;
// Vercel's default invocation limit is 300 seconds. End the view stream
// gracefully and let the existing client reconnect to durable native items.
const streamLifetimeMs = 120_000;

function eventsResponse(workforce: Workforce, owner: Owner, employeeId: string, id: string, request: Request) {
  const reader = new AbortController();
  const signal = AbortSignal.any([request.signal, reader.signal]);
  const encoder = new TextEncoder();
  let accessTimer: ReturnType<typeof setInterval> | undefined;
  let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      function emit(event: ConversationEvent) {
        if (!signal.aborted) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      let checking: Promise<void> | undefined;

      function finish(event?: ConversationEvent) {
        clearInterval(accessTimer);
        clearTimeout(lifetimeTimer);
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

      lifetimeTimer = setTimeout(() => finish(), streamLifetimeMs);
      accessTimer = setInterval(() => {
        if (signal.aborted) clearInterval(accessTimer);
        else void reauthorize();
      }, accessRefreshMs);
      try {
        // Subscribe before reading persisted state. The provider does not replay deltas.
        const stream = await workforce.agents.subscribe(id, signal);
        const snapshot = await workforce.withEmployeeRead(owner, employeeId, async (employee, connection) => {
          const snapshot = await conversationHistory(workforce, id, signal, { employee, connection }, true);
          emit({ type: "aicafe.session.snapshot", history: snapshot });
          return snapshot;
        });
        if (snapshot.status === "failed") return;
        const complete = new Set(snapshot.items.filter((item) => item.status !== "in_progress").map((item) => item.id));
        // A native delta has no snapshot-relative offset. Recover an ambiguous
        // part from saved items or the provider's full-text completion event.
        const snapshotText = new Map(snapshot.items.flatMap((item) => item.type === "message" && item.status === "in_progress"
          ? [[item.id, new Map(item.content.flatMap((part, index) => part?.type === "output_text" && part.text ? [[index, part.text] as const] : []))] as const]
          : []));
        // A partial command snapshot has no delta offset; the final item is authoritative.
        const partialCommands = new Set(snapshot.items.filter(item => item.type === "command_execution" && item.status === "in_progress" && item.output).map(item => item.id));
        let nextSavedRead = 0;
        for await (const event of stream) {
          if (signal.aborted) break;
          if (event.type === "agent.session.turn.in_progress" && !event.turn.subagent_id) await reauthorize();
          else await checking;
          if (signal.aborted) break;
          const visible = visibleEvent(event);
          if (visible) {
            const itemId = "item" in visible ? visible.item.id : "item_id" in visible ? visible.item_id : undefined;
            if (itemId && complete.has(itemId) && !(visible.type === "agent.session.turn.item.done" && visible.item.type === "computer_use_call" && visible.item.output)) continue;
            if (visible.type === "agent.output.command_execution_output.delta" && partialCommands.has(visible.item_id)) continue;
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
            await workforce.withEmployeeRead(owner, employeeId, async (employee, connection) => {
              const history = await conversationHistory(workforce, id, signal, { employee, connection }, true);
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
      clearTimeout(lifetimeTimer);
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
    if (!id && request.method === "GET") {
      const params = new URL(request.url).searchParams;
      if (!params.has("after") && !params.has("limit")) return json({ conversations: await workforce.conversations(owner, request.signal) });
      const page = pageInput.safeParse({ after: params.get("after") ?? undefined, limit: params.get("limit") ?? undefined });
      if (!page.success) throw new AccessError(400, "Invalid conversation page.");
      return json(await workforce.conversationPage(owner, page.data, request.signal));
    }
    if (!id) throw new AccessError(405, "Select a conversation.");
    if (operation === "thread") {
      if (request.method === "GET") return json(await workforce.conversationThread(owner, id, request.signal));
      if (request.method === "PATCH") {
        const change = threadChange.safeParse(await request.json().catch(() => null));
        if (!change.success) throw new AccessError(400, "Send a valid thread change.");
        return json(await workforce.updateConversationThread(owner, id, change.data));
      }
      if (request.method === "DELETE") {
        await workforce.deleteConversationThread(owner, id);
        return new Response(null, { status: 204, headers: noCache });
      }
    }
    if (operation === "feedback") {
      if (request.method === "GET") return json({ feedback: await workforce.conversationFeedback(owner, id, request.signal) });
      if (request.method === "POST") {
        const feedback = feedbackInput.safeParse(await request.json().catch(() => null));
        if (!feedback.success) throw new AccessError(400, "Send valid assistant message feedback.");
        return json(await workforce.saveConversationFeedback(owner, id, feedback.data));
      }
    }
    if (request.method === "GET") {
      return await workforce.readConversation(owner, id, async (session, employee, connection) => {
        if (operation === "events") return eventsResponse(workforce, owner, employee.id, session.id, request);
        if (operation === "workspace-files" && session.environment.type === "openai_hosted") {
          const environment = await workforce.agents.environment(session.environment.id, request.signal);
          if (environment.status !== "connected") return json({ status: environment.status, files: [] });
          const cursor = new URL(request.url).searchParams.get("page") ?? undefined;
          const page = await workforce.agents.workspaceFiles(session.environment.id, cursor, request.signal);
          return json({ status: environment.status, files: page.data.map(({ path, size_bytes }) => ({ path, size: size_bytes })), next: page.hasNextPage() ? page.next : null });
        }
        if (operation === "artifacts" && artifact) {
          const file = await workforce.agents.artifact(session.id, artifact, request.signal);
          return artifactResponse(file, workforce, owner, employee.id);
        }
        if (!operation) return json(await conversationHistory(workforce, session.id, request.signal, { employee, connection }));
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
      if (!history.items.some((item) => pendingPrompt(item, history.activeTurnId) && item.call_id === callId && item.turn_id === turnId)) {
        throw new AccessError(409, "This question is no longer waiting for an answer.");
      }
      await workforce.submitToolResult(owner, employee.id, session.id, { callId, turnId, output: JSON.stringify(output) });
      return new Response(null, { status: 202, headers: noCache });
    }
    if (request.method === "POST" && operation === "approvals") {
      if (employee.state !== "active") throw new AccessError(409, "This employee is paused.");
      const decoded = approvalInput.safeParse(await request.json().catch(() => null));
      if (!decoded.success) throw new AccessError(400, "Send a valid approval decision.");
      const pending = session.required_actions?.find(action => "request_id" in action && action.request_id === decoded.data.requestId);
      if (pending?.type === "computer_use_approval_request") {
        if (pending.request.type !== "browser_origin_access") throw new AccessError(400, "Use the secure website sign-in form.");
        await workforce.answerBrowserOrigin(owner, employee.id, session.id, decoded.data.requestId, decoded.data.decision);
      } else {
        await workforce.answerApproval(owner, employee.id, session.id, decoded.data.requestId, decoded.data.decision);
      }
      return new Response(null, { status: 202, headers: noCache });
    }
    if (request.method === "POST" && operation === "browser-authentication") {
      if (employee.state !== "active") throw new AccessError(409, "This employee is paused.");
      const decoded = browserAuthInput.safeParse(await request.json().catch(() => null));
      if (!decoded.success) throw new AccessError(400, "Send a valid website sign-in response.");
      const { requestId, response } = decoded.data;
      const pending = session.required_actions?.find(action => action.type === "computer_use_approval_request" && action.request_id === requestId);
      if (pending?.type !== "computer_use_approval_request" || pending.request.type !== "browser_authentication") throw new AccessError(409, "This sign-in request is no longer active.");
      if (response.action === "submit") {
        const { fields, options } = pending.request;
        const option = options.find(value => value.id === response.selected_option);
        if (options.length ? !option : response.selected_option !== undefined) throw new AccessError(400, "Choose a current sign-in method.");
        const allowed = fields.filter(field => !option || option.field_ids.includes(field.id));
        const supplied = new Map(response.fields.map(field => [field.field_id, field.value]));
        if (supplied.size !== response.fields.length || response.fields.some(field => !allowed.some(candidate => candidate.id === field.field_id)) ||
            allowed.some(field => field.required && !supplied.get(field.id)) || Buffer.byteLength(JSON.stringify({ fields: response.fields, selected_option: response.selected_option })) > 120 * 1024) {
          throw new AccessError(400, "Complete the active sign-in fields.");
        }
      }
      await workforce.answerBrowserAuthentication(owner, employee.id, session.id, requestId, response);
      return new Response(null, { status: 202, headers: noCache });
    }
    if (request.method === "POST" && operation === "workspace-files") {
      if (employee.state !== "active" || session.environment.type !== "openai_hosted") throw new AccessError(409, "The computer is unavailable.");
      if (session.status !== "idle") throw new AccessError(409, "Wait for the current turn to end before uploading.");
      const form = await request.formData().catch(() => null);
      const file = form?.get("file");
      if (!(file instanceof File) || !file.name || file.name === "." || file.name === ".." || /[\\/\u0000-\u001f]/.test(file.name) || file.size > 4 * 1024 * 1024) {
        throw new AccessError(400, "Choose a file up to 4 MiB with a simple file name (the Vercel request limit applies).");
      }
      const saved = await workforce.uploadWorkspaceFile(owner, session.id, "/workspace/" + file.name, Buffer.from(await file.arrayBuffer()).toString("base64"));
      return json({ path: saved.path, size: saved.size_bytes }, 201);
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
