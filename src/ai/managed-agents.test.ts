import OpenAI from "openai";
import { expect, it } from "vitest";
import { ManagedAgents } from "./managed-agents";

it("uses the managed API for vaults, sessions, native routines and input receipts", async () => {
  const calls: Array<{ path: string; method: string; headers: Headers; body: Record<string, unknown> }> = [];
  const api = new OpenAI({
    apiKey: "test-key",
    baseURL: "https://fixture.test/v1",
    maxRetries: 0,
    fetch: async (request, init) => {
      const path = new URL(String(request)).pathname;
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      calls.push({ path, method, headers, body });
      if (method === "GET") return Response.json({ data: [], has_more: false });
      if (path.endsWith("/events")) return new Response(null, { status: 202 });
      return Response.json({ id: path.split("/").at(-1), status: "active" });
    },
  });
  const agents = new ManagedAgents(api, "configured-model", "https://cafe.test/api/employee-mcp");
  await agents.saveEmployee({ id: "employee", businessId: "tenant", name: "Luna", instructions: "Current responsibilities" });
  await agents.createVault("employee");
  await agents.grantVault("vault-id", "employee-token");
  await agents.createSession({
    agentId: "agent-id", vaultId: "vault-id", metadata: { employee_id: "employee" },
    input: "Investigate business evidence", autonomous: true,
  });
  await agents.schedule("session-id", { type: "once", name: "Verify", run_at: 1_801_999_000 }, "Follow up");
  await agents.steer("session-id", [{ type: "input_text", text: "Check stock" }], "input-key");
  await agents.cancel("session-id");

  expect(calls.every(({ headers }) => headers.get("openai-beta") === "agents=v1")).toBe(true);
  expect(calls[0].body).toMatchObject({ name: "Luna", model: "configured-model", multi_agent: { enabled: true } });
  expect(calls[0].body.tools).not.toEqual(expect.arrayContaining([expect.objectContaining({ type: "automations" })]));
  expect(calls[3].body).toMatchObject({ auth: { type: "static_bearer", token: "employee-token" } });
  expect(calls[4].body).toMatchObject({
    agent_id: "agent-id", vault_ids: ["vault-id"], environment: { type: "none" },
    agent: { tools: expect.arrayContaining([expect.objectContaining({ type: "automations" })]) },
  });
  expect(calls[5].body).toMatchObject({
    target: { type: "existing_session", session_id: "session-id", instructions: "Follow up" },
  });
  expect(calls[6].headers.get("idempotency-key")).toBe("input-key");
  expect(calls[6].body).toMatchObject({ events: [{ type: "agent.session.input.message" }] });
  expect(calls[7].body).toMatchObject({ events: [{ type: "agent.session.input.cancel" }] });
});
