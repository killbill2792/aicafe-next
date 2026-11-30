import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { bearer, failure, noCache } from "./http";
import { AccessError, configuredWorkforce } from "./workforce";

const removedMembership = z.object({
  type: z.enum(["UPDATE", "DELETE"]), schema: z.literal("public"), table: z.literal("memberships"),
  old_record: z.object({ business_id: z.uuid(), user_id: z.uuid(), role: z.string(), can_see_profit: z.boolean() }),
});
const nativeSessionEvent = z.object({ type: z.string(), data: z.object({ id: z.string().min(1) }) });
const digest = (value: string) => createHash("sha256").update(value).digest();

export async function managedLifecycleRequest(request: Request, source: string) {
  try {
    if (source !== "openai" && source !== "supabase") throw new AccessError(404, "Lifecycle source unavailable.");
    const secret = source === "openai" ? process.env.OPENAI_WEBHOOK_SECRET : process.env.AICAFE_MEMBERSHIP_WEBHOOK_SECRET;
    if (!secret) throw new AccessError(503, "Lifecycle delivery is being configured.");
    const { workforce } = configuredWorkforce();
    let settled = true;
    if (source === "openai") {
      const payload = await request.text();
      try {
        await workforce.agents.verifyWebhook(payload, request.headers, secret);
      } catch {
        throw new AccessError(401, "OpenAI webhook signature rejected.");
      }
      const event = nativeSessionEvent.safeParse(JSON.parse(payload));
      if (!event.success) throw new AccessError(400, "Invalid OpenAI session event.");
      if (event.data.type === "agent.session.in_progress") settled = await workforce.stopRevokedNativeSession(event.data.data.id);
    } else {
      if (!timingSafeEqual(digest(bearer(request)), digest(secret))) throw new AccessError(401, "Membership webhook authorization rejected.");
      const event = removedMembership.safeParse(await request.json().catch(() => null));
      if (!event.success) throw new AccessError(400, "Invalid membership event.");
      const previous = event.data.old_record;
      if (previous.role === "owner" && previous.can_see_profit) {
        settled = await workforce.stopRevokedOwner({ businessId: previous.business_id, userId: previous.user_id });
      }
    }
    // Preserve native delivery failure while OpenAI has not confirmed cleanup.
    return new Response(null, { status: settled ? 204 : 503, headers: noCache });
  } catch (error) {
    return failure(error);
  }
}
