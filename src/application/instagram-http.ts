import { z } from "zod";
import { authorized, failure, json, noCache } from "./http";
import { AccessError } from "./workforce";
import { InstagramProviderError } from "../integration/composio-instagram";

const input = z.discriminatedUnion("action",[
  z.object({action:z.literal("start")}).strict(),
  z.object({action:z.literal("complete"),sessionUri:z.string().min(1).max(8192).optional()}).strict(),
]);
export async function instagramConnectionRequest(request: Request) {
  try {
    const {owner,workforce} = await authorized(request);
    if (request.method === "GET") return json(await workforce.instagramConnection(owner));
    if (request.method === "DELETE") return json(await workforce.disconnectInstagram(owner));
    if (request.method !== "POST") throw new AccessError(405,"Method unavailable.");
    const action = input.safeParse(await request.json().catch(() => null));
    if (!action.success) throw new AccessError(400,"Invalid Instagram authorization request.");
    return json(action.data.action === "start" ? await workforce.startInstagram(owner,new URL(request.url).origin) : await workforce.completeInstagram(owner,action.data.sessionUri));
  } catch (error) {
    if (error instanceof InstagramProviderError) {
      console.warn("Instagram provider operation failed",{stage:error.stage,status:error.status});
      return json({error:error.message},503);
    }
    return failure(error);
  }
}
/** Native Composio callback verifier. The opaque URI is redeemed only after
 * the existing authenticated owner request, never on this unauthenticated GET. */
export function instagramCallbackRequest(request: Request) {
  const url = new URL(request.url);
  const uri = url.searchParams.get("session_uri");
  const redirect = new URL("/",url.origin);
  redirect.hash = uri && uri.length <= 8192 && url.protocol === "https:" ? "instagram-consent?" + new URLSearchParams({session_uri:uri}) : "connections";
  return new Response(null,{status:303,headers:{...noCache,Location:redirect.toString(),"Referrer-Policy":"no-referrer"}});
}
