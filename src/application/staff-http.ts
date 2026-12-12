import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import type { Owner } from "../business/workforce-store";
import { bearer, failure, json } from "./http";
import { conversationHistory } from "./conversations";
import { AccessError, configuredWorkforce, generalManagerId } from "./workforce";

const message = z.object({ requestId: z.uuid(), message: z.string().trim().min(1).max(4000) });

/** The staff screen: a staff member's one conversation with the general manager.
 * Messages run as an ordinary owner conversation with that employee, so the owner sees
 * the same chat in their list; nothing else of the workspace is reachable here. */
export async function staffRequest(request: Request) {
  try {
    const { membership, workforce } = configuredWorkforce();
    const user = await membership.user(bearer(request));
    if (!user) throw new AccessError(401, "Sign in to continue.");
    const delegate = await workforce.store.staffDelegate(user.id);
    if (!delegate) throw new AccessError(403, "This account is not on a café's staff.");
    const owner = { userId: delegate.owner_id, businessId: delegate.business_id };
    const manager = generalManagerId(owner);
    const name = String(user.user_metadata?.full_name || user.email || "Staff member");
    const sessionId = await workforce.store.staffConversation(owner.businessId, user.id);
    if (request.method === "GET") {
      if (!sessionId) return json({ name, status: "idle", messages: [] });
      const history = await workforce.readConversation(owner, sessionId,
        async (session) => conversationHistory(workforce, session.id, request.signal), request.signal);
      const messages = history.items.flatMap(item => item.type === "message" && item.phase !== "commentary"
        ? [{ id: item.id, role: item.role, text: item.content.map(part => "text" in part ? part.text : "").join("") }] : []);
      return json({ name, status: history.status, messages });
    }
    if (request.method !== "POST") throw new AccessError(405, "Send a message.");
    const parsed = message.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AccessError(400, "Send a valid message.");
    // The general manager is told who is writing; the owner reads the same chat.
    const text = name + " (staff, via the staff screen): " + parsed.data.message;
    if (!sessionId) {
      const session = await workforce.createConversation(owner, manager, text, "Staff · " + name, false, parsed.data.requestId);
      await workforce.store.staffConversation(owner.businessId, user.id, session.id);
    } else {
      await workforce.submitConversation(owner, manager, sessionId, [{ type: "input_text", text }], parsed.data.requestId);
    }
    return json({ accepted: true }, 202);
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
