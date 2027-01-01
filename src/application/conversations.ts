import { functionOutput } from "./mcp-calls";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { getCache, waitUntil } from "@vercel/functions";
import { z } from "zod";
import type { CafeKnowledge, Owner, ColleagueReceipt } from "../business/workforce-store";
import type { ConversationSummary } from "./workspace-contract";
import type { AgentSession, AgentSessionEvent, AgentSessionItem } from "../ai/managed-agents";
import { AccessError, desktopEnabled, desktopHandoffName, requiredActions, type Workforce, type EvidenceDelivery } from "./workforce";
import { acceptedMeasure, proposes } from "./decision-review";
import { authorized, conversationInputParts, failure, json, noCache } from "./http";
import { nativeToolResult, retiredPresentTool } from "./generative-ui";
import { answerSource } from "./learning";
import { sharedImageId } from "../integration/vercel-desktop";
import { actionOutcome, isActionId } from "./owner-actions";
import { conversationPreview, conversationKind, colleaguePrefix, openOwnerRequests, ownerRequestApproval, isOwnerRequest, ownerQuestions, workFindingTitle, isHandoverInput, findingRule, ownerMessage, pendingPreview, planOption, promptWords, rewords, sameInput } from "./conversation-contract";
import type {
  ConversationArtifact, ConversationEvent, ConversationHistory, ConversationInput, ConversationItem,
  ConversationMessage, ConversationTurn, NativeTraceItem, NativeExecutionError, OwnerPrompt,
} from "./conversation-contract";

/** OpenAI's hosted computer is retired (PR 163): such a session is read-only. The provider adapter refuses its input;
 * this only tells the owner why. */
const retiredSession = (session: { environment?: { type: string }; agent?: { tools?: { type: string }[] } }) =>
  (!!session.environment && session.environment.type !== "none") || !!session.agent?.tools?.some(tool => tool.type === "computer_use");

const submittedInput = z.object({
  key: z.string().min(1),
  content: conversationInputParts,
  documentTool: z.object({name:z.literal("update_document_draft"),description:z.string(),parameters:z.record(z.string(),z.json())}).optional(),
});
const approvalInput = z.object({
  /** What the card had on screen (ActionAnswer). */
  linkedPlan:z.object({id:z.uuid(),revision:z.int().positive()}).strict().optional(), bindings:z.record(z.string(),z.string()).optional(), confirmed:z.boolean().optional(),
  requestId: z.string().min(1), decision: z.enum(["approve", "deny", "cancel"]),
  /** The owner's own words with a decision, or in place of one. */
  note: z.string().trim().min(1).max(4000).optional() });
const computerApprovalInput = z.object({
  requestId: z.string().min(1),
  response: z.union([
    z.object({ type: z.literal("browser_origin_access"), decision: z.enum(["approve", "deny", "cancel"]) }),
    z.object({ type: z.literal("browser_authentication"), action: z.literal("cancel") }),
    z.object({ type: z.literal("browser_authentication"), action: z.literal("submit"),
      selected_option: z.string().optional(), fields: z.array(z.object({ field_id: z.string(), value: z.string() })).max(6) }),
  ]),
});
const threadChange = z.object({ title: z.string().trim().min(1).max(512).optional(), status: z.enum(["regular", "archived"]).optional() })
  .refine((change) => change.title !== undefined || change.status !== undefined);
const feedbackInput = z.object({ messageId: z.string().min(1), rating: z.enum(["positive", "negative"]), comment: z.string().nullable().optional() });
const widgetInput = z.object({toolCallId:z.string().min(1).max(256),interaction:z.object({type:z.literal("action"),occurredAt:z.number().finite(),payload:z.record(z.string(),z.json())})}).refine(value => value.interaction.payload.toolCallId === value.toolCallId && ["widgetState","setState"].includes(String(value.interaction.payload.type)) && JSON.stringify(value.interaction.payload).length <= 16_384);
const questionReminder = z.object({ toolCallId: z.string().regex(/^question:.{1,247}$/), interaction: z.object({ type: z.literal("action"),
  occurredAt: z.number().finite(), payload: z.object({ type: z.literal("questionReminded"), reminders: z.number().int().min(1).max(3) }) }) });
const pageInput = z.object({ after: z.string().min(1).optional(), limit: z.coerce.number().int().positive().optional() });
const historyAnchor = z.string().min(1).max(512);
type HistoryWindow = { through?: string; before?: string };
const historyBatchSize = 24;
const historyPageSize = 32;

const toolResult = z.object({ asked: z.string().optional(), callId: z.string().min(1), turnId: z.string().min(1), output: z.json() });

/** The readable text a saved presentation from before the generative UI vocabulary carried for any client. */
const legacyPresentation = z.object({ component: z.string(), props: z.record(z.string(), z.unknown()), fallback: z.string().min(1) });

