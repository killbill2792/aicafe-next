import { createHash, timingSafeEqual } from "node:crypto";
import type { Owner } from "../business/workforce-store";
import { z } from "zod";
import { bearer, failure, noCache } from "./http";
import { AccessError, configuredWorkforce, type Workforce } from "./workforce";
import { reconcileLiveToast } from "../integration/business-mcp";

const digest = (value: string) => createHash("sha256").update(value).digest();

const sessionEvents = new Set(["agent.session.created", "agent.session.in_progress",
  "agent.session.action_required", "agent.session.idle", "agent.session.failed"]);

async function reconcileDelivery(workforce: Workforce, { delivery, kind, session }: {
  delivery: string; kind: string; session: string;
}) {
  let owner: Owner | undefined;
  // Read current native state, including the stop path after an asynchronous
  // cancellation. Never take an owner or an instruction from the webhook.
  const stopped = await workforce.stopRevokedNativeSession(session, identified => { owner = identified; });
  if (owner) await workforce.signalActivity(owner, delivery, session);
  // Like learning below, a cost that could not be read never holds back work: the delivery is repeated.
  const metered = await workforce.recordSessionSpend(session).then(() => true, (error: unknown) => {
    console.warn("aicafe.spend.retry", { error: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
    return false;
  });
  return await followSession(workforce, kind, session, stopped) && metered;
}

async function followSession(workforce: Workforce, kind: string, session: string, stopped: boolean) {
  if (!stopped || kind === "agent.session.created") return stopped;
  if (!await workforce.reconcileGoogleNativeSession(session)) return false;
  if (kind === "agent.session.in_progress") return true;
  if (kind === "agent.session.action_required")
    return await workforce.reconcileRoutineAction(session) && workforce.reconcileSavedSignIn(session);
  if (kind === "agent.session.idle") {
    if (!await workforce.recordOwnerQuestions(session, true)) return false;
    if (!await workforce.reconcileColleagueMessages({ targetSessionId: session })) return false;
  }
  // Learning never holds back the employee's next work: if it fails, that work still goes on and the delivery is repeated.
  const learned = await workforce.learn(session).catch((error: unknown) => {
    console.warn("aicafe.learning.retry", { error: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
    return false;
  });
  return await workforce.renewStandingWork(session) && learned;
}

// The POST runs this after durable acceptance. Cron can reclaim an expired
// lease if the platform terminates the worker, including before it starts.
export async function drainSessionEvents(workforce: Workforce, delivery?: string) {
  const claims = await workforce.store.claimSessionEvents(delivery);
  const outcomes = await Promise.allSettled(claims.map(async ({ receipt, payload, attempt }) => {
    let settled = false;
    try {
      settled = await reconcileDelivery(workforce, payload);
      return settled;
    } finally {
      if (!settled) console.warn("aicafe.lifecycle.retry", { kind: payload.kind, attempt });
      await workforce.store.finishSessionEvent(receipt, payload.delivery, settled ? 0 : Math.min(300, 5 * 2 ** attempt));
    }
  }));
  return outcomes.every(outcome => outcome.status === "fulfilled" && outcome.value);
}

export async function managedLifecycleRequest(request: Request, source: string, schedule?: (task: () => Promise<void>) => void) {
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
      if (event && sessionEvents.has(event.type)) {
        const session = z.object({ id: z.string().min(1) }).safeParse(event.data);
        const delivery = event.id || request.headers.get("webhook-id");
        if (!session.success || !delivery) throw new AccessError(400, "OpenAI event identity is missing.");
        if (await workforce.store.enqueueSessionEvent(delivery, event.type, session.data.id)) {
          const drain = async () => {
            try { await drainSessionEvents(workforce, delivery); }
            catch { console.warn("aicafe.lifecycle.worker_unavailable"); }
          };
          if (schedule) schedule(drain);
          else await drain();
        }
      }
    } else {
      // Vercel Cron makes an authenticated GET. PGMQ leases and acknowledges
      // the durable events directly; no database HTTP queue or bearer exists.
      if (request.method !== "GET") throw new AccessError(405, "Method unavailable.");
      const secret = process.env.CRON_SECRET;
      if (!secret) throw new AccessError(503, "Lifecycle delivery is being configured.");
      if (!timingSafeEqual(digest(bearer(request)), digest(secret))) throw new AccessError(401, "Cron authorization rejected.");
      const { workforce } = configuredWorkforce();
      // A Toast connection is saved for 30 minutes on every instance. A disconnect, rotation or
      // location change in Supabase expires it within a minute (Runtime Cache tag expiry).
      const toastSettled = await reconcileLiveToast()
        .then(expired => { if (expired.length) console.info("aicafe.toast.connection_expired", { cafes: expired.length }); return true; })
        .catch(() => { console.warn("aicafe.toast.connection_check_unavailable"); return false; });
      const claims = await workforce.store.claimMembershipRevocations();
      const outcomes = await Promise.allSettled(claims.map(async (claim) => {
        // This claim came from the private native queue, not an HTTP body.
        const owner = { businessId: z.uuid().parse(claim.business_id), userId: z.uuid().parse(claim.owner_id) };
        if (!await workforce.stopRevokedOwner(owner)) return false;
        await workforce.store.acknowledgeMembershipRevocation(owner, claim.receipt);
        return true;
      }));
      // First the limits of sessions whose café may spend again, then the employees who use them.
      const spendSettled = await workforce.settleSpend();
      const accessSettled = await workforce.applyAccessChanges();
      const sessionsSettled = await drainSessionEvents(workforce);
      const messagesSettled = await workforce.reconcileColleagueMessages();
      // Only the canonical production deployment may upgrade cafés, and it upgrades every one.
      const revisionsSettled = process.env.VERCEL_ENV !== "production" || process.env.VERCEL_GIT_COMMIT_REF !== "main"
        || await workforce.reconcileStandingRevisions();
      const jobsSettled = process.env.VERCEL_ENV !== "production" || process.env.VERCEL_GIT_COMMIT_REF !== "main"
        || await workforce.reconcileJobs();
      settled = toastSettled && spendSettled && accessSettled && sessionsSettled && revisionsSettled && jobsSettled && messagesSettled && outcomes.every((outcome) => outcome.status === "fulfilled" && outcome.value);
      if (settled && schedule && process.env.VERCEL_ENV === "production" && process.env.VERCEL_GIT_COMMIT_REF === "main") {
        schedule(async () => {
          try {
            const { prepareExistingCatalog } = await import("./conversations");
            await prepareExistingCatalog(workforce);
          } catch { console.warn("aicafe.catalog.preparation_unavailable"); }
        });
      }
    }
    return new Response(null, { status: settled ? 204 : 503, headers: noCache });
  } catch (error) {
    return failure(error);
  }
}
