import OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import { expect, it } from "vitest";
import { ManagedAgents } from "./managed-agents";

it("delivers a fragmented browser frame and the following status through the native session stream, then detaches", async () => {
  const image = "data:image/jpeg;base64," + "A".repeat(256 * 1024);
  const frame = { type: "agent.session.turn.item.done", item: {
    id: "frame", type: "computer_use_call", output: { type: "computer_screenshot", image_url: image },
  } };
  const status = { type: "agent.session.in_progress" };
  let requests = 0;
  let cancelled = false;
  const api = new OpenAI({ apiKey: "fixture", maxRetries: 0, fetch: async (url, init) => {
    requests++;
    expect(init?.method).toBe("GET");
    expect(new URL(String(url)).pathname).toContain("/agents/sessions/sess_screen/events");
    return new Response(new ReadableStream({
      start(controller) {
        const bytes = new TextEncoder().encode([frame, status].map(event => "data: " + JSON.stringify(event) + "\r\n\r\n").join(""));
        for (let i = 0; i < bytes.length; i += 8192) controller.enqueue(bytes.slice(i, i + 8192));
      },
      cancel() { cancelled = true; },
    }), { headers: { "Content-Type": "text/event-stream" } });
  } });
  const agents = new ManagedAgents(api, "fixture", "https://cafe.test/api/employee-mcp");
  const controller = new AbortController();
  const stream = await agents.subscribe("sess_screen", controller.signal);
  const reader = stream[Symbol.asyncIterator]();
  expect((await reader.next()).value).toEqual(frame);
  expect((await reader.next()).value).toEqual(status);
  controller.abort();
  await reader.return?.();
  expect(cancelled).toBe(true);
  expect(requests).toBe(1);
});

