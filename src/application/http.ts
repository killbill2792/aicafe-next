import OpenAI from "openai";
import { z } from "zod";
import { AccessError, configuredWorkforce } from "./workforce";

export const noCache = { "Cache-Control": "private, no-store" };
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
  const access = await membership.authorize(token);
  if (access === "unauthenticated") throw new AccessError(401, "Sign in to continue.");
  if (access === "forbidden") throw new AccessError(403, "This account cannot access the owner workforce.");
  return { workforce, owner: access, membership, token };
}

export function failure(error: unknown) {
  if (error instanceof AccessError) return json({ error: error.message }, error.status);
  if (error instanceof OpenAI.APIError) {
    // Use the request ID for provider diagnostics without exposing input, output or credentials.
    console.error("Managed Agents API request failed", { status: error.status, requestId: error.requestID });
    if (error.status === 404) return json({ error: "Managed resource unavailable." }, 404);
    if (error.status === 409) return json({ error: "Managed work is still in progress. Reopen the conversation." }, 409);
    if (error.status === 429) return json({ error: "The provider is temporarily at capacity. Check the conversation before resending." }, 429);
  }
  return json({ error: "The workforce service could not complete this operation." }, 503);
}
