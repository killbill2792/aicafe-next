import { meetingAvailable } from "./meeting";
import { authorized, failure, json } from "./http";
import { AccessError } from "./workforce";
import { openCafe } from "./cafe-opening";

/** The signed-in owner's workspace: the business they manage, or opening it for a new account. */
export async function workspaceRequest(request: Request) {
  try {
    if (request.method === "POST") return await openCafe(request);
    if (request.method !== "GET") throw new AccessError(405, "Read the workspace.");
    const { business, owner, workforce } = await authorized(request);
    const activity = await workforce.workspaceActivity(owner);
    const [profile, access, recordedQuestions] = await Promise.all([
      business(),
      workforce.store.cafeAccess(owner.businessId),
      request.headers.has("X-AICafe-Opening") ? workforce.withOwnerRead(owner,
        connection => workforce.store.recordedQuestions(owner, connection)) : undefined,
    ]);
    return json({ activity, business: profile, access, recordedQuestions, ...(meetingAvailable() && { meeting: true }) });
  } catch (error) {
    return failure(error);
  }
}