it("checks synthetic vendor tool use, streamed continuation and context usage through configurable inference", async () => {
  const live = process.env.AICAFE_TEST_VERCEL_GATEWAY === "1";
  const token = live ? process.env.VERCEL_OIDC_TOKEN?.trim() : undefined;
  if (live && !token) throw new Error("Live Gateway verification requires the Vercel project OIDC token.");
  const model = "nvidia/nemotron-3.5-lightning-free";
  const baseURL = "https://ai-gateway.vercel.sh/v1";
  const vendorCall = { id: "fixture_stock", type: "function" as const, function: { name: "read_vendor_stock", arguments: "{}" } };
  const evidence = JSON.stringify({ source: "synthetic vendor", oatMilkLiters: 3 });
  const vendorTool: ChatCompletionTool = {
    type: "function", function: {
      name: "read_vendor_stock",
      description: "Read the latest verified oat milk count from the authorized inventory vendor.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  };
  const provider = new OpenAI({
    apiKey: token ?? "fixture-key", baseURL, maxRetries: 0, timeout: 45_000,
    ...(!live ? {
      fetch: async (request, init) => {
        expect(String(request)).toBe(baseURL + "/chat/completions");
        const body = JSON.parse(String(init?.body));
        expect(body.model).toBe(model);
        const common = { id: "synthetic-completion", created: 1, model };
        if (!body.stream) {
          expect(body.tools).toEqual([vendorTool]);
          return Response.json({ ...common, object: "chat.completion", choices: [{
            index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [vendorCall] },
          }] });
        }
        expect(body.messages.at(-1)).toEqual({ role: "tool", tool_call_id: vendorCall.id, content: evidence });
        const chunks = [
          { choices: [{ index: 0, delta: { role: "assistant", content: "Reorder " }, finish_reason: null }] },
          { choices: [{ index: 0, delta: { content: "9 liters." }, finish_reason: "stop" }] },
        ];
        return new Response(chunks.map(chunk => `data: ${JSON.stringify({ ...common, object: "chat.completion.chunk", ...chunk })}\n\n`).join("") + "data: [DONE]\n\n",
          { headers: { "Content-Type": "text/event-stream" } });
      },
    } : {}),
  });
  const task: ChatCompletionMessageParam = {
    role: "user", content: "Harbor Quay Café aims to have 12 liters of oat milk. Use the verified inventory tool, then state how many liters to reorder. Keep it brief.",
  };
  const started = await provider.chat.completions.create({
    model, messages: [task], tools: [vendorTool], tool_choice: "required", max_tokens: 1024,
  });
  const assistant = started.choices[0].message;
  const calls = assistant.tool_calls ?? [];
  expect(calls).toHaveLength(1);
  const [call] = calls;
  expect(call).toMatchObject({ type: "function", function: { name: "read_vendor_stock" } });
  const conversation: ChatCompletionMessageParam[] = [
    task,
    { role: "assistant", content: assistant.content, tool_calls: calls },
    { role: "tool", tool_call_id: call.id, content: evidence },
  ];
  const retainedHistory: ChatCompletionMessageParam[] = [{
    role: "user", content: "Historical fictional service notes. They predate the current oat milk count.\n" +
      Array.from({ length: 60 }, (_, index) => `Service note ${index + 1}: breakfast takeaway orders included espresso, tea and pastry.`).join("\n"),
  }, { role: "assistant", content: "These notes describe earlier service." }];
  const scenarios = { fresh: conversation, retained: [...retainedHistory, ...conversation] };
  for (const [scenario, messages] of Object.entries(scenarios)) {
    const stream = provider.chat.completions.stream({
      model, messages, tools: [vendorTool], max_tokens: 1024, stream_options: { include_usage: true },
    });
    let deltas = 0;
    stream.on("content", () => { deltas++; });
    const completion = await stream.finalChatCompletion();
    expect(deltas).toBeGreaterThan(0);
    expect(completion.choices[0].message.content).toMatch(/\b(?:9|nine)\s*(?:l(?:it(?:er|re)s?)?\b)/i);
    console.info("Synthetic inference", { provider: live ? "vercel-gateway" : "recorded", model, scenario,
      initialUsage: started.usage ?? null, continuationUsage: completion.usage ?? null });
  }
}, 150_000);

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
      if (method === "GET") return Response.json(path.includes("/sessions/")
        ? { id: "session-id", agent: { model: "configured-model" } }
        : { model: "configured-model", tools: [...calls[0].body.tools as unknown[], connector] });
      if (path.endsWith("/events")) return new Response(null, { status: 202 });
      return Response.json({ id: path.split("/").at(-1), status: "active" });
    },
  });
  const agents = new ManagedAgents(api, "configured-model", "https://cafe.test/api/employee-mcp");
  await agents.saveEmployee({ id: "employee", businessId: "tenant", name: "Luna", instructions: "Current responsibilities", autonomous: true });
  const tools = await agents.sessionTools("agent-id");
  const input = [{ type: "input_text", text: "Investigate this delivery" },
    { type: "input_image", image_url: "https://cafe.test/delivery.jpg" }] as const;
  await agents.createSession({
    agentId: "agent-id", tools, businessVault: { vaultId: "vault-1", credentialId: "cred-1" }, metadata: { employee_id: "employee" }, input: [...input],
    instructions: "Owner presentation objective",
    files: [{ type: "inline", path: "/workspace/report.pdf", data: "JVBERg==" }],
  });
  await agents.schedule("session-id", { type: "once", name: "Verify", run_at: 1_801_999_000 }, "Follow up");
  await agents.steer("session-id", [{ type: "input_text", text: "Check stock" }], "input-key");
  await agents.cancel("session-id");
  await agents.answerApproval("session-id", "native-approval", "deny");

  expect(calls.every(({ headers }) => headers.get("openai-beta") === "agents=v1")).toBe(true);
  expect(calls.map(({ path }) => path)).toEqual([
    "/v1/agents", "/v1/agents/agent-id", "/v1/agents/sessions", "/v1/agents/sessions/session-id", "/v1/agents/automations",
    "/v1/agents/sessions/session-id", "/v1/agents/sessions/session-id/events", "/v1/agents/sessions/session-id/events", "/v1/agents/sessions/session-id/events",
  ]);
  expect(calls[0].body).toMatchObject({ name: "Luna", model: "configured-model", multi_agent: { enabled: false } });
  expect(calls[0].body.tools).toEqual(expect.arrayContaining([{ type: "web_search" }]));
  expect(calls[0].body.tools).not.toContainEqual({ type: "automations" });
  expect(calls[0].body.tools).not.toEqual(expect.arrayContaining([{ type: "programmatic_tool_calling", enabled: false }]));
  expect(JSON.stringify(calls[0].body)).not.toContain("employee-token");
  expect(calls[2].body).toMatchObject({ agent_id: "agent-id", environment: { type: "openai_hosted", network: { access: "enabled" } }, input: [{ role: "user", content: input }] });
  expect(JSON.stringify(calls[2].body)).not.toContain("desktop");
  expect(calls[2].body.vault_ids).toEqual(["vault-1"]);
  expect(calls[2].body).toMatchObject({ environment: { files: [{ type: "inline", path: "/workspace/report.pdf", data: "JVBERg==" }] } });
  expect(JSON.stringify(calls[2].body)).not.toContain("authorization");
  expect(calls[2].body.agent).toEqual({ model: "configured-model", multi_agent: { enabled: false }, instructions: "Owner presentation objective", tools: [
    { type: "mcp", server_label: "aicafe", required: false, connection_origin: "service",
      credential_id: "cred-1", transport: { type: "http", server_url: "https://cafe.test/api/employee-mcp" } },
    { type: "web_search" }, connector,
  ] });
  expect(calls[4].body).toMatchObject({ target: { type: "existing_session", session_id: "session-id", instructions: "Follow up" } });
  expect(calls[6].headers.get("idempotency-key")).toBe("input-key");
  expect(calls[6].body).toMatchObject({ events: [{ type: "agent.session.input.message" }] });
  expect(calls[7].body).toMatchObject({ events: [{ type: "agent.session.input.cancel" }] });
  expect(calls[8].body).toEqual({ events: [{ type: "agent.session.input.mcp_approval_request_result",
    request_id: "native-approval", response: { type: "mcp_tool_call", decision: "deny" } }] });
});

