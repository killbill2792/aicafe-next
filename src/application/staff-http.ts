import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import type { Owner } from "../business/workforce-store";
import { bearer, conversationInputParts, failure, json } from "./http";
import { AccessError, configuredWorkforce, generalManagerId } from "./workforce";

type Content = z.infer<typeof conversationInputParts>;
export type StaffAccess = Awaited<ReturnType<typeof staffAccess>> & {};

/** A signed-in staff member, the café owner they work for, and their one chat with the general
 * manager. That chat is an ordinary owner conversation, so the owner sees it in their list. */
export async function staffAccess(request: Request) {
  const { membership, workforce } = configuredWorkforce();
  const user = await membership.user(bearer(request));
  if (!user) throw new AccessError(401, "Sign in to continue.");
  const delegate = await workforce.store.staffDelegate(user.id);
  if (!delegate) return null;
  const owner: Owner = { userId: delegate.owner_id, businessId: delegate.business_id };
  const name = String(user.user_metadata?.full_name || user.email || "Staff member");
  const sessionId = await workforce.store.staffConversation(owner.businessId, user.id);
  // The first message tells the general manager who is writing; the chat stays theirs after that.
  const label = (content: Content): Content => {
    const first = content.findIndex(part => part.type === "input_text");
    const prefix = name + " (staff, via the staff screen): ";
    return first < 0 ? [{ type: "input_text", text: prefix.trim() }, ...content]
      : content.map((part, index) => index === first && part.type === "input_text" ? { ...part, text: prefix + part.text } : part);
  };
  return { workforce, owner, user, name, sessionId, label };
}

const start = z.object({ key: z.uuid(), content: conversationInputParts });

/** Which chat is this staff member's; the first message starts it. Everything after that
 * goes through the same conversation endpoints as the owner's chats. */
export async function staffRequest(request: Request) {
  try {
    const staff = await staffAccess(request);
    if (!staff) throw new AccessError(403, "This account is not on a café's staff.");
    if (request.method === "GET") return json({ name: staff.name, id: staff.sessionId });
    if (request.method !== "POST") throw new AccessError(405, "Send a message.");
    if (staff.sessionId) return json({ id: staff.sessionId });
    const parsed = start.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AccessError(400, "Send a valid message.");
    const session = await staff.workforce.createConversation(staff.owner, generalManagerId(staff.owner),
      staff.label(parsed.data.content), "Staff · " + staff.name, false, parsed.data.key);
    await staff.workforce.store.staffConversation(staff.owner.businessId, staff.user.id, session.id);
    return json({ id: session.id }, 201);
  } catch (error) {
    return failure(error);
  }
}

const invite = z.object({ email: z.email(), name: z.string().trim().min(1).max(120) });

function adminAuth() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE;
  if (!url || !key) throw new AccessError(503, "Staff invitations are not configured.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** The owner's staff list: native Supabase Auth invites and a staff membership row. */
export async function ownerStaffRequest(request: Request, owner: Owner, userId?: string) {
  const admin = adminAuth();
  if (request.method === "GET" && !userId) {
    const { data, error } = await admin.from("memberships").select("user_id").eq("business_id", owner.businessId).eq("role", "staff");
    if (error) throw error;
    const staff = await Promise.all((data ?? []).map(async ({ user_id }) => {
      const { data: found } = await admin.auth.admin.getUserById(user_id);
      return { id: user_id, email: found.user?.email ?? null, name: found.user?.user_metadata?.full_name ?? null };
    }));
    return json({ staff });
  }
  if (request.method === "POST" && !userId) {
    const parsed = invite.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AccessError(400, "Enter a name and a valid email.");
    const { data, error } = await admin.auth.admin.inviteUserByEmail(parsed.data.email,
      { data: { full_name: parsed.data.name }, redirectTo: new URL(request.url).origin });
    if (error || !data.user) throw new AccessError(409, "That email already has an account or could not be invited.");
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
