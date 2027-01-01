"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CompositeAttachmentAdapter, WebSpeechDictationAdapter,
  WebSpeechSynthesisAdapter, MessageNotSentError, fromThreadMessageLike, unstable_convertExternalMessages, unstable_createExternalMessageConversionCache, type Unstable_ExternalMessageConversionCache, useExternalStoreRuntime, type AppendMessage, type MessageStatus,
  type ThreadMessageLike, type ThreadMessage, unstable_getInteractableSnapshots, unstable_formatInteractableSnapshot, type Unstable_InteractableSnapshotEntry,
} from "@assistant-ui/react";
import { EventSourceParserStream } from "eventsource-parser/stream";
import { PhotoAttachmentAdapter, WorkspaceDocumentAttachmentAdapter, workspaceDocumentFiles, fileBase64 } from "./document-attachment";
import {
  colleagueReads, drawingTools, planMessage, readQuote, conversationPreview, openOwnerRequests, ownerRequestApproval, approvalTool, promptQuestions, promptDecision, promptAnswer, promptControls, pendingPreview, isBrowserPresentationTool, unshownCards, sameInput, type ConversationApproval, type FrontendDocumentTool, type ConversationColleagueMessage, type ConversationEvent, type ConversationFeedback, type ConversationHistory, type ConversationInput, type ConversationItem, type WidgetSnapshot,
} from "../application/conversation-contract";
import { isActionId, type ActionAnswer } from "../application/owner-actions";


// ExternalStoreRuntime invalidates its native conversion cache when this callback changes.
const emptyEchoIds: Record<string, string> = {};
const convertThreadMessage = (message: ThreadMessageLike) => message;

// One measurement per phase in browser User Timing. Never include a
// conversation ID, grant, URL, prompt or message in timing entries.
function openingMeasure(phase: string, start: number) {
  if (typeof window === "undefined") return;
  const name = "aicafe.open." + phase;
  performance.clearMeasures(name);
  performance.measure(name, { start });
}

export type ObservedSelection = {
  id: string; verified: number; scope?: string; parked?: boolean; disconnected?: boolean;
};

type BrowserFetch = (input: string, init?: RequestInit) => Promise<Response>;

export function conversationEndpoint(id: string) {
  return "/api/managed-conversations/" + encodeURIComponent(id);
}

/** Sends one answer of the owner's until the app has it. A lost connection, or a service that is busy or broken, is the
 * app's to get over, never a reason to ask the owner again. Every answer can be sent twice: the server knows a decision it
 * already has, and an email or a post carries a receipt. A refusal comes back at once, with its reason. */
export function keepSending(fetchAuthorized: BrowserFetch): BrowserFetch {
  return async (url, init) => {
    for (let wait = 1000; ; wait = Math.min(wait * 2, 30_000)) {
      // Signed out, or stopped: only a connection that failed is tried again.
      const response = await fetchAuthorized(url, init).catch((error: unknown) => { if (!(error instanceof TypeError)) throw error; });
      if (response && !await appFailed(response)) return response;
      await new Promise(resolve => setTimeout(resolve, wait + Math.random() * 500));
    }
  };
}
async function appFailed(response: Response) {
  if (response.ok) return false;
  // OpenAI's own answer, when the app passes one on, says whether it refused or was only unavailable.
  const provider = (await response.clone().json().catch(() => null) as { provider?: { status?: number } } | null)?.provider?.status;
  return provider ? provider >= 500 || [408, 409, 429].includes(provider) : response.status >= 500;
}
/** The owner's answer to a waiting computer request, as opposed to a step on the computer itself. */
export const answersComputer = (action: Record<string, unknown>) => ["allow", "done", "decline"].includes(String(action.type));
/** Actions that can end the employee's request: an answer, a login, or giving the computer back as done. */
const endsRequest = (action: Record<string, unknown>) => answersComputer(action) || action.type === "signin" || action.type === "release" && action.done === true;
/** Whether what the owner did answered the request it was asked for. Giving the computer back or turning it off does not. */
export const endedRequest = (result: unknown) => !!result && typeof result === "object" &&
  (["allowed", "done", "declined"].some(end => (result as Record<string, unknown>)[end] === true) || (result as { signIn?: unknown }).signIn === "signed_in");

/** One authorized transport for both native tool UI results and Home decisions.
 * The original provider call and turn identities are required in either view. */
export function postNativeToolResult(fetchAuthorized: BrowserFetch, endpoint: string, callId: string, call: { turn_id: string; asked?: string }, output: unknown) {
  return keepSending(fetchAuthorized)(endpoint + "/tool-results", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callId, turnId: call.turn_id, output, asked: call.asked }),
  });
}

/** The owner's yes or no to a waiting request, with any words for the employee. Resolves to what came of it, when the
 * request was carried out at once (an email, a post, a routine). */
export async function postApproval(fetchAuthorized: BrowserFetch, endpoint: string, requestId: string,
  { approved, reason, text }: { approved?: boolean; reason?: string; text?: string }) {
  // What the card had on screen goes back with a yes (ActionAnswer), in the one field Assistant UI's response has for it.
  const shown = approved && reason && isActionId(requestId) ? JSON.parse(reason) as ActionAnswer : {};
  const response = await keepSending(fetchAuthorized)(endpoint + "/approvals", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...shown, requestId, decision: approved ? "approve" : "deny", ...(text?.trim() ? { note: text.trim() } : {}) }),
  });
  const body = await response.json().catch(() => null) as { error?: string; status?: string; reason?: string } | null;
  if (!response.ok) throw new Error(body?.error ?? "The approval was not confirmed. Try again.");
  return body ?? {};
}
/** One step on the café computer, asked by this conversation. */
export async function postComputer(fetchAuthorized: BrowserFetch, endpoint: string, action: Record<string, unknown>, callId?: string, signal?: AbortSignal) {
  const send = answersComputer(action) ? keepSending(fetchAuthorized) : fetchAuthorized;
  const response = await send(endpoint + "/desktop", { method: "POST", ...(signal ? { signal } : {}),
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, callId }) });
  if (!response.ok) throw new Error((await response.json().catch(() => null) as { error?: string } | null)?.error ?? "The computer did not answer. Try again.");
  return response.json();
}

function upsert(items: ConversationItem[], item: ConversationItem) {
  const index = items.findIndex(({ id }) => id === item.id);
  return index === -1 ? [...items, item] : items.map((entry, i) => i === index ? item : entry);
}

// Local presentation metadata only; neither field is part of the provider/wire contract.
type ReconnectEvent = ConversationEvent & { recoverySnapshot?: true };
type TextPreview = { type: "output_text"; text: string; reconnectPreview?: string };
function previewText(part: { type: string; text?: string } | undefined): string | undefined {
  return part?.type === "output_text" ? (part as TextPreview).reconnectPreview ?? part.text : undefined;
}
function heldText(part: { type: string } | undefined): string | undefined {
  return part?.type === "output_text" ? (part as TextPreview).reconnectPreview : undefined;
}
function withPreview(text: string, preview: string | undefined): TextPreview {
  // Compatibility determines whether the preview can remain visually stable,
  // not which text is authoritative. The saved text is always stored verbatim.
  return { type: "output_text", text, ...(text && preview && preview.length > text.length && preview.startsWith(text) ? { reconnectPreview: preview } : {}) };
}
// Empty saved text with a held preview is reserved for a live item absent
// from the recovery listing. It is not evidence of a persisted empty part.
function unpublishedPreview(part: { type: string; text?: string } | undefined) {
  return part?.type === "output_text" && part.text === "" && heldText(part) !== undefined;
}
function withoutPreviews(items: ConversationItem[]): ConversationItem[] {
  return items.flatMap(item => {
    if (item.type !== "message" || item.role !== "assistant" ||
        !item.content.some(part => heldText(part) !== undefined)) return [item];
    const content = item.content.filter(part => !unpublishedPreview(part)).map(part =>
      heldText(part) !== undefined && part.type === "output_text"
        ? { type: "output_text" as const, text: part.text } : part);
    return content.length ? [{ ...item, content }] : [];
  });
}

