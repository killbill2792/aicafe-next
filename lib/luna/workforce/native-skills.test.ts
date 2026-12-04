import OpenAI from "openai";
import { expect, it } from "vitest";
import { ManagedAgents } from "../../../src/ai/managed-agents";

// Provider-only reference: exercise the real pinned SDK with recorded HTTP responses.
// No hosted inference, app Skill loader, live credentials, or production state.
it("preserves independently pinned native Skill versions and unrelated hosted capabilities", async () => {
  const skillId = "skill_fixture_operations";
  const description = "Professional guidance for inventory and suppliers.";
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const client = new OpenAI({
    apiKey: "fixture-key",
    baseURL: "https://fixture.test/v1",
    maxRetries: 0,
    fetch: async (request, init) => {
      const url = new URL(String(request));
      expect(url.origin).toBe("https://fixture.test");
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path: url.pathname, method, body });
      if (method === "GET" && url.pathname === "/v1/skills/" + skillId) {
        return Response.json({ id: skillId, object: "skill", name: "cafe-operations",
          description, created_at: 1, default_version: "2", latest_version: "2" });
      }
      if (method === "GET" && url.pathname === "/v1/skills/" + skillId + "/versions/1") {
        return Response.json({ skill_id: skillId, version: "1", name: "cafe-operations", description });
      }
      if (method === "POST" && url.pathname === "/v1/agents/sessions") {
        return Response.json({ id: "fixture-session-" + calls.length });
      }
      throw new Error("Unexpected recorded provider request: " + method + " " + url.pathname);
    },
  });

  const current = await client.skills.retrieve(skillId);
  const earlier = await client.skills.versions.retrieve("1", { skill_id: skillId });
  expect(current.default_version).toBe("2");
  expect(earlier.version).toBe("1");
  const session = {
    agent_id: "fixture-agent",
    agent: { model: "gpt-6-luna", tools: [{ type: "web_search" as const }] },
    environment: { type: "openai_hosted" as const, desktop: { enabled: true },
      network: { access: "enabled" as const } },
  };
  const first = await client.beta.agents.sessions.create({
    ...session,
    environment: { ...session.environment, skills: [
      { type: "skill_reference", skill_id: skillId, version: earlier.version },
    ] },
  });
  const second = await client.beta.agents.sessions.create({
    ...session,
    environment: { ...session.environment, skills: [
      { type: "skill_reference", skill_id: skillId, version: current.default_version },
    ] },
  });
  expect(first.id).not.toBe(second.id);
  expect(calls.map(({ method, path }) => [method, path])).toEqual([
    ["GET", "/v1/skills/" + skillId],
    ["GET", "/v1/skills/" + skillId + "/versions/1"],
    ["POST", "/v1/agents/sessions"],
    ["POST", "/v1/agents/sessions"],
  ]);
  for (const [index, version] of [[2, "1"], [3, "2"]] as const) {
    expect(calls[index].body).toMatchObject({
      ...session,
      environment: { ...session.environment, skills: [
        { type: "skill_reference", skill_id: skillId, version },
      ] },
    });
  }
  // An old session request does not change when the default pointer is newer.
  // This is SDK transport evidence, not proof of provider execution or model learning.
});

it("uses the native hosted Skills template without replacing existing tools or authorization", async () => {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const client = new OpenAI({
    apiKey: "fixture-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (request, init) => {
      const url = new URL(String(request));
      expect(url.origin).toBe("https://fixture.test");
      const body = JSON.parse(String(init?.body));
      calls.push({ path: url.pathname, body });
      if (url.pathname === "/v1/agents/environments/templates") {
        return Response.json({ id: "fixture-template", object: "agent.environment.template", skills: body.skills });
      }
      if (url.pathname === "/v1/agents/sessions") return Response.json({ id: "fixture-session" });
      throw new Error("Unexpected recorded provider request: " + url.pathname);
    },
  });
  const skills = [
    { type: "skill_reference" as const, skill_id: "skill_fixture_operations", version: "1" },
    { type: "skill_reference" as const, skill_id: "skill_fixture_finance", version: "2" },
  ];
  const template = await client.beta.agents.environments.templates.create({ skills });
  const mcp = { type: "mcp" as const, server_label: "aicafe",
    transport: { type: "http" as const, server_url: "https://cafe.test/mcp" } };
  const input = { agentId: "fixture-agent", tools: [mcp, { type: "web_search" as const }],
    businessVault: { vaultId: "fixture-vault", credentialId: "fixture-credential" },
    metadata: { employee_id: "fixture-employee", business_id: "fixture-tenant" },
    files: [{ type: "inline" as const, path: "/workspace/notes.txt", data: "bm90ZXM=" }],
  };
  await new ManagedAgents(client, "gpt-6-luna", "https://cafe.test/mcp", [], undefined, template.id).createSession(input);
  await new ManagedAgents(client, "gpt-6-luna", "https://cafe.test/mcp").createSession(input);
  expect(calls[0]).toEqual({ path: "/v1/agents/environments/templates", body: { skills } });
  const first = calls[1].body;
  const second = calls[2].body;
  expect(first.environment).toEqual({ type: "openai_hosted", desktop: { enabled: true },
    network: { access: "enabled" }, environment_template_id: template.id, files: input.files });
  expect(second.environment).toEqual({ type: "openai_hosted", desktop: { enabled: true },
    network: { access: "enabled" }, files: input.files });
  const { environment: _first, ...withTemplate } = first;
  const { environment: _second, ...withoutTemplate } = second;
  expect(withTemplate).toEqual(withoutTemplate);
  expect(first).toMatchObject({ agent: { model: "gpt-6-luna", tools: [
    { ...mcp, credential_id: "fixture-credential" }, { type: "web_search" },
    { type: "computer_use", include_screenshots: true },
  ] }, vault_ids: ["fixture-vault"], metadata: input.metadata });
});
