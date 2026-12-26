import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Server, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import path from "node:path";
import { squareSandboxTokenStatus, type SquareConfig } from "./square-mcp";

/** Square's own open-source MCP server (https://github.com/square/square-mcp-server, Apache-2.0), unchanged. Its CLI
 * `start` command serves the same three tools as Square's hosted server over stdio. next.config.ts ships it with this
 * route. */
export const squareServerEntry = () => path.join(process.cwd(), "node_modules", "square-mcp-server", "dist", "index.js");

export type SquareServerRunner = <T>(accessToken: string, run: (client: Client) => Promise<T>) => Promise<T>;

/** One Square server process per call, given only the caller's own Sandbox token. Square's own SANDBOX and
 * DISALLOW_WRITES switches point it at Sandbox and refuse every write. No other variable of this deployment reaches it. */
export const runSquareSandboxServer: SquareServerRunner = async (accessToken, run) => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [squareServerEntry(), "start"], stderr: "ignore",
    env: { ACCESS_TOKEN: accessToken, SANDBOX: "true", DISALLOW_WRITES: "true" } });
  const client = new Client({ name: "aicafe-square-sandbox", version: "1.0.0" });
  try {
    await client.connect(transport);
    return await run(client);
  } finally { await client.close().catch(() => {}); }
};

const unauthorized = () => new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer", "Cache-Control": "no-store" } });

/** Test-only stand-in for Square's hosted MCP, which serves production sellers only. It exists only while the deployment
 * is set to Square Sandbox, and accepts only a Sandbox seller token issued to this deployment's own Sandbox application
 * with read permissions alone: OpenAI presents the owner's Vault credential as that bearer token. */
export async function serveSquareSandboxMcp(request: Request, config: SquareConfig | undefined,
  fetchFn: typeof fetch = fetch, runServer: SquareServerRunner = runSquareSandboxServer): Promise<Response> {
  if (config?.environment !== "sandbox") return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  const token = /^Bearer ([^\s]+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return unauthorized();
  const status = await squareSandboxTokenStatus(token, fetchFn).catch(() => undefined);
  if (!status || status.client_id !== config.clientId || !status.scopes.length || status.scopes.some(scope => !scope.endsWith("_READ")))
    return unauthorized();
  const server = new Server({ name: "square-sandbox", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler("tools/list", request => runServer(token, client => client.listTools(request.params)));
  server.setRequestHandler("tools/call", request => runServer(token, client => client.callTool(request.params)));
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally { await server.close(); }
}
