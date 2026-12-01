import { authorized, failure, json, noCache } from "./http";
import { Apps } from "./apps";
import { AccessError, configuredWorkforce } from "./workforce";

/** The address a provider returns the owner to. A deployment behind a proxy can pin it, because some vendors only
 * accept redirect addresses registered in advance. */
const origin = (request: Request) => process.env.AICAFE_PUBLIC_URL ?? new URL(request.url).origin;

/** The provider's redirect back. It has no bearer token: the single-use state names the owner who started it. */
async function callback(request: Request, apps: Apps) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  let result: "connected" | "failed" = "failed";
  if (state && code && !url.searchParams.has("error")) {
    try {
      await apps.complete(state, code);
      result = "connected";
    } catch (error) {
      // AccessError messages are already safe; anything else is logged without detail.
      if (!(error instanceof AccessError)) console.error("App connection failed");
    }
  } else if (state) {
    await apps.discard(state).catch(() => {});
  }
  const home = new URL("/", origin(request));
  home.search = `?apps=${result}`;
  home.hash = "connections";
  return new Response(null, { status: 303, headers: { ...noCache, Location: home.toString() } });
}

export async function appsRequest(request: Request, path: string[]) {
  try {
    const [first, operation, ...rest] = path;
    if (first === "callback" && !operation && request.method === "GET") {
      const { workforce } = configuredWorkforce();
      return await callback(request, new Apps(workforce.store, workforce.agents));
    }
    const { owner, workforce } = await authorized(request);
    const apps = new Apps(workforce.store, workforce.agents);
    if (!first && request.method === "GET") return json({ apps: await apps.list(owner) });
    if (first && !rest.length) {
      if (!operation && request.method === "DELETE") {
        await apps.disconnect(owner, first);
        return new Response(null, { status: 204, headers: noCache });
      }
      if (operation === "connect" && request.method === "POST") {
        return json(await apps.connect(owner, first, `${origin(request)}/api/apps/callback`));
      }
    }
    throw new AccessError(404, "App operation unavailable.");
  } catch (error) {
    return failure(error);
  }
}
