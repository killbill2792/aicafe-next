import { z } from "zod";

// One schedule contract for the existing owner route and native required actions.
const text = z.string().trim().min(1);
/** The longest name OpenAI accepts for an automation. */
export const routineNameLimit = 256;
const name = text.max(routineNameLimit);
const runAt = z.number().int().positive().describe("A future Unix timestamp in seconds (not milliseconds).");
const once = z.object({ type: z.literal("once"), name, run_at: runAt, instructions: text });
const periodic = z.object({ type: z.literal("periodic"), name, expression: text, timezone: text, instructions: text });
export const routine = z.discriminatedUnion("type", [once, periodic]);
const operations = [
  z.object({ operation: z.literal("list") }),
  z.object({ operation: z.literal("stop"), id: text }),
  z.object({ operation: z.literal("reschedule"), id: text, run_at: runAt }),
] as const;
// Agent-initiated follow-ups are one-time. A recurring routine needs the owner,
// so it is an owner request (`request_routine`), not a blocking tool action.
const routineAction = z.object({ action: z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), schedule: once.extend({
    decision: z.object({id:z.uuid().toLowerCase(),revision:z.number().int().positive()}).optional()
      .describe("Shared decision review, identified by its accepted revision"),
    // Existing sessions were issued the schema without purpose. Preserve signed retries.
    // The resolver checks new ambiguous creates against unresolved requests.
    purpose: z.enum(["scheduled_work","reply_check"]).optional().describe(
      "reply_check covers waiting for an in-app reply or repeating the same unresolved escalation. Replies arrive as events and no timer is created. scheduled_work is for an independent action or real business deadline requiring work even without a reply. A self-selected retry interval alone is not a deadline."),
  }) }), ...operations,
]) });
const routineRequest = z.object({ schedule: periodic });
export const routineToolName = "manage_routine";
export const routineRequestToolName = "request_routine";

export function routineFunctions(metadata: Record<string, string>) {
  if (!["conversation", "work"].includes(metadata.kind)) return [];
  const conversation = metadata.kind === "conversation";
  return [{
    type: "function" as const, name: routineToolName, async: false, defer_loading: true,
    description: "Manage native scheduled follow-ups for your delegated work. List your routines, create a one-time follow-up, stop a completed routine, or reschedule an active one-time follow-up without changing its objective. One-time follow-ups use native scheduling to wake the standing session at the due time. Checks due at the same instant for you share a single wake. In-app replies resume work directly. Schedule only independent work or a real deadline that requires action even without a reply. "
      + (conversation ? "Recurring routines are requested from the owner with request_routine." : "Background sessions support one-time follow-ups only; recurring creation is unavailable."),
    parameters: z.toJSONSchema(routineAction),
  }, ...(conversation ? [{
    type: "function" as const, name: routineRequestToolName, async: true, defer_loading: true,
    description: "Ask the owner to add a recurring routine. The owner sees an Add or Dismiss card that stays open until they decide; you can finish your reply meanwhile. Their decision arrives later as this tool's result: the routine exists only when the result status is created.",
    parameters: z.toJSONSchema(routineRequest),
  }] : [])];
}

export function parseRoutineAction(value: unknown) {
  try { return routineAction.safeParse(typeof value === "string" ? JSON.parse(value) : value); }
  catch { return routineAction.safeParse(null); }
}

export function parseRoutineRequest(value: unknown) {
  try { return routineRequest.safeParse(typeof value === "string" ? JSON.parse(value) : value); }
  catch { return routineRequest.safeParse(null); }
}

export { routineApprovalId } from "./conversation-contract";