const parsed = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
};
const object = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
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
  if (item.type === "reasoning") return { type: item.type, id: item.id, turn_id: item.turn_id,
    status: callStatus(item.status), summary: item.summary.map(({ type, text }) => ({ type, text })) };
  if (item.type === "function_call_output") return;
  // Every native activity has a timeline entry. Forward the original kind,
  // identity and owner-visible fields without serializing provider secrets.
  const source = answerSource(item);
  const native: NativeTraceItem = {
    type: item.type, id: item.id, turn_id: item.turn_id,
    status: "status" in item ? callStatus(item.status) : "completed", ...(source ? { source } : {}),
  };
  switch (item.type) {
    case "mcp_call": {
      const { name, server_label } = item;
      // Other providers' content stays with the provider.
      // Neither is what an employee looked up in AI Cafe's own methods: the owner reads the result of the work.
      if (server_label !== "aicafe" || name === "universal_reference") return { ...native, name, server_label, failed: item.error != null };
      const args = object(parsed(item.arguments));
      const legacy = server_label === "aicafe" && name === retiredPresentTool && legacyPresentation.safeParse(args);
      if (legacy && legacy.success) {
        return { id: item.id, type: "message", role: "assistant", turn_id: item.turn_id, phase: "final_answer", status: "completed",
          content: [{ type: "output_text", text: legacy.data.fallback }] };
      }
      const raw = parsed(item.output);
      const response = nativeToolResult(raw);
      const output = response.success ? response.data : undefined;
      const text = output?.content.filter((part) => part.type === "text");
      const failed = item.error != null || output?.isError === true;
      // Screenshots saved before the single computer tool (live_desktop_screenshot, JPEG) read the same way.
      const savedShot = name === "live_desktop_screenshot";
      if (name === "computer" && args?.action === "screenshot" || savedShot) {
        // Only a screenshot the employee shared reaches the owner's chat; the rest stay with the model.
        const kept = args?.share === true && native.status === "completed" && !failed ? sharedImageId(item.output) : undefined;
        // Before shared screenshots were kept as pictures, one that fit was in the result itself.
        const image = output?.content.find(part => part.type === "image" && (part.mimeType === "image/png" || savedShot && part.mimeType === "image/jpeg"));
        const shared = args?.share === true && native.status === "completed" && !failed && image?.type === "image"
          && /^[A-Za-z0-9+/]+=*$/.test(image.data);
        return { ...native, name: "computer", server_label, arguments: { action: "screenshot", share: args?.share === true }, failed,
          ...(kept ? { output: { imageId: kept } } : shared ? { output: { screenshot: "data:" + image.mimeType + ";base64," + image.data } } : {}) };
      }
      // A command on the café computer: the owner sees the command, folder, exit code, duration and output,
      // in the same shape as a terminal step (TerminalBlock), in the Computer panel's Terminal tab.
      if (name === "shell") {
        const structured = object(output?.structuredContent);
        const typed = text?.map(part => part.text).join("\n");
        return { ...native, name, server_label, failed: item.error != null || output?.isError === true,
          command: typeof args?.command === "string" ? args.command : undefined,
          cwd: typeof structured?.cwd === "string" ? structured.cwd : typeof args?.folder === "string" ? args.folder : undefined,
          ...(native.status !== "in_progress" && typed !== undefined ? { output: typed } : {}),
          ...(typeof structured?.exitCode === "number" ? { exit_code: structured.exitCode } : {}),
          ...(typeof structured?.durationMs === "number" ? { duration_ms: structured.durationMs } : {}) };
      }
      // The computer's other actions (and the earlier desktop tools) report only their sentence; a screen image never leaves this way.
      const desktop = (name === "computer" || /^(open|stop)_live_desktop$|^live_desktop_/.test(name ?? ""));
      const result = desktop ? (text?.length ? functionOutput(text) : undefined)
        : output?.structuredContent ?? (text?.length ? functionOutput(text) : typeof item.output === "string" ? raw : undefined);
      return { ...native, name, server_label, arguments: args, failed,
        ...(native.status !== "in_progress" && !failed ? { output: result } : {}),
      };
    }
    case "function_call":
      return { ...native, name: item.name, call_id: item.call_id, arguments: object(parsed(item.arguments)) };
    case "web_search_call":
      return { ...native, action: item.action };
    // Steps saved by the retired OpenAI hosted environment read as steps, without their content.
    case "command_execution":
      return { ...native, exit_code: item.exit_code, duration_ms: item.duration_ms,
        failed: item.exit_code != null && item.exit_code !== 0 };
    case "computer_use_call":
      return { ...native, title: item.title };
    case "computer_use_approval_request":
      // Historical browser-authentication records expose origin and reason, not values.
      return { ...native, request_id: item.request_id, approvalOrigin: item.request.credential_origin,
        approvalReason: item.request.reason };
    case "computer_use_approval_request_result":
      // Explicit whitelist: never serialize fields, secrets, or the whole native response.
      return { ...native, request_id: item.request_id, approvalAction: item.response.action };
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

// The native input envelope is only a candidate, never evidence of identity.
function colleagueEnvelope(item:ConversationItem) {
  if(item.type!=="message"||item.role!=="user"||item.content.length!==1) return;
  const part=item.content[0];
  if(part?.type!=="input_text"||!part.text.startsWith(colleaguePrefix)) return;
  return object(parsed(part.text.slice(colleaguePrefix.length)));
}
function outgoingColleague(item:ConversationItem) {
  if(item.type!=="mcp_call"||item.server_label!=="aicafe"||item.name!=="message_coworker"||item.status!=="completed"||item.failed) return;
  const args=item.arguments, result=object(item.output);
  // A reused request ID on a failed or mismatched invocation is not a receipt.
  return typeof args?.requestId==="string"&&typeof args.employeeId==="string"&&
    result?.messageId===args.requestId.toLowerCase()&&result.employeeId===args.employeeId.toLowerCase()?args:undefined;
}
type ReadColleagueReceipts=(outgoing:string[],incoming:string[])=>Promise<ColleagueReceipt[]>;
export async function projectColleagueMessages(items:ConversationItem[],read:ReadColleagueReceipts) {
  const outgoing=items.flatMap(item=>{const args=outgoingColleague(item);return typeof args?.requestId==="string"?[args.requestId.toLowerCase()]:[];});
  const incoming=items.filter(item=>colleagueEnvelope(item)).map(item=>item.id);
  if(!outgoing.length&&!incoming.length) return items;
  const receipts=await read(outgoing,incoming);
  const projected=items.map(item=>{
    const envelope=colleagueEnvelope(item);
    if(item.type==="message"&&envelope) {
      const receipt=receipts.find(r=>r.direction==="incoming"&&r.status==="delivered"&&r.nativeItemId===item.id&&
        r.messageId===envelope.messageId&&r.senderId===object(envelope.from)?.id);
      if(receipt&&typeof envelope.message==="string") return {...item,colleague:{messageId:receipt.messageId,
        senderId:receipt.senderId,senderName:receipt.senderName??String(object(envelope.from)?.name??"Staff member"),recipientId:receipt.recipientId,recipientName:receipt.recipientName,
        message:envelope.message,status:receipt.status,...(typeof envelope.replyTo==="string"?{replyTo:envelope.replyTo}:{})}};
    }
    const args=outgoingColleague(item);
    if(item.type==="mcp_call"&&args&&typeof args.message==="string"&&typeof args.requestId==="string"&&typeof args.employeeId==="string") {
      const receipt=receipts.find(r=>r.direction==="outgoing"&&r.messageId===String(args.requestId).toLowerCase()&&r.recipientId===String(args.employeeId).toLowerCase());
      if(receipt) return {...item,colleague:{messageId:receipt.messageId,senderId:receipt.senderId,senderName:receipt.senderName??"",
        recipientId:receipt.recipientId,recipientName:receipt.recipientName,message:args.message,status:receipt.status,
        ...(typeof args.replyTo==="string"?{replyTo:args.replyTo}:{})}};
    }
    return item;
  });
  // A reply is proven only by its separately delivered native input and original ID.
  return projected.map(item=>{
    if(item.type!=="mcp_call"||!item.colleague) return item;
    const original=item.colleague;
    const replied=projected.some(candidate=>candidate.type==="message"&&candidate.colleague?.replyTo===original.messageId&&
      candidate.colleague.senderId===original.recipientId&&candidate.colleague.recipientId===original.senderId);
    return replied?{...item,colleague:{...original,status:"replied" as const}}:item;
  });
}


// Reuse only complete, empty readings from settled sessions: idle ones, and ones that failed or reached their
// spending limit, which run nothing either. Native activity is in whole seconds, and any later turn changes the
// status or the activity. Never publish a reading taken during the activity second, or let an in-flight turn, an
// approval or an unknown history become a hit.
const settledStatuses: ReadonlySet<string | undefined> = new Set<AgentSession["status"]>(["idle", "failed", "budget_reached"]);
const fingerprint = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const emptyReadings = z.object({ scope: z.string(), entries: z.array(z.tuple([z.string(), z.string().nullable()])) });

const idleProof = z.object({ scope: z.string(), key: z.string(), title: z.string().nullable(), expires: z.number() });

/** Both cache layers require an exact match against the fresh native index.
 * No open actions or raw session identifiers are stored in the proof. */
async function emptyOwnerReadings(workforce: Workforce, owner: Owner) {
  // A saved reading holds a title, so it is valid only under the finding rule that chose it.
  const scope = fingerprint(["empty-v1", findingRule, owner.businessId, owner.userId]);
  const known = new Map<string, string | null>();
  const crypto = process.env.TOKEN_ENCRYPTION_KEY
    ? await import("../integration/pos/security/tokenCrypto").catch(() => undefined) : undefined;
  let regional = false;
  // A single encrypted batch per owner, never raw IDs, questions or approvals.
  // Missing, corrupt or evicted data simply costs another native read.
  if (crypto) {
    try {
      const saved = await getCache().get(scope);
      if (typeof saved === "string") {
        const batch = emptyReadings.parse(JSON.parse(crypto.decryptToken(saved)));
        if (batch.scope === scope) for (const [key, title] of batch.entries) known.set(key, title);
      }
    } catch { /* A missing regional cache can still use the session receipt. */ }
    regional = known.size > 0;
    if (!regional) {
      const rows = await workforce.withOwnerRead(owner, c => workforce.store.idleReadings(owner, c));
      for (const row of rows) {
        try {
          const proof = idleProof.parse(JSON.parse(crypto.decryptToken(row.proof)));
          if (proof.scope === scope && proof.expires > Date.now()) known.set(proof.key, proof.title);
        } catch { /* Corrupt or rotated ciphertext requires fresh evidence. */ }
      }
    }
  }
  const settledBefore = Date.now() / 1000 - 60;
  return {
    scope, known, crypto, regional,
    key(employee: string, id: string, kind: string, status?: string, at?: number) {
      return settledStatuses.has(status) && at && at < settledBefore
        ? fingerprint([scope, employee, id, kind, status, at]) : undefined;
    },
  };
}

async function ownerCatalog(workforce: Workforce, owner: Owner, signal: AbortSignal, headers?: Headers, warmup = false) {
  const readTail = async (entry: ConversationSummary, life = signal, summary: { title?: string } = {}) => {
    const requests = await openRequestsFromTail(workforce, entry.id, entry.kind, life, summary);
    if (summary.title) entry.title = summary.title;
    return requests;
  };
  // Capture before reading. A concurrent change must survive this refresh.
  const previous = headers?.get("X-AICafe-Revision");
  if (previous) {
    // Recheck at catalog time. A second change after the probe invalidates
    // the shortcut. Never use a client-supplied session as the changed ID.
    const { activity, changedSession } = await workforce.activityChange(owner, previous);
    if (changedSession) {
      const conversations = await workforce.conversations(owner, signal, readTail, changedSession);
      signal.throwIfAborted();
      if (conversations.length === 1 && conversations[0].id === changedSession && conversations[0].ownerActions?.requests) {
        const questions = await workforce.ownerQuestions(owner, conversations, changedSession);
        return json({ conversations, questions, activity, previous });
      }
    }
  }
  const activity = await workforce.workspaceActivity(owner);
  const batch = await emptyOwnerReadings(workforce, owner);
  const { scope, known, crypto } = batch;
  const next = new Map<string, string | null>();
  const proofs = new Map<string,string>();
  const remember = (id: string, key: string, title: string | null) => {
    next.set(key, title);
    if (!crypto) return;
    // Stagger rechecks so an initial import does not expire in one burst.
    const expires = Date.now() + (6 + Math.random()) * 86_400_000;
    proofs.set(id, crypto.encryptToken(JSON.stringify({ scope, key, title, expires })));
  };
  let reused = 0, checked = 0;
  const started = performance.now();
  const conversations = await workforce.conversations(owner, signal, async (conversation, life) => {
    const { id, employee, kind, status, lastActiveAt, ownerActions } = conversation;
    const key = ownerActions?.approvals?.length === 0
      ? batch.key(employee.id, id, kind, status, lastActiveAt) : undefined;
    const title = key ? known.get(key) : undefined;
    if (key && title !== undefined) {
      if (title) conversation.title = title;
      if (warmup) remember(id, key, title);
      else next.set(key, title);
      reused++;
      return [];
    }
    const summary: { title?: string } = {};
    checked++;
    const requests = await readTail(conversation, life, summary);
    if (key && requests?.length === 0) remember(id, key, summary.title ?? null);
    return requests;
  }, undefined, activity);
  // Publish only after finishCatalog checked the owner and employee revisions.
  signal.throwIfAborted();
  if (warmup) {
    await workforce.withOwnerRead(owner, c => workforce.store.saveIdleReadings(owner, c, proofs));
    console.info("aicafe.catalog.prepared", { checked, reused, saved: proofs.size, elapsedMs: Math.round(performance.now() - started) });
    return new Response(null, { status: 204 });
  }
  if (proofs.size) {
    waitUntil(workforce.withOwnerRead(owner, c => workforce.store.saveIdleReadings(owner, c, proofs))
      .catch(() => console.warn("aicafe.catalog.receipts_unavailable")));
  }
  if (crypto && next.size && (!batch.regional || next.size !== known.size || next.size > reused)) {
    waitUntil((async () => {
      const value = crypto.encryptToken(JSON.stringify({ scope, entries: [...next].slice(0, 5000) }));
      await getCache().set(scope, value, { ttl: 3600, name: "idle-history" });
    })().catch(() => {}));
  }
  // The owner's question follow-up lives on the account and is part of the catalog: a catalog without it is not
  // confirmed, so a failed read fails the catalog (lost authority stays a 403), and the views keep their last copy as stale.
  const questions = await workforce.ownerQuestions(owner, conversations);
  const elapsed = Math.round(performance.now() - started);
  console.info("aicafe.catalog", { sessions: conversations.length, checked, reused, elapsedMs: elapsed });
  const response = json({ conversations, questions, activity });
  response.headers.set("Server-Timing", `history;dur=${elapsed};desc="${reused} unchanged histories reused"`);
  return response;
}

/** Run once for an existing large account after the additive migration.
 * Discovery comes only from verified database receipts. Read the same
 * authorized catalog, without recording questions or starting any work. */
export async function prepareExistingCatalog(workforce: Workforce) {
  if (!process.env.TOKEN_ENCRYPTION_KEY) return;
  const owner = await workforce.store.claimCatalogWarmup();
  if (owner) await ownerCatalog(workforce, owner, AbortSignal.timeout(90_000), undefined, true);
}

/** Keep context collection bounded. The owner catalog must reach the owner-message
 * boundary (or the end of standing work) before claiming all questions are known. */
export async function openRequestsFromTail(workforce: Workforce, sessionId: string, kind: ConversationHistory["kind"],
  signal?: AbortSignal, catalog?: { title?: string }): Promise<OwnerPrompt[] | undefined> {
  const tail: OwnerPrompt[] = [];
  const answered = new Set<string>(), asked: Parameters<typeof rewords>[0][] = [];
  let read = 0;
  // The earliest finding names standing work. Descending traversal sees a turn's reply before its input, so a title
  // taken from a handover turn is undone when that turn's notice arrives.
  let titleTurn: string | undefined;
  let beforeTurn: string | undefined;
  for await (const item of workforce.agents.items(sessionId, signal, "desc")) {
    if (++read > 400 && !catalog) return undefined;
    if (item.type === "function_call_output") {
      if (item.status !== "in_progress") answered.add(item.call_id);
      continue;
    }
    if (catalog && kind === "work" && isHandoverInput(item)) {
      if (titleTurn === item.turn_id) [catalog.title, titleTurn] = [beforeTurn, undefined];
      continue;
    }
    // Descending traversal leaves the earliest finding. Never retain its full message.
    if (catalog && kind === "work" && item.type === "message" && item.role === "assistant") {
      const message = visibleItem(item, read);
      const title = message && workFindingTitle(message);
      if (title && message) {
        if (titleTurn !== message.turn_id) beforeTurn = catalog.title;
        [catalog.title, titleTurn] = [title, message.turn_id];
      }
      continue;
    }
    if (item.type !== "function_call" && !(kind === "conversation" && item.type === "message" && item.role === "user")) continue;
    const visible = visibleItem(item, read);
    if (!visible) continue;
    if (ownerMessage(visible)) break;
    if (isOwnerRequest(visible) && !answered.has(visible.call_id) && !asked.some(later => rewords(later, visible))) tail.push(visible);
    if (visible.type === "function_call") asked.push(visible);
  }
  return tail.reverse();
}

/** What waits for the owner in one conversation, read from its newest messages; the whole history only when that is not enough. */
const waitingRequests = async (workforce: Workforce, session: { id: string; metadata?: Record<string, string> | null }, signal: AbortSignal) =>
  await openRequestsFromTail(workforce, session.id, conversationKind(session.metadata?.kind), signal)
    ?? openOwnerRequests(await conversationHistory(workforce, session.id, signal));

type AnsweredCall = OwnerPrompt & { output?: unknown };
/** Whether the answer the app is sending again is the one the employee already has. The app repeats an answer whose
 * confirmation was lost, so a request that no longer waits is settled by what is on record, never by that alone: the same
 * answer is confirmed, another one is refused. OpenAI saves a turn's items when it ends; until then nobody can tell, and the
 * app keeps the answer and asks again. */
async function alreadyAnswered(workforce: Workforce, sessionId: string, asked: (call: AnsweredCall) => boolean,
  same: (saved: Record<string, unknown>) => boolean, signal: AbortSignal) {
  const history = await conversationHistory(workforce, sessionId, signal);
  const call = history.items.find((item): item is AnsweredCall & ConversationItem => item.type === "function_call" && asked(item as AnsweredCall));
  if (call?.output === undefined && history.activeTurnId && (!call || call.turn_id === history.activeTurnId)) throw stillSaving();
  const saved = object(call?.output);
  return saved && same(saved) ? saved : undefined;
}
const stillSaving = () => new AccessError(503, "Your answer is still being saved.");
const noLongerWaiting = (error: unknown) => error instanceof AccessError && error.status === 409;
const computerAnswers: Record<string, { status: string; result: Record<string, true> } | undefined> = {
  allow: { status: "allowed", result: { allowed: true } }, done: { status: "done", result: { done: true } },
  decline: { status: "cancelled", result: { declined: true } },
};

/** Gives the owner's answer to the employee who asked, and closes the question on every device. A relayed answer tells what
 * they decided elsewhere, so it holds no words of theirs about a plan. Every answer comes through
 * here, wherever the owner gave it, so one to a held question or a paused employee is always refused before anything is saved.
 * An answer the employee already has is not sent again; what follows from it is still completed. */
async function answerQuestion(workforce: Workforce, owner: Owner, employee: { id: string; state: string }, sessionId: string, question: OwnerPrompt, output: unknown, { relayed = false, delivered = false } = {}) {
  const employeeId = employee.id;
  if (employee.state !== "active") throw new AccessError(409, "This employee is paused.");
  if (await workforce.ownerQuestionHeld(owner, employeeId, sessionId, question.call_id))
    throw new AccessError(409, "This question is on hold: the team already asked you about this. Answer the open question instead.");
  // The decision is saved before anything else. Its check is set up while the owner already has their answer; Work says
  // so, with a way to try again, if that could not be done.
  const decided = await workforce.recordChoice(owner, employeeId, sessionId, question, output, waitUntil);
  if (!delivered) {
    const underWay = await workforce.plansUnderWay(owner, decided);
    await workforce.submitToolResult(owner, employeeId, sessionId, { callId: question.call_id, turnId: question.turn_id,
      output: JSON.stringify(underWay ? { ...object(output), appDoes: underWay } : output) });
  }
  // The answer is already delivered; a missed record only leaves older copies until they are scrapped.
  await workforce.settleOwnerQuestion(owner, employeeId, sessionId, question, ...(relayed ? [] : [output])).catch(error =>
    console.warn("Owner question settlement unrecorded", { error: error instanceof Error ? error.message : String(error) }));
  waitUntil(answerCopies(workforce, owner, sessionId, question, output).catch(error =>
    console.warn("Repeated questions left open", { session: sessionId, error: error instanceof Error ? error.message : String(error) })));
  for (const saved of decided) waitUntil(answerDecidedPlan(workforce, owner, saved, sessionId).catch(error =>
    console.warn("Older cards about a decided plan left open", { session: sessionId, error: error instanceof Error ? error.message : String(error) })));
}

/** Other employees asked the owner the same thing in their own words: each gets the answer to its own question. One that
 * cannot be reached is shown to the owner by itself again. */
async function answerCopies(workforce: Workforce, owner: Owner, sessionId: string, question: OwnerPrompt, output: unknown) {
  const said = promptWords(question.arguments, output);
  for (const copy of await workforce.questionCopies(owner, sessionId, question.call_id)) try {
    const { session, employee } = await workforce.conversation(owner, copy.sessionId);
    const open = openOwnerRequests(await conversationHistory(workforce, session.id)).find(item => item.name === "prompt_user" && item.call_id === copy.callId);
    const asked = ownerQuestions.safeParse(open?.arguments);
    if (!open || !asked.success || employee.state !== "active") throw new Error("The question is no longer open.");
    await workforce.submitToolResult(owner, employee.id, session.id, { callId: open.call_id, turnId: open.turn_id,
      output: JSON.stringify(said === undefined ? output : { answers: { [asked.data.questions[0].id]: { text: said } } }) });
    await workforce.settleOwnerQuestion(owner, employee.id, session.id, open);
  } catch (error) {
    console.warn("Repeated question left open", { session: copy.sessionId, error: error instanceof Error ? error.message : String(error) });
    await workforce.separateQuestion(owner, copy.sessionId, copy.callId);
  }
}

/** The owner decided a plan, in Work or in one chat: a question still open elsewhere about that same plan, or an earlier
 * version of it, gets the decision as its answer, so the owner is not asked again. The answer says when the
 * plan was already handed over, so two conversations never carry it out. It answers only a card on which this plan is all
 * there is to decide: one that offers another plan, takes several choices or asks something else stays open for the owner. */
export async function answerDecidedPlan(workforce: Workforce, owner: Owner, saved: CafeKnowledge, chat?: string) {
  const choice = saved.evidence?.choice;
  if (!choice) return;
  const plan = { ...saved, revision: choice.proposal.revision, author: "employee" as const };
  const employeeId = saved.contributor_id, review = saved.evidence?.review;
  const zone = await workforce.cafeZone(owner.businessId);
  const where = chat ? " in another chat." : " in Work.";
  const text = (!choice.accepted ? "Declined" + where : "Approved" + where + (review ? " Whoever carries it out has been told.\n" + acceptedMeasure(review, zone) : ""))
    + (choice.note ? "\nNote from the owner: " + choice.note : "");
  const settles = (q: z.infer<typeof ownerQuestions>["questions"][number]) => {
    const plans = q.options?.flatMap(o => o.proposal ?? []) ?? [];
    // A yes answers the question. A no answers it only when the plan is all it asks.
    return !q.multiple && plans.length > 0 && plans.every(ref => proposes(plan, ref) || (ref.id === plan.id && ref.revision < plan.revision)) && (choice.accepted || !!planOption(q));
  };
  // The decision itself is saved. A question that cannot be answered stays open and says its plan has changed.
  const open = (session: string) => (error: unknown) => console.warn("Question about a decided plan left open", { session, error: error instanceof Error ? error.message : String(error) });
  for (const id of await workforce.withOwnerRead(owner, c => workforce.store.askingSessions(owner, employeeId, c))) if (id !== chat) try {
    const { session, employee } = await workforce.conversation(owner, id);
    for (const question of openOwnerRequests(await conversationHistory(workforce, session.id))) {
      const asked = ownerQuestions.safeParse(question.name === "prompt_user" ? question.arguments : undefined);
      if (!asked.success || !asked.data.questions.every(settles)) continue;
      await answerQuestion(workforce, owner, employee, session.id, question, { answers: Object.fromEntries(asked.data.questions.map(q => [q.id, { text }])) }, { relayed: true }).catch(open(id));
    }
  } catch (error) { open(id)(error); }
}

export async function conversationHistory(
  workforce: Workforce, id: string, signal?: AbortSignal,
  scope?: { readPeer: (id: string, signal?: AbortSignal) => Promise<AgentSession | undefined>; mcpApps?: (session:AgentSession)=>Promise<Record<string,string>>; colleagueReceipts?:ReadColleagueReceipts },
  window?: HistoryWindow,
  showText?: (items: ConversationMessage[]) => Promise<void>,
): Promise<ConversationHistory> {
  const sessionRead = workforce.agents.session(id, signal);
  // The native turn index is independent of items. On a fresh open, start
  // the same iterator now and consume it once, including any subagent turns.
  const turns = () => workforce.agents.turns(id, undefined, signal)[Symbol.asyncIterator]();
  const initialTurns = showText && window && !window.before && !window.through ? turns() : undefined;
  const newest = initialTurns?.next();
  newest?.catch(() => undefined);
  let previewed = false;
  const saved = (async () => {
    const items: AgentSessionItem[] = [];
    if (!window) {
      for await (const item of workforce.agents.items(id, signal)) items.push(item);
      return { items, page: undefined };
    }
    // OpenAI's cursor advances the current read. Re-read from the newest item
    // before exposing a larger window: the cursor cannot prove earlier items
    // were left unchanged, and a newer result can answer an older call.
    const ids = new Set<string>();
    let through = !window.through;
    let before = !window.before;
    let older = 0;
    let omitted = false;
    let pending: Set<string> | undefined;
    let boundary = 0;
    for await (const item of workforce.agents.items(id, signal, "desc", undefined, historyPageSize)) {
      if (item.id && ids.has(item.id)) continue;
      const oldest = items.at(-1);
      if (oldest?.id && oldest.turn_id !== item.turn_id && through && before) boundary = items.length;
      if (boundary && boundary === items.length && older >= historyBatchSize) {
        pending ??= new Set((await sessionRead).required_actions?.flatMap(action =>
          action.type === "function_call" && action.name !== desktopHandoffName && !items.some(candidate => candidate.type === "function_call" && candidate.call_id === action.call_id)
            ? [action.call_id] : []) ?? []);
        if (!pending.size) { omitted = true; break; }
      }
      if (before) older++;
      if (item.id === window.through) through = true;
      if (item.id === window.before) before = true;
      if (item.type === "function_call") pending?.delete(item.call_id);
      if (item.id) ids.add(item.id);
      items.push(item);
      if (items.length === historyPageSize && !window.before && through) {
        const session = await sessionRead;
        // An unusually large previous turn can occupy hundreds of items.
        // The provider can report the full browser handoff before publishing
        // the call item. Other required actions may still need an older call.
        if (boundary && !session.required_actions?.some(action =>
          action.type !== "function_call" || action.name !== desktopHandoffName)) {
          items.length = boundary;
          omitted = true;
          break;
        }
        // With a giant *newest* turn there is no safe cut yet. Only the
        // provider-confirmed root answer may preview before the next page.
        if (showText && newest && session.status === "idle" && !session.required_actions?.length) {
          const turn = (await newest).value;
          const answer = items.find(row => row.type === "message" && row.role === "assistant" && row.phase === "final_answer");
          const handover = items.some(row => row.turn_id === turn?.id && isHandoverInput(row));
          if (turn && !turn.subagent_id && turn.status === "completed" && answer && answer.turn_id === turn.id && !handover) {
            const message = visibleItem(answer);
            const text = conversationPreview(message ? [message] : [], conversationKind(session.metadata?.kind));
            if (text.length) {
              await showText(text);
              previewed = true;
            }
          }
        }
      }
    }
    const oldest = items.at(-1)?.id;
    return { items: items.reverse(), page: { hasEarlier: omitted, ...(oldest ? { oldest } : {}) } };
  })();
  saved.catch(() => undefined);
  const session = await sessionRead;
  const kind = conversationKind(session.metadata?.kind);
  // Files published by sessions of the retired hosted environment stay readable with the authorized snapshot.
  // New work keeps its files on the café computer (the Computer panel's Files tab).
  const artifacts = (async () => {
    const files: ConversationArtifact[] = [];
    if (session.environment.type === "openai_hosted") {
      for await (const file of workforce.agents.artifacts(id, signal)) {
        files.push({ id: file.id, turnId: file.turn_id, name: file.path.split("/").at(-1) || file.id, size: file.size_bytes, ...(Number.isFinite(file.created_at) ? { createdAt:file.created_at } : {}) });
      }
    }
    return files;
  })();
  artifacts.catch(() => undefined);
  const messages: ConversationItem[] = [];
  const results = new Map<string, { output: unknown; failed: boolean; turn: string }>();
  const { items: nativeItems, page } = await saved;
  const legacyIndexes = new Map<string, number>();
  for (const item of nativeItems) {
    if (item.type === "function_call_output") {
      if (item.status !== "in_progress") {
        // A result answers its call by call ID: a late (async) result sits in the turn it starts, not the call's turn.
        results.set(item.call_id,
          { output: item.error == null ? functionOutput(item.output) ?? null : null, failed: item.error != null, turn: item.turn_id });
      }
      continue;
    }
    let index: number | undefined;
    if (item.type === "message" && !item.id) {
      index = legacyIndexes.get(item.turn_id) ?? 0;
      legacyIndexes.set(item.turn_id, index + 1);
    }
    const visible = visibleItem(item, index);
    if (visible) {
      messages.push(visible);
    }
  }
  // A `prompt_user` call is answered exactly when the session holds its native result.
  const unpaired = page?.hasEarlier ? new Map(results) : undefined;
  for (const [position, item] of messages.entries()) {
    if (item.type !== "function_call" || !item.call_id) continue;
    const result = results.get(item.call_id);
    if (result) {
      unpaired?.delete(item.call_id);
      messages[position] = { ...item, output: result.output, failed: result.failed,
        ...(result.turn && result.turn !== item.turn_id ? { answer_turn_id: result.turn } : {}) };
    }
  }
  let latestTurn: ConversationTurn | undefined;
  const delegations = messages.filter((item): item is NativeTraceItem =>
    item.type === "send_subagent_input_call" || item.type === "wait_for_subagents_call");
  const visibleTurnIds = page?.hasEarlier && delegations.length ? new Set(messages.map(item => item.turn_id)) : undefined;
  const agentsByTurn = new Map<string, string | null>();
  // Once the saved item boundary is known, read the
  // remaining independent parts together inside the same authorization fence.
  const [items, mcpApps, files] = await Promise.all([
    (async () => {
      if (!scope) return messages;
      const items = scope.colleagueReceipts ? await projectColleagueMessages(messages, scope.colleagueReceipts) : messages;
      if (showText && !previewed && !delegations.length && session.status === "idle" && !session.required_actions?.length) {
        const text = conversationPreview(items, kind);
        if (text.length) await showText(text);
      }
      const peers = new Map<string, ConversationMessage[]>();
      for (const item of items) {
        if (item.type !== "mcp_call" || item.server_label !== "aicafe" || item.status !== "completed" || item.failed) continue;
        const peerId = item.name === "ask_coworker" ? object(item.output)?.sessionId
          : item.name === "coworker_result" ? item.arguments?.sessionId : undefined;
        if (typeof peerId !== "string") continue;
        let peerMessages = peers.get(peerId);
        if (!peerMessages) {
          peerMessages = [];
          const peer = await scope.readPeer(peerId, signal);
          if (peer) {
            for await (const native of workforce.agents.items(peer.id, signal)) {
              if (native.type !== "message") continue;
              const message = visibleItem(native, peerMessages.length);
              if (message?.type === "message") peerMessages.push(message);
            }
          }
          peers.set(peerId, peerMessages);
        }
        if (peerMessages.length) item.messages = peerMessages;
      }
      return items;
    })(),
    scope?.mcpApps && session.agent?.tools?.some(tool => tool.type === "mcp" && tool.server_label === "aicafe")
      && messages.some(item => item.type === "mcp_call" && item.server_label === "aicafe" && item.status === "completed" && !item.failed)
      ? scope.mcpApps(session) : undefined,
    artifacts,
    (async () => {
      const iterator = initialTurns ?? turns();
      for (let step = await (newest ?? iterator.next()); !step.done; step = await iterator.next()) {
        const turn = step.value;
        agentsByTurn.set(turn.id, turn.subagent_id ?? null);
        visibleTurnIds?.delete(turn.id);
        if (!turn.subagent_id && !latestTurn) latestTurn = nativeTurn(turn);
        if (latestTurn && (!delegations.length || visibleTurnIds?.size === 0)) {
          await iterator.return?.(undefined);
          break;
        }
      }
    })(),
  ]);
  // Keep the provider's items and relationships intact. The native UI
  // converter consumes the same shape during streaming and saved history.
  const subagentTurns = Object.fromEntries([...agentsByTurn].filter((entry): entry is [string, string] => entry[1] !== null));
  // Session and turn reads can settle at different times. An idle session
  // snapshot can still contain an active root turn.
  const unavailable = session.status === "failed" || session.status === "budget_reached";
  const activeTurnId = !unavailable && latestTurn && ["queued", "in_progress", "waiting"].includes(latestTurn.status)
    ? latestTurn.id : undefined;
  const status = session.status === "idle" && activeTurnId
    ? session.required_actions?.length ? "requires_action" : "in_progress"
    : session.status;
  const executionError = sessionError(session.error);
  // The complete Files reader has its own use for older artifacts. Keep
  // the selected timeline's payload scoped to turns this window can show.
  const visibleTurns = page?.hasEarlier ? new Set([...items.map(item => item.turn_id), latestTurn?.id]) : undefined;
  const visibleFiles = visibleTurns ? files.filter(file => visibleTurns.has(file.turnId)) : files;
  return { status, activeTurnId, latestTurn, ...(kind ? { kind } : {}), ...(Object.keys(subagentTurns).length ? { subagentTurns } : {}), ...(mcpApps&&Object.keys(mcpApps).length?{mcpApps}:{}),
    ...(desktopEnabled(session.metadata) && !retiredSession(session) ? {ownerBrowser:true} : {}),
    ...(retiredSession(session) ? {retired:true} : {}),
    ...(executionError ? { executionError } : {}),
    ...(page ? { page: { ...page, ...(unpaired?.size ? { unpairedResultTurns: [...new Set([...unpaired.values()].map(result => result.turn))] } : {}) } } : {}),
    items, artifacts: visibleFiles, ...requiredActions(session) };
}

function visibleEvent(event: AgentSessionEvent): ConversationEvent | undefined {
  switch (event.type) {
    case "agent.session.turn.item.added":
    case "agent.session.turn.item.done": {
      if (event.type === "agent.session.turn.item.added" && event.item.type === "function_call_output" && event.item.status !== "in_progress") {
        const { id, turn_id, call_id, error, output } = event.item;
        return { type: event.type, item: { type: "function_call_output", id, turn_id, call_id, output: error == null ? functionOutput(output) ?? null : null, failed: error != null } };
      }
      const item = visibleItem(event.item);
      if (item) return event.type === "agent.session.turn.item.added" ? { type: event.type, item } : { type: event.type, item };
      return;
    }
    case "agent.session.turn.content_part.done":
      if (!event.turn_id) return;
      // The pinned native SDK also delivers the complete output_text part
      // in content_part.done. Project its full text through the same boundary.
      return { type: "agent.session.turn.output_text.done", turn_id: event.turn_id,
        item_id: event.item_id, content_index: event.content_index, text: event.part.text };
    case "agent.session.turn.output_text.delta":
    case "agent.session.turn.output_text.done": {
      if (!event.turn_id) return;
      return {
        type: event.type, turn_id: event.turn_id, item_id: event.item_id,
        content_index: event.content_index, text: event.type === "agent.session.turn.output_text.delta" ? event.delta : event.text,
      };
    }
    case "agent.session.turn.in_progress":
      return { type: event.type, turn_id: event.turn_id, ...(event.turn.subagent_id ? { subagent_id: event.turn.subagent_id } : {}) };
    case "agent.session.turn.completed":
    case "agent.session.turn.failed":
    case "agent.session.turn.cancelled":
      return { type: event.type, turn: nativeTurn(event.turn), ...(event.turn.subagent_id ? { subagent_id: event.turn.subagent_id } : {}) };
    case "agent.session.requires_action":
      return { type: event.type, ...requiredActions(event.session) };
    case "agent.session.failed":
      return { type: event.type, error: sessionError(event.session.error) };
    case "error":
      return { type: event.type, error: nativeError(event.error)! };
    case "agent.session.environment.failed":
      if (event.environment.error) return { type: event.type, error: nativeError(event.environment.error)! };
      return;
    case "agent.session.expired":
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
const listenerWaitMs = 3_000;

/** OpenAI sends each piece of an answer once, to whoever is listening at that moment, and never again. So a request that gives
 * an employee something to do opens the listener first, sends, and then carries the answer back itself. */
export function listen(workforce: Workforce, id: string) {
  const controller = new AbortController();
  const events = (async () => workforce.agents.subscribe(id, controller.signal))();
  // A listener that cannot be opened, or is slow to, never holds back what the owner sends: the chat then picks the answer up.
  const ready = Promise.race([events.then(() => undefined, () => undefined), new Promise<undefined>(resolve => setTimeout(resolve, listenerWaitMs))]);
  return { events, ready, close: () => controller.abort() };
}

/** What a request sent, so that its line knows when the employee has taken it up. */
type Sent = {
  listening: ReturnType<typeof listen>;
  /** What the request itself answers, beside the chat that follows. */
  result?: unknown;
  status?: number;
  /** The turn an item shows to have taken it, where something in the chat shows that. */
  taken?: (item: Taken) => string | undefined;
  /** When it was first sent, if it may have been taken up before this request: a message sent again under its key, or 0 for
   * the message a chat was created with. The same words in a turn that ended before then are an earlier message. */
  since?: number;
};
type Taken = ConversationItem | Extract<ConversationEvent, { type: "agent.session.turn.item.added" }>["item"];
export const takenMessage = (content: ConversationInput["content"]) => (item: Taken) =>
  item.type === "message" && ownerMessage(item) && sameInput(item, content) ? item.turn_id : undefined;
/** An answer is an item of its own while it arrives, and the result of its call once saved. */
const takenAnswer = (callId: string) => (item: Taken) => {
  const { type, call_id, output, answer_turn_id, turn_id } = item as { type: string; call_id?: string | null; output?: unknown; answer_turn_id?: string; turn_id: string };
  return call_id !== callId || type !== "function_call_output" && output === undefined ? undefined : answer_turn_id ?? turn_id;
};

export function eventsResponse(workforce: Workforce, owner: Owner, employeeId: string, id: string, request: Request, started: number, scope?: string, sent?: Sent) {
  const readColleagueReceipts:ReadColleagueReceipts=(outgoing,incoming)=>workforce.withEmployeeRead(owner,employeeId,(_employee,connection)=>workforce.store.colleagueReceipts(owner,employeeId,id,outgoing,incoming,connection));
  const mode = request.headers.get("X-AICafe-Stream");
  const sending = !!sent || mode === "sending";
  const activeOnly = mode === "active" || sending;
  const history = request.headers.get("X-AICafe-History");
  const window = history === "recent" ? z.object({ through: historyAnchor.optional(), before: historyAnchor.optional() }).safeParse({
    through: request.headers.get("X-AICafe-History-Through") ?? undefined,
    before: request.headers.get("X-AICafe-History-Before") ?? undefined,
  }) : undefined;
  if (window && !window.success) throw new AccessError(400, "Invalid conversation history position.");
  let range = window?.data;
  const reader = new AbortController();
  const signal = AbortSignal.any([request.signal, reader.signal]);
  if (sent) signal.addEventListener("abort", sent.listening.close, { once: true });
  const encoder = new TextEncoder();
  let accessTimer: ReturnType<typeof setInterval> | undefined;
  let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      function emit(event: ConversationEvent) {
        if (!signal.aborted) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      let checking: Promise<void> | undefined;
      let initial = true;
      let phase = "subscribe";
      let release: (() => void) | undefined;
      let subscribedMs: number | undefined;
      let previewMs: number | undefined;
      const elapsed = () => Math.round(performance.now() - started);
      function interrupted(reason: string) {
        if (signal.aborted) return;
        console.warn("aicafe.stream.interrupted", { phase, reason, elapsedMs: elapsed() });
        finish({ type: "aicafe.stream.interrupted" });
      }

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
        if (status === 401 || status === 403 || status === 404)
          return finish({ type: "aicafe.stream.access_revoked", status: status === 401 ? 401 : 403 });
        interrupted("read_failed");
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

      async function readSnapshot() {
        phase = "snapshot";
        const preview = initial && range && !range.through && mode === "active" && scope;
        const snapshot = await workforce.withEmployeeEvidence(owner, employeeId,
          (employee, readPeer, deliver) => conversationHistory(workforce, id, signal, {
            readPeer, mcpApps: session => workforce.nativeMcpApps(session, employee), colleagueReceipts: readColleagueReceipts,
          }, range, preview ? items => deliver(() => {
            previewMs = elapsed();
            emit({ type: "aicafe.session.preview", items });
          }) : undefined),
          history => emit({ type: "aicafe.session.snapshot", history }));
        if (initial && !signal.aborted) console.info("aicafe.stream.snapshot", {
          subscribedMs, previewMs, elapsedMs: elapsed(), items: snapshot.items.length,
          recent: !!range, earlier: !!range?.before, recovery: !!range?.through,
        });
        initial = false;
        phase = "events";
        if (range) range = { through: snapshot.page?.oldest };
        return snapshot;
      }

      lifetimeTimer = setTimeout(() => finish(activeOnly ? { type: "aicafe.stream.renew" } : undefined), streamLifetimeMs);
      accessTimer = setInterval(() => {
        if (signal.aborted) clearInterval(accessTimer);
        else void reauthorize();
      }, accessRefreshMs);
      try {
        // Subscribe before reading persisted state. The provider does not replay deltas.
        // Flush the authorized response headers before the provider round trips.
        if (scope && range && mode === "active") controller.enqueue(encoder.encode(": authorized\n\n"));
        if (sent) emit({ type: "aicafe.stream.subscribed", ...(sent.result === undefined ? {} : { result: sent.result }) });
        const stream = await (sent ? sent.listening.events : workforce.agents.subscribe(id, signal));
        subscribedMs = elapsed();
        const iterator = stream[Symbol.asyncIterator]();
        release = () => { void iterator.return?.().catch(() => undefined); };
        // Start consuming immediately. The SDK buffers the rest of the response.
        // Observe rejection even if the saved read fails or access is revoked first.
        let next = iterator.next();
        next.catch(() => undefined);
        // No protected content: a page opened before an update still waits for this before it sends.
        if (sending && !sent) emit({ type: "aicafe.stream.subscribed" });
        const snapshot = await readSnapshot();
        if (snapshot.status === "failed" || snapshot.status === "budget_reached") return;
        const resting = (saved: ConversationHistory) => saved.status === "idle" && !saved.activeTurnId;
        // OpenAI starts about three seconds after it accepts an input, and the session reads idle until then. A line that
        // something was just sent on rests only once an employee's turn has taken that up.
        const ran = new Set(snapshot.activeTurnId ? [snapshot.activeTurnId] : []);
        const takers = (saved: ConversationHistory) => new Set(saved.items.flatMap(item => sent?.taken?.(item) ?? []));
        const tookUp = (saved: ConversationHistory) => [...takers(saved)].some(turn => ran.has(turn));
        const tookUpBefore = async () => {
          const since = sent?.since, turns = since === undefined ? undefined : takers(snapshot);
          if (!since || !turns?.size) return !!turns?.size;
          for await (const turn of workforce.agents.turns(id, "desc", signal)) {
            if (turn.subagent_id) continue;
            if ((turn.completed_at ?? turn.created_at) * 1000 < since) return false;
            if (turns.has(turn.id)) return true;
          }
          return false;
        };
        let waiting = sending && !(sent?.taken ? resting(snapshot) && await tookUpBefore() : ran.size);
        let park = activeOnly && !waiting && resting(snapshot);
        const complete = new Set(snapshot.items.filter((item) => item.status !== "in_progress").map((item) => item.id));
        // A native delta has no snapshot-relative offset. Recover an ambiguous
        // part from saved items or the provider's full-text completion event.
        const snapshotText = new Map(snapshot.items.flatMap((item) => item.type === "message" && item.status === "in_progress"
          ? [[item.id, new Map(item.content.flatMap((part, index) => part?.type === "output_text" && part.text ? [[index, part.text] as const] : []))] as const]
          : []));
        let nextSavedRead = 0;
        while (!signal.aborted) {
          // Drain data already waiting on the connection before parking. In
          // particular, a completed saved computer call can lack its live JPEG.
          const result = park
            ? await Promise.race([next, new Promise<undefined>(resolve => setTimeout(resolve, 0))])
            : await next;
          if (signal.aborted) break;
          if (!result || result.done) {
            if (park) return finish({ type: "aicafe.stream.idle" });
            if (activeOnly) interrupted("unexpected_eof");
            return;
          }
          const event = result.value;
          next = iterator.next();
          next.catch(() => undefined);
          if (event.type === "agent.session.expired" && event.session.id !== id) continue;
          if ((event.type === "agent.session.turn.in_progress" && !event.turn.subagent_id) ||
              event.type === "agent.session.requires_action" || event.type === "agent.session.in_progress") {
            park = false;
            if (event.type === "agent.session.turn.in_progress") ran.add(event.turn_id);
            if (!sent?.taken) waiting = false;
          }
          if (event.type === "agent.session.turn.in_progress" && !event.turn.subagent_id) await reauthorize();
          else await checking;
          if (signal.aborted) break;
          const visible = visibleEvent(event);
          if (visible) {
            // Only record native identifiers and customer-safe error codes.
            // Do not log owner messages, credentials, or provider payloads.
            if (visible.type === "error" || visible.type === "agent.session.environment.failed" || visible.type === "agent.session.failed" || visible.type === "agent.session.turn.failed") {
              const code = "turn" in visible ? visible.turn.error?.code : "error" in visible ? visible.error?.code : undefined;
              console.warn("Managed conversation event", { sessionId: id, type: visible.type, turnId: visible.type === "agent.session.turn.failed" ? visible.turn.id : undefined,
                code: typeof code === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(code) ? code : undefined });
            }
            const itemId = "item" in visible ? visible.item.id : "item_id" in visible ? visible.item_id : undefined;
            // A saved completed browser item can omit the image that is still
            // queued on the native stream. Do not discard that provider output.
            // A sending subscriber uses the live owner echo to distinguish
            // this send from an identical earlier one when history races it.
            if ("item" in visible && sent?.taken?.(visible.item)) waiting = false;
            const echo = sending && visible.type === "agent.session.turn.item.added" &&
              visible.item.type === "message" && ownerMessage(visible.item);
            if (!echo && itemId && complete.has(itemId)) continue;
            if (visible.type === "agent.session.turn.output_text.delta") {
              const parts = snapshotText.get(visible.item_id);
              const confirmed = parts?.get(visible.content_index);
              if (parts && confirmed !== undefined) {
                if (Date.now() >= nextSavedRead) {
                  await workforce.withEmployeeEvidence(owner, employeeId, async () => {
                    for await (const item of workforce.agents.items(id, signal, "desc")) {
                      if (item.id !== visible.item_id || item.type !== "message") continue;
                      const part = item.content[visible.content_index];
                      // An offset-less delta cannot be applied to the saved part.
                      // The authorized read is the observed saved value, not a
                      // monotonic-prefix guarantee. Preserve corrections verbatim.
                      if (part?.type === "output_text" && part.text !== confirmed)
                        return part.text;
                      break;
                    }
                  }, text => {
                    if (text !== undefined) {
                      parts.set(visible.content_index, text);
                      emit({ ...visible, type: "aicafe.session.saved_text", text });
                    }
                  });
                  // Coalesce native evidence reads during a burst of UI deltas.
                  nextSavedRead = Date.now() + 500;
                }
                continue;
              }
            }
            if (visible.type === "agent.session.turn.item.done") complete.add(visible.item.id);
            await workforce.withEmployeeRead(owner, employeeId, async (_employee,connection) => {
              if ((visible.type==="agent.session.turn.item.added"||visible.type==="agent.session.turn.item.done") && visible.item.type!=="function_call_output") {
                const [item]=await projectColleagueMessages([visible.item],(outgoing,incoming)=>workforce.store.colleagueReceipts(owner,employeeId,id,outgoing,incoming,connection));
                // A question can be answered before OpenAI saves it, so it carries its seal.
                if(item) { emit({...visible,item:isOwnerRequest(item) && item.name === "prompt_user" ? {...item,asked:workforce.sealQuestion(owner,id,item)} : item});return; }
              }
              emit(visible);
            });
          }
          if (event.type === "agent.session.idle") {
            // The durable snapshot includes completed files and input that had no live item ID.
            const saved = await readSnapshot();
            if (resting(saved) && tookUp(saved)) waiting = false;
            park = activeOnly && !waiting && resting(saved);
          }
          if (event.type === "error") return interrupted("provider_error");
          if (event.type === "agent.session.failed" || event.type === "agent.session.expired" ||
              event.type === "agent.session.budget_reached") return;
        }
      } catch (error) {
        stopOnFailure(error);
      } finally {
        finish();
        sent?.listening.close();
        release?.();
      }
    },
    cancel() {
      clearInterval(accessTimer);
      clearTimeout(lifetimeTimer);
      reader.abort();
    },
  });
  return new Response(body, {
    status: sent ? sent.status ?? (sent.result === undefined ? 202 : 200) : 200,
    headers: { ...(scope ? { "X-AICafe-View": scope } : {}),
      "Server-Timing": "admission;dur=" + Math.round(performance.now() - started),
      "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "private, no-store, no-transform" },
  });
}

function artifactResponse(file: Response, deliver: EvidenceDelivery) {
  const source = file.body?.getReader();
  const body = source ? new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const part = await source.read();
        if (part.done) controller.close();
        // Wait for network bytes outside the transaction. Authorize their release in PostgreSQL.
        else await deliver(() => controller.enqueue(part.value));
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
  let listening: ReturnType<typeof listen> | undefined;
  try {
    const started = performance.now();
    const { owner, workforce } = await authorized(request);
    const [id, operation, artifact, ...rest] = path;
    // Nothing heard on it is released before the request's own checks have passed and what it carries was accepted.
    if (id && request.method === "POST" && request.headers.get("X-AICafe-Stream") === "sending" && [undefined, "tool-results", "approvals"].includes(operation))
      listening = listen(workforce, id);
    /** The one answer to whatever was sent into a chat: on the same request when the page asked for that, or a plain receipt. */
    const accepted = (employeeId: string, sent: Omit<Sent, "listening"> = {}) => {
      const { result } = sent;
      return listening ? eventsResponse(workforce, owner, employeeId, id, request, started, undefined, { ...sent, listening })
        : result === undefined ? new Response(null, { status: 202, headers: noCache }) : json(result);
    };
    /** Nothing new reached the employee, so there is no answer to wait for. */
    const settled = (result?: unknown) => {
      listening?.close();
      listening = undefined;
      return accepted("", { result });
    };
    if (rest.length || (artifact && operation !== "artifacts")) throw new AccessError(404, "Conversation unavailable.");
    if (!id && request.method === "GET") {
      const params = new URL(request.url).searchParams;
      if (params.has("activity")) {
        const previous = request.headers.get("X-AICafe-Revision");
        const selected = request.headers.get("X-AICafe-Selected");
        const { activity, unrelated } = await workforce.activityChange(owner, previous, selected);
        const change = { activity, unrelated };
        const verify = request.headers.get("X-AICafe-Verify");
        // Bound silent upstream loss to a selected session metadata read.
        // An idle timestamp is only a hint. Never skip a known invalidation.
        if (verify && selected && previous === change.activity) {
          const repair = await workforce.readConversation(owner, selected, async (session, _employee, _peer, _deliver, scope) =>
            scope !== verify || session.status !== "idle" || !!session.required_actions?.length, request.signal);
          return json({ ...change, repair });
        }
        const unresolved = request.headers.get("X-AICafe-Unresolved");
        if (unresolved && previous === change.activity) {
          const observed = await workforce.readConversation(owner, unresolved, async session =>
            ({ status: session.status, lastActiveAt: session.last_active_at }), request.signal);
          return json({ ...change, observed });
        }
        return json(change);
      }
      if (!params.has("after") && !params.has("limit")) {
        return await ownerCatalog(workforce, owner, request.signal, request.headers);
      }
      const page = pageInput.safeParse({ after: params.get("after") ?? undefined, limit: params.get("limit") ?? undefined });
      if (!page.success) throw new AccessError(400, "Invalid conversation page.");
      return json(await workforce.conversationPage(owner, page.data, request.signal));
    }
    if (id === "question-reminders" && !operation && request.method === "POST") {
      const batch = z.array(z.object({ employeeId: z.uuid(), sessionId: z.string().min(1).max(512),
        callId: z.string().min(1).max(512), count: z.number().int().min(1).max(3) })).min(1).max(200)
        .safeParse(await request.json().catch(() => null));
      if (!batch.success) throw new AccessError(400, "Invalid reminder batch.");
      return json({ claimed: await workforce.claimReminders(owner, batch.data) });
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
    if (operation === "widget-interactions") {
      if (request.method === "GET") return json({ snapshots: await workforce.widgetInteractions(owner,id,request.signal) });
      if (request.method === "POST") {
        const body = await request.json().catch(()=>null);
        // An owner question's reminder shares the same per-tool-call record (docs/owner-requests.md).
        const reminder = questionReminder.safeParse(body);
        if (reminder.success) return json({ reminded: await workforce.remindOwnerQuestion(owner, id,
          reminder.data.toolCallId.slice("question:".length), reminder.data.interaction.payload.reminders, request.signal) });
        const input = widgetInput.safeParse(body);
        if (!input.success) throw new AccessError(400,"Send a valid widget state snapshot.");
        return json(await workforce.saveWidgetInteraction(owner,id,input.data,request.signal));
      }
    }
    if (operation === "desktop" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      return json(await workforce.desktopRequest(owner, id, body, request.signal).catch(async (error: unknown) => {
        const { action, callId } = object(body) ?? {}, answer = computerAnswers[String(object(action)?.type)];
        const note = object(action)?.note;
        const saved = answer && callId && noLongerWaiting(error) && await workforce.readConversation(owner, id, session => alreadyAnswered(workforce, session.id,
          call => call.name === desktopHandoffName && call.call_id === callId,
          ({ status, ownerNote }) => status === answer.status && (ownerNote ?? "") === (typeof note === "string" ? note.trim().slice(0, 4000) : ""),
          request.signal), request.signal);
        if (!saved) throw error;
        return answer.result;
      }));
    }
    if(operation==="mcp-apps"&&request.method==="POST"){
      const body=await request.json().catch(()=>null);
      const params=object(body?.params);
      if(typeof body?.method!=="string"||!params)throw new AccessError(400,"Invalid native MCP App request.");
      return await workforce.mcpAppRequest(owner,id,body.method,params,request.signal);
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
      return await workforce.readConversation(owner, id, async (session, employee, readPeer, deliver, scope) => {
        if (operation === "events") return eventsResponse(workforce, owner, employee.id, session.id, request, started,
          session.status === "idle" && conversationKind(session.metadata?.kind) && !session.required_actions?.length ? scope : undefined);
        if (operation === "artifacts" && artifact) {
          const file = await workforce.agents.artifact(session.id, artifact, request.signal);
          return artifactResponse(file, deliver);
        }
        if (!operation) return json(await conversationHistory(workforce, session.id, request.signal, { readPeer, mcpApps: native=>workforce.nativeMcpApps(native,employee), colleagueReceipts:(outgoing,incoming)=>workforce.withEmployeeRead(owner,employee.id,(_current,connection)=>workforce.store.colleagueReceipts(owner,employee.id,session.id,outgoing,incoming,connection)) }));
        throw new AccessError(404, "Conversation unavailable.");
      }, request.signal);
    }
    if (request.method === "POST" && !operation) {
      // Routing hint only. submitConversation admits the active employee and
      // verifies the native business, employee, agent and session kind before dispatch.
      const hint = z.uuid().safeParse(request.headers.get("X-AICafe-Employee-Id"));
      const employeeId = hint.success ? hint.data : (await workforce.conversation(owner, id, request.signal)).employee.id;
      const decoded = submittedInput.safeParse(await request.json().catch(() => null));
      if (!decoded.success) throw new AccessError(400, "Send a valid message.");
      const admitted = performance.now(), retry = request.headers.get("X-AICafe-Retry") === "1";
      const first = await workforce.submitConversation(owner, employeeId, id, decoded.data.content, decoded.data.key, decoded.data.documentTool, retry, listening?.ready);
      // Includes the post-dispatch grant check. This is not generation time.
      const timings = `admission;dur=${Math.round(admitted - started)}, submission;dur=${Math.round(performance.now() - admitted)}`;
      const response = accepted(employeeId, { taken: takenMessage(decoded.data.content), ...(retry ? { since: first } : {}) });
      response.headers.set("Server-Timing", timings);
      return response;
    }
    const [{ session, employee }] = await Promise.all([workforce.conversation(owner, id, request.signal), listening?.ready]);
    if (request.method === "POST" && operation === "tool-results") {
      if (employee.state !== "active") throw new AccessError(409, "This employee is paused.");
      const decoded = toolResult.safeParse(await request.json().catch(() => null));
      if (!decoded.success) throw new AccessError(400, "Send a valid answer.");
      const { callId, turnId, output, asked } = decoded.data, taken = takenAnswer(callId);
      // One owner-request rule (docs/owner-requests.md); browser previews answer only while their turn is live.
      let question = (await waitingRequests(workforce, session, request.signal)).find(item => item.name === "prompt_user" && item.call_id === callId && item.turn_id === turnId);
      if (question) {
        await answerQuestion(workforce, owner, employee, session.id, question, output);
        return accepted(employee.id, { taken });
      }
      const history = await conversationHistory(workforce, session.id, request.signal);
      // OpenAI saves a turn's items when the turn ends, but takes an answer to a question as soon as it was asked. Until then
      // the question is the one this server relayed from the live stream, sealed; an answer already given is on record here.
      const saved = history.items.find((item): item is AnsweredCall & ConversationItem => item.type === "function_call" && item.call_id === callId && item.turn_id === turnId);
      if (asked && history.latestTurn?.id === turnId && !history.items.some(item => "call_id" in item && item.call_id === callId)) {
        question = workforce.sealedQuestion(owner, session.id, callId, turnId, asked);
        if (question && await workforce.ownerQuestionSettled(owner, employee.id, session.id, callId)) throw stillSaving();
      }
      if (saved?.name === "prompt_user" && saved.output !== undefined) {
        const { appDoes: _app, ...given } = object(saved.output) ?? {};
        if (!isDeepStrictEqual(given, output)) throw new AccessError(409, "This question was already answered.");
        await answerQuestion(workforce, owner, employee, session.id, saved, output, { delivered: true });
        return settled();
      }
      if (!question && !history.items.some(item => pendingPreview(item, history.activeTurnId) && "call_id" in item && item.call_id === callId && item.turn_id === turnId))
        throw new AccessError(409, "This question is no longer waiting for an answer.");
      if (question) await answerQuestion(workforce, owner, employee, session.id, question, output);
      else await workforce.submitToolResult(owner, employee.id, session.id, { callId, turnId, output: JSON.stringify(output) });
      return accepted(employee.id, { taken });
    }
    if (request.method === "POST" && operation === "approvals") {
      if (employee.state !== "active") throw new AccessError(409, "This employee is paused.");
      const decoded = approvalInput.safeParse(await request.json().catch(() => null));
      if (!decoded.success) throw new AccessError(400, "Send a valid approval decision.");
      if (isActionId(decoded.data.requestId)) {
        // What came of it, so the card says Sent only once it was.
        const { requestId, decision, ...answer } = decoded.data;
        let already = false;
        const { status, reason } = await workforce.decideAction(owner, employee.id, session.id, requestId, decision,
          () => waitingRequests(workforce, session, request.signal), answer)
          .catch(async (error: unknown) => {
            const saved = noLongerWaiting(error) && await alreadyAnswered(workforce, session.id,
              call => ownerRequestApproval(call)?.id === requestId,
              ({ status, ownerNote }) => ownerNote === answer.note && (actionOutcome(status) === "done" ? decision === "approve" : actionOutcome(status) !== "declined" || decision !== "approve"),
              request.signal);
            if (!saved) throw error;
            already = true;
            return saved as { status: string; reason?: string };
          });
        return already ? settled({ status, reason }) : accepted(employee.id, { result: { status, reason } });
      }
      await workforce.answerApproval(owner, employee.id, session.id, decoded.data.requestId, decoded.data.decision);
      return accepted(employee.id);
    }
    if (request.method === "POST" && operation === "cancel") {
      await workforce.cancelConversation(owner, employee.id, session.id);
      return new Response(null, { status: 202, headers: noCache });
    }
    throw new AccessError(404, "Conversation unavailable.");
  } catch (error) {
    listening?.close();
    return failure(error);
  }
}