export function applyConversationEvent(history: ConversationHistory, event: ReconnectEvent, recoverySnapshot = event.recoverySnapshot === true): ConversationHistory {
  switch (event.type) {
    case "aicafe.session.snapshot": {
      const saved = event.history;
      const continuingTurn = recoverySnapshot && saved.activeTurnId !== undefined && saved.activeTurnId === history.activeTurnId;
      // Rechecking after admission can deliver the same settled snapshot
      // twice. Preserve mounted widget state only for identical wire data.
      // Native IDs alone cannot establish that an earlier item is unchanged.
      if (recoverySnapshot && saved.status === "idle" && history.status === "idle" &&
          saved.items.some(item => item.type === "mcp_call" && item.name === "show_widget") &&
          JSON.stringify(saved) === JSON.stringify(history)) return history;
      if (!continuingTurn) return saved;
      const previousItems = new Map(history.items.map(item => [item.id, item]));
      // Direct native recovery observed a live message absent from items.list.
      // Keep only its mounted active-turn text preview, not a fabricated saved value.
      const unpublished = continuingTurn ? history.items.flatMap(item =>
        item.type === "message" && item.role === "assistant" && item.status === "in_progress" &&
        item.turn_id === saved.activeTurnId && !saved.items.some(value => value.id === item.id) &&
        item.content.some(part => previewText(part))
          ? [{ ...item, content: item.content.map(part => part.type === "output_text"
              ? { type: "output_text" as const, text: "", reconnectPreview: previewText(part) }
              : part) }]
          : []) : [];
      return { ...saved,
        items: [...saved.items.map(item => {
          const previous = previousItems.get(item.id);
          if (continuingTurn && item.type === "message" && item.role === "assistant" &&
            item.turn_id === saved.activeTurnId && item.status === "in_progress" &&
            previous?.type === "message" && previous.role === "assistant" &&
            previous.turn_id === item.turn_id && previous.status === "in_progress") {
            return { ...item, content: item.content.map((part, index) => {
              // Keep the saved value as the source of truth. Only the mounted
              // active-turn rendering may display the previous compatible preview.
              const prior = previous.content[index];
              const preview = heldText(prior);
              return part?.type === "output_text" ? withPreview(part.text,
                preview && prior?.type === "output_text" && !part.text.startsWith(prior.text)
                  ? undefined : previewText(prior)) : part;
            }) };
          }
          return item;
        }), ...unpublished] };
    }
    case "agent.session.turn.item.added": {
      const item = event.item;
      if (item.type === "function_call_output") return { ...history, items: history.items.map(call =>
        // By call ID: an async result answered after its turn ended arrives in the turn it starts.
        call.type === "function_call" && call.call_id === item.call_id
          ? { ...call, output: item.output, failed: item.failed } : call) };
      const existing = history.items.find(item => item.id === event.item.id);
      if (existing) {
        if (existing.type === "command_execution" && event.item.type === "command_execution" && existing.status === "in_progress") {
          return { ...history, items: upsert(history.items, { ...event.item, ...(typeof existing.output === "string" ? { output: existing.output } : {}) }) };
        }
        return history;
      }
      return { ...history, items: upsert(history.items, item) };
    }
    case "agent.session.turn.item.done":
      return { ...history, items: upsert(history.items, event.item) };
    case "agent.session.turn.output_text.delta":
    case "aicafe.session.saved_text":
    case "agent.session.turn.output_text.done": {
      const existing = history.items.find(({ id }) => id === event.item_id);
      if ((existing && existing.type !== "message") || existing?.status === "completed") return history;
      const item = existing ?? {
        type: "message", id: event.item_id, turn_id: event.turn_id, role: "assistant",
        status: "in_progress", content: [], phase: null,
      } as const;
      const content = [...item.content];
      const previous = content[event.content_index];
      // A renewed delta can skip text emitted while disconnected. Do not
      // concatenate it to an unpublished preview; native full text settles it.
      if (event.type === "agent.session.turn.output_text.delta" && unpublishedPreview(previous)) return history;
      if (event.type === "aicafe.session.saved_text") {
        // saved_text is the observed provider value, possibly shorter or
        // divergent. It is not a native completion or a terminal item.
        if (!existing || existing.role !== "assistant" || existing.turn_id !== event.turn_id ||
          existing.status !== "in_progress" ||
          (history.latestTurn?.id === event.turn_id && ["completed", "failed", "cancelled"].includes(history.latestTurn.status))) return history;
      }
      const text = event.type === "agent.session.turn.output_text.delta" && previous?.type === "output_text"
        ? previous.text + event.text
        : event.text;
      // Once recovery has observed saved text, a later incompatible saved
      // observation invalidates the preview, even if it fits the older live text.
      content[event.content_index] = withPreview(text,
        event.type === "aicafe.session.saved_text" && history.activeTurnId === event.turn_id &&
          previous?.type === "output_text" && text.startsWith(previous.text) ? heldText(previous) : undefined);
      return { ...history, items: upsert(history.items, { ...item, content }) };
    }
    case "agent.session.turn.in_progress":
      if (event.subagent_id) return { ...history, subagentTurns: { ...history.subagentTurns, [event.turn_id]: event.subagent_id } };
      return { ...history, status: "in_progress", activeTurnId: event.turn_id,
        latestTurn: { id: event.turn_id, status: "in_progress" }, executionError: undefined, approvals: [], unsupportedActions: 0 };
    case "agent.session.turn.completed":
    case "agent.session.turn.failed":
    case "agent.session.turn.cancelled":
      if (event.subagent_id) return { ...history, subagentTurns: { ...history.subagentTurns, [event.turn.id]: event.subagent_id } };
      if (history.activeTurnId && history.activeTurnId !== event.turn.id) return history;
      return { ...history, items: withoutPreviews(history.items), activeTurnId: undefined, latestTurn: event.turn, approvals: [], unsupportedActions: 0 };
    case "agent.session.idle":
      // The session event triggers a saved-state refresh. The known root
      // turn and its required actions remain visible until native evidence changes.
      if (nativeTurnRunning(history)) return history;
      return { ...history, items: withoutPreviews(history.items), status: "idle", activeTurnId: undefined, approvals: [], unsupportedActions: 0 };
    case "agent.session.failed":
      return { ...history, items: withoutPreviews(history.items), status: "failed", executionError: event.error ?? history.executionError, activeTurnId: undefined, approvals: [], unsupportedActions: 0 };
    case "error":
      // A stream error does not establish the turn outcome; recover saved state.
      return history;
    case "agent.session.environment.failed":
      return { ...history, executionError: event.error };
    case "agent.session.requires_action":
      return { ...history, status: "requires_action", approvals: event.approvals, unsupportedActions: event.unsupportedActions };
    case "agent.session.budget_reached":
      return { ...history, items: withoutPreviews(history.items), status: "budget_reached", activeTurnId: undefined, approvals: [], unsupportedActions: 0 };
    default:
      return history;
  }
}

type ThreadPart = Exclude<ThreadMessageLike["content"], string>[number];
type ThreadAttachment = NonNullable<ThreadMessageLike["attachments"]>[number];

/** Text files travel as text: Assistant UI's `SimpleTextAttachmentAdapter` wraps each in this envelope, and the
 * managed session stores it as ordinary input text. Reading the envelope back restores the attachment. */
const fileEnvelope = /^<attachment name="([^"]*)">\n([\s\S]*)\n<\/attachment>$/;
const unescapeName = (name: string) =>
  name.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", "\"").replaceAll("&amp;", "&");

/** A composer quote travels as a Markdown block quote ahead of the owner's words, the only form the native
 * session accepts; reading it back restores the message's native quote. */
export function quotedInput(quote: string, text: string) {
  return quote.split("\n").map((line) => "> " + line).join("\n") + "\n\n" + text;
}

