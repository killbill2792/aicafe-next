import { meetingAvailable } from "./meeting";
import { authorized, failure, json } from "./http";
import { AccessError } from "./workforce";

/** The signed-in owner's workspace: the business they manage. */
export async function workspaceRequest(request: Request) {
  try {
    if (request.method !== "GET") throw new AccessError(405, "Read the workspace.");
    const { business } = await authorized(request);
    return json({ business: await business(), ...(meetingAvailable() && { meeting: true }) });
  } catch (error) {
    return failure(error);
  }
}
