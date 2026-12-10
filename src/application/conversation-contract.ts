import type { AgentSessionItem, ComputerApprovalRequest, ComputerApprovalResponse } from "../ai/managed-agents";

export type MessagePart =
  | { type: "input_text" | "output_text"; text: string }
  | { type: "input_image"; image_url: string };

/** Owner-visible view of a verified native colleague delivery receipt. */
export type ConversationColleagueMessage = {
  messageId:string; senderId:string; senderName:string; recipientId:string; recipientName:string;
  message:string; replyTo?:string; status:"queued"|"submitted"|"delivered"|"rejected"|"uncertain"|"replied";
};

export type ConversationMessage = {
  type: "message";
  id: string;
  turn_id: string;
  role: "user" | "assistant";
  status: ItemStatus;
  content: MessagePart[];
  phase: "commentary" | "final_answer" | null;
  colleague?: ConversationColleagueMessage;
};

export type ConversationItem =
  | ConversationMessage
  | (Extract<AgentSessionItem, { type: "reasoning" }> & { status: ItemStatus })
  | NativeTraceItem;

type ItemStatus = "in_progress" | "completed" | "incomplete";
type NativeTrace = Exclude<AgentSessionItem, { type: "message" | "reasoning" | "function_call_output" }>;

/** Preserve native identities and fields at the owner boundary. Some provider
 * items contain private authentication or hosted execution material. */
export type NativeTraceItem = Pick<NativeTrace, "type" | "id" | "turn_id"> & {
  status: ItemStatus;
  name?: string | null;
  server_label?: string;
  call_id?: string;
  arguments?: Record<string, unknown>;
  output?: unknown;
  failed?: boolean;
  recipient_agent_id?: string;
  recipient_agent_ids?: string[];
  messages?: ConversationMessage[];
  colleague?: ConversationColleagueMessage;
} & Record<string, unknown>;

export type OwnerPrompt = NativeTraceItem & {
  type: "function_call";
  name: "prompt_user";
  call_id: string;
  arguments: Record<string, unknown>;
};

export type ConversationArtifact = { id: string; turnId: string; name: string; size: number; createdAt?: number };

/** Customer-safe error information supplied by OpenAI, without an error-code allowlist. */
export type NativeExecutionError = { code?: string | null; message: string; type?: string; param?: string | null };

export type ConversationTurn = {
  id: string;
  status: "queued" | "in_progress" | "waiting" | "completed" | "failed" | "cancelled";
  error?: NativeExecutionError;
};

export type ConversationApproval = {
  id: string;
  turnId: string;
  tool: string | null;
  server: string;
  message: string;
  arguments?: Record<string, unknown>;
  computerRequest?: ComputerApprovalRequest;
};

export type { ComputerApprovalResponse };
export type WorkspaceFile = { path: string; size: number };
export type WorkspaceFilePage = { files: WorkspaceFile[]; next?: string };

export type ApprovalDecision = "approve" | "deny" | "cancel";

export type ConversationHistory = {
  status: "idle" | "in_progress" | "requires_action" | "failed" | "budget_reached";
  activeTurnId?: string;
  environment?: { type: "openai_hosted"; desktop: boolean; status?: string; resetCount?: number };
  latestTurn?: ConversationTurn;
  /** Native turn ID → subagent ID, from the provider turn list and lifecycle events. */
  subagentTurns?: Record<string, string>;
  executionError?: NativeExecutionError;
  approvals?: ConversationApproval[];
  /** Native pending human function calls; absent only for historical async sessions. */
  promptActions?: { callId: string; turnId: string; arguments?: Record<string, unknown> }[];
  unsupportedActions?: number;
  /** Resource URIs discovered from the authorized native MCP tool catalog. */
  mcpApps?: Record<string,string>;
  items: ConversationItem[];
  artifacts: ConversationArtifact[];
};

