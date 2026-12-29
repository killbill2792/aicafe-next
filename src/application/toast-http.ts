import { z } from "zod";
import { authorized, failure, json } from "./http";
import { AccessError } from "./workforce";

const key = z.string().trim().min(1).max(500);
const change = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("reconnect") }),
  z.strictObject({ action: z.literal("connect"), clientId: key, clientSecret: key,
    locations: z.array(z.strictObject({ id: z.union([z.uuid(), z.literal("")]), restaurantId: z.string().trim().pipe(z.uuid()) })).min(1).max(50) }),
]);

/** The café's Toast connection. Toast has no sign-in page to send an owner to: they make keys in Toast and enter them here once. */
export async function toastConnectionRequest(request: Request) {
  try {
    const { workforce, owner } = await authorized(request);
    if (request.method === "GET") return json(await workforce.toastConnection(owner));
    if (request.method === "DELETE") return json(await workforce.disconnectToast(owner));
    if (request.method !== "POST") throw new AccessError(405, "Method unavailable.");
    const input = change.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new AccessError(400, input.error.issues.some(issue => issue.path.includes("restaurantId"))
      ? "The location GUID isn't complete. It has 32 letters and numbers with four dashes." : "Enter the client ID, the client secret and the location GUID.");
    return json(await workforce.connectToast(owner, input.data));
  } catch (error) { return failure(error); }
}