// Managed Sessions stores input content, not Assistant UI's custom metadata.
// Invert only the separate canonical native snapshot block, and verify the
// round trip with the upstream formatter; native Interactables folds history.
function readNativeSnapshots(text: string): Unstable_InteractableSnapshotEntry[] | undefined {
  try {
    return text.split("\n").map(line => {
      const full = /^\[Current state of "(.*)" \(id: ("(?:[^"\\]|\\.)*")\): (.+)\]$/.exec(line);
      const partial = /^\[State of "(.*)" \(id: ("(?:[^"\\]|\\.)*")\) changed — updated fields: (.+); fields not listed are unchanged\]$/.exec(line);
      const match = full ?? partial;
      if (!match) throw new Error("Not a native snapshot");
      const entry: Unstable_InteractableSnapshotEntry = {
        name:match[1], id:JSON.parse(match[2]), state:JSON.parse(match[3]), ...(partial ? {partial:true} : {}),
      };
      if (unstable_formatInteractableSnapshot(entry) !== line) throw new Error("Not canonical");
      return entry;
    });
  } catch { return undefined; }
}

// Keep the native input as a turn boundary. Only its duplicate disclosure goes away.
// Live input may arrive before the next snapshot updates the outgoing receipt.
function coworkerExchanges(items: ConversationItem[]) {
  const byMessage = new Map<string, { root: string; receipt: ConversationColleagueMessage; incoming: boolean }>();
  const replies = new Map<string, ConversationColleagueMessage[]>();
  const grouped = new Set<string>();
  for (const item of items) {
    const incoming = item.type === "message" && item.role === "user";
    if (!incoming && !(item.type === "mcp_call" && item.server_label === "aicafe"
      && item.name === "message_coworker" && !item.failed && item.status === "completed")) continue;
    const receipt = item.colleague;
    if (!receipt || (receipt.status !== "delivered" && (incoming || receipt.status !== "replied"))) continue;
    // Only earlier visible receipts in this same branch can own the disclosure.
    const parent = receipt.replyTo && byMessage.get(receipt.replyTo);
    let root = item.id;
    if (parent && parent.incoming !== incoming && parent.receipt.recipientId === receipt.senderId
      && parent.receipt.senderId === receipt.recipientId) {
      root = parent.root;
      const thread = replies.get(root) ?? [];
      thread.push(receipt);
      replies.set(root, thread);
      grouped.add(item.id);
    }
    byMessage.set(receipt.messageId, {root, receipt, incoming});
  }
  return { replies, grouped };
}

function userMessage(item: Extract<ConversationItem, { type: "message" }>, grouped = false, replies?: readonly ConversationColleagueMessage[]): ThreadMessageLike {
  if(item.colleague) return {id:item.id,role:"user",content:[{type:"text",text:item.colleague.message}],metadata:{runId:item.turn_id,custom:{colleague:{...item.colleague,replies,grouped}}}};
  const content: ThreadPart[] = [];
  const attachments: ThreadAttachment[] = [];
  let quote: string | undefined;
  let snapshots: Unstable_InteractableSnapshotEntry[] | undefined;
  item.content.forEach((part, index) => {
    const id = `${item.id}:${index}`;
    if (part.type === "input_image") {
      attachments.push({ id, type: "image", name: "Image", contentType: "image/*", status: { type: "complete" }, content: [{ type: "image", image: part.image_url }] });
      return;
    }
    if (index > 0 && index === item.content.length - 1 && (snapshots = readNativeSnapshots(part.text))) return;
    const file = fileEnvelope.exec(part.text);
    if (file) {
      attachments.push({ id, type: "document", name: unescapeName(file[1]), contentType: "text/plain", status: { type: "complete" }, content: [{ type: "text", text: part.text }] });
      return;
    }
    const read = content.length || quote !== undefined ? { text: part.text } : planMessage(part.text) ?? readQuote(part.text);
    quote ??= read.quote;
    if (read.text) content.push({ type: "text", text: read.text });
  });
  return {
    id: item.id, role: "user", content, attachments,
    metadata: { runId: item.turn_id, ...((quote !== undefined || snapshots) ? { custom: { ...(quote !== undefined ? {quote:{text:quote,messageId:""}} : {}), ...(snapshots ? {interactables:snapshots} : {}) } } : {}) },
  };
}

const parsedArguments = (value: unknown) => {
  if (typeof value !== "string") return value as Record<string, unknown> | undefined;
  try { return JSON.parse(value) as Record<string, unknown>; } catch { return undefined; }
};

/** One employee item as native message parts: progress stays visible until the answer is complete,
 * generative UI calls become tool-call parts with their native result, and final words stay text. */
function assistantParts(
  item: Exclude<ConversationItem, { role: "user" }>,
  answered: Readonly<Record<string, unknown>>,
  activeTurnId: string | undefined,
  openRequests: ReadonlySet<string>,
  foldedProgress: boolean,
  widgetSnapshots?: readonly WidgetSnapshot[] | null,
  mcpApps?: Readonly<Record<string,string>>,
  nested?: readonly ThreadMessage[],
  replies?: readonly ConversationColleagueMessage[],
  grouped = false,
): ThreadPart[] {
  if (item.type === "reasoning") return item.summary.map(({ text }) => ({ type: "reasoning", text }));
  if (item.type === "computer_use_approval_request" || item.type === "computer_use_approval_request_result") return []; // rendered once at their native turn
  if (item.type !== "message") {
    const { type, id, turn_id: _turn, status, name, server_label, call_id, arguments: args, output, failed, messages, source: _source, ...details } = item;
    const shared = type === "mcp_call" && server_label === "aicafe" && name === "computer" && args?.action === "screenshot" && args?.share === true;
    const toolName = shared ? "shared_browser_screenshot" : type === "mcp_call" && server_label !== "aicafe"
      ? `${server_label}/${name ?? type}` : name ?? type;
    const prompt = type === "function_call" && name === "prompt_user";
    const preview = type === "function_call" && isBrowserPresentationTool(name) && item.turn_id === activeTurnId && status !== "incomplete";
    const client = prompt || preview;
    const result = output === undefined && client && call_id ? answered[call_id] : output;
    const missingResult = result === undefined && !client && status !== "in_progress";
    // An owner question is Assistant UI's own question request (docs/owner-requests.md): open while the call is,
    // answered from its result, and closed once the owner moved on without answering it.
    const questions = prompt ? promptQuestions(args) : undefined;
    const decision = questions && promptDecision(result, questions);
    const settled = decision ? { approved: decision.approved, answers: decision.answers }
      : questions && call_id && !openRequests.has(call_id) && status !== "in_progress" ? { resolution: "expired" as const } : undefined;
    // A receipt lists each answered question with its answer; one settled without answers keeps its words as its prompt.
    const unanswered = settled && !Object.keys(settled.answers ?? {}).length;
    const promptApproval = questions && call_id ? {
      id: "prompt:" + call_id, ...(settled ? { display: "questions" as const, questions } : promptControls(args)),
      ...(unanswered ? { prompt: questions.map(question => question.prompt).join("\n") } : {}), ...settled,
    } : undefined;
    const widget = type === "mcp_call" && server_label === "aicafe" && (name === "show_widget" || name === "edit_widget" || name === "render_spec");
    // Native widgets read initial state at mount. Wait for the existing authorized snapshot.
    if (widget && widgetSnapshots === null) return [];
    const snapshot = widget ? widgetSnapshots?.find(entry=>entry.toolCallId===id) : undefined;
    const interaction = snapshot?.interaction;
    const appUri=type==="mcp_call"&&server_label==="aicafe"&&name&&status==="completed"&&!failed&&mcpApps&&Object.hasOwn(mcpApps,name)&&mcpApps[name];
    return [{ type: "tool-call", toolCallId: call_id ?? id, toolName, args: (args ?? details) as never,
      // Provider calls never execute again as browser tools. Owner prompts
      // remain human tool results, not automatically executed tools.
      ...(!client ? { providerExecuted: true } : {}),
      ...(appUri ? {mcp:{app:{resourceUri:appUri,serverId:id}}}:{}),
      ...(interaction ? {unstable_interactions:{entries:[interaction]} as never} : {}),
      ...(result !== undefined || (!client && status !== "in_progress") ? { result: result ?? null } : {}),
      ...(status === "incomplete" || failed === true ? { isError: true } : {}),
      ...(promptApproval ? { approval: promptApproval } : {}),
      ...(item.colleague ? {artifact:{colleague:{...item.colleague, replies, grouped}}} : missingResult ? { artifact: "native_result_unavailable" } : {}),
      ...(nested?.length ? { messages: nested } : messages?.length ? { messages: toAssistantMessages({ status: "idle", items: messages, artifacts: [] }) } : {}),
    }];
  }
  return item.content.filter(Boolean).map((part): ThreadPart =>
    part.type === "input_image" ? { type: "image", image: part.image_url }
      : foldedProgress ? { type: "reasoning", text: part.text }
      : { type: "text", text: item.status === "in_progress" && item.turn_id === activeTurnId ? previewText(part) ?? part.text : part.text });
}

export function matchingNativeInput(history: ConversationHistory, known: ReadonlySet<string>, content: ConversationInput["content"]) {
  return history.items.find(item => item.type === "message" && item.role === "user" && !known.has(item.id)
    && sameInput(item, content))?.id;
}

export function nativeTurnRunning(history: ConversationHistory) {
  return (history.status === "in_progress" || history.status === "requires_action")
    && (!!history.activeTurnId || !history.latestTurn || ["queued", "in_progress", "waiting"].includes(history.latestTurn.status));
}

/** Each employee turn is one assistant message, so a reply's working steps, presentations and words read as
 * one answer with one action bar. Native approval requests are tool-call parts carrying the approval gate. */
const noPrompts: ReadonlySet<string> = new Set();

export function toAssistantMessages(
  history: ConversationHistory,
  answeredApprovals: Readonly<Record<string, boolean>> = {},
  answeredPrompts: Readonly<Record<string, unknown>> = {},
  feedback: readonly ConversationFeedback[] = [],
  widgetSnapshots?: readonly WidgetSnapshot[] | null,
  conversionCache?: Unstable_ExternalMessageConversionCache,
  heldPrompts: ReadonlySet<string> = noPrompts,
): ThreadMessage[] {
  // Translate the provider's delegation relationship into Assistant UI's
  // native nested tool messages. No separate live/saved grouping or turn store.
  const children = history.subagentTurns ?? {};
  const parentByAgent = new Map<string, string>();
  for (const item of history.items) {
    if (children[item.turn_id] || (item.type !== "send_subagent_input_call" && item.type !== "wait_for_subagents_call")) continue;
    for (const agent of item.recipient_agent_ids ?? (item.recipient_agent_id ? [item.recipient_agent_id] : [])) {
      if (!parentByAgent.has(agent)) parentByAgent.set(agent, item.id);
    }
  }
  const nested = new Map<string, ConversationItem[]>();
  const rootItems = history.items.filter(item => {
    const parent = parentByAgent.get(children[item.turn_id]);
    if (!parent) return true;
    const items = nested.get(parent) ?? [];
    items.push(item);
    nested.set(parent, items);
    return false;
  });

  // One owner-request rule (docs/owner-requests.md): questions render as Assistant UI question cards,
  // recurring-routine requests as the Add/Dismiss routine card, until answered or superseded.
  const openRequests = openOwnerRequests({ ...history, items: rootItems }).filter(item => !(item.name === "prompt_user" && heldPrompts.has(item.call_id)));
  const openPrompts = new Set(openRequests.filter(item => item.name === "prompt_user").map(item => item.call_id));
  const requestApprovals = openRequests.flatMap(item => { const approval = ownerRequestApproval(item); return approval ? [approval] : []; });
  // A request the owner decides is its own call, waiting: one part with the call's identity, before and after they answer.
  const requestPart = (call: ConversationItem | undefined, approval: ConversationApproval): ThreadPart => {
    const approved = answeredApprovals[approval.id], handoff = approval.id.startsWith("desktop:");
    const input = handoff && call && "arguments" in call ? parsedArguments(call.arguments) : approval.arguments;
    return { type:"tool-call",toolCallId:call && "call_id" in call && call.call_id ? call.call_id : "approval:"+approval.id,
      toolName:handoff?"request_desktop_handoff":approvalTool(approval),
      args:(input??{}) as never,...(!input?{argsText:""}:{}),
      // The café's own requests can be answered in words too. A native approval takes only a yes or a no.
      approval:{id:approval.id,prompt:approval.message,...(call && !handoff?{allowFreeform:true}:{}),...(approved===undefined?{}:{approved})} };
  };
  const waitingCalls = new Map([...openRequests.flatMap(item => { const approval = ownerRequestApproval(item); return approval ? [[item.call_id, approval] as const] : []; }),
    ...(history.approvals ?? []).flatMap(approval => approval.id.startsWith("desktop:") ? [[approval.id.slice("desktop:".length), approval] as const] : [])]);
  const drawn = new Set<string>();
  // A turn the owner started: by writing, or by answering an earlier request (its result starts a new turn).
  const userTurns = new Set([...rootItems.filter(item => item.type === "message" && item.role === "user").map(item => item.turn_id),
    ...rootItems.flatMap(item => item.type === "function_call" && item.answer_turn_id ? [item.answer_turn_id] : [])]);
  // A saved result can be visible before its older call. Until that call is
  // loaded, its turn cannot confidently be labelled as unsolicited work.
  const unpairedResultTurns = new Set(history.page?.unpairedResultTurns);
  // Fold only completed commentary preceding an answer in the same segment.
  // A steer starts a new segment even when it shares a provider turn ID.
  // Native summaries, owner tools and standalone generative parts keep their types.
  const answeredTurns = new Set<string>();
  const activity = new Set<string>();
  for (let i = rootItems.length - 1; i >= 0; i--) {
    const item = rootItems[i];
    if (item.type !== "message") continue;
    if (item.role === "user") { answeredTurns.clear(); continue; }
    if (item.status !== "completed" || item.turn_id === history.activeTurnId) continue;
    if (item.phase === "commentary") {
      if (answeredTurns.has(item.turn_id)) activity.add(item.id);
    } else if (item.content.some(part => part.type === "output_text" && part.text.trim())) {
      // Older native replies can have a null phase, as in feedback attribution.
      answeredTurns.add(item.turn_id);
    }
  }
  const {replies, grouped} = coworkerExchanges(rootItems);
  // The native renderer hides earlier calls with the same title. A
  // rejected trailing patch must stay visible as an error without hiding
  // the last valid card. A subsequent repair patch still needs its native
  // base, including invalid intermediate edits. Never replay a tool here.
  // A call can be refused for having no title: it is a card like any other that was not drawn.
  const cards = rootItems.flatMap(call => call.type === "mcp_call" && call.server_label === "aicafe" && call.name === "render_spec"
    ? [{ key: call.id, name: call.name, turn: call.turn_id, title: typeof call.arguments?.title === "string" ? call.arguments.title : undefined, failed: !!call.failed || call.status === "incomplete", spec: !!call.arguments?.spec, patches: !!call.arguments?.patches,
      ok: call.output && typeof call.output === "object" && "ok" in call.output ? call.output.ok : undefined,
      refused: !!call.output && typeof call.output === "object" && "error" in call.output && call.output.error === colleagueReads.error }] : []);
  const errors = unshownCards(cards);
  // A card the employee then corrected, or was told a colleague can't see, is no failure to the owner.
  const settled = new Set(cards.filter((card, index) => errors.has(card.key) && (card.refused
    || cards.slice(index + 1).some(later => !errors.has(later.key) && (card.title === undefined ? later.turn === card.turn : later.title === card.title)))).map(card => card.key));
  // What each turn read, for the line under its answer. What a helper read belongs to the turn that asked it.
  const sources = new Map<string, Set<string>>();
  for (const item of rootItems) for (const read of [item, ...(nested.get(item.id) ?? [])])
    if ("source" in read && typeof read.source === "string") sources.set(item.turn_id, (sources.get(item.turn_id) ?? new Set()).add(read.source));
  const seenTurns = new Set<string>();
  const rows: ThreadMessageLike[] = rootItems.flatMap(item => {
    if (settled.has(item.id)) return [];
    if(item.type==="mcp_call" && errors.has(item.id))item={...item,name:"presentation_error",failed:true};
    if (item.type === "message" && item.role === "user") return [userMessage(item, grouped.has(item.id), replies.get(item.id))];
    const childItems = nested.get(item.id);
    const request = item.type === "function_call" && item.call_id ? waitingCalls.get(item.call_id) : undefined;
    if (request) drawn.add(request.id);
    const parts = request ? [requestPart(item, request)] : assistantParts(item, answeredPrompts, history.activeTurnId, openPrompts, activity.has(item.id), widgetSnapshots, history.mcpApps,
      childItems && toAssistantMessages({status:"idle",items:childItems,artifacts:[]}, {}, {}, [], widgetSnapshots), replies.get(item.id), grouped.has(item.id));
    // Keep one placeholder for a sign-in-only native turn, rather than joining multiple empty rows.
    if (!parts.length && (seenTurns.has(item.turn_id) || (item.type !== "computer_use_approval_request" && item.type !== "computer_use_approval_request_result"))) return [];
    // The first message uses the provider turn identity, stable even if the
    // first saved item arrives late. Later native item IDs remain available
    // for genuine new owner inputs; Assistant UI decides where to join.
    const id = seenTurns.has(item.turn_id) ? item.id : "turn:" + item.turn_id;
    seenTurns.add(item.turn_id);
    const feedbackItemId = item.type === "message" && item.status === "completed" && item.phase !== "commentary"
      && item.content.some(part => part.type === "output_text" && part.text.trim()) ? item.id : undefined;
    return [{ id, role:"assistant", content:parts, metadata:{runId:item.turn_id, ...(feedbackItemId ? {custom:{feedbackItemId}} : {})} }];
  });

  // Required actions are provider evidence, not inferred from rendering.
  const lastRow = (turnId: string) => rows.findLast(row => row.role === "assistant" && row.metadata?.runId === turnId);
  const appendAction = (turnId: string, part?: ThreadPart) => {
    const row = lastRow(turnId);
    if (row && part) {
      rows[rows.indexOf(row)] = {...row, content:[...row.content as ThreadPart[],part]};
    } else if (!row) {
      const position = rows.findLastIndex(candidate => candidate.metadata?.runId === turnId);
      rows.splice(position < 0 ? rows.length : position + 1, 0, {id:"turn:"+turnId,role:"assistant",content:part?[part]:[],metadata:{runId:turnId}});
    }
  };
  // One whose call is not in the loaded history, such as a connected service's own approval, waits at the end of its turn.
  for (const approval of [...(history.approvals ?? []), ...requestApprovals])
    if (!drawn.has(approval.id)) appendAction(approval.turnId, requestPart(undefined, approval));
  // Artifacts carry native turn identity, including artifact-only responses.
  for (const file of history.artifacts) if (!lastRow(file.turnId)) appendAction(file.turnId);
  const nativeTurnId = history.activeTurnId ?? history.latestTurn?.id;
  if (history.unsupportedActions) appendAction(nativeTurnId ?? "required-action", {
    type:"tool-call",toolCallId:"required-action",toolName:"required_action",args:{count:history.unsupportedActions},argsText:"",
  });

  const turnEnded = !history.activeTurnId && (history.latestTurn?.status === "failed" || history.latestTurn?.status === "cancelled");
  const ended = history.status === "failed" || history.status === "budget_reached" || turnEnded || !!history.executionError;
  const nativeError = history.latestTurn?.error ?? history.executionError;
  // The provider's own code and text name accounts and settings that are not the owner's; they are in the server's log.
  const stopped = history.status === "budget_reached" ? "This chat reached its spending limit, so the reply stopped. Your chat is saved."
    : /limit|quota|billing/.test(nativeError?.code ?? "") ? "Your team can't work right now, because AI Cafe has reached its limit with the AI service. Your chat is saved. Please try again later."
    : "This reply stopped before it was finished. Your chat is saved. Please try again.";
  if (ended && !(nativeTurnId ? lastRow(nativeTurnId) : rows.at(-1)?.role === "assistant")) appendAction(nativeTurnId ?? "session");

  // Upstream owns joins, actual user boundaries, tool result association and
  // normalized message parts. The connector supplies only provider status.
  const running = history.status === "in_progress" && nativeTurnRunning(history);
  const messages = unstable_convertExternalMessages(rows, convertThreadMessage, running, {}, conversionCache);
  const activeIndex = nativeTurnId
    ? messages.findLastIndex(message => message.role === "assistant" && message.metadata.runId === nativeTurnId)
    : messages.length - 1;
  // A delivered reply can start another native turn after the sender already
  // answered. Fold only the immediately preceding answer to that same request.
  // Do not cross an owner input, an unrelated handoff, or an unfinished turn.
  const previousAnswers = new Set<number>();
  const finals = new Set(rootItems.flatMap(item => item.type === "message" && item.role === "assistant"
    && item.phase === "final_answer" && item.status === "completed" ? [item.id] : []));
  for (let i = 1; i + 1 < messages.length; i++) {
    const input = messages[i], before = messages[i-1], after = messages[i+1];
    if (input.role !== "user" || before.role !== "assistant" || after.role !== "assistant") continue;
    const receipt = input.metadata.custom.colleague as (ConversationColleagueMessage & {grouped?:boolean}) | undefined;
    if (!receipt?.grouped || !receipt.replyTo || (i+1 === activeIndex && (running || ended || history.status === "requires_action"))) continue;
    if (![before,after].every(m => finals.has(String(m.metadata.custom.feedbackItemId)))) continue;
    if (before.content.some(p => p.type === "tool-call" && p.toolName === "message_coworker"
      && (p.artifact as {colleague?: ConversationColleagueMessage} | undefined)?.colleague?.messageId === receipt.replyTo))
      previousAnswers.add(i-1);
  }
  return messages.map((message,index) => {
    if (message.role !== "assistant") return message;
    const runId = message.metadata.runId;
    const isCurrent = index === activeIndex;
    const pendingApproval = message.content.some(part => part.type === "tool-call" &&
      part.approval && part.approval.approved === undefined && part.approval.resolution === undefined)
      || (isCurrent && history.approvals?.some(approval => approval.turnId === runId && answeredApprovals[approval.id] === undefined));
    const status: MessageStatus = isCurrent && ended
      ? history.status === "budget_reached"
        ? { type:"incomplete",reason:"length",error:stopped }
        : turnEnded && history.latestTurn?.status === "cancelled"
          ? {type:"incomplete",reason:"cancelled"}
          : {type:"incomplete",reason:"error",error:stopped}
      : pendingApproval ? {type:"requires-action",reason:"tool-calls"}
      : isCurrent && running ? {type:"running"} : {type:"complete",reason:"unknown"};
    const feedbackItemId = status.type === "complete" && !(isCurrent && history.status === "requires_action")
      ? message.metadata.custom.feedbackItemId : undefined;
    const saved = feedback.find(rating => rating.messageId === feedbackItemId);
    const lastOfTurn = index === messages.findLastIndex(candidate => candidate.role === "assistant" && candidate.metadata.runId === runId);
    const artifacts = lastOfTurn ? history.artifacts.filter(file => file.turnId === runId) : [];
    // Only an answer has a source: words, a card or a question, once it is all there.
    const answers = lastOfTurn && (status.type === "complete" || status.type === "requires-action") && message.content.some(part => part.type === "text"
      || part.type === "tool-call" && (part.approval || part.toolName !== "read_me" && drawingTools.has(part.toolName)));
    const read = answers ? [...sources.get(runId ?? "") ?? []] : [];
    return {...message,status,metadata:{...message.metadata,custom:{
      ...(previousAnswers.has(index) ? {earlierAnswer:true} : {}),
      ...(feedbackItemId?{feedbackItemId}:{}),...(artifacts.length?{artifacts}:{}),...(read.length?{sources:read}:{}),...(!userTurns.has(runId??"")&&!unpairedResultTurns.has(runId??"")&&status.type==="complete"?{proactive:true}:{})},
      ...(saved?{submittedFeedback:{type:saved.rating,...(saved.comment?{comment:saved.comment}:{})}}:{})}};
  });
}

export function readConversationEvents(response: Response) {
  return readServerEvents<ConversationEvent>(response);
}

export async function* readServerEvents<T>(response: Response): AsyncGenerator<T> {
  if (!response.ok || !response.body) throw new Error("Unable to connect to this conversation.");
  const reader = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream())
    .getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      yield JSON.parse(value.data) as T;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Something this page sent. Until the employee takes it up, OpenAI's session still reads idle. */
type Awaiting = {
  /** The app said it has it. Otherwise the reply was lost, and nothing is claimed about it. */
  accepted: boolean;
  /** Whether a saved chat shows that a turn took it up. */
  taken: (saved: ConversationHistory) => boolean;
};

/** The chat from the moment something was sent into it, arriving on the request that sent it. */
export type Answer = { events: ReturnType<typeof readConversationEvents>; close: () => void };

/** One request sends and brings the answer back. OpenAI sends each piece of an answer once, to whoever is listening then, so a
 * second connection opened for the answer can miss its start. Whoever sends gets the plain reply; `follow` gets the chat. */
export function onOneConnection(fetchAuthorized: BrowserFetch, follow: (answer: Answer) => void, through?: string): BrowserFetch {
  return async (url, init) => {
    const line = new AbortController();
    const response = await fetchAuthorized(url, { ...init, signal: line.signal, headers: { ...init?.headers,
      "X-AICafe-Stream": "sending", "X-AICafe-History": "recent", ...(through ? { "X-AICafe-History-Through": through } : {}) } });
    if (!response.ok || !response.headers.get("Content-Type")?.startsWith("text/event-stream")) return response;
    const events = readConversationEvents(response);
    // It was accepted already. A connection lost right here loses only the listening, which the chat takes up again.
    const first = await events.next().catch(() => undefined);
    if (first && !first.done) follow({ events, close: () => line.abort() });
    const result = first?.value?.type === "aicafe.stream.subscribed" ? first.value.result : undefined;
    return result === undefined ? new Response(null, { status: 202 }) : Response.json(result, { status: response.status });
  };
}

const emptyHistory: ConversationHistory = { status: "idle", items: [], artifacts: [] };

export async function readConversationFeedback(fetchAuthorized: BrowserFetch, endpoint: string, signal?: AbortSignal) {
  const response = await fetchAuthorized(endpoint + "/feedback", { signal });
  if (!response.ok) throw new Error("Saved feedback could not be read.");
  return (await response.json() as { feedback: ConversationFeedback[] }).feedback;
}

export async function writeConversationFeedback(fetchAuthorized: BrowserFetch, endpoint: string, feedback: ConversationFeedback) {
  const response = await fetchAuthorized(endpoint + "/feedback", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(feedback),
  });
  if (!response.ok) throw new Error("Feedback was not confirmed. Try the rating again.");
  return await response.json() as ConversationFeedback;
}

type ConversationView = {
  id: string;
  history: ConversationHistory;
  connected: boolean;
  reconnecting?: boolean;
  connectionIssue?: string;
  seenSnapshot?: boolean;
  preview?: ConversationHistory;
  failure: string | null;
  unconfirmed: PendingInput[];
  feedback?: ConversationFeedback[];
  feedbackFailure?: string;
  widgetSnapshots?: WidgetSnapshot[];
  widgetFailure?: string;
  earlierFailure?: string;
};

function newView(id: string): ConversationView {
  return { id, history: emptyHistory, connected: false, failure: null, unconfirmed: [] };
}

type SubmissionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const submissionStoragePrefix = "aicafe.unconfirmed.";
const submissionStorageKey = (endpoint: string) => submissionStoragePrefix + endpoint;

export function clearUnconfirmedConversationInputs(storage: Storage) {
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key?.startsWith(submissionStoragePrefix)) storage.removeItem(key);
  }
}