/** Native required_actions is authoritative for blocking prompts. Older async sessions retain their original lifecycle. */
export function pendingPrompt(item: ConversationItem, activeTurnId: string | undefined, actions?: ConversationHistory["promptActions"]): item is OwnerPrompt {
  return item.type === "function_call" && item.name === "prompt_user"
    && !!item.call_id && !!item.arguments && item.output === undefined
    && (actions !== undefined ? actions.some(action => action.callId === item.call_id && action.turnId === item.turn_id) : item.status === "completed" && item.turn_id === activeTurnId);
}

/** Pure browser preview may return only while its native call is still live.
 * Async native tools do not block the employee when the owner is absent. */
export function isBrowserPresentationTool(name: string | null | undefined) {
  return name === "preview_widget" || name === "document_draft" || name === "update_document_draft";
}
export function pendingPreview(item: ConversationItem, activeTurnId: string | undefined): boolean {
  return item.type === "function_call" && isBrowserPresentationTool(item.name) &&
    item.status === "completed" && !!item.call_id && !!item.arguments &&
    item.output === undefined && item.turn_id === activeTurnId;
}

export type ConversationEvent =
  | { type: "aicafe.session.snapshot"; history: ConversationHistory }
  | { type: "aicafe.stream.interrupted" }
  | { type: "aicafe.stream.access_revoked"; status: 401 | 403 }
  | { type: "agent.session.turn.item.added"; item: ConversationItem | (Pick<Extract<AgentSessionItem, { type: "function_call_output" }>, "type" | "id" | "turn_id" | "call_id"> & { output: unknown; failed: boolean }) }
  | { type: "agent.session.turn.item.done"; item: ConversationItem }
  | {
      type: "agent.session.turn.output_text.delta" | "agent.session.turn.output_text.done" | "aicafe.session.saved_text";
      item_id: string;
      turn_id: string;
      content_index: number;
      text: string;
    }
  | { type: "agent.output.command_execution_output.delta"; item_id: string; turn_id: string; delta: string }
  | { type: "aicafe.environment.status"; status: string }
  | { type: "agent.session.environment.reset"; resetCount: number }
  | { type: "agent.session.turn.in_progress"; turn_id: string; subagent_id?: string }
  | { type: "agent.session.turn.completed" | "agent.session.turn.failed" | "agent.session.turn.cancelled"; turn: ConversationTurn; subagent_id?: string }
  | { type: "agent.session.requires_action"; approvals: ConversationApproval[]; unsupportedActions: number; promptActions?: ConversationHistory["promptActions"] }
  | { type: "agent.session.failed"; error?: NativeExecutionError }
  | { type: "error" | "agent.session.environment.failed"; error: NativeExecutionError }
  | { type: "agent.session.idle" | "agent.session.budget_reached" };

// The native Assistant UI-generated definition, not a second update schema.
export type FrontendDocumentTool = { name: "update_document_draft"; description: string; parameters: Record<string, unknown> };
export type ConversationInput = {
  key: string;
  documentTool?: FrontendDocumentTool;
  content: Array<
    { type: "input_text"; text: string } | { type: "input_image"; image_url: string }
  >;
};

/** Thread metadata is projected from native OpenAI sessions, never a second transcript store. */
export type ConversationThread = {
  id: string;
  title?: string;
  employee: { id: string; name: string; role: string };
  kind: "work" | "conversation";
  status: "regular" | "archived";
  lastActiveAt?: number;
};

export type ConversationThreadPage = { conversations: ConversationThread[]; nextCursor?: string };
export type ConversationThreadChange = { title?: string; status?: "regular" | "archived" };
export type ConversationFeedback = { messageId: string; rating: "positive" | "negative"; comment?: string | null };

// Owner UI state, not a provider message or a tool result. Store only the
// latest native interaction snapshot per tool call.
export type { WidgetInteraction, WidgetSnapshot } from "../business/workforce-store";
