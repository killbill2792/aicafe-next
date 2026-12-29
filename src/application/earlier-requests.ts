import { v5 as uuidv5 } from "uuid";

/**
 * Requests saved before every action used one form (`request_action`, docs/owner-requests.md). Employees no longer make
 * them. One that was still waiting keeps the approval ID and the receipt it had, so it can be answered on the same card and
 * nothing it already did is done again.
 */
type Asked = { name?: string | null; turn_id: string; call_id: string; arguments: Record<string, unknown> };
type Earlier = {
  /** The same request in today's form. */
  request(args: Record<string, unknown>): Record<string, unknown>;
  /** The account the draft was written for. */
  account?(args: Record<string, unknown>): unknown;
  id(call: Asked): string;
  key(call: Asked, sessionId: string): string;
  /** What its receipt was made from, for a yes and for a no, so an answer given then still counts. */
  receipt(asked: Answered): unknown;
  /** What the employee was told these results mean. */
  words: { done: string; declined: string };
};
type Plan = { id: string; revision: number };
type Answered = { yes: boolean; approvalId: string; details: Record<string, unknown>; decision?: Plan | undefined; linkedPlan?: Plan | undefined };
const fields = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
const version = (value: unknown) => uuidv5(JSON.stringify(value), uuidv5.URL);
const given = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

const earlier: Readonly<Record<string, Earlier>> = {
  request_routine: {
    request: args => { const { type: _type, ...details } = fields(args.schedule ?? args); return { action: "add_routine", services: ["aicafe"], details }; },
    id: call => ["routine", call.turn_id, call.call_id].join(":"),
    key: (call, session) => ["routine", session, call.turn_id, call.call_id].join(":"),
    receipt: ({ yes, details: { instructions, name, expression, timezone } }) => [...(yes ? [] : ["declined"]), { type: "periodic", name, expression, timezone }, instructions],
    words: { done: "created", declined: "declined" },
  },
  send_email: {
    request: ({ decision, ...details }) => given({ action: "send_email", services: ["gmail"], decision, details }),
    id: ({ turn_id, call_id, arguments: args }) => ["email", turn_id, call_id, version([args.to, args.cc, args.subject, args.body,
      ...(args.decision === undefined ? [] : [args.decision]), ...(args.purpose === undefined ? [] : [args.purpose])])].join(":"),
    key: (call, session) => ["email", session, call.turn_id, call.call_id].join(":"),
    receipt: ({ yes, details: { purpose, to, cc, subject, body }, decision, linkedPlan }) =>
      [yes ? "send" : "discard", { ...given({ purpose, decision, to, cc, subject, body }), ...(linkedPlan ? { decision: linkedPlan } : {}) }],
    words: { done: "sent", declined: "discarded" },
  },
  request_instagram: {
    request: ({ accountId: _account, content, ...rest }) => {
      const { type, imageId, caption, mediaId, commentId, message } = fields(content);
      return { ...rest, services: ["instagram"], ...(type === "reply" ? { action: "reply", details: given({ postId: mediaId, commentId, text: message }) }
        : { action: "post", details: given({ photos: imageId === undefined ? undefined : [imageId], text: caption }) }) };
    },
    account: args => args.accountId,
    id: call => ["publication", call.turn_id, call.call_id, version(call.arguments)].join(":"),
    key: (call, session) => ["publication", session, call.turn_id, call.call_id].join(":"),
    receipt: ({ yes, approvalId, linkedPlan }) => [yes, approvalId, ...(linkedPlan ? [linkedPlan] : [])],
    words: { done: "sent", declined: "discarded" },
  },
};
export const earlierTools: readonly string[] = Object.keys(earlier);
export const earlierRequest = (tool: string | null | undefined) => tool && Object.hasOwn(earlier, tool) ? earlier[tool] : undefined;
/** Receipts from then are kept under these kinds, each with the ID it would have now. */
export const earlierReceiptKinds = ["email", "publication", "routine"] as const;
