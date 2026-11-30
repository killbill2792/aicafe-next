import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { bearer, failure, noCache } from "./http";
import { AccessError, configuredWorkforce } from "./workforce";

const removedMembership = z.object({
  type: z.enum(["UPDATE", "DELETE"]), schema: z.literal("public"), table: z.literal("memberships"),
  queue_id: z.string().regex(/^[1-9][0-9]{0,18}$/),
  old_record: z.object({ business_id: z.uuid(), user_id: z.uuid(), role: z.literal("owner"), can_see_profit: z.literal(true) }),
});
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
      const event = await workforce.agents.unwrapWebhook(payload, request.headers, secret).catch(() => {
        throw new AccessError(401, "OpenAI webhook rejected.");
      });
      if (event?.type === "agent.session.in_progress" || event?.type === "agent.session.action_required") {
        if (!event.data?.id) throw new AccessError(400, "OpenAI session ID is missing.");
        settled = await workforce.stopRevokedNativeSession(event.data.id);
      }
    } else {
      if (!timingSafeEqual(digest(bearer(request)), digest(secret))) throw new AccessError(401, "Membership webhook authorization rejected.");
      const event = removedMembership.safeParse(await request.json().catch(() => null));
      if (!event.success) throw new AccessError(400, "Invalid membership event.");
      const { queue_id, old_record } = event.data;
      const owner = { businessId: old_record.business_id, userId: old_record.user_id };
      settled = await workforce.stopRevokedOwner(owner);
      if (settled) await workforce.store.acknowledgeMembershipRevocation(owner, queue_id);
    }
    // Preserve native delivery failure while OpenAI has not confirmed cleanup.
    return new Response(null, { status: settled ? 204 : 503, headers: noCache });
  } catch (error) {
    return failure(error);
  }
}
