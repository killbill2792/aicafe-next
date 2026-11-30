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
      /** The identity the `present` tool assigned, read from its native output. */
      reference?: string;
    }
  | {
      /** A step of the employee's native work: reasoning, a tool call, a search, a command or a colleague call.
       * Only a short label is exposed; tool arguments, outputs and raw content stay server-side. */
      type: "work";
      id: string;
      turn_id: string;
      kind: WorkKind;
      label: string;
      status: "in_progress" | "completed" | "failed";
    };

export type WorkKind = "reasoning" | "tool" | "search" | "command" | "colleague";

/** A native request for the owner to approve a tool call before the employee continues. */
export type ConversationApproval = {
  id: string;
  turnId: string;
  tool: string | null;
  server: string;
  message: string;
};

export type ApprovalDecision = "approve" | "deny";

export type ConversationArtifact = { id: string; turnId: string; name: string; size: number };

export type ConversationHistory = {
  status: "idle" | "in_progress" | "requires_action" | "failed" | "budget_reached";
  activeTurnId?: string;
  items: ConversationItem[];
  artifacts: ConversationArtifact[];
  /** Approval requests the session is waiting on. */
  approvals?: ConversationApproval[];
  /** Required actions of a kind the owner can't answer from this app; the session waits on them. */
  unsupportedActions?: number;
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
  choice: "Ask the owner to decide. props: { question: string; detail?: string; options: Array<{ label: string; value?: string }> }. The owner's answer returns as an owner interaction.",
  draft: "A message or email you prepared for the owner to review before it is sent. props: { channel: string; to: string; subject?: string; body: string }. Approval, including any edits, returns as an owner interaction.",
  resolved: "Tell the owner's client that a choice or draft you presented earlier in this conversation no longer waits for them, for example because the owner answered it in the conversation or you withdrew it. Only you decide this; a question or an unrelated reply does not settle a decision. props: { reference: string (the reference returned when you presented it); outcome: string }.",
  chart: "Compare or trend numbers. props: { title: string; subtitle?: string; kind?: \"bar\" | \"line\"; categories: string[]; series: Array<{ name: string; values: number[] }>; unit?: string }.",
  table: "Rows the owner can scan. props: { title?: string; columns: string[]; rows: Array<Array<string | number>> }.",
  document: "A longer report the owner can open beside the conversation. props: { title: string; byline?: string; markdown: string }.",
} as const;
export type PresentationComponent = keyof typeof presentationCatalog;

/** A new identity for something an employee presents. */
export function presentationReference() {
  return crypto.randomUUID();
}

/** Reads the identity the `present` tool assigned from its native output, in whatever form the provider stored it. */
export function readPresentationReference(output: unknown): string | undefined {
  const text = typeof output === "string" ? output : output == null ? "" : JSON.stringify(output);
  // Escaping depends on how many times the provider serialized the result; a UUID never contains a backslash.
  return /"reference"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i.exec(text.replace(/\\/g, ""))?.[1];
}

/** An owner's response to a presented component, sent as conversation input. */
export type OwnerInteraction = {
  presentation: string;
  component: string;
  action: string;
  label?: string;
  value?: unknown;
};
export const ownerInteractionPrefix = "Owner interaction: ";