it("continues one native session with only new messages and never resends transcript history", async () => {
  const events: Record<string, unknown>[] = [];
  const sessionId = "native-state-session";
  const client = new OpenAI({
    apiKey: "test-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (request, init) => {
      const path = new URL(String(request)).pathname;
      if (init?.method === "GET" && path.endsWith("/" + sessionId))
        return Response.json({ id: sessionId, status: "idle", agent: { model: "configured-model", tools: [] } });
      if (init?.method === "POST" && path.endsWith("/events")) {
        events.push(JSON.parse(String(init.body)));
        return new Response(null, { status: 202 });
      }
      throw new Error("Unexpected native session request " + path);
    },
  });
  const agents = new ManagedAgents(client, "configured-model", "https://cafe.test/api/employee-mcp");
  await agents.steer(sessionId, [{ type: "input_text", text: "What changed in today's sales?" }], "turn-one");
  await agents.steer(sessionId, [{ type: "input_text", text: "And what explains the margin?" }], "turn-two");
  expect(events).toEqual([
    { events: [{ type: "agent.session.input.message", input: [{ role: "user", content: [{ type: "input_text", text: "What changed in today's sales?" }] }] }] },
    { events: [{ type: "agent.session.input.message", input: [{ role: "user", content: [{ type: "input_text", text: "And what explains the margin?" }] }] }] },
  ]);
});

it("never attaches the business credential to a changed MCP origin", async () => {
  const client = new OpenAI({
    apiKey: "test-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async () => Response.json({ tools: [{ type: "mcp", server_label: "aicafe",
      transport: { type: "http", server_url: "https://unrelated.test/mcp" } }] }),
  });
  const agents = new ManagedAgents(client, "configured-model", "https://cafe.test/api/employee-mcp");
  await expect(agents.sessionTools("agent-id")).rejects.toThrow("configured business MCP origin");
});

it("uses SDK retries for safe reads and keyed messages but never repeats an uncertain create", async () => {
  const attempted = new Map<string, number>();
  const submissions: string[] = [];
  const client = new OpenAI({
    apiKey: "test-key", baseURL: "https://fixture.test/v1",
    fetch: async (request, init) => {
      const path = new URL(String(request)).pathname;
      const number = (attempted.get(path) ?? 0) + 1;
      attempted.set(path, number);
      if (path.endsWith("/events")) submissions.push(new Headers(init?.headers).get("idempotency-key")!);
      if (number === 1) return Response.json({ error: { message: "Provider acknowledgement unavailable" } }, {
        status: 503, headers: { "retry-after-ms": "1" },
      });
      return path.endsWith("/events") ? new Response(null, { status: 202 }) : Response.json({ id: "existing-session", agent: { model: "configured-model" } });
    },
  });
  const agents = new ManagedAgents(client, "configured-model", "https://cafe.test/api/employee-mcp");
  await expect(agents.session("existing-session")).resolves.toMatchObject({ id: "existing-session" });
  await agents.steer("existing-session", [{ type: "input_text", text: "Check deliveries." }], "original-key");
  await expect(agents.createSession({ agentId: "saved-agent", tools: [], metadata: {}, input: "New assignment" }))
    .rejects.toMatchObject({ status: 503 });
  expect(Object.fromEntries(attempted)).toEqual({
    "/v1/agents/sessions/existing-session": 3,
    "/v1/agents/sessions/existing-session/events": 2,
    "/v1/agents/sessions": 1,
  });
  expect(submissions).toEqual(["original-key", "original-key"]);
});

it("saves Assistant UI's prompt_user as a blocking native function tool and returns the owner's answer as its result", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const api = new OpenAI({
    apiKey: "test-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (_request, init) => {
      if (init?.method === "GET") return Response.json({ model: "configured-model", tools: [
        { type: "mcp", server_label: "aicafe", transport: { type: "http", server_url: "https://cafe.test/api/employee-mcp" } },
        { type: "web_search" },
      ] });
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ id: "saved", status: "active" });
    },
  });
  const promptUser = { type: "function" as const, async: false, name: "prompt_user", description: "Ask the owner.", parameters: { type: "object" } };
  const agents = new ManagedAgents(api, "configured-model", "https://cafe.test/api/employee-mcp", [promptUser]);
  await agents.saveEmployee({ id: "employee", businessId: "tenant", name: "Luna", instructions: "Plan events", autonomous: false });
  expect(await agents.sessionTools("existing-profile")).toEqual(expect.arrayContaining([promptUser, { type: "web_search" }]));
  await agents.submitToolResult("session-id", { callId: "call_1", turnId: "turn_1", output: '{"label":"Yes"}' });
  expect(bodies[0].tools).toEqual(expect.arrayContaining([promptUser]));
  expect(bodies[1]).toEqual({ events: [{ type: "agent.session.input.tool_result", call_id: "call_1", turn_id: "turn_1", success: true, output: '{"label":"Yes"}' }] });
});

it("adds the configured function tools to sessions of employees saved before they existed", async () => {
  const mcp = { type: "mcp", server_label: "aicafe", transport: { type: "http", server_url: "https://cafe.test/api/employee-mcp" } };
  const api = new OpenAI({
    apiKey: "test-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async () => Response.json({ id: "agent-id", model: "m", tools: [mcp] }),
  });
  const promptUser = { type: "function" as const, async: false, name: "prompt_user", description: "Ask the owner.", parameters: { type: "object" } };
  const tools = await new ManagedAgents(api, "m", "https://cafe.test/api/employee-mcp", [promptUser]).sessionTools("agent-id");
  expect(tools.filter((tool) => tool.type === "function")).toEqual([promptUser]);
  const saved = await new ManagedAgents(new OpenAI({ apiKey: "k", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async () => Response.json({ id: "agent-id", model: "m", tools: [mcp, { ...promptUser, async: true }] }) }), "m", "https://cafe.test/api/employee-mcp", [promptUser]).sessionTools("agent-id");
  expect(saved.filter((tool) => tool.type === "function")).toEqual([promptUser]);
});

