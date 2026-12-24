import OpenAI from "openai";
import { z } from "zod";
import { AccessError, cafeAccessClosed, configuredWorkforce, weekLimitReached } from "./workforce";

export const noCache = { "Cache-Control": "private, no-store" };
/** One of the café's own pictures, for the person it was opened for. */
export const imageResponse = (image: { data: Uint8Array; content_type: string }) => new Response(new Uint8Array(image.data),
  { headers: { ...noCache, "Content-Type": image.content_type, "X-Content-Type-Options": "nosniff" } });
export const json = (data: unknown, status = 200) => Response.json(data, { status, headers: noCache });

export const conversationInputParts = z.array(z.discriminatedUnion("type", [
  z.object({ type: z.literal("input_text"), text: z.string() }),
  z.object({ type: z.literal("input_image"), image_url: z.string() }),
])).min(1);

export function bearer(request: Request) {
  const authorization = request.headers.get("authorization");
  const match = authorization?.match(/^Bearer ([^\s]+)$/i);
  if (!match) throw new AccessError(401, "Sign in to continue.");
  return match[1];
}

export async function authorized(request: Request) {
  const token = bearer(request);
  const { membership, workforce } = configuredWorkforce();
  const requestedBusiness = request.headers.get("x-aicafe-business-id");
  const selection = requestedBusiness === null ? undefined : z.uuid().safeParse(requestedBusiness);
  if (selection && !selection.success) throw new AccessError(400, "Invalid workspace.");
  const access = await membership.authorize(token, selection?.data);
  if (access === "unauthenticated") throw new AccessError(401, "Sign in to continue.");
  if (access === "no-cafe") throw new AccessError(404, "This account has no café yet.");
  if (access === "forbidden") throw new AccessError(403, "This account cannot access the owner workforce.");
  return { workforce, ...access };
}

export function failure(error: unknown) {
  if (error instanceof AccessError) return json({ error: error.message }, error.status);
  // The database refuses to hire or start an employee for a café without access.
  if (error instanceof Error && error.message === "cafe_access_closed") return json({ error: cafeAccessClosed }, 403);
  if (error instanceof Error && error.message === "cafe_limit_reached") return json({ error: weekLimitReached }, 403);
  if (error instanceof OpenAI.APIError) {
    // Use the request ID for provider diagnostics without exposing input, output or credentials.
    // SDK identifiers work across provider errors, including future codes. Raw
    // HTTP messages may include request input or authentication material.
    const detail = { status: error.status, requestId: error.requestID, code: error.code, type: error.type, param: error.param };
    console.error("Managed Agents API request failed", detail);
    const label = error.code ?? error.type ?? "provider request failed";
    return json({ error: [label, error.requestID ? "Request " + error.requestID : undefined].filter(Boolean).join(" · "), provider: detail },
      error.status && [404, 409, 429].includes(error.status) ? error.status : 503);
  }
  // Database errors (including connection exhaustion) are not OpenAI API errors.
  // Log only bounded identifiers, never DSNs, SQL, inputs, or secret-bearing messages.
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  const name = error instanceof Error ? error.name : "UnknownError";
  if (!(error instanceof OpenAI.APIError)) console.error("Workforce service operation failed", {
    name: /^[a-zA-Z0-9_]{1,64}$/.test(name) ? name : "UnknownError",
    code: typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : undefined,
    category: code === "53300" || /too many connections|connection limit|too many clients|max client/i.test(error instanceof Error ? error.message : "")
      ? "database connection limit" : /timeout|timed out/i.test(error instanceof Error ? error.message : "")
      ? "connection timeout" : "service failure",
  });
  const message = error instanceof Error ? error.message : "";
  const exhausted = code === "53300" || /too many connections|connection limit|too many clients|max client/i.test(message);
  const canceled = code === "57014" || /statement timeout|canceling statement/i.test(message);
  const timedOut = /timeout|timed out/i.test(message) || code === "ETIMEDOUT";
  const detail = exhausted
    ? { code: "database_capacity", error: "Database capacity is temporarily exhausted. Do not repeat this request immediately; continue independent work or defer until recovery." }
    : canceled
      ? { code: "database_canceled", error: "The database statement was canceled. Check the operation state before retrying." }
      : timedOut
        ? { code: "service_timeout", error: "The service timed out. Do not immediately repeat; verify whether any operation with effects was accepted before retrying." }
        : { code: "service_unavailable", error: "The workforce service could not complete this operation. Verify the outcome before retrying any operation with effects." };
  return Response.json(detail, { status: 503, headers: { ...noCache, ...(exhausted || timedOut ? { "Retry-After": "5" } : {}) } });
}