type PendingInput = ConversationInput & { firstAttempt?: number };
const canRetry = ({ firstAttempt }: PendingInput, now = Date.now()) =>
  typeof firstAttempt === "number" && firstAttempt <= now && now - firstAttempt < 86_400_000;

function pendingSubmissions(endpoint: string, storage: SubmissionStorage): PendingInput[] {
  return JSON.parse(storage.getItem(submissionStorageKey(endpoint)) ?? "[]") as PendingInput[];
}

async function postSubmission(fetchAuthorized: BrowserFetch, endpoint: string, input: PendingInput, storage: SubmissionStorage, retry = false) {
  const { firstAttempt: _attempt, ...body } = input;
  const response = await fetchAuthorized(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(retry && { "X-AICafe-Retry": "1" }) },
    body: JSON.stringify(body),
  });
  if (response.ok || [400, 401, 403, 404, 405].includes(response.status)) {
    const remaining = pendingSubmissions(endpoint, storage).filter(({ key }) => key !== input.key);
    const slot = submissionStorageKey(endpoint);
    if (remaining.length) storage.setItem(slot, JSON.stringify(remaining));
    else storage.removeItem(slot);
  }
  if (response.status === 400 && (await response.json().catch(() => null))?.error === "Send a valid message.") throw new MessageNotSentError("The message is invalid. Edit it and try again.");
  if (!response.ok) throw new Error("Managed input was not confirmed.");
}