it("uses native session pagination, metadata updates and deletion without starting a turn", async () => {
  const calls: Array<{ method: string; url: URL; body: unknown }> = [];
  const client = new OpenAI({
    apiKey: "fixture-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (request, init) => {
      const url = new URL(String(request));
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (method === "GET") return Response.json({ data: [{ id: "session-2" }], has_more: true });
      if (method === "DELETE") return Response.json({ id: "session-2", deleted: true, object: "agent.session.deleted" });
      return Response.json({ id: "session-2", metadata: body.metadata });
    },
  });
  const agents = new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp");
  const page = await agents.sessionPage({ business_id: "business", requester: "owner" }, { after: "session-1", limit: 2 });
  expect(page.data[0].id).toBe("session-2");
  expect(page.hasNextPage()).toBe(true);
  const metadata = { business_id: "business", requester: "owner", title: "Renamed", aicafe_archived: "true" };
  await agents.updateSessionMetadata("session-2", metadata);
  expect((await agents.deleteSession("session-2")).deleted).toBe(true);
  expect(calls[0].url.searchParams.get("after")).toBe("session-1");
  expect(calls[0].url.searchParams.get("limit")).toBe("2");
  expect(calls[1].body).toEqual({ metadata });
  expect(calls.map(({ method }) => method)).toEqual(["GET", "POST", "DELETE"]);
});

it("uses the native Vercel machine header only on the verified business MCP in staging", async () => {
  const canonical = "https://cafe.test/api/employee-mcp";
  const staging = "https://cafe-git-test.vercel.app/api/employee-mcp";
  const unrelated = { type: "mcp", server_label: "unrelated", transport: { type: "http", server_url: "https://unrelated.test/mcp" } };
  const api = new OpenAI({ apiKey: "fixture-key", baseURL: "https://fixture.test/v1",
    fetch: async () => Response.json({ model: "fixture-model", tools: [
      { type: "mcp", server_label: "aicafe", transport: { type: "http", server_url: canonical } }, unrelated,
    ] }) });
  const agents = new ManagedAgents(api, "fixture-model", canonical, [], { url: staging, protectionSecret: "fixture-bypass" });
  expect(await agents.sessionTools("agent")).toEqual([
    { type: "mcp", server_label: "aicafe", required: false, connection_origin: "service",
      transport: { type: "http", server_url: staging,
        headers: { "x-vercel-protection-bypass": "fixture-bypass" } } },
    unrelated,
  ]);
  const prod = new ManagedAgents(api, "fixture-model", canonical);
  expect(await prod.sessionTools("agent")).toEqual([
    { type: "mcp", server_label: "aicafe", required: false, connection_origin: "service",
      transport: { type: "http", server_url: canonical } }, unrelated,
  ]);
});

it("uses the official Vault and credential API with scoped metadata and exact MCP URL", async () => {
  const calls: Array<{ path: string; method: string; body: Record<string, unknown> }> = [];
  const metadata = { business_id: "tenant", owner_id: "owner", employee_id: "employee" };
  const canonical = "https://cafe.test/api/employee-mcp";
  const staging = "https://cafe-git-test.vercel.app/api/employee-mcp";
  const credentialMetadata = { ...metadata, endpoint: staging };
  const vault = { id: "vault_1", metadata };
  const credential = { id: "cred_1", metadata: credentialMetadata, auth: { type: "static_bearer", mcp_server_url: staging } };
  const api = new OpenAI({ apiKey: "fixture-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (request, init) => {
      const path = new URL(String(request)).pathname;
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ path, method, body });
      const item = path.includes("credentials") ? credential : vault;
      if (method === "GET") return Response.json({ data: [item], has_more: false });
      return Response.json(item);
    } });
  const agents = new ManagedAgents(api, "m", canonical, [], { url: staging, protectionSecret: "fixture-bypass" });
  expect((await agents.createEmployeeVault(metadata)).id).toBe(vault.id);
  expect((await agents.createBusinessCredential(vault.id, credentialMetadata, "fixture-token")).id).toBe(credential.id);
  expect((await agents.findEmployeeVault(metadata))?.id).toBe(vault.id);
  expect((await agents.findBusinessCredential(vault.id, credentialMetadata))?.id).toBe(credential.id);
  expect(await agents.findEmployeeVault({ ...metadata, employee_id: "unrelated" })).toBeUndefined();
  await agents.deleteEmployeeVault(vault.id);
  expect(calls[0]).toMatchObject({ path: "/v1/vaults", method: "POST", body: { metadata } });
  expect(calls[1]).toMatchObject({ path: "/v1/vaults/vault_1/credentials", method: "POST", body: {
    metadata: credentialMetadata, auth: { type: "static_bearer", mcp_server_url: staging, token: "fixture-token" },
  } });
  expect(calls.at(-1)).toMatchObject({ path: "/v1/vaults/vault_1", method: "DELETE" });
});


