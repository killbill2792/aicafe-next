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
    }
  | { type: "reasoning"; id: string; turn_id: string; status: "in_progress" | "completed" | "incomplete"; summary: string[] }
  | { type: "tool_status"; id: string; turn_id: string; status: "in_progress" | "completed" | "incomplete"; name: string };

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

/** Async questions are answerable while their provider turn is active, even before a blocking action exists. */
export function pendingPrompt(item: ConversationItem, activeTurnId: string | undefined): item is Extract<ConversationItem, { type: "tool_call" }> & { name: "prompt_user"; status: "completed"; result?: undefined } {
  return item.type === "tool_call" && item.name === "prompt_user" && item.status === "completed"
    && item.turn_id === activeTurnId && item.result === undefined;
}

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
