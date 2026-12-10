import OpenAI from "openai";
import { expect, it } from "vitest";
import { ManagedAgents } from "../ai/managed-agents";


it("updates the existing session's Google MCP and vault references without replacing other tools", async () => {
  const { googleReadTools, googleScopes, googleSessionTool, googleEndpoints } = await import("../integration/google-workspace");
  const tools = googleReadTools(googleScopes).map(p => googleSessionTool(p, "credential-" + p.service));
  const native = { id: "session-1", status: "idle", vault_ids: ["business-vault"], agent: { tools: [
    { type: "mcp", server_label: "aicafe", credential_id: "business-credential", transport: { type: "http", server_url: "https://cafe.test/api/employee-mcp" } },
    { type: "memory", store_id: "memory-1" }, { type: "history", store_id: "history-1" },
  ] } };
  const calls: any[] = [];
  const api = new OpenAI({ apiKey: "fixture-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (_request, init) => {
      const body = JSON.parse(String(init?.body)); calls.push(body);
      const returned = body.agent.tools.map((tool: any) => tool.type === "mcp" && tool.server_label === "aicafe"
        ? { ...tool, transport: { type: "http", server_url: tool.transport.server_url } } : tool);
      return Response.json({ ...native, vault_ids: body.vault_ids, agent: { tools: returned } });
    },
  });
  const agents = new ManagedAgents(api, "configured-model", "https://cafe.test/api/employee-mcp");
  type Session = Parameters<ManagedAgents["updateExternalMcp"]>[0];
  expect(await agents.updateExternalMcp({ ...native, status: "in_progress" } as unknown as Session, "google-vault", tools, googleEndpoints, "signed-binding", "x-test-binding")).toBe(false);
  expect(calls).toHaveLength(0);
  expect(await agents.updateExternalMcp(native as unknown as Session, "google-vault", tools, googleEndpoints, "signed-binding", "x-test-binding")).toBe(true);
  expect(calls[0].vault_ids).toEqual(["business-vault", "google-vault"]);
  expect(calls[0].agent.tools).toHaveLength(8);
  expect(calls[0].agent.tools[0].transport.headers["x-test-binding"]).toBe("signed-binding");
  expect(calls[0].agent.tools).toEqual(expect.arrayContaining(native.agent.tools.slice(1)));
  const connected = { ...native, vault_ids: ["business-vault", "google-vault"], agent: { tools: [...native.agent.tools, ...tools] } };
  expect(await agents.updateExternalMcp(connected as unknown as Session, "google-vault", [], googleEndpoints, "signed-binding", "x-test-binding")).toBe(true);
  expect(calls[1].vault_ids).toEqual(["business-vault"]);
  expect(calls[1].agent.tools).toHaveLength(3);
});
