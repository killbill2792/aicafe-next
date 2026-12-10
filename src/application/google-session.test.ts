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


it("round-trips only the confirmed Google grant through model, learning and document updates", async () => {
  const { googleReadTools, googleScopes, googleSessionTool } = await import("../integration/google-workspace");
  const external = { vaultId: "google-vault", tools: googleReadTools(googleScopes).map(p => googleSessionTool(p, "credential-" + p.service)) };
  const scope = { header: "x-test-binding", value: "signed-receipt", external };
  let native: any = { id: "session-1", status: "idle", vault_ids: ["business-vault", external.vaultId], metadata: {},
    agent: { model: "old-model", tools: [{ type: "mcp", server_label: "aicafe", credential_id: "business-credential",
      transport: { type: "http", server_url: "https://cafe.test/api/employee-mcp" } }, ...external.tools] } };
  const requests: any[] = [];
  const api = new OpenAI({ apiKey: "fixture-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (_request, init) => {
      if (init?.method === "GET") return Response.json(native);
      const body = JSON.parse(String(init?.body)); requests.push(body);
      const tools = body.agent.tools?.map((t: any) => t.type === "mcp" && t.transport.headers
        ? { ...t, transport: { type: "http", server_url: t.transport.server_url } } : t);
      native = { ...native, agent: { ...native.agent, ...body.agent, ...(tools ? { tools } : {}) } };
      return Response.json(native);
    },
  });
  const agents = new ManagedAgents(api, "configured-model", "https://cafe.test/api/employee-mcp");
  await agents.ensureSessionModel(native.id, scope);
  expect(await agents.restoreLearning(native, { memory: "memory", history: "history", scope: "cafe" }, scope)).toBe(true);
  await agents.updateDocumentTool(native, { name: "update_document_draft", description: "Native draft update", parameters: {type:"object"} },
    scope.value, scope.header, external);
  for (const update of requests) {
    expect(update.agent.tools.filter((t: any) => t.server_label?.startsWith("google_"))).toEqual(external.tools);
    expect(update.agent.tools.find((t: any) => t.server_label === "aicafe").transport.headers[scope.header]).toBe(scope.value);
  }
  expect(native.agent.tools.some((t: any) => t.type === "memory")).toBe(true);
  const google = native.agent.tools.find((t: any) => t.server_label === "google_gmail");
  google.credential_id = "another-owner-credential";
  const count = requests.length;
  await expect(agents.ensureSessionModel(native.id, scope)).rejects.toThrow("Cannot safely preserve");
  expect(requests).toHaveLength(count);
  google.credential_id = external.tools[0].credential_id;
  native.vault_ids = ["business-vault"];
  await expect(agents.ensureSessionModel(native.id, scope)).rejects.toThrow("Cannot safely preserve");
  expect(requests).toHaveLength(count);
});
