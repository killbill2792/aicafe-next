import { createClient } from "@supabase/supabase-js";

const fail = (status: number, error: string) =>
  Response.json(
    { error },
    { status, headers: { "Cache-Control": "private, no-store" } },
  );

type Context = { params: Promise<{ path?: string[] }> };

async function conversations(request: Request, context: Context) {
  const path = (await context.params).path ?? [];
  if (
    path.length > 1 ||
    path.some(
      (id) => !id || /[/\\?#%\x00-\x1f]/.test(id) || id === "." || id === "..",
    )
  ) {
    return fail(404, "Conversation unavailable.");
  }
  if (request.method === "POST" && !path.length)
    return fail(405, "Select a conversation.");
  const authorization = request.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer "))
    return fail(401, "Sign in to continue.");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const business = process.env.CAFE_BUSINESS_ID;
  if (!url || !key || !business)
    return fail(503, "Workspace access is being configured.");
  const client = createClient(url, key, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.getUser(authorization.slice(7));
  if (error || !data.user)
    return fail(
      error && error.status && error.status >= 500 ? 503 : 401,
      "Unable to verify your session.",
    );
  const membership = await client
    .from("memberships")
    .select("business_id")
    .eq("user_id", data.user.id)
    .eq("business_id", business)
    .maybeSingle();
  if (membership.error) return fail(503, "Unable to check workspace access.");
  if (!membership.data)
    return fail(403, "This account does not have access to this workspace.");
  const origin = process.env.INTELLIGENCE_ORIGIN;
  if (!origin) return fail(503, "The conversation service is being connected.");
  const target = new URL(
    "/conversations" + path.map((id) => "/" + encodeURIComponent(id)).join(""),
    origin,
  );
  if (
    target.protocol !== "https:" &&
    !(
      target.protocol === "http:" &&
      ["127.0.0.1", "localhost"].includes(target.hostname)
    )
  ) {
    return fail(503, "The conversation service needs a secure connection.");
  }
  let body: string | undefined;
  if (request.method === "POST") {
    const input = await request.json().catch(() => null);
    if (!input || input.threadId !== path[0])
      return fail(400, "The message belongs to a different conversation.");
    body = JSON.stringify(input);
  }
  try {
    const upstream = await fetch(target, {
      method: request.method,
      body,
      signal: request.signal,
      redirect: "error",
      cache: "no-store",
      headers: {
        Authorization: authorization,
        "X-Business-Id": business,
        "Content-Type": "application/json",
        Accept: body ? "text/event-stream" : "application/json",
      },
    });
    if (!upstream.ok)
      return fail(
        upstream.status,
        "Unable to open this conversation. Please try again.",
      );
    return new Response(upstream.body, {
      headers: {
        "Content-Type":
          upstream.headers.get("content-type") ?? "application/json",
        "Cache-Control": "private, no-store, no-transform",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return fail(502, "Unable to reach the conversation service.");
  }
}
export { conversations as GET, conversations as POST };