it("pins Luna on a new native session and reconciles an existing saved agent and session without recreating either", async () => {
  const calls: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  let savedModel = "gpt-6.2-astra";
  let sessionModel = "gpt-6.2-astra";
  const mcp = { type: "mcp", server_label: "aicafe", transport: { type: "http", server_url: "https://cafe.test/mcp" } };
  const api = new OpenAI({ apiKey: "fixture-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (request, init) => {
      const path = new URL(String(request)).pathname;
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ method, path, body });
      if (path === "/v1/agents/agent-1") {
        if (method === "POST") savedModel = body.model;
        return Response.json({ id: "agent-1", model: savedModel, tools: [mcp] });
      }
      if (path === "/v1/agents/sessions/session-1") {
        if (method === "POST") sessionModel = body.agent.model;
        return Response.json({ id: "session-1", agent: { model: sessionModel } });
      }
      if (path.endsWith("/events")) return new Response(null, { status: 202 });
      return Response.json({ id: "new-session", agent: { model: body.agent.model } });
    } });
  const agents = new ManagedAgents(api, "gpt-6-luna", "https://cafe.test/mcp");
  const tools = await agents.sessionTools("agent-1");
  await agents.createSession({ agentId: "agent-1", tools, metadata: {}, input: "New conversation" });
  await agents.steer("session-1", [{ type: "input_text", text: "Continue" }], "first");
  await agents.steer("session-1", [{ type: "input_text", text: "Continue again" }], "second");
  expect(calls.filter(c => c.method === "POST").map(c => ({ path: c.path, model: c.body.model ?? (c.body.agent as { model?: string } | undefined)?.model }))).toEqual([
    { path: "/v1/agents/agent-1", model: "gpt-6-luna" },
    { path: "/v1/agents/sessions", model: "gpt-6-luna" },
    { path: "/v1/agents/sessions/session-1", model: "gpt-6-luna" },
    { path: "/v1/agents/sessions/session-1/events", model: undefined },
    { path: "/v1/agents/sessions/session-1/events", model: undefined },
  ]);
});


it("uses the native hosted environment, browser tool, file service and separate approval events", async () => {
  const calls: Array<{ path: string; method: string; body: Record<string, unknown> }> = [];
  const client = new OpenAI({ apiKey: "fixture", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (request, init) => {
      const path = new URL(String(request)).pathname;
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ path, method, body });
      if (path.endsWith("/events")) return new Response(null, { status: 202 });
      if (path.endsWith("/files") && method === "GET") return Response.json({ data: [{ path: "/workspace/report.csv", size_bytes: 10 }], next: null, has_more: false });
      return Response.json({ id: "native", status: "connected", path: "/workspace/report.csv", size_bytes: 10 });
    } });
  const agents = new ManagedAgents(client, "gpt-6-luna", "https://fixture.test/mcp");
  const tools = [{ type: "web_search" as const }];
  await agents.createSession({ agentId: "employee", tools, metadata: {}, input: "Read reports" });
  await agents.createSession({ agentId: "employee", tools, metadata: {}, input: "Read SQL" });
  await agents.environment("env-native");
  await agents.environmentFiles("env-native");
  await agents.uploadEnvironmentFile("env-native", "/workspace/report.csv", "YQ==");
  await agents.answerComputerApproval("native", "origin", { type: "browser_origin_access", decision: "approve" });
  await agents.answerComputerApproval("native", "signin", { type: "browser_authentication", action: "submit", fields: [{ field_id: "code", value: "fixture-only" }] });
  // The shared live browser is the only computer: hosted sessions keep files and code, not the provider computer.
  expect(calls[0].body).toMatchObject({ agent: { model: "gpt-6-luna", tools: [{ type: "web_search" }] },
    environment: { type: "openai_hosted", network: { access: "enabled" } } });
  expect(JSON.stringify(calls[0].body)).not.toContain("computer_use");
  expect(JSON.stringify(calls[0].body)).not.toContain("desktop");
  expect(calls[1].body).toMatchObject({ environment: { type: "openai_hosted", network: { access: "enabled" } }, agent: { tools } });
  expect(calls[2].path).toBe("/v1/agents/environments/env-native");
  expect(calls[3].path).toBe("/v1/agents/environments/env-native/files");
  expect(calls[4].body).toEqual({ type: "inline", path: "/workspace/report.csv", data: "YQ==" });
  expect(calls[5].body).toEqual({ events: [{ type: "agent.session.input.computer_use_approval_request_result", request_id: "origin", response: { type: "browser_origin_access", decision: "approve" } }] });
  expect(calls[6].body).toMatchObject({ events: [{ type: "agent.session.input.computer_use_approval_request_result", request_id: "signin", response: { type: "browser_authentication", action: "submit" } }] });
});

it("uses the native maximum page size for employee session and automation reconciliation", async () => {
  const calls: URL[] = [];
  const api = new OpenAI({
    apiKey: "test-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (request) => {
      calls.push(new URL(String(request)));
      return Response.json({ data: [], has_more: false, object: "list" });
    },
  });
  const agents = new ManagedAgents(api, "configured-model", "https://cafe.test/api/employee-mcp");
  for await (const _session of agents.sessions("agent-id", { employee_id: "employee" })) { /* empty */ }
  for await (const _automation of agents.routines("session-id")) { /* empty */ }
  expect(calls.map(url => [url.pathname, url.searchParams.get("limit")])).toEqual([
    ["/v1/agents/sessions", "100"], ["/v1/agents/automations", "100"],
  ]);
  expect(calls[0].searchParams.get("agent_id")).toBe("agent-id");
  expect(calls[1].searchParams.get("session_id")).toBe("session-id");
});


