import { meetingAvailable } from "./meeting";
import { authorized, failure, json } from "./http";
import { AccessError } from "./workforce";

/** The signed-in owner's workspace: the business they manage. */
export async function workspaceRequest(request: Request) {
  try {
    if (request.method !== "GET") throw new AccessError(405, "Read the workspace.");
    const { business, owner, workforce } = await authorized(request);
    const [profile, recordedQuestions] = await Promise.all([
      business(),
      request.headers.has("X-AICafe-Opening") ? workforce.withOwnerRead(owner,
        connection => workforce.store.recordedQuestions(owner, connection)) : undefined,
    ]);
    return json({ business: profile, recordedQuestions, ...(meetingAvailable() && { meeting: true }) });
  } catch (error) {
    return failure(error);
  }
}
