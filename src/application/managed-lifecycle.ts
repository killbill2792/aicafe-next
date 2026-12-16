import { createHash, timingSafeEqual } from "node:crypto";
import type { Owner } from "../business/workforce-store";
import { z } from "zod";
import { bearer, failure, noCache } from "./http";
import { AccessError, configuredWorkforce } from "./workforce";

const digest = (value: string) => createHash("sha256").update(value).digest();

export async function managedLifecycleRequest(request: Request, source: string) {
  try {
    if (source !== "openai" && source !== "supabase") throw new AccessError(404, "Lifecycle source unavailable.");
    let settled = true;
    if (source === "openai") {
      if (request.method !== "POST") throw new AccessError(405, "Method unavailable.");
      const secret = process.env.OPENAI_WEBHOOK_SECRET;
      if (!secret) throw new AccessError(503, "Lifecycle delivery is being configured.");
      const { workforce } = configuredWorkforce();
      const payload = await request.text();
      const event = await workforce.agents.unwrapWebhook(payload, request.headers, secret).catch(() => {
        throw new AccessError(401, "OpenAI webhook rejected.");
      });
      let changedOwner: Owner | undefined;
      // Cancel acceptance is asynchronous. The same existing authority/stop
      // reconciliation must also run after the provider settles the turn.
      // An active authorized employee is a no-op in stopRevokedNativeSession.
      if (event?.type === "agent.session.in_progress" || event?.type === "agent.session.action_required" ||
          event?.type === "agent.session.idle" || event?.type === "agent.session.failed") {
        if (!event.data?.id) throw new AccessError(400, "OpenAI session ID is missing.");
        settled = await workforce.stopRevokedNativeSession(event.data.id, owner => { changedOwner = owner; });
        if (settled) settled = await workforce.reconcileGoogleNativeSession(event.data.id);
      }
      if (settled && (event?.type === "agent.session.action_required" || event?.type === "agent.session.idle" || event?.type === "agent.session.failed")) {
        if (!event.data?.id) throw new AccessError(400, "OpenAI session ID is missing.");
        settled = await workforce.reconcileHostedTask(event.data.id);
        if (settled && event.type === "agent.session.action_required") settled = await workforce.reconcileRoutineAction(event.data.id);
        // A settled run's unanswered owner questions are recorded on the owner's account (held when nothing has changed).
        if (settled && event.type === "agent.session.idle") settled = await workforce.recordOwnerQuestions(event.data.id, true);
        if (settled && event.type === "agent.session.idle") settled = await workforce.reconcileColleagueMessages({targetSessionId:event.data.id});
        // After any message delivery above (which makes the session busy again), a settled run hands over.
        if (settled && (event.type === "agent.session.idle" || event.type === "agent.session.failed")) settled = await workforce.renewStandingWork(event.data.id);
      }
      if (changedOwner) await workforce.signalActivity(changedOwner, event.id ?? request.headers.get("webhook-id") ?? undefined);
    } else {
      // Vercel Cron makes an authenticated GET. PGMQ leases and acknowledges
      // the durable events directly; no database HTTP queue or bearer exists.
      if (request.method !== "GET") throw new AccessError(405, "Method unavailable.");
      const secret = process.env.CRON_SECRET;
      if (!secret) throw new AccessError(503, "Lifecycle delivery is being configured.");
      if (!timingSafeEqual(digest(bearer(request)), digest(secret))) throw new AccessError(401, "Cron authorization rejected.");
      const { workforce } = configuredWorkforce();
      const claims = await workforce.store.claimMembershipRevocations();
      const outcomes = await Promise.allSettled(claims.map(async (claim) => {
        // This claim came from the private native queue, not an HTTP body.
        const owner = { businessId: z.uuid().parse(claim.business_id), userId: z.uuid().parse(claim.owner_id) };
        if (!await workforce.stopRevokedOwner(owner)) return false;
        await workforce.store.acknowledgeMembershipRevocation(owner, claim.receipt);
        return true;
      }));
      const messagesSettled = await workforce.reconcileColleagueMessages();
      // Only the canonical production deployment may upgrade its configured café.
      const business = z.uuid().safeParse(process.env.CAFE_BUSINESS_ID);
      const revisionsSettled = process.env.VERCEL_ENV !== "production" || process.env.VERCEL_GIT_COMMIT_REF !== "main"
        || !business.success || await workforce.reconcileStandingRevisions(business.data);
      settled = revisionsSettled && messagesSettled && outcomes.every((outcome) => outcome.status === "fulfilled" && outcome.value);
    }
    return new Response(null, { status: settled ? 204 : 503, headers: noCache });
  } catch (error) {
    return failure(error);
  }
}
