import { bearer, failure } from "../../../src/application/http";
import { type AccessError, configuredWorkforce } from "../../../src/application/workforce";
import { serveBusinessMcp } from "../../../src/integration/business-mcp";
import { presentationScopeHeader } from "../../../src/application/generative-ui";

/** The JSON-RPC method (initialize, tools/list, tools/call) of a request, read from a copy so the original stays intact. */
async function rpcMethod(request: Request) {
  try {
    const body = await request.clone().json() as { method?: unknown } | { method?: unknown }[];
    const method = (Array.isArray(body) ? body[0] : body)?.method;
    return typeof method === "string" && /^[a-z][a-z0-9/_.-]{0,40}$/i.test(method) ? method : undefined;
  } catch { return undefined; }
}

// An employee silently loses its business tools when this route refuses or fails the provider's request, because the
// provider treats the server as optional. Record every such request, whatever the reason, so the cause is visible in the logs.
export async function POST(request: Request) {
  try {
    const token = (() => { try { return bearer(request); } catch (error) { return error as AccessError; } })();
    if (typeof token !== "string") {
      console.warn("Employee MCP request rejected", { status: 401, reason: "no credential sent", method: await rpcMethod(request) });
      return failure(token);
    }
    const tools = await configuredWorkforce().workforce.tools(token, request.headers.get(presentationScopeHeader));
    if (!tools) {
      console.warn("Employee MCP request rejected", { status: 401, reason: "credential not recognized", method: await rpcMethod(request) });
      return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer", "Cache-Control": "no-store" } });
    }
    return await serveBusinessMcp(request, tools);
  } catch (error) {
    console.error("Employee MCP request failed", { method: await rpcMethod(request) });
    return failure(error);
  }
}
