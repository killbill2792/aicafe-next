import { workforceRequest } from "../../../../src/application/workforce-http";

type Context = { params: Promise<{ path?: string[] }> };

async function workforce(request: Request, context: Context) {
  const { path } = await context.params;
  return workforceRequest(request, path ?? []);
}

export { workforce as GET, workforce as POST, workforce as PATCH, workforce as DELETE };