it("delegates deferred function discovery to native tool search without duplicating it", async () => {
  const mcp = { type: "mcp", server_label: "aicafe", transport: { type: "http", server_url: "https://cafe.test/mcp" } };
  const prompt = { type: "function" as const, name: "prompt_user", async: false, defer_loading: true, description: "Ask the owner", parameters: { type: "object" } };
  for (const alreadyConfigured of [false, true]) {
    const bodies: Record<string, unknown>[] = [];
    const client = new OpenAI({ apiKey: "fixture", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (_url, init) => {
        if (init?.method === "POST") {
          bodies.push(JSON.parse(String(init.body)));
          return Response.json({ id: "agent-id" });
        }
        return Response.json({ id: "agent-id", model: "m", tools: [mcp, ...(alreadyConfigured ? [{ type: "tool_search" }] : [])] });
      } });
    const agents = new ManagedAgents(client, "m", "https://cafe.test/mcp", [prompt]);
    await agents.saveEmployee({ id: "employee", businessId: "tenant", name: "Luna", instructions: "Work", autonomous: false });
    expect(bodies[0].tools).toEqual(expect.arrayContaining([prompt, { type: "tool_search" }]));
    const tools = await agents.sessionTools("agent-id");
    expect(tools.filter(tool => tool.type === "tool_search")).toEqual([{ type: "tool_search" }]);
    expect(tools).toContainEqual(prompt);
  }
});


it("adds the native document update tool without replacing credentials or unrelated capabilities", async () => {
  const mcp = {type:"mcp",server_label:"aicafe",credential_id:"cred",transport:{type:"http",server_url:"https://fixture.test/mcp"}};
  const native = {id:"session-id",agent:{tools:[mcp,{type:"web_search"},{type:"computer_use"}]}};
  const update = {name:"update_document_draft" as const,description:"Update editable document",parameters:{type:"object",properties:{id:{type:"string"},markdown:{type:"string"}}}};
  const requests: unknown[] = [];
  const client = new OpenAI({apiKey:"k",baseURL:"https://fixture.test/v1",maxRetries:0,fetch:async (_url,init)=>{
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    return Response.json({ ...native, agent: { ...native.agent, tools: body.agent.tools } });
  }});
  const agents = new ManagedAgents(client,"m","https://fixture.test/mcp");
  type Session = Parameters<typeof agents.updateDocumentTool>[0];
  await agents.updateDocumentTool(native as unknown as Session,update,"scope","x-scope");
  expect(requests).toEqual([{agent:{tools:[
    {...mcp,request_metadata:{aicafe_scope_fingerprint:expect.any(String)},transport:{...mcp.transport,headers:{"x-scope":"scope"}}},
    {type:"web_search"},{type:"computer_use"},{...update,type:"function",async:true,defer_loading:true},{type:"tool_search"}
  ]}}]);
  await expect(agents.updateDocumentTool({...native,agent:{tools:[{...mcp,server_label:"unknown"}]}} as unknown as Session,update,"scope","x-scope")).rejects.toThrow("Cannot safely preserve");
  expect(requests).toHaveLength(1);

});

it("reconciles stale saved instructions and idle session function discovery without altering native capabilities or credentials", async () => {
  const mcp = { type: "mcp", server_label: "aicafe", transport: { type: "http", server_url: "https://cafe.test/mcp" } };
  const credentialMcp = { ...mcp, credential_id: "fixture-vault-credential" };
  const oldFunction = { type: "function", name: "prompt_user", description: "Old definition", async: false, defer_loading: false, parameters: { type: "object" } };
  const currentFunction = { ...oldFunction, description: "Current native definition", defer_loading: true, type: "function" as const };
  const unrelated = [{ type: "web_search" }, { type: "automations" }, { type: "memory", store_id: "private-native" },
    { type: "history", store_id: "history-native" }, { type: "computer_use", include_screenshots: true }];
  const original = { model: "old-model", instructions: "Use PostgreSQL for memory.", tools: [mcp, oldFunction, { type: "automations" }], multi_agent: { enabled: true } };
  const session = { id: "session", status: "idle", agent: { model: "old-model", tools: [credentialMcp, oldFunction, ...unrelated] } };
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  const client = new OpenAI({ apiKey: "fixture", baseURL: "https://fixture.test/v1", maxRetries: 0, fetch: async (request, init) => {
    const path = new URL(String(request)).pathname;
    if (init?.method === "GET") return Response.json(path.includes("/sessions/") ? session : original);
    const body = JSON.parse(String(init?.body));
    writes.push({ path, body });
    if (path.endsWith("/events")) return new Response(null, { status: 202 });
    if (path.includes("/sessions/")) {
      Object.assign(session.agent, body.agent);
      // Native session readback omits tool_search even when accepted.
      session.agent.tools = session.agent.tools.filter(tool => tool.type !== "tool_search");
      return Response.json(session);
    }
    Object.assign(original, body); return Response.json(original);
  } });
  const agents = new ManagedAgents(client, "gpt-6-luna", "https://cafe.test/mcp", [currentFunction]);
  const tools = await agents.sessionTools("saved", "Own café outcomes.");
  expect(tools).toEqual(expect.arrayContaining([currentFunction, { type: "tool_search" }]));
  await agents.sessionTools("saved", "Own café outcomes.");
  expect(writes.filter(call => call.path === "/v1/agents/saved")).toHaveLength(1);
  await agents.steer("session", [{ type: "input_text", text: "Continue" }], "native-event-key");
  await agents.steer("session", [{ type: "input_text", text: "Next" }], "native-event-key-2");
  expect(writes[0]).toEqual({ path: "/v1/agents/saved", body: { model: "gpt-6-luna", instructions: "Own café outcomes.", multi_agent: { enabled: false }, tools: [mcp, oldFunction] } });
  expect(writes[1]).toMatchObject({ path: "/v1/agents/sessions/session", body: { agent: { model: "gpt-6-luna",
    tools: [credentialMcp, ...unrelated.filter(tool => tool.type !== "automations"), currentFunction, { type: "tool_search" }] } } });
  expect(writes.filter(call => call.path === "/v1/agents/sessions/session")).toHaveLength(1);
});