export function submitConversationInput(fetchAuthorized: BrowserFetch, endpoint: string, content: ConversationInput["content"], storage: SubmissionStorage, documentTool?: FrontendDocumentTool) {
  const input = { key: crypto.randomUUID(), firstAttempt: Date.now(), content, ...(documentTool ? {documentTool} : {}) };
  storage.setItem(submissionStorageKey(endpoint), JSON.stringify([...pendingSubmissions(endpoint, storage), input]));
  return postSubmission(fetchAuthorized, endpoint, input, storage);
}

export function retryConversationInput(fetchAuthorized: BrowserFetch, endpoint: string, key: string, storage: SubmissionStorage) {
  const input = pendingSubmissions(endpoint, storage).find((submission) => submission.key === key);
  if (!input) throw new Error("This submission is no longer awaiting acknowledgement.");
  if (!canRetry(input)) throw new Error("The replay window has ended. Check saved messages before sending again.");
  return postSubmission(fetchAuthorized, endpoint, input, storage, true);
}

/** Native composer adapters. Speech and dictation use the browser's Web Speech APIs where they exist. */
function composerAdapters() {
  const browser = typeof window !== "undefined";
  return {
    attachments: new CompositeAttachmentAdapter([new PhotoAttachmentAdapter(), new WorkspaceDocumentAttachmentAdapter()]),
    ...(browser && "speechSynthesis" in window ? { speech: new WebSpeechSynthesisAdapter() } : {}),
    ...(browser && WebSpeechDictationAdapter.isSupported() ? { dictation: new WebSpeechDictationAdapter() } : {}),
  };
}

/** Native input: text, images, mounted file references, and quotes. */
export function conversationInput(message: Pick<AppendMessage, "content" | "attachments" | "metadata">): ConversationInput["content"] {
  const content: ConversationInput["content"] = [];
  const parts = [...message.content, ...(message.attachments ?? []).flatMap((attachment) => attachment.content ?? [])];
  for (const part of parts) {
    if (part.type === "text") content.push({ type: "input_text", text: part.text });
    else if (part.type === "image") content.push({ type: "input_image", image_url: part.image });
    else throw new Error("This attachment is not supported by the managed session.");
  }
  const quote = (message.metadata?.custom as { quote?: { text?: unknown } } | undefined)?.quote?.text;
  if (typeof quote === "string" && quote) {
    const first = content.findIndex((part) => part.type === "input_text" && !fileEnvelope.test(part.text));
    if (first === -1) content.unshift({ type: "input_text", text: quotedInput(quote, "") });
    else content[first] = { type: "input_text", text: quotedInput(quote, (content[first] as { text: string }).text) };
  }
  // Assistant UI stamps thread-scoped snapshots at explicit send time. Its
  // documented other-backend adapter uses the native formatter, not a second
  // state schema. Managed Sessions takes user input text/image only.
  const snapshots = unstable_getInteractableSnapshots(message);
  if (content.length && snapshots?.length) {
    const context = snapshots.map(unstable_formatInteractableSnapshot).join("\n");
    content.push({ type: "input_text", text: context });
  }
  return content;
}

// Navigation and Assistant UI selection can commit in different renders.
// Reuse display-only text only after the new request confirms the same access scope.
export function conversationOpening(fetchAuthorized: BrowserFetch) {
  // The response may already be authorized by the time the controlled
  // thread attaches. Consume it in that commit without a second request.
  const admissions = new WeakMap<Promise<Response>, { start: number; ready?: Response }>();
  const previews = new Map<string, { scope: string; history: ConversationHistory }>();
  let pending: { id: string; controller: AbortController; response: Promise<Response>; timer: ReturnType<typeof setTimeout> } | undefined;
  // A new chat's first answer, on the request that created it, until that chat is on the screen.
  let created: { id: string; answer: Answer; timer: ReturnType<typeof setTimeout> } | undefined;
  function cancel() {
    if (created) {
      clearTimeout(created.timer);
      created.answer.close();
      created = undefined;
    }
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.controller.abort();
    pending = undefined;
  }
  return {
    cancel,
    admission: (response: Promise<Response>) => admissions.get(response),
    forget(id: string) { previews.delete(id); },
    remember(id: string, scope: string | null, history: ConversationHistory) {
      previews.delete(id);
      if (!scope || history.status !== "idle" || history.activeTurnId ||
          history.approvals?.length || history.unsupportedActions || openOwnerRequests(history).length) return;
      const items = conversationPreview(history.items.filter(item => !history.subagentTurns?.[item.turn_id]), history.kind);
      if (!items.length) return;
      if (previews.size >= 8) previews.delete(previews.keys().next().value!);
      previews.set(id, { scope, history: { ...emptyHistory, items } });
    },
    preview(id: string, scope: string | null) {
      const saved = previews.get(id);
      if (saved && saved.scope === scope) return saved.history;
      previews.delete(id);
    },
    begin(id?: string) {
      // The native list trigger and controlled navigation share one admission.
      if (id && (pending?.id === id || created?.id === id)) return;
      cancel();
      if (!id) return;
      const controller = new AbortController();
      const start = performance.now();
      const response = fetchAuthorized(conversationEndpoint(id) + "/events", {
        signal: controller.signal, headers: { "X-AICafe-Stream": "active", "X-AICafe-History": "recent" },
      });
      const admission: { start: number; ready?: Response } = { start };
      admissions.set(response, admission);
      // A superseded selection can abort before its runtime attaches.
      void response.then(result => { admission.ready = result; }, () => undefined);
      pending = { id, controller, response, timer: setTimeout(cancel, 2000) };
    },
    carry(id: string, answer: Answer) {
      cancel();
      created = { id, answer, timer: setTimeout(cancel, 2000) };
    },
    carried(id: string) {
      if (created?.id !== id) return;
      const { answer, timer } = created;
      clearTimeout(timer);
      created = undefined;
      return answer;
    },
    take(id: string, signal: AbortSignal) {
      if (!pending || pending.id !== id || signal.aborted) return;
      const { controller, response, timer } = pending;
      pending = undefined;
      clearTimeout(timer);
      signal.addEventListener("abort", () => controller.abort(), { once: true });
      return response;
    },
  };
}

export type ManagedConversationOptions = {
  opening?: ReturnType<typeof conversationOpening>;
  employeeId?: string;
  recheck?: number;
  selection?: { current: ObservedSelection | undefined };
  /** Only the selected native thread attaches a live stream. */
  active?: boolean;
  /** The conversation can't take input now (its employee is paused or not provisioned). */
  disabled?: boolean;
  /** Starts a new conversation from the composer when no conversation is open. */
  start?: (content: ConversationInput["content"], files?: File[]) => Promise<void>;
  localId?: string;
  documentTool?: () => FrontendDocumentTool | undefined;
  /** The owner is answering a request in this conversation, on its card or beside it. `sending` says whether that ended the request. */
  onAnswer?: (request: string, history: ConversationHistory, sending: Promise<boolean>) => void;
  /** The account's held questions in this thread (docs/owner-requests.md): never shown as waiting, never answered. */
  heldPrompts?: ReadonlySet<string>;
};

/** How long a lost conversation stream may stay down before the owner is told.
 * The server ends every stream on a schedule and the client reopens it, which
 * re-reads the saved session before the first snapshot arrives. That reopen
 * follows a healthy connection and is not an outage, so it gets longer before
 * it is reported; an unexpected loss is still reported quickly. */
export const reconnectNoticeMs = (plannedRenewal: boolean) => plannedRenewal ? 10_000 : 3_000;

