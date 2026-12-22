import {emailPurpose} from "./conversation-contract";
import { z } from "zod";

// Gmail sending is an owner request, like a recurring routine (docs/owner-requests.md): the employee
// proposes the email, the owner's Send press sends it with Gmail's native messages.send, Discard drops it.
const address = z.email();
export const emailRequest = z.object({
  purpose:emailPurpose.optional(),
  decision: z.object({id:z.uuid().toLowerCase(),revision:z.number().int().positive()}).optional(),
  to: z.array(address).min(1).describe("Recipient email addresses."),
  cc: z.array(address).optional().describe("Copied email addresses, if any."),
  subject: z.string().trim().min(1),
  body: z.string().trim().min(1).describe("The full message as plain text, signed as the owner wants it signed."),
}).strict();
export type EmailRequest = z.infer<typeof emailRequest>;
export const emailRequestToolName = "send_email";

export function emailFunctions(metadata: Record<string, string>) {
  if (metadata.kind !== "conversation" && metadata.kind !== "work") return [];
  return [{
    type: "function" as const, name: emailRequestToolName, async: true, defer_loading: true,
    description: "Propose an email to send from the owner's connected Gmail account. The owner sees the email on a card with Send and Discard, "
      + "which stays open until they decide; you can finish your reply meanwhile. Their decision arrives later as this tool's result: "
      + "the email was sent only when the result says sent.",
    parameters: z.toJSONSchema(emailRequest),
  }];
}

export { emailApprovalId } from "./conversation-contract";

export function parseEmailRequest(value: unknown) {
  try { return emailRequest.safeParse(typeof value === "string" ? JSON.parse(value) : value); }
  catch { return emailRequest.safeParse(null); }
}
