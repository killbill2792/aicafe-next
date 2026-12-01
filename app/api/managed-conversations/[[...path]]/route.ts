import { managedConversationRequest } from "../../../../src/application/conversations";

type Context = { params: Promise<{ path?: string[] }> };

async function conversations(request: Request, context: Context) {
  const { path } = await context.params;
  return managedConversationRequest(request, path ?? []);
}

export { conversations as GET, conversations as POST, conversations as PATCH, conversations as DELETE };
