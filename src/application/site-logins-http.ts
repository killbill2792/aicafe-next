import { z } from "zod";
import { authorized, failure, json } from "./http";
import { loginInput } from "./site-logins";
import { AccessError } from "./workforce";

/** The owner's saved website logins, in Connections: which there are, a new password for one, and deleting one. A password goes
 * in and never comes out. */
export async function siteLoginsRequest(request: Request) {
  try {
    const { workforce, owner } = await authorized(request);
    if (request.method === "GET") return json(await workforce.siteLogins(owner));
    const body = await request.json().catch(() => null);
    if (request.method === "DELETE") {
      const chosen = z.strictObject({ id: z.uuid() }).safeParse(body);
      if (!chosen.success) throw new AccessError(400, "Choose a saved login.");
      return json(await workforce.deleteSiteLogin(owner, chosen.data.id));
    }
    if (request.method !== "POST") throw new AccessError(405, "Method unavailable.");
    const input = loginInput.safeParse(body);
    if (!input.success) throw new AccessError(400, "Enter the email or username and the password.");
    return json(await workforce.replaceSiteLogin(owner, input.data));
  } catch (error) { return failure(error); }
}