export function useManagedConversation(
  id: string | null,
  fetchAuthorized: BrowserFetch,
  options: ManagedConversationOptions = {},
) {
  const key = id ?? "";
  const endpoint = id ? conversationEndpoint(id) : "";
  const active = options.active !== false;
  const [view, setView] = useState(() => newView(key));
  const visible = view.id === key ? view : newView(key);
  // A mounted host may switch IDs without remounting its provider.
  if (view.id !== key) setView(visible);
  const { history, connected, failure } = visible;
  const [submitting, setSubmitting] = useState(false);
  // ExternalStoreRuntime expects the host to supply ordinary text rows while
  // onNew is in flight. Attachment preparation rows remain native composer state.
  const scope = options.localId ?? key;
  const [outgoing, setOutgoing] = useState<{scope:string; id:string; content:ConversationInput["content"]; message:ThreadMessageLike; known:Set<string>} | null>(null);
  const [echoIds, setEchoIds] = useState<{scope:string; ids:Record<string,string>}>({scope, ids:{}});
  const pending = outgoing?.scope === scope ? outgoing : null;
  // A fast first reply can preview the same owner input as the draft echo.
  // Keep its mounted row until a saved snapshot can reconcile the native ID.
  const displayed = pending ? history : visible.preview ?? history;
  const echoedId = pending ? matchingNativeInput(history, pending.known, pending.content) : undefined;
  const nativeUserArrived = echoedId !== undefined;
  const ids = echoIds.scope === scope ? echoIds.ids : emptyEchoIds;
  // Keep the native item ID in history; reconcile only the mounted Assistant UI key.
  useEffect(() => {
    if (pending && echoedId) {
      setEchoIds(previous => ({ scope, ids: { ...(previous.scope === scope ? previous.ids : {}), [echoedId]: pending.id } }));
      setOutgoing(current => current === pending ? null : current);
    } else if (outgoing && outgoing.scope !== scope) {
      setOutgoing(current => current === outgoing ? null : current);
    }
  }, [outgoing, pending, scope, echoedId]);
  const [answeredApprovals, setAnsweredApprovals] = useState<Record<string, boolean>>({});
  // Answers the provider accepted that saved history doesn't show yet; dropped from view once it does.
  const [answeredPrompts, setAnsweredPrompts] = useState<Record<string, unknown>>({});
  const [adapters] = useState(composerAdapters);
  const feedbackWrites = useRef(new Map<string, Promise<void>>());

  // An idle snapshot is usable, but has no live tail. Latch changes that
  // race a snapshot so a late idle response cannot swallow a successful send.
  const openingClock = useRef<number | undefined>(undefined);
  const openingFrame = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const start = openingClock.current;
    if (start === undefined || !displayed.items.length || !active) return;
    openingClock.current = undefined;
    openingMeasure("commit", start);
    openingFrame.current = requestAnimationFrame(() => {
      openingFrame.current = requestAnimationFrame(() => openingMeasure("frame", start));
    });
  }, [active, key, displayed]);
  const [restart, setRestart] = useState(0);
  // What this page sent and the employee has not taken up yet. OpenAI starts about three seconds after it accepts something,
  // and its session reads idle until then: the chat keeps listening, and shows the employee as working.
  const awaiting = useRef<Awaiting | undefined>(undefined);
  const [expected, setExpected] = useState<string | null>(null);
  const handed = useRef<Answer | undefined>(undefined);
  // `carrying` counts requests on their way that bring the chat back with them: whatever changes until they answer is read there.
  const observer = useRef<{ key: string; carrying: number; receiving: () => boolean; follow: (next: Awaiting, shown: boolean, answer?: Answer) => void } | undefined>(undefined);
  const repair = useRef<PromiseWithResolvers<void> | undefined>(undefined);
  const refetch = () => {
    if (!id || !active) return Promise.reject(new Error("Conversation is no longer selected."));
    const asked = !!repair.current;
    repair.current ??= Promise.withResolvers<void>();
    // While an answer arrives, what changed is read when it ends, on this same line: cutting the line off here loses all that
    // OpenAI sends until another one listens. A read already in flight might also predate the newer revision.
    if (asked || observer.current?.carrying || observer.current?.receiving()) reconcile.current?.();
    else setRestart(value => value + 1);
    return repair.current.promise;
  };
  const paging = useRef<{ oldest?: string; earlier?: { before: string; done: () => void } }>({});
  useLayoutEffect(() => () => {
    openingClock.current = undefined;
    if (openingFrame.current !== undefined) cancelAnimationFrame(openingFrame.current);
    awaiting.current = undefined;
    setExpected(null);
    handed.current?.close();
    handed.current = undefined;
    repair.current?.reject(new Error("Conversation changed during refresh."));
    repair.current = undefined;
    paging.current.earlier?.done();
    paging.current = {};
  }, [key, active, fetchAuthorized]);
  const reconcile = useRef<(() => void) | undefined>(undefined);
  const lastCheck = useRef(options.recheck);
  useEffect(() => {
    if (lastCheck.current === options.recheck) return;
    lastCheck.current = options.recheck;
    reconcile.current?.();
  }, [options.recheck]);

  const report = (message: string | null) =>
    setView((state) => state.id === key ? { ...state, failure: message } : state);
  useLayoutEffect(() => {
    if (!id) return;
    if (!active) {
      // The product has tenant authorization, unlike the public quickstart.
      // Drop the detached projection and obtain an authorized saved snapshot on return.
      setView(state => state.id === key ? newView(key) : state);
      return;
    }
    const lifetime = new AbortController();
    let wait: ReturnType<typeof setTimeout>;
    let outage: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    const signal = lifetime.signal;
    const update = (change: (state: ConversationView) => ConversationView) => {
      if (!signal.aborted) setView((state) => state.id === key ? change(state) : state);
    };
    function showAccessFailure() {
      options.opening?.forget(key);
      expect(undefined);
      clearTimeout(outage); outage = undefined;
      if (!signal.aborted) {
        paging.current.earlier?.done();
        paging.current = {};
        window.sessionStorage.removeItem(submissionStorageKey(endpoint));
        setOutgoing(null);
        setEchoIds({scope, ids:{}});
      }
      update((state) => ({
        ...state,
        connected: false,
        reconnecting: false,
        seenSnapshot: false,
        preview: undefined,
        connectionIssue: undefined,
        history: emptyHistory,
        unconfirmed: [],
        feedback: undefined,
        feedbackFailure: undefined,
        widgetSnapshots: undefined,
        widgetFailure: undefined,
        earlierFailure: undefined,
        failure: "This conversation is unavailable. Check your sign-in and workspace access.",
      }));
    }
    const expect = (next: Awaiting | undefined, shown = false) => {
      if (signal.aborted) return;
      awaiting.current = next;
      setExpected(shown ? key : null);
    };
    let dirty = false;
    let resume: (() => void) | undefined;
    // The line that is open now, and whether it is receiving an employee's work.
    let line: AbortController | undefined;
    let working = false;
    let over = false;
    const here = observer.current = { key, carrying: 0,
      receiving: () => working || !!line && !!awaiting.current?.accepted,
      // A chat at rest, or a line about to close, goes on with the line that was just handed over. Without one (the reply was
      // lost, or came from an earlier version of the app) it opens one that waits for the work to start.
      follow: (next: Awaiting, shown: boolean, answer?: Answer) => {
        expect(next, shown);
        if (answer) {
          handed.current?.close();
          handed.current = answer;
        }
        if (over) setRestart(value => value + 1);
        else if (resume) resume();
        else if (answer || !working) {
          line?.abort();
          wake?.();
        }
      } };
    const created = options.opening?.carried(key);
    if (created) {
      handed.current?.close();
      handed.current = created;
      expect({ accepted: true, taken: history => !!history.latestTurn }, true);
    }
    const refresh = () => {
      dirty = true;
      if (!here.carrying) resume?.();
    };
    reconcile.current = refresh;
    const selection = options.selection;
    const selected: ObservedSelection = { id, verified: Date.now() };
    if (selection) selection.current = selected;
    const refreshing = repair.current;
    async function connect() {
      let first = true;
      let delay = 500;
      let repeatedErrors = 0;
      while (!signal.aborted) {
        selected.parked = false;
        const answer = handed.current;
        handed.current = undefined;
        const covers = awaiting.current;
        const current = line = new AbortController();
        const open = AbortSignal.any([signal, current.signal]);
        if (answer) open.addEventListener("abort", answer.close, { once: true });
        const request = first && !answer ? options.opening?.take(key, open) : undefined;
        first = false;
        const admission = request && options.opening?.admission(request);
        const start = admission?.start;
        if (start !== undefined) {
          openingClock.current = start;
          openingMeasure("runtime", start);
        }
        const { oldest, earlier } = paging.current;
        const connectedAt = Date.now();
        let providerError = false;
        dirty = false;
        let planned = false;
        let idle = false;
        let delivered = false;
        let saved: ConversationHistory | undefined;
        working = false;
        try {
          const response = answer ? undefined : (request && admission?.ready) ?? await (request ?? fetchAuthorized(endpoint + "/events", {
            signal: open, headers: {
              "X-AICafe-Stream": covers ? "sending" : "active", "X-AICafe-History": "recent",
              ...(oldest ? { "X-AICafe-History-Through": oldest } : {}),
              ...(earlier ? { "X-AICafe-History-Before": earlier.before } : {}),
            },
          }));
          if (signal.aborted) return;
          if (response && [401, 403, 404].includes(response.status)) {
            showAccessFailure();
            return;
          }
          if (request && start !== undefined) openingMeasure("headers", start);
          const accessScope = response?.headers.get("X-AICafe-View") ?? null;
          if (response?.ok && !signal.aborted && !oldest) {
            const preview = options.opening?.preview(key, accessScope);
            if (preview) update(state => state.seenSnapshot ? state : { ...state, preview });
          }
          let firstSnapshot = true;
          for await (const received of answer?.events ?? readConversationEvents(response!)) {
            if (signal.aborted) return;
            if (received.type === "aicafe.session.preview") {
              update(state => state.seenSnapshot ? state : { ...state, preview: { ...emptyHistory, items: received.items } });
              continue;
            }
            if (received.type === "agent.session.expired") {
              showAccessFailure();
              update(() => ({ ...newView(key), failure: "This conversation has expired." }));
              return;
            }
            if (received.type === "aicafe.stream.subscribed") continue;
            // Provenance comes from this actual connection, not from text equality.
            const event: ReconnectEvent = received.type === "aicafe.session.snapshot" && firstSnapshot
              ? { ...received, recoverySnapshot: true } : received;
            if (signal.aborted) return;
            if (received.type === "aicafe.session.snapshot") {
              if (request && firstSnapshot && start !== undefined) openingMeasure("snapshot", start);
              selected.verified = Date.now();
              selected.parked = false;
              const idleSnapshot = received.history.status === "idle" && !received.history.activeTurnId;
              selected.scope = idleSnapshot ? accessScope ?? undefined : undefined;
              saved = received.history;
              working = nativeTurnRunning(saved);
              if (working) setExpected(null);
              if (repair.current && !dirty) {
                repair.current.resolve();
                repair.current = undefined;
              }
              options.opening?.remember(key, accessScope, received.history);
              firstSnapshot = false;
              delivered = true;
              paging.current.oldest = received.history.page?.oldest;
            }
            if (event.type === "error") {
              providerError = true;
              repeatedErrors++;
              // A generic error is not proof that the turn failed. Keep the
              // provider code separate from native execution status.
              if (repeatedErrors >= 2) {
                const code = event.error?.code;
                const detail = typeof code === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(code) ? " (" + code + ")" : "";
                update(state => ({ ...state, reconnecting: nativeTurnRunning(state.history), connectionIssue: "The connection repeatedly failed" + detail + ". Check saved work before retrying." }));
              }
              break;
            }
            // A queued idle event can predate a successful POST. Keep the
            // refresh pending until we start a read after that confirmation.
            if (event.type === "aicafe.stream.interrupted") break;
            if (event.type === "aicafe.stream.renew") { planned = true; break; }
            if (event.type === "aicafe.stream.idle") { idle = delivered; break; }
            if ((event.type === "agent.session.turn.in_progress" && !event.subagent_id) || event.type === "agent.session.requires_action") {
              working = true;
              setExpected(null);
            } else if ((event.type === "agent.session.turn.completed" || event.type === "agent.session.turn.failed" ||
                event.type === "agent.session.turn.cancelled") && !event.subagent_id) working = false;
            // The saved chat that follows on this line is read from here on, so it holds whatever changed until now.
            else if (event.type === "agent.session.idle") dirty = false;
            if (event.type === "aicafe.stream.access_revoked") {
              showAccessFailure();
              // A new request can use Supabase's refreshed browser bearer.
              if (event.status === 401) break;
              return;
            }
            if (event.type !== "aicafe.session.snapshot") {
              // Actual native activity demonstrates recovery; a snapshot
              // immediately followed by another error does not.
              repeatedErrors = 0;
              delay = 500;
              clearTimeout(outage); outage = undefined;
            } else if (repeatedErrors === 0) {
              clearTimeout(outage); outage = undefined;
            }
            update((state) => ({
              ...state,
              history: applyConversationEvent(state.history, event),
              ...(earlier && event.type === "aicafe.session.snapshot" ? { earlierFailure: undefined } : {}),
              ...(event.type === "aicafe.session.snapshot" ? { connected: true, preview: undefined, seenSnapshot: true, ...(repeatedErrors === 0 ? { reconnecting: false, connectionIssue: undefined } : {}), failure: state.failure === "Waiting for saved messages." || state.failure === "This conversation is unavailable. Check your sign-in and workspace access." ? null : state.failure } : { reconnecting: false, connectionIssue: undefined }),
            }));
            if (earlier && event.type === "aicafe.session.snapshot" && paging.current.earlier === earlier) {
              paging.current.earlier = undefined;
              earlier.done();
            }
            // Picked up again after the work had already ended: there is nothing left to wait for.
            if (covers && !answer && event.type === "aicafe.session.snapshot" && event.history.status === "idle" &&
                !event.history.activeTurnId && covers.taken(event.history)) { idle = true; break; }
            // A failed session ends the stream; the failed reply carries the error as its native status.
            if (event.type === "agent.session.failed" || event.type === "agent.session.budget_reached" ||
                (event.type === "aicafe.session.snapshot" && ["failed", "budget_reached"].includes(event.history.status))) return;
          }
        } catch {
          if (signal.aborted) return;
        } finally {
          if (!open.aborted && refreshing && refreshing === repair.current) {
            repair.current = undefined;
            refreshing.reject(new Error("Saved messages could not be refreshed."));
          }
          if (!signal.aborted && earlier && paging.current.earlier === earlier) {
            paging.current.earlier = undefined;
            update(state => ({ ...state, earlierFailure: "Earlier messages could not be loaded. Try again." }));
            earlier.done();
          }
          if (line === current) line = undefined;
          working = false;
        }
        if (signal.aborted) return;
        // Something was sent while this line was closing. Its own line comes next.
        if (current.signal.aborted) continue;
        if (!delivered) update(state => ({ ...state, preview: undefined }));
        if (idle) {
          // A message that reached the chat just as earlier work ended starts work of its own.
          const next = awaiting.current;
          if (next && next !== covers && !(saved && next.taken(saved))) continue;
          expect(undefined);
          selected.parked = true;
          clearTimeout(outage); outage = undefined;
          repeatedErrors = 0;
          delay = 500;
          if ((!dirty || here.carrying) && !handed.current) await new Promise<void>(resolve => { resume = resolve; });
          resume = undefined;
          continue;
        }
        if (planned && delivered) {
          // By now the work has started, or nothing is coming of what was sent.
          if (covers && covers === awaiting.current) expect(undefined);
          // Keep steering enabled during scheduled renewal. If the next
          // authorized snapshot stalls, active work really is disconnected.
          outage ??= setTimeout(() => update(state => nativeTurnRunning(state.history)
            ? { ...state, reconnecting: true } : state), reconnectNoticeMs(true));
          delay = 500;
          continue;
        }
        if (!providerError && Date.now() - connectedAt >= 10_000) {
          repeatedErrors = 0;
          delay = 500;
          update(state => ({...state, connectionIssue: undefined, reconnecting: false}));
        }
        // Routine renewal is not an execution error. Report sustained interruption only.
        update((state) => ({ ...state, connected: false }));
        outage ??= setTimeout(() => update(state => nativeTurnRunning(state.history)
          ? { ...state, reconnecting: true }
          : state.seenSnapshot ? state : { ...state, failure: "Waiting for saved messages." }), reconnectNoticeMs(false));
        await new Promise<void>((resolve) => {
          wake = resolve;
          wait = setTimeout(resolve, delay);
        });
        delay = Math.min(delay * 2, 8_000);
      }
    }
    update((state) => ({ ...state, unconfirmed: pendingSubmissions(endpoint, window.sessionStorage) }));
    void connect().finally(() => {
      over = true;
      expect(undefined);
    });
    return () => {
      if (observer.current === here) observer.current = undefined;
      reconcile.current = undefined;
      if (selection?.current === selected) selection.current = undefined;
      resume?.();
      lifetime.abort();
      clearTimeout(wait);
      clearTimeout(outage);
      wake?.();
    };
  }, [endpoint, fetchAuthorized, id, key, active, restart, options.opening]);

  // Only show controls after the server has confirmed this conversation's saved ratings.
  useEffect(() => {
    if (!id || !active || !visible.seenSnapshot) return;
    const lifetime = new AbortController();
    const signal = lifetime.signal;
    void readConversationFeedback(fetchAuthorized, endpoint, signal).then((feedback) => {
      if (!signal.aborted) setView((state) => state.id === key && state.seenSnapshot
        ? { ...state, feedback, feedbackFailure: undefined } : state);
    }).catch(() => {
      if (!signal.aborted) setView((state) => state.id === key && state.seenSnapshot
        ? { ...state, feedback: undefined, feedbackFailure: "Saved feedback could not be read. Reopen this conversation to retry." } : state);
    });
    return () => lifetime.abort();
  }, [id, active, visible.seenSnapshot, endpoint, fetchAuthorized, key]);

  // Read the snapshot once after the first authorized native history. Do not
  // reload it on every short stream renewal or mount a widget before hydration.
  useEffect(() => {
    if(!id || !active || !visible.seenSnapshot) return;
    const controller=new AbortController();
    void fetchAuthorized(endpoint+"/widget-interactions",{signal:controller.signal}).then(async response=>{
      if(!response.ok) throw new Error("Widget state unavailable.");
      const {snapshots}=await response.json() as {snapshots:WidgetSnapshot[]};
      if(!controller.signal.aborted) setView(state=>state.id===key?{...state,widgetSnapshots:snapshots,widgetFailure:undefined}:state);
    }).catch(()=>{
      if(!controller.signal.aborted) setView(state=>state.id===key?{...state,widgetSnapshots:[],widgetFailure:"Saved widget settings could not be loaded. Changes will not be saved until you reopen this conversation."}:state);
    });
    return ()=>controller.abort();
  },[id,key,endpoint,fetchAuthorized,visible.seenSnapshot,active]);

  function saveFeedback(feedback: ConversationFeedback) {
    // Serialize writes for the same session; the last click must be the last saved rating.
    const previous = feedbackWrites.current.get(key) ?? Promise.resolve();
    const pending = previous.then(async () => {
      try {
        const saved = await writeConversationFeedback(fetchAuthorized, endpoint, feedback);
        setView((state) => state.id === key && state.seenSnapshot && state.feedback
          ? { ...state, feedback: [...state.feedback.filter((entry) => entry.messageId !== saved.messageId), saved], feedbackFailure: undefined } : state);
      } catch {
        setView((state) => state.id === key && state.seenSnapshot
          ? { ...state, feedbackFailure: "Feedback was not confirmed. Try the rating again." } : state);
      }
    });
    feedbackWrites.current.set(key, pending);
    void pending.finally(() => {
      if (feedbackWrites.current.get(key) === pending) feedbackWrites.current.delete(key);
    });
  }

  /** Everything the owner sends into this chat goes through here. A line that is receiving the employee's work brings this
   * answer too; otherwise it comes back on the request itself. `taken` says whether the saved chat shows it was taken up. */
  const sending = (taken?: (history: ConversationHistory) => boolean, shown = false): BrowserFetch => async (url, init) => {
    const here = observer.current, receiving = !!here?.receiving();
    const before = history.latestTurn?.id;
    let answer: Answer | undefined;
    const follow = (accepted: boolean) => {
      if (observer.current?.key !== key) answer?.close();
      // Without `taken` the running turn itself waits for this, and goes on.
      else if (!receiving || taken) observer.current.follow({ accepted, taken: taken ?? (saved => saved.latestTurn?.id !== before) }, accepted && shown, answer);
    };
    if (here && !receiving) here.carrying++;
    try {
      const response = await (receiving ? fetchAuthorized : onOneConnection(fetchAuthorized, line => { answer = line; }, paging.current.oldest))(url, init)
        .finally(() => { if (here && !receiving) here.carrying--; });
      // A lost reply says nothing about what it sent, so the chat listens for the work either way and never sends again by itself.
      if (response.ok || await appFailed(response)) follow(response.ok);
      else reconcile.current?.();
      return response;
    } catch (error) {
      follow(false);
      throw error;
    }
  };
  const messageTaken = (content: ConversationInput["content"]) => {
    const known = new Set(history.items.map(item => item.id));
    return (saved: ConversationHistory) => {
      const echo = matchingNativeInput(saved, known, content);
      return !!echo && saved.items.some(item => item.id === echo && item.turn_id === saved.latestTurn?.id);
    };
  };
  const answerTaken = (callId: string) => (saved: ConversationHistory) =>
    saved.items.some(item => "call_id" in item && item.call_id === callId && "output" in item && item.output !== undefined);

  async function submit(work: () => Promise<void>) {
    try {
      await work();
      report(null);
    } catch (error) {
      report(error instanceof MessageNotSentError ? error.message : "The submission was not confirmed. Check saved history or retry the original submission.");
      throw error;
    } finally {
      setView((state) => state.id === key ? { ...state, unconfirmed: pendingSubmissions(endpoint, window.sessionStorage) } : state);
    }
  }

  const send = (content: ConversationInput["content"]) =>
    submit(() => submitConversationInput((url, init) => sending(messageTaken(content), true)(url, {
      ...init, headers: { ...init?.headers, ...(options.employeeId ? { "X-AICafe-Employee-Id": options.employeeId } : {}) },
    }), endpoint, content, window.sessionStorage, options.documentTool?.()));

  // A step on the computer can also be committed before a transport failure.
  const postAction: BrowserFetch = (url, init) =>
    fetchAuthorized(url, init).finally(() => reconcile.current?.());

  /** Every answer the owner gives here goes through this, so every other page knows of it as it is sent. */
  const answering = <T,>(request: string, sending: Promise<T>, ended: (result: T) => boolean = () => true) => {
    options.onAnswer?.(request, history, sending.then(ended));
    return sending;
  };

  async function answerPrompt(callId: string, output: unknown) {
    const call = history.items.find((item) => item.type === "function_call" && item.call_id === callId);
    const open = call && !options.heldPrompts?.has(callId) && (openOwnerRequests(history).some(item => item.call_id === callId && item.turn_id === call.turn_id) || pendingPreview(call, history.activeTurnId));
    if (!call || !open) throw new Error("This question is no longer waiting for an answer.");
    const response = await postNativeToolResult(sending(answerTaken(callId), true), endpoint, callId, {turn_id:call.turn_id, asked:"asked" in call ? call.asked : undefined}, output);
    if (!response.ok) {
      const reason = (await response.json().catch(() => null) as { error?: string } | null)?.error ?? "Your answer was not confirmed. Try again.";
      report(reason);
      throw new Error(reason);
    }
    setAnsweredPrompts((answered) => ({ ...answered, [callId]: output }));
  }

  const extras = {
    id: id ?? scope,
    delivery: !nativeUserArrived && submitting ? "Sending…" : visible.preview ? "Checking for updates…" : undefined,
    failure,
    reconnecting: visible.reconnecting === true,
    connectionIssue: visible.connectionIssue,
    feedbackFailure: visible.feedbackFailure,
    widgetFailure: visible.widgetFailure,
    earlierFailure: visible.earlierFailure,
    expiredInput: visible.unconfirmed.some(input => !canRetry(input)),
    unconfirmed: visible.unconfirmed.filter(input => canRetry(input)).map(({ key: input }) => input),
    retryInput: (input: string) => submit(() => retryConversationInput(sending(messageTaken(visible.unconfirmed.find(({ key: sent }) => sent === input)?.content ?? []), true), endpoint, input, window.sessionStorage)),
    artifacts: history.artifacts,
    history,
    connected,
    desktop: async (action: Record<string, unknown>, callId?: string, signal?: AbortSignal) => {
      const ends = endsRequest(action), sending = postComputer(ends ? postAction : fetchAuthorized, endpoint, action, callId, signal);
      return ends && callId ? answering("desktop:" + callId, sending, endedRequest) : sending;
    },
  };

  // The native external store renders the host message array. Keep the local
  // row outside provider history, with the upstream optimistic metadata.
  const conversionCache = useMemo(() => unstable_createExternalMessageConversionCache(), [id]);
  const messages = useMemo(() => [...(id ? toAssistantMessages(displayed, answeredApprovals, answeredPrompts, visible.feedback, visible.widgetSnapshots ?? null, conversionCache, options.heldPrompts).map(message => {
      if (message.role !== "user" || !message.id) return message;
      const alias = message.id === echoedId ? pending?.id : ids[message.id];
      return alias ? { ...message, id: alias } : message;
    }) : []), ...(pending && !nativeUserArrived ? [fromThreadMessageLike(pending.message,pending.id,{type:"complete",reason:"unknown"})] : [])],
    [id, displayed, answeredApprovals, answeredPrompts, visible.feedback, visible.widgetSnapshots, echoedId, pending, ids, nativeUserArrived, conversionCache, options.heldPrompts]);
  const runtime = useExternalStoreRuntime({
    onRefetchThread: refetch,
    hasEarlier: !!history.page?.hasEarlier,
    onLoadEarlier: async () => {
      const before = history.page?.oldest;
      if (!active || !before || !history.page?.hasEarlier || paging.current.earlier) return;
      await new Promise<void>(done => {
        paging.current.earlier = { before, done };
        setRestart(value => value + 1);
      });
    },
    messages,
    isLoading: !!id && active && !pending && !visible.preview && !visible.seenSnapshot && !failure && !visible.reconnecting,
    // ExternalStore owns the pending assistant placeholder and progress UI.
    // A dispatched POST is real pending delivery, not an accepted native turn.
    // Keep that placeholder until the native user input arrives, so a new
    // conversation's first snapshot does not blank the reply in between.
    // Never expose a session-wide cancel for an unacknowledged submission.
    isRunning: submitting || (!!pending && !nativeUserArrived) || (!!id && expected === key) || (!!id && nativeTurnRunning(history)),
    extras,
    // A conversation on OpenAI's retired computer is read-only; the thread says how to continue.
    isDisabled: options.disabled || !!history.retired,
    isSendDisabled: (!!id && !connected) || submitting || (!!pending && !nativeUserArrived),
    activeRunId: history.activeTurnId,
    // Use Assistant UI's own frontend invocation tracker. Only the exact
    // provider function call may execute locally; MCP/backend calls never do.
    unstable_enableToolInvocations: !!id && active && connected && !options.disabled,
    unstable_isClientToolCall: part => isBrowserPresentationTool(part.toolName) &&
      history.items.some(item => item.type === "function_call" && item.name === part.toolName &&
        item.call_id === part.toolCallId && pendingPreview(item, history.activeTurnId)),
    adapters: {
      ...adapters,
      ...(id && visible.feedback !== undefined ? {
        feedback: { submit: ({ message, type, comment }) => {
          const messageId = message.metadata.custom.feedbackItemId;
          if (message.role !== "assistant" || message.status.type !== "complete" || typeof messageId !== "string") return;
          saveFeedback({ messageId, rating: type, ...(comment ? { comment } : {}) });
        } },
      } : {}),
    },
    onNew: async (message) => {
      const content = conversationInput(message);
      const files = workspaceDocumentFiles(message.attachments);
      if (!content.length) return;
      // Only ordinary text needs this host projection. The native composer
      // already projects attachments in preparation/in transit.
      const optimisticId = "local:" + crypto.randomUUID();
      const echo = !message.attachments?.length ? { scope, id: optimisticId, content, known: new Set(history.items.map(item => item.id)), message: { ...userMessage({type:"message",id:optimisticId,turn_id:"",role:"user",phase:null,status:"in_progress",content}), metadata: { ...message.metadata, isOptimistic:true } } as ThreadMessageLike } : null;
      if (echo) setOutgoing(echo);
      setSubmitting(true);
      try {
        if (!id) {
          report(null);
          if (!options.start) throw new MessageNotSentError("Choose a conversation first.");
          await options.start(content, files.length ? files : undefined);
        } else {
          // The file reaches the café computer's uploads folder before the employee is told its path.
          for (const file of files) {
            const result = await fetchAuthorized(endpoint + "/desktop", { method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: { type: "upload", path: "uploads/" + file.name, data: await fileBase64(file) } }) });
            const saved = result.ok ? await result.json().catch(() => undefined) as { path?: string } | undefined : undefined;
            if (!saved?.path) throw new MessageNotSentError("The file could not be saved on the café computer. Start the computer and retry.");
          }
          await send(content);
        }
      } catch (error) {
        if (!id && error instanceof MessageNotSentError) report(error.message);
        if (echo) setOutgoing(current => current === echo ? null : current);
        throw error;
      } finally {
        setSubmitting(false);
      }
    },
    ...((id && nativeTurnRunning(history)) ? { onCancel: async () => {
      const response = await fetchAuthorized(endpoint + "/cancel", { method: "POST" });
      if (!response.ok) report("Cancellation was not confirmed. Check current work before trying again.");
    } } : {}),
    // An employee's `prompt_user` call is answered through Assistant UI's tool result, sent as the native tool result.
    unstable_onRecordToolInteraction: async ({toolCallId,interaction}) => {
      if(!id || !visible.widgetSnapshots || visible.widgetFailure) throw new Error("Widget state is unavailable.");
      if(interaction.type!=="action" || !["widgetState","setState"].includes(String(interaction.payload.type))) throw new Error("Unsupported widget interaction.");
      try {
        const response=await fetchAuthorized(endpoint+"/widget-interactions",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({toolCallId,interaction})});
        if(!response.ok) throw new Error("Widget settings could not be saved.");
        const saved=await response.json() as WidgetSnapshot;
        setView(state=>state.id===key&&state.widgetSnapshots?{...state,widgetSnapshots:[...state.widgetSnapshots.filter(s=>s.toolCallId!==toolCallId),saved]}:state);
      } catch(error) {
        setView(state=>state.id===key?{...state,widgetFailure:"Widget settings could not be saved. Reopen the conversation before retrying."}:state);
        throw error;
      }
    },
    // Browser presentation tools (previews, document drafts) return their result while their turn is live.
    onAddToolResult: async ({ toolCallId, result }) => {
      await answerPrompt(toolCallId, result);
    },
    // Owner questions return the owner's answers as the call's native result; native MCP approvals and routine
    // requests are decided in place. The runtime keeps the controls retryable on failure.
    onRespondToToolApproval: ({ approvalId, approved, optionId, text, answers, reason }) => answering(approvalId, (async () => {
      if (approvalId.startsWith("prompt:")) {
        const callId = approvalId.slice("prompt:".length);
        const call = history.items.find((item) => item.type === "function_call" && item.call_id === callId);
        await answerPrompt(callId, promptAnswer(call && "arguments" in call ? call.arguments : undefined, { approved, optionId, text, answers }));
        return;
      }
      const call = openOwnerRequests(history).find(item => ownerRequestApproval(item)?.id === approvalId);
      await postApproval(sending(call && answerTaken(call.call_id)), endpoint, approvalId, { approved, reason, text });
      setAnsweredApprovals((answered) => ({ ...answered, [approvalId]: approved }));
    })()),
  });

  return { runtime, view: extras };
}

export type ManagedConversation = ReturnType<typeof useManagedConversation>["view"];
