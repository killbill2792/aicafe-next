import { z } from "zod";

// One schedule contract for the existing owner route and native required actions.
const text = z.string().trim().min(1);
const once = z.object({ type: z.literal("once"), name: text, run_at: z.number().int().positive(), instructions: text });
const periodic = z.object({ type: z.literal("periodic"), name: text, expression: text, timezone: text, instructions: text });
export const routine = z.discriminatedUnion("type", [once, periodic]);
const operations = [
  z.object({ operation: z.literal("list") }),
  z.object({ operation: z.literal("stop"), id: text }),
  z.object({ operation: z.literal("reschedule"), id: text, run_at: z.number().int().positive() }),
] as const;
const routineAction = z.object({ action: z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), schedule: routine }), ...operations,
]) });
const delegatedAction = z.object({ action: z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), schedule: once }), ...operations,
]) });
export const routineToolName = "manage_routine";

export function routineFunctions(metadata: Record<string, string>) {
  if (!["conversation", "work", "peer"].includes(metadata.kind)) return [];
  const conversation = metadata.kind === "conversation";
  return [{
    type: "function" as const, name: routineToolName, async: false, defer_loading: true,
    description: "Manage native scheduled follow-ups for your delegated work. List your routines, stop a completed routine, or reschedule an active one-time follow-up without changing its objective. Create one-time follow-ups independently when warranted. "
      + (conversation ? "A new recurring commitment waits for the owner's explicit approval." : "Discuss new recurring commitments with the owner rather than activating them in background work."),
    parameters: z.toJSONSchema(conversation ? routineAction : delegatedAction),
  }];
}

export function parseRoutineAction(value: unknown) {
  try { return routineAction.safeParse(typeof value === "string" ? JSON.parse(value) : value); }
  catch { return routineAction.safeParse(null); }
}

export function routineApprovalId(turnId: string, callId: string) {
  return "routine:" + turnId + ":" + callId;
}
