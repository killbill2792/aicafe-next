import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorized, failure, json, noCache } from "./http";
import { AccessError } from "./workforce";

const cookieName = "aicafe-google-consent";
const endpoint = "/api/workspace/google";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "lax" as const, path: endpoint };
const consentInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }).strict(),
  z.object({ action: z.literal("complete"), state: z.string().min(1).max(256), code: z.string().min(1).max(4096).optional(), iss: z.string().min(1).max(256).optional() }).strict(),
]);

export async function googleConnectionRequest(request: NextRequest) {
  let clear = false;
  try {
    const { workforce, owner } = await authorized(request);
    if (request.method === "GET") return json(await workforce.googleConnection(owner));
    if (request.method === "DELETE") {
      clear = true;
      const response = NextResponse.json(await workforce.disconnectGoogle(owner), { headers: noCache });
      response.cookies.set(cookieName, "", { ...cookieOptions, maxAge: 0 });
      return response;
    }
    if (request.method !== "POST") throw new AccessError(405, "Method unavailable.");
    const input = consentInput.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new AccessError(400, "Invalid Google authorization request.");
    if (input.data.action === "start") {
      const consent = await workforce.startGoogle(owner, new URL(request.url).origin);
      const response = NextResponse.json({ url: consent.url }, { headers: noCache });
      response.cookies.set(cookieName, consent.sealed, { ...cookieOptions, maxAge: 600 });
      return response;
    }
    clear = true;
    const sealed = request.cookies.get(cookieName)?.value;
    if (!sealed) throw new AccessError(400, "Google authorization expired. Start again.");
    const response = NextResponse.json(await workforce.completeGoogle(owner, sealed, input.data.state, input.data.code, input.data.iss), { headers: noCache });
    response.cookies.set(cookieName, "", { ...cookieOptions, maxAge: 0 });
    return response;
  } catch (error) {
    const failed = failure(error);
    if (!clear) return failed;
    const response = new NextResponse(failed.body, { status: failed.status, headers: failed.headers });
    response.cookies.set(cookieName, "", { ...cookieOptions, maxAge: 0 });
    return response;
  }
}

/** Return to the existing signed-in workspace. The provider code is transient
 * in the fragment, not in a second HTTP request, storage or application logs. */
export function googleCallbackRequest(request: Request) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const denied = url.searchParams.has("error");
  const iss = url.searchParams.get("iss");
  const configured = process.env.GOOGLE_OAUTH_REDIRECT_URI;
  const redirect = new URL("/", url.origin);
  redirect.hash = "connections";
  if (configured === url.origin + url.pathname && url.protocol === "https:" &&
      state && state.length <= 256 && ((code && code.length <= 4096 && !denied) || denied)) {
    const params = new URLSearchParams({ state });
    if (!denied && code) params.set("code", code);
    if (iss && iss.length <= 256) params.set("iss", iss);
    redirect.hash = "google-consent?" + params;
  }
  return new Response(null, { status: 303, headers: { ...noCache, Location: redirect.toString(), "Referrer-Policy": "no-referrer" } });
}
