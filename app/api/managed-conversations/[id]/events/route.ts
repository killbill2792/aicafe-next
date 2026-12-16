import { managedConversationRequest } from "../../../../../src/application/conversations";

// Isolate the disposable observer. Vercel cancellation applies to every
// method of a function, so it must never cover the conversation write route.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return managedConversationRequest(request, [(await params).id, "events"]);
}
