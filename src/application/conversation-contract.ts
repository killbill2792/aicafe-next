export type MessagePart =
  | { type: "input_text" | "output_text"; text: string }
  | { type: "input_image"; image_url: string };

export type ConversationItem =
  | {
      type: "message";
      id: string;
      turn_id: string;
      role: "user" | "assistant";
      status: "in_progress" | "completed" | "incomplete";
      content: MessagePart[];
      phase: "commentary" | "final_answer" | null;
    }
  | {
      /** An employee's Assistant UI generative UI call: `present` shows a composed UI, `prompt_user` asks the owner
       * through one. `id` is the native call ID; `result` is the native tool result (for `prompt_user`, the owner's
       * answer), absent while the owner hasn't answered. */
      type: "tool_call";
      id: string;
      turn_id: string;
      name: GenerativeToolName;
      arguments: Record<string, unknown>;
      status: "in_progress" | "completed" | "incomplete";
      result?: unknown;
    };

export type GenerativeToolName = "present" | "prompt_user";

export type ConversationArtifact = { id: string; turnId: string; name: string; size: number };

export type ConversationTurn = {
  id: string;
  status: "queued" | "in_progress" | "waiting" | "completed" | "failed" | "cancelled";
};

export type ConversationApproval = {
  id: string;
  turnId: string;
  tool: string | null;
  server: string;
  message: string;
};

export type ApprovalDecision = "approve" | "deny" | "cancel";

export type ConversationHistory = {
  status: "idle" | "in_progress" | "requires_action" | "failed" | "budget_reached";
  activeTurnId?: string;
  latestTurn?: ConversationTurn;
  approvals?: ConversationApproval[];
  unsupportedActions?: number;
  items: ConversationItem[];
  artifacts: ConversationArtifact[];
};

export type ConversationEvent =
  | { type: "aicafe.session.snapshot"; history: ConversationHistory }
  | { type: "aicafe.stream.interrupted" }
  | { type: "aicafe.stream.access_revoked"; status: 401 | 403 }
  | { type: "agent.session.turn.item.added" | "agent.session.turn.item.done"; item: ConversationItem }
  | {
      type: "agent.session.turn.output_text.delta" | "agent.session.turn.output_text.done" | "aicafe.session.saved_text";
      item_id: string;
      turn_id: string;
      content_index: number;
      text: string;
    }
  | { type: "agent.session.turn.in_progress"; turn_id: string }
  | { type: "agent.session.turn.completed" | "agent.session.turn.failed" | "agent.session.turn.cancelled"; turn: ConversationTurn }
  | { type: "agent.session.requires_action"; approvals: ConversationApproval[]; unsupportedActions: number }
  | { type: "agent.session.idle" | "agent.session.failed" | "agent.session.budget_reached" };

export type ConversationInput = {
  key: string;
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
};

export type ConversationThreadPage = { conversations: ConversationThread[]; nextCursor?: string };
export type ConversationThreadChange = { title?: string; status?: "regular" | "archived" };
export type ConversationFeedback = { messageId: string; rating: "positive" | "negative"; comment?: string | null };
