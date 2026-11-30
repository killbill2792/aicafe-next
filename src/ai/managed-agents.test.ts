import OpenAI from "openai";
import { expect, it } from "vitest";
import { ManagedAgents } from "./managed-agents";

it("uses native session authorization, automations and input idempotency", async () => {
  const calls: Array<{ path: string; method: string; headers: Headers; body: Record<string, unknown> }> = [];
  const connector = { type: "mcp", server_label: "supplies", transport: { type: "http", server_url: "https://supplies.test/mcp" } };
  const api = new OpenAI({
    apiKey: "test-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (request, init) => {
      const path = new URL(String(request)).pathname;
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      calls.push({ path, method, headers, body });
      if (method === "GET") return Response.json({ tools: [...calls[0].body.tools as unknown[], connector] });
      if (path.endsWith("/events")) return new Response(null, { status: 202 });
      return Response.json({ id: path.split("/").at(-1), status: "active" });
    },
  });
  const agents = new ManagedAgents(api, "configured-model", "https://cafe.test/api/employee-mcp");
  await agents.saveEmployee({ id: "employee", businessId: "tenant", name: "Luna", instructions: "Current responsibilities", autonomous: true });
  const tools = await agents.sessionTools("agent-id", "employee-token");
  await agents.createSession({
    agentId: "agent-id", tools, metadata: { employee_id: "employee" }, input: "Investigate business evidence",
  });
  await agents.schedule("session-id", { type: "once", name: "Verify", run_at: 1_801_999_000 }, "Follow up");
  await agents.steer("session-id", [{ type: "input_text", text: "Check stock" }], "input-key");
  await agents.cancel("session-id");

  expect(calls.every(({ headers }) => headers.get("openai-beta") === "agents=v1")).toBe(true);
  expect(calls.map(({ path }) => path)).toEqual([
    "/v1/agents", "/v1/agents/agent-id", "/v1/agents/sessions", "/v1/agents/automations",
    "/v1/agents/sessions/session-id/events", "/v1/agents/sessions/session-id/events",
  ]);
  expect(calls[0].body).toMatchObject({ name: "Luna", model: "configured-model", multi_agent: { enabled: true } });
  expect(calls[0].body.tools).toEqual(expect.arrayContaining([{ type: "automations" }]));
  expect(calls[0].body.tools).not.toEqual(expect.arrayContaining([{ type: "programmatic_tool_calling", enabled: false }]));
  expect(JSON.stringify(calls[0].body)).not.toContain("employee-token");
  expect(calls[2].body).toMatchObject({ agent_id: "agent-id", environment: { type: "none" } });
  expect(calls[2].body).not.toHaveProperty("vault_ids");
  expect(calls[2].body.agent).toEqual({ tools: [
    { type: "mcp", server_label: "aicafe", required: true, connection_origin: "service",
      transport: { type: "http", server_url: "https://cafe.test/api/employee-mcp", authorization: "Bearer employee-token" } },
    { type: "automations" }, connector,
  ] });
  expect(calls[3].body).toMatchObject({ target: { type: "existing_session", session_id: "session-id", instructions: "Follow up" } });
  expect(calls[4].headers.get("idempotency-key")).toBe("input-key");
  expect(calls[4].body).toMatchObject({ events: [{ type: "agent.session.input.message" }] });
  expect(calls[5].body).toMatchObject({ events: [{ type: "agent.session.input.cancel" }] });
});

it("never attaches the business credential to a changed MCP origin", async () => {
  const client = new OpenAI({
    apiKey: "test-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async () => Response.json({ tools: [{ type: "mcp", server_label: "aicafe",
      transport: { type: "http", server_url: "https://unrelated.test/mcp" } }] }),
  });
  const agents = new ManagedAgents(client, "configured-model", "https://cafe.test/api/employee-mcp");
  await expect(agents.sessionTools("agent-id", "employee-token")).rejects.toThrow("configured business MCP origin");
});