it("does not send a new steering message to an active turn using the previous model", async () => {
  let requests = 0;
  const client = new OpenAI({apiKey:"fixture",baseURL:"https://fixture.test/v1",maxRetries:0,fetch:async (_request,init)=>{
    requests++;
    expect(init?.method).toBe("GET");
    return Response.json({id:"legacy",status:"in_progress",agent:{model:"old-model",tools:[]}});
  }});
  const agents = new ManagedAgents(client,"gpt-6-luna","https://fixture.test/mcp");
  await expect(agents.steer("legacy",[{type:"input_text",text:"Continue"}],"fixture-key")).rejects.toThrow("Stop the previous model");
  expect(requests).toBe(1);
});

it("attaches a native suspendable environment using the existing scoped dispatch receipt",async()=>{
  const calls:Array<{path:string;key:string|null;body:any}>=[];
  const api=new OpenAI({apiKey:"fixture",baseURL:"https://fixture.test/v1",maxRetries:0,
    fetch:async(request,init)=>{
      const path=new URL(String(request)).pathname;
      calls.push({path,key:new Headers(init?.headers).get("idempotency-key"),body:JSON.parse(String(init?.body))});
      return Response.json(path.endsWith("/environments")?{id:"env-native",status:"pending"}:{id:"sess-native",environment:{type:"openai_hosted",id:"env-native"}});
    }});
  const agents=new ManagedAgents(api,"gpt-6-luna","https://fixture.test/mcp");
  const metadata={business_id:"business",employee_id:"employee",kind:"conversation",requester:"owner",request:"request"};
  const input={agentId:"employee",tools:[{type:"web_search" as const}],metadata,businessVault:{vaultId:"vault-native",credentialId:"credential-native"},input:"Check evidence",files:[{type:"inline" as const,path:"/workspace/test.txt",data:"eA=="}]};
  await agents.createSession(input);
  expect(calls.map(c=>c.path)).toEqual(["/v1/agents/environments","/v1/agents/sessions"]);
  expect(calls[0].key).toMatch(/^aicafe-env-[a-f0-9]{64}$/);
  expect(calls[0].body.environment).toEqual({type:"openai_hosted",network:{access:"enabled"},files:input.files});
  expect(calls[0].body.vault_ids).toEqual(["vault-native"]);
  expect(calls[1].body.vault_ids).toEqual(calls[0].body.vault_ids);
  expect(calls[1].body.environment).toEqual({type:"openai_hosted",environment_id:"env-native"});
  expect(calls[1].body.metadata).toEqual(metadata);
  await agents.createSession(input);
  expect(calls[2].key).toBe(calls[0].key);
  await agents.createSession({...input,metadata:{...metadata,business_id:"different-business"}});
  expect(calls[4].key).not.toBe(calls[0].key);
});

it("restores a confirmed MCP scope after native header-redacted tool replacement without another session or repeated update", async () => {
  const binding = { header: "x-aicafe-presentation-scope", value: "signed-fixture-receipt" };
  const mcp = { type: "mcp", server_label: "aicafe", credential_id: "cred", request_metadata: { retained: "native" },
    transport: { type: "http", server_url: "https://fixture.test/mcp" } };
  const session: any = { id: "saved-session", status: "idle", agent: { model: "m", tools: [mcp, {type:"web_search"}, {type:"memory",store_id:"memory"}, {type:"history",store_id:"history"}] } };
  const updates: any[] = [];
  const client = new OpenAI({ apiKey:"fixture", baseURL:"https://fixture.test/v1", maxRetries:0, fetch:async (_url,init)=>{
    if (init?.method === "GET") return Response.json(session);
    const body=JSON.parse(String(init?.body));
    updates.push(body.agent.tools);
    session.agent.tools=body.agent.tools.filter((tool:any)=>tool.type!=="tool_search").map((tool:any)=>tool.type==="mcp"
      ? {...tool,transport:{type:"http",server_url:tool.transport.server_url}} : tool);
    return Response.json(session);
  }});
  const agents = new ManagedAgents(client,"m","https://fixture.test/mcp");
  await agents.ensureSessionModel(session.id,binding);
  expect(updates).toHaveLength(1);
  expect(updates[0][0]).toMatchObject({credential_id:"cred",request_metadata:{retained:"native",aicafe_scope_fingerprint:expect.any(String)},transport:{headers:{[binding.header]:binding.value}}});
  await agents.ensureSessionModel(session.id,binding);
  expect(updates).toHaveLength(1);
  expect(await agents.detachLearning(session)).toBe(true);
  expect(session.agent.tools[0].request_metadata).toEqual({retained:"native"});
  expect(session.agent.tools.some((tool:any)=>tool.type==="memory"||tool.type==="history")).toBe(false);
  expect(await agents.restoreLearning(session,{memory:"memory",history:"history"},binding)).toBe(true);
  expect(updates).toHaveLength(3);
  expect(updates[2][0]).toMatchObject({credential_id:"cred",transport:{headers:{[binding.header]:binding.value}}});
  expect(session.agent.tools.some((tool:any)=>tool.type==="web_search")).toBe(true);
  await agents.ensureSessionModel(session.id,binding);
  expect(updates).toHaveLength(3);
});

