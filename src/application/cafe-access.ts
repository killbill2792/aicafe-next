import { createHash, randomInt } from "node:crypto";
import { z } from "zod";
import { authorized, bearer, failure, json } from "./http";
import { adminAuth } from "./staff-http";
import { AccessError, configuredWorkforce } from "./workforce";
import { packages, weekLimitCents, type AdminAction } from "./workspace-contract";

const packageCents = z.literal(packages);
/** Codes are compared without spaces, dashes or letter case, so one read out over the phone still works. */
const code = z.string().max(64).transform(value => value.replace(/[\s-]/g, "").toUpperCase()).pipe(z.string().regex(/^[A-Z0-9]{6,32}$/));
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const days = z.int().min(0).max(365);

/** An owner starts an approved café with a package and a code from AI Cafe. No payment is taken. */
export async function cafeAccessRequest(request: Request) {
  try {
    if (request.method !== "POST") throw new AccessError(405, "Send a package and a code.");
    const { owner, workforce } = await authorized(request);
    const parsed = z.object({ packageCents, code }).strict().safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AccessError(400, "Choose a package and enter your code.");
    const { error } = await adminAuth().rpc("redeem_free_access_code",
      { p_business: owner.businessId, p_code_hash: hash(parsed.data.code), p_package_cents: parsed.data.packageCents });
    if (error?.code === "42501") throw new AccessError(403, "AI Cafe has not approved your café yet.");
    if (error?.code === "55000") throw new AccessError(409, "Your package is already set. Ask AI Cafe to change it.");
    if (error?.code === "22023") throw new AccessError(400, "That code can't be used. Check it, or ask AI Cafe for a new one.");
    if (error) throw error;
    return json({ access: await workforce.store.cafeAccess(owner.businessId) });
  } catch (error) { return failure(error); }
}

const action = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["approve", "pause"]), cafe: z.uuid() }).strict(),
  z.object({ action: z.literal("start"), cafe: z.uuid(), packageCents, priceCents: z.int().min(0), trialDays: days })
    .strict().refine(value => value.priceCents <= value.packageCents),
  z.object({ action: z.literal("limits"), cafe: z.uuid(), openaiCents: z.int().min(1), computerCents: z.int().min(0), meetingCents: z.int().min(0) })
    .strict().refine(value => value.openaiCents + value.computerCents + value.meetingCents <= weekLimitCents),
  z.object({ action: z.literal("create-code"), code: code.optional(), trialDays: days, percentOff: z.int().min(0).max(100),
    maxCafes: z.int().min(1).max(100000), note: z.string().trim().max(500).optional() }).strict(),
  z.object({ action: z.literal("stop-code"), code: z.uuid() }).strict(),
]) satisfies z.ZodType<AdminAction>;

/** No letters or digits that are mistaken for one another. */
const newCode = () => Array.from({ length: 10 }, () => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[randomInt(31)]).join("");

/** AI Cafe's own administration: which cafés may start, on what terms, and the codes that start them.
 * Only an account whose Supabase Auth app metadata marks it as an admin; an account cannot set that itself. */
export async function adminRequest(request: Request) {
  try {
    const user = await configuredWorkforce().membership.user(bearer(request));
    if (!user) throw new AccessError(401, "Sign in to continue.");
    if (user.app_metadata?.aicafe_admin !== true) throw new AccessError(403, "This account is not an AI Cafe admin.");
    const admin = adminAuth();
    if (request.method === "GET") {
      const { data, error } = await admin.rpc("admin_cafes");
      if (error) throw error;
      return json(data);
    }
    if (request.method !== "POST") throw new AccessError(405, "Admin operation unavailable.");
    const parsed = action.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AccessError(400, "Check the values and try again.");
    const change = parsed.data;
    if (change.action === "create-code") {
      const value = change.code ?? newCode();
      const { error } = await admin.from("free_access_codes").insert({ code_hash: hash(value), code_hint: value.slice(-4), trial_days: change.trialDays,
        percent_off: change.percentOff, max_cafes: change.maxCafes, note: change.note || null, created_by: user.id });
      if (error?.code === "23505") throw new AccessError(409, "That code already exists. Choose another.");
      if (error) throw error;
      // Only its hash is stored, so this is the one time the code can be read.
      return json({ code: value }, 201);
    }
    if (change.action === "stop-code") {
      const { error } = await admin.from("free_access_codes").update({ active: false }).eq("id", change.code);
      if (error) throw error;
      return json({ changed: true });
    }
    if (change.action === "limits") {
      const { data, error } = await admin.from("cafe_access").update({ openai_cents: change.openaiCents, computer_cents: change.computerCents,
        meeting_cents: change.meetingCents }).eq("business_id", change.cafe).select("business_id");
      if (error) throw error;
      if (!data?.length) throw new AccessError(404, "Café unavailable.");
      return json({ changed: true });
    }
    const { error } = await admin.rpc("admin_change_cafe_access", { p_admin: user.id, p_business: change.cafe, p_action: change.action,
      ...(change.action === "start" && { p_package_cents: change.packageCents, p_price_cents: change.priceCents, p_trial_days: change.trialDays }) });
    if (error?.code === "P0002") throw new AccessError(404, "Café unavailable.");
    if (error) throw error;
    return json({ changed: true });
  } catch (error) { return failure(error); }
}
