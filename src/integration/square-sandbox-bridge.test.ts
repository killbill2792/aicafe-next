import { describe, expect, it, vi } from "vitest";
import { runSquareSandboxServer, serveSquareSandboxMcp, type SquareServerRunner } from "./square-sandbox-bridge";

const sandbox = { environment: "sandbox" as const, redirectUri: "https://cafe.test/api/workspace/square/callback", clientId: "sandbox-app", clientSecret: "secret" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const rpc = (method: string, params: object = {}, token = "EAAA-sandbox") => new Request("https://cafe.test/api/square-sandbox-mcp", {
  method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
});
const status = (body: object) => vi.fn(async () => json(body)) as unknown as typeof fetch;

describe("Square Sandbox MCP route", () => {
  it("does not exist outside Square Sandbox", async () => {
    expect((await serveSquareSandboxMcp(rpc("tools/list"), undefined)).status).toBe(404);
    expect((await serveSquareSandboxMcp(rpc("tools/list"), { environment: "production", redirectUri: sandbox.redirectUri })).status).toBe(404);
  });

  it("answers only a read-only Sandbox token issued to this deployment's application", async () => {
    const run = vi.fn() as unknown as SquareServerRunner;
    const unsigned = new Request("https://cafe.test/api/square-sandbox-mcp", { method: "POST", body: "{}" });
    expect((await serveSquareSandboxMcp(unsigned, sandbox, status({}), run)).status).toBe(401);
    expect((await serveSquareSandboxMcp(rpc("tools/list"), sandbox, status({ scopes: ["ORDERS_READ"], client_id: "other", merchant_id: "M" }), run)).status).toBe(401);
    expect((await serveSquareSandboxMcp(rpc("tools/list"), sandbox, status({ scopes: ["ORDERS_READ", "ORDERS_WRITE"], client_id: "sandbox-app", merchant_id: "M" }), run)).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });

  it("passes the caller's own token to Square's server and returns its answer unchanged", async () => {
    const tools = [{ name: "make_api_request", inputSchema: { type: "object" } }];
    const run: SquareServerRunner = async (token, use) => {
      expect(token).toBe("EAAA-sandbox");
      return use({ listTools: async () => ({ tools }) } as never);
    };
    const response = await serveSquareSandboxMcp(rpc("tools/list"), sandbox,
      status({ scopes: ["ORDERS_READ"], client_id: "sandbox-app", merchant_id: "M" }), run);
    expect(response.status).toBe(200);
    expect((await response.json()).result.tools).toEqual(tools);
  });
});

describe("Square's open-source MCP server", () => {
  it("serves Square's three tools against Sandbox and refuses every write", async () => {
    await runSquareSandboxServer("not-a-real-token", async client => {
      const { tools } = await client.listTools();
      expect(tools.map(tool => tool.name).sort()).toEqual(["get_service_info", "get_type_info", "make_api_request"]);
      const write = await client.callTool({ name: "make_api_request", arguments: { service: "catalog", method: "upsertObject", request: {} } });
      expect(write.isError).toBe(true);
      expect(JSON.stringify(write.content)).toContain("Write operations are not allowed");
    });
  }, 20_000);
});
