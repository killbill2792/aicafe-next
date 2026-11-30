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
      type: "presentation";
      id: string;
      turn_id: string;
      content: { component: string; props: Record<string, unknown>; fallback: string };
    };

export type ConversationArtifact = { id: string; turnId: string; name: string; size: number };

export type ConversationHistory = {
  status: "idle" | "in_progress" | "requires_action" | "failed" | "budget_reached";
  activeTurnId?: string;
  items: ConversationItem[];
  artifacts: ConversationArtifact[];
};

export type ConversationEvent =
  | { type: "aicafe.session.snapshot"; history: ConversationHistory }
  | { type: "aicafe.stream.interrupted" }
  | { type: "aicafe.stream.access_revoked"; status: 401 | 403 }
  | { type: "agent.session.turn.item.added" | "agent.session.turn.item.done"; item: ConversationItem }
  | {
      type: "agent.session.turn.output_text.delta" | "agent.session.turn.output_text.done";
      item_id: string;
      turn_id: string;
      content_index: number;
      text: string;
    }
  | { type: "agent.session.turn.in_progress"; turn_id: string }
  | { type: "agent.session.idle" | "agent.session.failed" };

export type ConversationInput = {
  key: string;
  content: Array<
    { type: "input_text"; text: string } | { type: "input_image"; image_url: string }
  >;
};

/**
 * Structured components the owner's client renders from the `present` tool.
 * Employees choose whether and when to use them; any other component name
 * still reaches the owner as its readable fallback text.
 */
export const presentationCatalog = {
  choice: "Ask the owner to decide. props: { question: string; detail?: string; options: Array<{ label: string; value?: string }>; key?: string }. The owner's answer returns as an owner interaction. Give a key, unique in this conversation, if the decision might be settled another way.",
  draft: "A message or email you prepared for the owner to review before it is sent. props: { channel: string; to: string; subject?: string; body: string; key?: string }. Approval, including any edits, returns as an owner interaction. Give a key, unique in this conversation, if the draft might be settled another way.",
  resolved: "Tell the owner's client that a choice or draft you presented earlier in this conversation no longer waits for them, for example because the owner answered it in the conversation or you withdrew it. Only you decide this; a question or an unrelated reply does not settle a decision. props: { key: string; outcome: string }.",
  chart: "Compare or trend numbers. props: { title: string; subtitle?: string; kind?: \"bar\" | \"line\"; categories: string[]; series: Array<{ name: string; values: number[] }>; unit?: string }.",
  table: "Rows the owner can scan. props: { title?: string; columns: string[]; rows: Array<Array<string | number>> }.",
  document: "A longer report the owner can open beside the conversation. props: { title: string; byline?: string; markdown: string }.",
} as const;
export type PresentationComponent = keyof typeof presentationCatalog;

/** An owner's response to a presented component, sent as conversation input. */
export type OwnerInteraction = {
  presentation: string;
  component: string;
  action: string;
  label?: string;
  value?: unknown;
};
export const ownerInteractionPrefix = "Owner interaction: ";
