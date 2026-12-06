import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import OpenAI, { toFile } from "openai";
import { describe, expect, it } from "vitest";
import { ManagedAgents } from "../../src/ai/managed-agents";

const postgresUrl = process.env.AICAFE_TEST_POSTGRES_URL;
if (postgresUrl) {
  const database = new URL(postgresUrl);
  if (!["127.0.0.1", "localhost"].includes(database.hostname) || database.pathname !== "/aicafe_workforce_test") {
    throw new Error("Team 4 persistence acceptance requires the disposable loopback PostgreSQL marker.");
  }
}

describe("Team 4 recorded learning", () => {
  it("passes the recorded evaluator and shared-evidence oracle checks", () => {
    execFileSync(process.execPath, [
      "--test",
      "tests/cognitive-learning/recorded-evidence.check.cjs",
      "tests/cognitive-learning/recorded-policy.check.cjs",
      "tests/cognitive-learning/recorded-vendor.check.cjs",
      "tests/cognitive-learning/shared-knowledge-evidence.check.cjs",
    ], { stdio: "inherit" });
  });

  it.skipIf(!postgresUrl)(
    "passes native learning lifecycle through real owner HTTP, SDK transport, and business authorization",
    () => {
      execFileSync(process.execPath, [
        "tests/cognitive-learning/disposable-learning.cjs",
      ], { stdio: "inherit", timeout: 300000 });
    },
    310000,
  );
});

it("uploads the actual experiential Skill and pins its version in the existing native template (recorded SDK HTTP)", async () => {
  const source = readFileSync("skills/workforce/cafe-experiential-learning/SKILL.md", "utf8");
  const id = "skill_fixture_learning";
  const calls: string[] = [];
  let templateBody: unknown;
  let sessionBody: unknown;
  const client = new OpenAI({
    apiKey: "fixture-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (request, init) => {
      const url = new URL(String(request));
      expect(url.origin).toBe("https://fixture.test");
      calls.push((init?.method ?? "GET") + " " + url.pathname);
      if (url.pathname === "/v1/skills" && init?.method === "POST") {
        const form = init.body instanceof FormData ? init.body : await new Request(url, init).formData();
        const file = Array.from(form.values()).find(value => typeof value !== "string");
        expect(file && typeof file !== "string" && await file.text()).toBe(source);
        return Response.json({ id, object: "skill", name: "cafe-experiential-learning",
          description: "Experiential learning", created_at: 1, default_version: "1", latest_version: "1" });
      }
      if (url.pathname === "/v1/skills/" + id + "/versions/1") {
        return Response.json({ skill_id: id, version: "1", name: "cafe-experiential-learning" });
      }
      if (url.pathname === "/v1/agents/environments/templates") {
        templateBody = JSON.parse(String(init?.body));
        return Response.json({ id: "fixture-template", object: "agent.environment.template" });
      }
      if (url.pathname === "/v1/agents/sessions") {
        sessionBody = JSON.parse(String(init?.body));
        return Response.json({ id: "fixture-session" });
      }
      throw new Error("Unexpected recorded provider request: " + url.pathname);
    },
  });
  const uploaded = await client.skills.create({ files: [await toFile(Buffer.from(source), "SKILL.md")] });
  const pinned = await client.skills.versions.retrieve(uploaded.default_version, { skill_id: uploaded.id });
  const skills = [
    { type: "skill_reference" as const, skill_id: "skill_fixture_operations", version: "1" },
    { type: "skill_reference" as const, skill_id: uploaded.id, version: pinned.version },
  ];
  const template = await client.beta.agents.environments.templates.create({ skills });
  await new ManagedAgents(client, "gpt-6-luna", "https://fixture.test/mcp", [], undefined, template.id).createSession({
    agentId: "fixture-agent", tools: [{ type: "web_search" }],
    metadata: { employee_id: "fixture-employee", business_id: "fixture-business" },
  });
  expect(templateBody).toEqual({ skills });
  expect(sessionBody).toMatchObject({ environment: { environment_template_id: template.id },
    agent: { tools: [{ type: "web_search" }, { type: "computer_use", include_screenshots: true }] } });
  expect(calls).toEqual(["POST /v1/skills", "GET /v1/skills/" + id + "/versions/1",
    "POST /v1/agents/environments/templates", "POST /v1/agents/sessions"]);
});
