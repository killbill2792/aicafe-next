import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import type { Owner, StaffMessage, WorkforceStore } from "../business/workforce-store";
import { bearer, failure, imageResponse, json, noCache } from "./http";
import { AccessError, configuredWorkforce, generalManagerId } from "./workforce";

/** A signed-in staff member and the café owner they work for. */
async function staffAccess(request: Request) {
  const { membership, workforce } = configuredWorkforce();
  const user = await membership.user(bearer(request));
  if (!user) throw new AccessError(401, "Sign in to continue.");
  const delegate = await workforce.store.staffDelegate(user.id);
  if (!delegate) return null;
  const owner: Owner = { userId: delegate.owner_id, businessId: delegate.business_id };
  return { workforce, owner, id: user.id, name: String(user.user_metadata?.full_name || user.email || "Staff member") };
}

/** What a chat shows: who wrote each message and its text, nothing of anyone's work. */
const chat = (messages: StaffMessage[]) => messages.map(({ id, author, body, created_at, awaiting, reply_to, employee_session_id, image_id }) => ({ id, author, body, at: created_at, ...(image_id ? { picture: true } : {}), ...(reply_to?{replyTo:reply_to}:{}), ...(awaiting ? { awaiting } : {}),
  // The app sent this one: an approved plan, which one tap can answer.
  ...(awaiting && author === "manager" && !employee_session_id ? { plan: true } : {}) }));
const send = z.object({ id: z.uuid(), replyTo: z.uuid().optional(), text: z.string().trim().min(1).max(4000) });

/** The staff screen: a staff member's plain-text chat with the general manager. */
export async function staffRequest(request: Request) {
  try {
    const staff = await staffAccess(request);
    if (!staff && request.method === "GET" && new URL(request.url).searchParams.has("access"))
      return new Response(null, { status: 204, headers: noCache });
    if (!staff) throw new AccessError(403, "This account is not on a café's staff.");
    const picture = request.method === "GET" && new URL(request.url).searchParams.get("picture");
    if (picture) {
      const image = z.uuid().safeParse(picture).success ? await staff.workforce.store.staffPicture(staff.owner.businessId, staff.id, picture.toLowerCase()) : undefined;
      if (!image) throw new AccessError(404, "Image unavailable.");
      return imageResponse(image);
    }
    if (request.method === "GET")
      return json({ name: staff.name, timeZone: await staff.workforce.cafeZone(staff.owner.businessId), messages: chat(await staff.workforce.store.staffMessages(staff.owner.businessId, staff.id)) });
    if (request.method !== "POST") throw new AccessError(405, "Send a message.");
    const parsed = send.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AccessError(400, "Write a message.");
    await staff.workforce.messageFromStaff(staff.owner, { id: staff.id, name: staff.name }, parsed.data.id.toLowerCase(), parsed.data.text, parsed.data.replyTo?.toLowerCase());
    return new Response(null, { status: 202 });
  } catch (error) {
    return failure(error);
  }
}

const invite = z.object({ email: z.email(), name: z.string().trim().min(1).max(120) });

export function adminAuth() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE;
  if (!url || !key) throw new AccessError(503, "Account administration is not configured.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** The owner's staff list: native Supabase Auth invites and a staff membership row; each
 * staff member's chat with the general manager is readable here. */
export async function ownerStaffRequest(request: Request, owner: Owner, store: WorkforceStore, userId?: string) {
  if (request.method === "GET" && userId) {
    if (!z.uuid().safeParse(userId).success || !(await store.staffMembers(owner.businessId)).some(member => member.user_id === userId))
      throw new AccessError(404, "Staff member unavailable.");
    return json({ messages: chat(await store.staffMessages(owner.businessId, userId)) });
  }
  const admin = adminAuth();
  if (request.method === "GET" && !userId) {
    const { data, error } = await admin.from("memberships").select("user_id").eq("business_id", owner.businessId).eq("role", "staff");
    if (error) throw error;
    // A text the general manager sent that its staff member hasn't answered: the owner sees it as waiting on them.
    const waiting = await store.staffWaiting(owner.businessId);
    const staff = await Promise.all((data ?? []).map(async ({ user_id }) => {
      const { data: found } = await admin.auth.admin.getUserById(user_id);
      const requests = waiting.filter(w => w.staff_user_id === user_id)
        .map(w => ({ id: w.id, by: generalManagerId(owner), body: w.body, since: w.created_at.toISOString() }));
      return { id: user_id, email: found.user?.email ?? null, name: found.user?.user_metadata?.full_name ?? null, requests, waiting: requests[0] ?? null };
    }));
    return json({ staff });
  }
  if (request.method === "POST" && !userId) {
    const parsed = invite.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AccessError(400, "Enter a name and a real email address, such as sam@gmail.com.");
    const { data, error } = await admin.auth.admin.inviteUserByEmail(parsed.data.email,
      { data: { full_name: parsed.data.name }, redirectTo: new URL(request.url).origin });
    if (error || !data.user) throw new AccessError(409, error?.code === "email_address_invalid" ? "That email address can't receive mail. Check the spelling."
      : error?.code === "email_exists" || error?.code === "user_already_exists" ? "That email already has an account." : "The invite couldn't be sent. Try again.");
    const added = await admin.from("memberships").insert({ business_id: owner.businessId, user_id: data.user.id, role: "staff", can_see_profit: false });
    if (added.error) throw new AccessError(409, "That person could not be added to your staff.");
    return json({ id: data.user.id, email: parsed.data.email, name: parsed.data.name }, 201);
  }
  if (request.method === "DELETE" && userId && z.uuid().safeParse(userId).success) {
    const { error } = await admin.from("memberships").delete().eq("business_id", owner.businessId).eq("user_id", userId).eq("role", "staff");
    if (error) throw error;
    return new Response(null, { status: 204 });
  }
  throw new AccessError(404, "Staff operation unavailable.");
}
