import { appsRequest } from "../../../../src/application/apps-http";

type Context = { params: Promise<{ path?: string[] }> };

async function apps(request: Request, context: Context) {
  const { path } = await context.params;
  return appsRequest(request, path ?? []);
}

export { apps as GET, apps as POST, apps as DELETE };