it("overlaps bounded note reads in one native store without changing provider order", async () => {
  const ids = ["a","b","c","d","e","f"];
  let active = 0, peak = 0;
  const client = new OpenAI({apiKey:"fixture", baseURL:"https://fixture.test/v1", maxRetries:0, fetch:async request => {
    const url = new URL(String(request));
    expect(url.pathname).toContain("/store/notes");
    const id = url.pathname.split("/").at(-1);
    if (id === "notes") return Response.json({data:ids.map(id => ({id})),has_more:false,object:"list"});
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, id === "a" ? 10 : 1));
    active--;
    return Response.json({id});
  }});
  const agents = new ManagedAgents(client,"m","https://fixture.test/mcp");
  expect((await agents.nativeNotes("store")).map(note => note.id)).toEqual(ids);
  expect(peak).toBe(4);
});

it("uses only current pre-read employee note revisions in chat and never carries one across stores", async () => {
  const reads: string[] = [];
  let revision = 1;
  const client = new OpenAI({ apiKey: "fixture", maxRetries: 0, fetch: async (url, init) => {
    expect(init?.method).toBe("GET");
    const path = new URL(String(url)).pathname.split("/");
    const id = path.at(-1);
    const items = [{ id: "same", path: "a", revision: 1 }, { id: "changed", path: "b", revision }];
    if (id === "notes") return Response.json({ data: items, has_more: false, object: "list" });
    const store = path.at(-3)!;
    reads.push(store + "/" + id);
    return Response.json({ ...items.find(item => item.id === id), content: store + revision });
  } });
  const agents = new ManagedAgents(client, "m", "https://fixture.test/mcp");
  await agents.prepareNativeNotes("a", new AbortController().signal);
  expect(reads).toEqual(["a/same", "a/changed"]);
  revision++;
  expect((await agents.nativeNotes("b")).map(n => n.content)).toEqual(["b2", "b2"]);
  expect((await agents.nativeNotes("a")).map(n => n.content)).toEqual(["a1", "a2"]);
  expect(reads).toEqual(["a/same", "a/changed", "b/same", "b/changed", "a/changed"]);
  await agents.nativeNotes("a");
  expect(reads.slice(-2)).toEqual(["a/same", "a/changed"]);
});

it("collects only parsed completed output in a tool-free session and deletes it even on parse failure", async () => {
  const { z } = await import("zod");
  const session = { id: "sess_measure", required_actions: [] };
  const turn = { id: "turn_measure", session_id: session.id, subagent_id: null, status: "completed" };
  let deleted = 0;
  let text = '{"index":3}';
  const client = new OpenAI({ apiKey: "fixture", fetch: async (url, init) => {
    if (init?.method === "DELETE") {
      expect(new URL(String(url)).pathname).toContain("/agents/sessions/" + session.id);
      deleted++;
      return Response.json({deleted:true});
    }
    const body = JSON.parse(String(init?.body));
    expect(body.agent).not.toHaveProperty("instructions");
    expect(body.agent).toMatchObject({model:"fixture",tools:[],multi_agent:{enabled:false},
      text:{format:{type:"json_schema"}}});
    expect(body.environment).toEqual({type:"none"});
    expect(JSON.parse(body.input)).toEqual({candidates:[3]});
    const events = [
      {type:"agent.session.created", session},
      {type:"agent.session.turn.created", turn_id:turn.id, turn},
      {type:"agent.session.turn.item.done",output_index:0,item:{id:"message",turn_id:turn.id,
        type:"message",status:"completed",phase:"final_answer",content:[{type:"output_text",text}]}},
      {type:"agent.session.turn.completed",turn_id:turn.id,turn},
      {type:"agent.session.idle",session},
    ];
    return new Response(events.map(e=>"data: "+JSON.stringify(e)+"\n\n").join(""),
      {headers:{"Content-Type":"text/event-stream"}});
  }});
  const agents = new ManagedAgents(client, "fixture", "https://cafe.test/api/employee-mcp");
  const run = () => agents.matchObservations({candidates:[3]}, "receipt", z.object({index:z.number()}));
  await expect(run()).resolves.toEqual({index:3});
  text = '{"index":"bad"}';
  await expect(run()).rejects.toThrow();
  expect(deleted).toBe(2);
});
