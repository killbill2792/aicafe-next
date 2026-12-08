import { createHash, createHmac, randomUUID } from "node:crypto";
import OpenAI from "openai";
import { ManagedAgents } from "../ai/managed-agents";
import { Workforce } from "../application/workforce";
import * as workforceRuntime from "../application/workforce";
import { managedLifecycleRequest } from "../application/managed-lifecycle";
import { managedConversationRequest } from "../application/conversations";
import * as ownerHttp from "../application/http";
import { workforceRequest } from "../application/workforce-http";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BusinessRecords } from "./business-records";
import { connectLiveToast, serveBusinessMcp } from "../integration/business-mcp";
import { Membership, WorkforceStore } from "./workforce-store";

import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { POST as employeeMcpPost } from "../../app/api/employee-mcp/route";
import toastFixture from "../../dev/verification/team5-toast-fixture.cjs";
import supplierFixture from "../../dev/verification/team5-supplier-fixture.cjs";
import { promptUserTool } from "../application/generative-ui";
vi.mock("server-only", () => ({}));

const url = process.env.AICAFE_TEST_POSTGRES_URL;
const businessId = "11111111-1111-4111-8111-111111111111";
const otherBusiness = "22222222-2222-4222-8222-222222222222";
const owner = { businessId, userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
const readerPrincipal = { businessId, ownerId: owner.userId };
const otherOwner = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const employeeId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const colleagueId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const lessonId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const businessTool = { type: "mcp", server_label: "aicafe", transport: { type: "http", server_url: "https://fixture.test/mcp" } };
const isSavedAgentRead = (path: string, method?: string) =>
  method === "GET" && /\/agents\/(?!sessions$|automations$)[^/]+$/.test(path);


function fixtureOpenAI(options: ConstructorParameters<typeof OpenAI>[0], onCredential?: (employee: string, token: string) => void) {
  const original = options?.fetch;
  return new OpenAI({ ...options, fetch: async (request, init) => {
    const path = new URL(String(request)).pathname;
    if (path === "/v1/agents/environments" && init?.method === "POST") {
      const key = new Headers(init.headers).get("idempotency-key");
      expect(key).toMatch(/^aicafe-env-[a-f0-9]{64}$/);
      const body = JSON.parse(String(init.body));
      expect(body.environment.type).toBe("openai_hosted");
      return Response.json({ id: "env_" + key!.slice(-64), status: "pending" });
    }
    if (path.includes("/vaults")) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (init?.method === "GET") return Response.json({ data: [], has_more: false });
      if (init?.method === "DELETE") return Response.json({ deleted: true });
      if (path.endsWith("/credentials")) onCredential?.(body.metadata.employee_id, body.auth.token);
      const suffix = createHash("sha256").update(JSON.stringify(body.metadata)).digest("hex");
      return Response.json({ id: (path.endsWith("/credentials") ? "cred_" : "vault_") + suffix, metadata: body.metadata });
    }
    if (!original) throw new Error("Unexpected fixture request");
    return original(request, init);
  } });
}

describe("shared Supabase owner identity", () => {
  it("resolves a tenant from actual membership and rejects unauthorized selection", async () => {
    const otherUserId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const token = "fixture-owner-token";
    const otherToken = "fixture-other-owner-token";
    const memberships = [
      { business_id: businessId, user_id: owner.userId, role: "owner", can_see_profit: true },
      { business_id: otherBusiness, user_id: otherUserId, role: "owner", can_see_profit: true },
    ];
    const calls: Array<{ principal: string; path: string }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      const bearer = headers.get("authorization");
      expect([ "Bearer " + token, "Bearer " + otherToken ]).toContain(bearer);
      const signedIn = bearer === "Bearer " + token ? owner.userId : otherUserId;
      calls.push({ principal: signedIn, path: url.pathname });
      if (url.pathname === "/auth/v1/user") return Response.json({ id: signedIn, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {} });
      if (url.pathname === "/rest/v1/memberships") {
        const eq = (field: string) => url.searchParams.get(field)?.replace(/^eq\./, "");
        expect(eq("user_id")).toBe(signedIn);
        return Response.json(memberships.filter(m => m.user_id === signedIn
          && (!eq("business_id") || m.business_id === eq("business_id"))
          && (!eq("role") || m.role === eq("role"))
          && (!eq("can_see_profit") || String(m.can_see_profit) === eq("can_see_profit"))));
      }
      if (url.pathname === "/rest/v1/businesses") {
        const selected = url.searchParams.get("id")?.replace(/^eq\./, "");
        const permitted = memberships.some(m => m.user_id === signedIn && m.business_id === selected && m.role === "owner" && m.can_see_profit);
        if (!permitted) return Response.json(null);
        return selected === otherBusiness
          ? Response.json({ name: "Another tenant", timezone: "Europe/London", currency: "GBP" })
          : Response.json({ name: "Owner tenant", timezone: "America/Los_Angeles", currency: "USD" });
      }
      throw Error("Unexpected shared Auth fixture " + url.pathname);
    });
    try {
      const membership = new Membership("https://fixture.test", "fixture-key", businessId);
      const other = { userId: otherUserId, businessId: otherBusiness };
      // Both requests share immutable configuration, never a user client.
      // Authorize them concurrently, then read both profiles using the
      // respective already-authenticated native SDK instances.
      const [first, second] = await Promise.all([membership.authorize(token), membership.authorize(otherToken)]);
      expect(first).toMatchObject({ owner });
      expect(second).toMatchObject({ owner: other });
      if (typeof first === "string" || typeof second === "string") throw Error("Fixture authorization failed");
      expect(await Promise.all([second.business(), first.business()])).toEqual([
        { name: "Another tenant", timezone: "Europe/London", currency: "GBP" },
        { name: "Owner tenant", timezone: "America/Los_Angeles", currency: "USD" },
      ]);
      for (const principal of [owner.userId, otherUserId]) {
        expect(calls.filter(call => call.principal === principal).map(call => call.path)).toEqual([
          "/auth/v1/user", "/rest/v1/memberships", "/rest/v1/businesses",
        ]);
      }
      expect(await membership.authorize(otherToken, businessId)).toBe("forbidden");
      expect(await membership.authorize(otherToken, otherBusiness)).toMatchObject({ owner: other });
      expect(await membership.authorize(token, otherBusiness)).toBe("forbidden");
      memberships.push({ business_id: otherBusiness, user_id: owner.userId, role: "owner", can_see_profit: true });
      const noDefault = new Membership("https://fixture.test", "fixture-key");
      expect(await noDefault.authorize(token)).toBe("forbidden");
      const access = await noDefault.authorize(token, otherBusiness);
      expect(access).toMatchObject({ owner: { userId: owner.userId, businessId: otherBusiness } });
      if (typeof access === "string") throw Error("Fixture authorization failed");
      memberships[2].can_see_profit = false;
      // The scoped SDK still evaluates current RLS when the profile is read.
      expect(await access.business()).toBeNull();
      expect(await noDefault.authorize(token, otherBusiness)).toBe("forbidden");
    } finally { vi.unstubAllGlobals(); }
  });
});

describe.skipIf(!url)("Disposable PostgreSQL authorization", () => {
  let admin: Client;
  let reader: BusinessRecords;
  let store: WorkforceStore;
  beforeAll(async () => {
    const adminUrl = new URL(url!);
    if (!["127.0.0.1", "localhost"].includes(adminUrl.hostname) || adminUrl.pathname !== "/aicafe_workforce_test") {
      throw new Error("The test requires a fresh loopback aicafe_workforce_test database.");
    }
    admin = new Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    await admin.query(readFileSync(new URL("./test/workforce-fixture.sql", import.meta.url), "utf8"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261129084139_managed_workforce.sql", import.meta.url), "utf8"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261130233000_workforce_native_vault_receipts.sql", import.meta.url), "utf8"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261201073500_retire_workforce_screen_views.sql", import.meta.url), "utf8"));
    // Disposable reproduction of the existing protected credential table.
    // Exact one-time additive DDL must preserve original ciphertext and deny
    // normal owner/employee roles. Never run this fixture against production.
    await admin.query(`
      create role service_role nologin bypassrls;
      create table public.toast_api_credentials (
        business_id uuid primary key, client_secret_enc text not null,
        configuration_version bigint not null, state text not null
      );
      alter table public.toast_api_credentials enable row level security;
      revoke all on public.toast_api_credentials from public,anon,authenticated,aicafe_business_reader;
      grant select,update on public.toast_api_credentials to service_role;
      insert into public.toast_api_credentials values ('${businessId}','fixture-original-cipher',3,'verified');
    `);
    await admin.query(readFileSync(new URL("../../docs/pos-cutover-evidence/credential-handoff.sql",import.meta.url),"utf8"));
    await admin.query(readFileSync(new URL("../../docs/pos-cutover-evidence/credential-handoff-key-agreement.sql",import.meta.url),"utf8"));
    await admin.query("update public.toast_api_credentials set cutover_client_secret_enc='fixture-next-cipher',cutover_configuration_version=3,cutover_validated_at=now() where business_id=$1",[businessId]);
    expect((await admin.query("select client_secret_enc,cutover_client_secret_enc,configuration_version from public.toast_api_credentials")).rows)
      .toEqual([{client_secret_enc:"fixture-original-cipher",cutover_client_secret_enc:"fixture-next-cipher",configuration_version:"3"}]);
    expect((await admin.query("select has_table_privilege('aicafe_business_reader','public.toast_api_credentials','SELECT') as employee_read,has_table_privilege('authenticated','public.toast_api_credentials','SELECT') as owner_read")).rows)
      .toEqual([{employee_read:false,owner_read:false}]);
    const retirePublic=readFileSync(new URL("../../supabase/migrations/20261201080100_retire_legacy_screen_calculations.sql", import.meta.url), "utf8");
    // The exact retirement DDL must fail before removing any shared views
    // when the source-only Next receipt is missing, even on a migrated fixture.
    await admin.query("begin");
    try {
      await admin.query("delete from public.external_sync_checkpoints");
      await expect(admin.query(retirePublic)).rejects.toThrow("Independent Next source synchronization receipt is missing");
    } finally {
      await admin.query("rollback");
    }
    expect((await admin.query("select to_regclass('public.cv_financial_periods') is not null as retained")).rows)
      .toEqual([{retained:true}]);
    await admin.query(retirePublic);
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261201083100_retire_shared_pos_screen_views.sql", import.meta.url), "utf8"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261201084300_workforce_read_authorization_version.sql", import.meta.url), "utf8"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261201084500_workforce_provision_reader_credentials.sql", import.meta.url), "utf8"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261201180000_workforce_widget_interactions.sql", import.meta.url), "utf8"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261206013711_cafe_knowledge.sql", import.meta.url), "utf8"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261206200000_workforce_native_learning_receipts.sql", import.meta.url), "utf8"));
    await admin.query(`
      create role aicafe_fixture_auth login in role aicafe_workforce_app;
      create role aicafe_fixture_read login in role aicafe_business_reader;
      create role aicafe_fixture_read_other login in role aicafe_business_reader;
      create role aicafe_fixture_read_second_cafe login in role aicafe_business_reader;
      insert into aicafe_workforce.reader_businesses values
        ('aicafe_fixture_read', '${businessId}', '${owner.userId}'),
        ('aicafe_fixture_read_other', '${businessId}', '${otherOwner}'),
        ('aicafe_fixture_read_second_cafe', '${otherBusiness}', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
    `);
    adminUrl.username = "aicafe_fixture_read";
    const otherUrl = new URL(adminUrl);
    otherUrl.username = "aicafe_fixture_read_other";
    const secondCafeUrl = new URL(adminUrl);
    secondCafeUrl.username = "aicafe_fixture_read_second_cafe";
    reader = new BusinessRecords(adminUrl.toString(), {
      [`${businessId}/${otherOwner}`]: otherUrl.toString(),
      [`${otherBusiness}/cccccccc-cccc-4ccc-8ccc-cccccccccccc`]: secondCafeUrl.toString(),
    });
    adminUrl.username = "aicafe_fixture_auth";
    store = new WorkforceStore(adminUrl.toString());
  });
  afterAll(async () => {
    await Promise.all([admin?.end(), reader?.close(), store?.close()]);
  });

  it("uses private native memory and employee history, and detaches legacy shared work history", async () => {
    const principal = { businessId, userId: "ca350000-0000-4000-8000-000000000001" };
    const foreign = { businessId: otherBusiness, userId: "ca350000-0000-4000-8000-000000000002" };
    const ids = ["ca351000-0000-4000-8000-000000000001", "ca351000-0000-4000-8000-000000000002", "ca351000-0000-4000-8000-000000000003"];
    const secret = "native-learning-fixture";
    await admin.query("insert into public.memberships values ($1,$2,'owner',true),($3,$4,'owner',true)", [businessId, principal.userId, otherBusiness, foreign.userId]);
    // Emulated provider resources; only IDs/metadata are stored by the real application database.
    const resources = new Map<string, { id: string; metadata: Record<string, string> }>();
    let deliveryReads = 0;
    let routineReadProbe: (() => Promise<void>) | undefined;
    let routineStatus = "active";
    const standing = new Map<string, { id: string; status: string; target: { type: string; session_id: string; instructions: string }; metadata: Record<string,string>; type: string; expression: string; timezone: string; name: string }>();
    const skills = ["general", "finance", "operations", "people", "growth", "experience"].map(name => ({
      type: "skill_reference", skill_id: "fixture-skill-" + name, version: "1", name, description: name,
    }));
    const sessions: Array<{ id: string; status: string; metadata: Record<string, string>; environment: Record<string, unknown>;
      agent: { id: string; model: string; multi_agent: { enabled: boolean }; tools: Array<{ type: string; store_id?: string; instructions?: string }> } }> = [];
    const client = fixtureOpenAI({ apiKey: "fixture-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        const path = new URL(String(request)).pathname;
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const resource = /^\/v1\/agents\/(memory_stores|history_stores)(?:\/([^/]+))?$/.exec(path);
        if (resource) {
          if (method === "POST" && !resource[2]) {
            const id = resource[1] + "_" + (resources.size + 1);
            const value = { id, metadata: body.metadata };
            resources.set(id, value);
            return Response.json(value);
          }
          if (method === "GET" && resource[2]) return Response.json(resources.get(resource[2]));
          if (method === "GET") return Response.json({ data: [...resources.values()].filter(item => item.id.startsWith(resource[1])), has_more: false });
        }
        if (path === "/v1/agents" && method === "POST") return Response.json({ id: "native-agent-" + body.metadata.employee_id });
        if (path === "/v1/agents/sessions" && method === "POST") {
          const session = { id: "native-learning-session-" + (sessions.length + 1), status: "idle", metadata: body.metadata,
            agent: { ...body.agent, id: body.agent_id }, environment: { ...body.environment, id: "fixture-environment", skills } };
          expect(body.environment.environment_template_id).toBe("fixture-six-skills");
          expect(body.environment.container_size).toBe("small");
          expect(body.prompt_cache_options).toEqual({ ttl: "12h" });
          expect(body.spend_control).toEqual({ limit: 100 });
          expect(body.agent.instructions).toContain("Investigate verified outcomes");
          expect(body.agent.multi_agent).toEqual({ enabled: false });
          expect(body.agent.tools.some((tool: {type:string}) => tool.type === "automations")).toBe(true);
          expect(body.agent.tools.filter((tool: {type:string}) => tool.type === "memory")).toHaveLength(1);
          expect(body.agent.tools.filter((tool: {type:string}) => tool.type === "history")).toHaveLength(1);
          sessions.push(session);
          return Response.json(session);
        }
        if (method === "GET" && path === "/v1/agents/environments/templates/fixture-six-skills") return Response.json({ id: "fixture-six-skills", skills });
        const routine = () => ({
          id: "native-routine", type: "once", name: "Synthetic scheduled review", status: routineStatus,
          target: { type: "existing_session", session_id: sessions[0].id, instructions: "Review the outcome" },
        });
        if (method === "GET" && path === "/v1/agents/automations/native-routine") {
          await routineReadProbe?.();
          return Response.json(routine());
        }
        if (method === "POST" && path === "/v1/agents/automations") {
          expect(body.type).toBe("periodic");
          expect(body.target.type).toBe("existing_session");
          expect(body.target.instructions).toContain("unresolved commitments");
          expect(body.target.instructions).not.toContain("subagents");
          const auto = { ...body, id: "standing-" + (standing.size + 1), status: "active" };
          standing.set(auto.id, auto);
          return Response.json(auto);
        }
        const standingMatch = /^\/v1\/agents\/automations\/(standing-\d+)(?:\/(pause|resume))?$/.exec(path);
        if (standingMatch) {
          const auto = standing.get(standingMatch[1]);
          if (!auto) return Response.json({error:{message:"not found"}},{status:404});
          if (method === "POST" && standingMatch[2]) auto.status = standingMatch[2] === "pause" ? "paused" : "active";
          return Response.json(auto);
        }
        if (method === "GET" && path === "/v1/agents/automations") {
          const sessionId = new URL(String(request)).searchParams.get("session_id");
          await routineReadProbe?.();
          return Response.json({data: [...standing.values()].filter(auto=>auto.target.session_id===sessionId).map(auto=>auto as unknown)
            .concat(sessionId===sessions[0]?.id ? [routine()] : []), has_more:false});
        }
        if (method === "POST" && path === "/v1/agents/automations/native-routine/pause") {
          routineStatus = "paused";
          return Response.json(routine());
        }
        if (method === "GET" && path === "/v1/agents/automations/native-routine/invocations") {
          deliveryReads++;
          const query = new URL(String(request)).searchParams;
          expect(query.get("limit")).toBe("1");
          expect(query.get("order")).toBe("desc");
          return Response.json({ data: [{ id: "native-delivery", automation_id: "native-routine", status: "completed",
            created_at: 1796518800, scheduled_at: 1796518800, session_id: sessions[0].id, source: { type: "automation" } }], has_more: false });
        }
        if (method === "GET" && path === "/v1/agents/sessions") return Response.json({
          data: sessions.filter(s => s.agent.id === new URL(String(request)).searchParams.get("agent_id")), has_more: false,
        });
        if (path.startsWith("/v1/agents/sessions/")) {
          const session = sessions.find(s => s.id === path.split("/").at(-1));
          if (!session) throw Error("Unknown fixture session");
          if (method === "POST") {
            if (body.agent) Object.assign(session.agent, body.agent);
            if (body.metadata) Object.assign(session.metadata, body.metadata);
          }
          return Response.json(session);
        }
        if (isSavedAgentRead(path, method)) return Response.json({ model: "fixture-model", tools: [businessTool, {type:"automations"}] });
        throw Error("Unexpected native learning fixture route " + path);
      } });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp", [], undefined, "fixture-six-skills", undefined,
      {containerSize:"small",promptCacheTtl:"12h",spendLimitCents:100}), store, secret, undefined, true);
    const profile = { name: "Native learning employee", role: "Operations", objectives: "Investigate verified outcomes", autonomous: true };
    for (let i = 0; i < ids.length; i++) await workforce.provision(i === 2 ? foreign : principal, ids[i], profile);
    expect(standing.size).toBe(3);
    expect(new Set([...standing.values()].map(auto=>auto.target.session_id)).size).toBe(3);
    await workforce.provision(principal, ids[0], profile);
    expect(standing.size).toBe(3);
    expect(sessions).toHaveLength(3);
    const memory = (i: number): string => {
      const storeId = sessions[i].agent.tools.find(tool => tool.type === "memory")?.store_id;
      if (!storeId) throw new Error("Native learning session has no memory store.");
      return storeId;
    };
    const history = (i: number): string => {
      const storeId = sessions[i].agent.tools.find(tool => tool.type === "history")?.store_id;
      if (!storeId) throw new Error("Native learning session has no history store.");
      return storeId;
    };
    expect(memory(0)).not.toBe(memory(1));
    expect(memory(0)).not.toBe(memory(2));
    expect(history(0)).not.toBe(history(1));
    expect(history(0)).not.toBe(history(2));
    expect(history(1)).not.toBe(history(2));
    expect(resources.get(history(0))?.metadata).toMatchObject({ business_id: businessId, employee_id: ids[0], scope: "work", resource: "history" });
    expect(resources.get(history(1))?.metadata).toMatchObject({ business_id: businessId, employee_id: ids[1], scope: "work", resource: "history" });
    expect(resources.get(history(2))?.metadata).toMatchObject({ business_id: otherBusiness, employee_id: ids[2], scope: "work", resource: "history" });
    const start = (i: number, n: number) => workforce.createConversation(i === 2 ? foreign : principal, ids[i], "Synthetic owner question", "Private", false, "ca352000-0000-4000-8000-" + String(n).padStart(12,"0"));
    await start(0, 1);
    await start(0, 2);
    await start(1, 3);
    expect(memory(3)).toBe(memory(4));
    expect(history(3)).toBe(history(4));
    expect(memory(3)).not.toBe(memory(0));
    expect(memory(3)).not.toBe(memory(5));
    expect(history(3)).not.toBe(history(0));
    expect(history(3)).not.toBe(history(1));
    expect(history(3)).not.toBe(history(5));
    expect([0, 1, 2, 3, 4, 5].map(i => resources.get(memory(i))?.metadata.scope))
      .toEqual(["work", "work", "work", "private", "private", "private"]);
    expect(sessions.every(session => !session.agent.tools.find(tool => tool.type === "memory")?.instructions)).toBe(true);
    expect(sessions[3].metadata).toMatchObject({ aicafe_memory_scope: "private", aicafe_history_scope: "private" });
    expect(sessions[0].metadata).toMatchObject({ aicafe_memory_scope: "work", aicafe_history_scope: "work" });
    expect(resources.size).toBe(10);
    const token = ids[0] + "." + createHmac("sha256", secret).update(ids[0]).digest("base64url");
    const tools = await workforce.tools(token);
    expect(tools).not.toBeNull();
    const listing = await serveBusinessMcp(new Request("https://fixture.test/mcp", {
      method: "POST", headers: {"Content-Type":"application/json", Accept:"application/json, text/event-stream"},
      body: JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list",params:{}}),
    }), tools!);
    const names = (await listing.json()).result.tools.map((tool: {name:string}) => tool.name);
    expect(names).toContain("cafe_knowledge");
    for (const name of ["employee_lessons","remember_lesson","revise_lesson","private_notes","remember_cafe_knowledge","revise_cafe_knowledge"]) expect(names).not.toContain(name);
    const bindingFor = (index: number) => (sessions[index].agent.tools.find((tool: any) => tool.type === "mcp") as any).transport.headers["x-aicafe-presentation-scope"];
    const workTools = await workforce.tools(token, bindingFor(0));
    expect(workTools).not.toBeNull();
    const workListing = await serveBusinessMcp(new Request("https://fixture.test/mcp", {
      method: "POST", headers: {"Content-Type":"application/json", Accept:"application/json, text/event-stream"},
      body: JSON.stringify({jsonrpc:"2.0",id:2,method:"tools/list",params:{}}),
    }), workTools!);
    const workNames = (await workListing.json()).result.tools.map((tool: {name:string}) => tool.name);
    expect(workNames).toContain("remember_cafe_knowledge");
    expect(workNames).toContain("revise_cafe_knowledge");
    expect(workNames).not.toContain("private_notes");
    const ownerTools = await workforce.tools(token, bindingFor(3));
    expect(ownerTools).not.toBeNull();
    const ownerListing = await serveBusinessMcp(new Request("https://fixture.test/mcp", {
      method: "POST", headers: {"Content-Type":"application/json", Accept:"application/json, text/event-stream"},
      body: JSON.stringify({jsonrpc:"2.0",id:3,method:"tools/list",params:{}}),
    }), ownerTools!);
    const ownerNames = (await ownerListing.json()).result.tools.map((tool: {name:string}) => tool.name);
    expect(ownerNames).not.toContain("remember_cafe_knowledge");
    expect(ownerNames).not.toContain("revise_cafe_knowledge");
    const receipts = await admin.query("select native_id from aicafe_workforce.work_requests where kind in ('memory','history') and recipient_id = any($1::uuid[])", [ids]);
    expect(receipts.rows).toHaveLength(resources.size);
    expect(new Set(receipts.rows.map(row => row.native_id)).size).toBe(resources.size);
    await expect(workforce.createConversation(foreign, ids[0], "Denied", "Denied", false, "ca352000-0000-4000-8000-000000000099")).rejects.toMatchObject({status:404});
    expect(sessions).toHaveLength(6);
    const auth = vi.spyOn(ownerHttp,"authorized").mockResolvedValue({ owner: principal, workforce, business: async () => null });
    try {
      const get = (employeeId: string) => workforceRequest(new Request("https://fixture.test/api/workforce/"+employeeId+"/routines/native-routine"),
        [employeeId,"routines","native-routine"]);
      const visible = await get(ids[0]);
      expect(visible.status).toBe(200);
      expect(await visible.json()).toMatchObject({ latestDelivery: { id: "native-delivery", sessionId: sessions[0].id, status: "completed", source: "automation", scheduledAt: 1796518800 } });
      expect((await get(ids[1])).status).toBe(404);
      expect(deliveryReads).toBe(1);
      const list = () => workforceRequest(new Request("https://fixture.test/api/workforce/"+ids[0]+"/routines"), [ids[0],"routines"]);
      // Exercise both actual HTTP GET paths with the existing SDK fixture.
      // NOWAIT fails immediately if the old shared membership lock remains.
      for (const read of [list, () => get(ids[0])]) {
        let probed = false;
        routineReadProbe = async () => {
          if (probed) return;
          probed = true;
          await expect(admin.query("select user_id from public.memberships where business_id = $1 and user_id = $2 for update nowait", [businessId, principal.userId])).resolves.toMatchObject({rowCount:1});
          // Separate committed changes: a restored grant must not authorize
          // the result admitted under the prior version.
          await admin.query("update public.memberships set can_see_profit = false where business_id = $1 and user_id = $2", [businessId, principal.userId]);
          await admin.query("update public.memberships set can_see_profit = true where business_id = $1 and user_id = $2", [businessId, principal.userId]);
        };
        try {
          const stale = await read();
          expect(probed).toBe(true);
          expect(stale.status).toBe(403);
        } finally { routineReadProbe = undefined; }
        expect((await read()).status).toBe(200);
      }
    } finally { auth.mockRestore(); }
    // Reconcile a pre-cutover standing session that still points at a business-shared
    // history store. Its old transcript is not copied; the session receives its own
    // employee-scoped native history before the next standing-work turn.
    const oldPersonalHistory = history(0);
    const legacySharedHistory = "legacy-shared-history";
    await admin.query(
      "delete from aicafe_workforce.work_requests where business_id = $1 and kind = 'history' and requester_id = $2 and recipient_id = $3",
      [businessId, principal.userId, ids[0]],
    );
    resources.delete(oldPersonalHistory);
    sessions[0].metadata.aicafe_history_scope = "shared";
    sessions[0].agent.tools = sessions[0].agent.tools.map(tool => tool.type === "history"
      ? { ...tool, store_id: legacySharedHistory } : tool);
    await workforce.initializeStarterWorkforce(principal);
    expect(sessions[0].metadata).toMatchObject({ aicafe_memory_scope: "work", aicafe_history_scope: "work" });
    expect(history(0)).not.toBe(legacySharedHistory);
    expect(history(0)).not.toBe(oldPersonalHistory);
    expect(resources.get(history(0))?.metadata).toMatchObject({ business_id: businessId, employee_id: ids[0], scope: "work", resource: "history" });
    expect(sessions.every(session => !session.agent.tools.some(tool => tool.type === "history" && tool.store_id === legacySharedHistory))).toBe(true);
    expect(resources.size).toBe(10);
    // Native environments cannot be changed after creation. Exercise the real owner
    // pause/activation path with a legacy standing session and one existing routine.
    const predecessor = sessions[0].id;
    const priorMemory = memory(0), priorHistory = history(0);
    const originalStanding = [...standing.values()].find(auto=>auto.target.session_id===predecessor)!;
    await workforce.changeState(principal, ids[0], "paused");
    expect(originalStanding.status).toBe("paused");
    await workforce.changeState(principal, ids[0], "active");
    expect(originalStanding.status).toBe("active");
    expect(standing.size).toBe(3);
    expect(routineStatus).toBe("paused"); // separate follow-up not revived
    sessions[0].environment = { type: "none" };
    sessions[0].agent.model = "legacy-model";
    await workforce.changeState(principal, ids[0], "paused");
    expect(routineStatus).toBe("paused");
    expect(sessions[0].agent.tools.some(tool => tool.type === "memory" || tool.type === "history")).toBe(false);
    const activated = await workforce.changeState(principal, ids[0], "active");
    expect(sessions).toHaveLength(7);
    expect(activated.work_session_id).toBe(sessions[6].id);
    expect(sessions[6].metadata).toMatchObject({ kind: "work", aicafe_predecessor: predecessor, aicafe_memory_scope: "work", aicafe_history_scope: "work" });
    expect(sessions[6].agent.model).toBe("fixture-model");
    expect(sessions[6].environment).toMatchObject({ type: "openai_hosted", skills });
    expect(memory(6)).toBe(priorMemory);
    expect(history(6)).toBe(priorHistory);
    expect(resources.size).toBe(9);
    expect(sessions[0].id).toBe(predecessor);
    expect(routineStatus).toBe("paused");
    expect((await workforce.changeState(principal, ids[0], "active")).work_session_id).toBe(sessions[6].id);
    expect(sessions).toHaveLength(7);
    // An ordinary owner conversation can contribute directly to café learning.
    const beforeShared = sessions.length;
    const sharedRequest = "ca352000-0000-4000-8000-000000000098";
    await workforce.createConversation(principal, ids[0], "Synthetic business correction", "Shared", false, sharedRequest);
    expect(sessions[beforeShared].metadata).toMatchObject({ aicafe_memory_scope: "private", aicafe_history_scope: "private" });
    expect(memory(beforeShared)).toBe(memory(3));
    expect(history(beforeShared)).toBe(history(3));
    await workforce.createConversation(principal, ids[0], "Synthetic business correction", "Shared", false, sharedRequest);
    expect(sessions).toHaveLength(beforeShared + 1);
    // A permanently failed native session with *current* hosted configuration
    // must not be reused. Explicit owner activation uses the same successor
    // receipt and learning references, without blindly repeating a turn.
    const failed = sessions[6];
    failed.status = "failed";
    // Native provider pauses schedules when the target becomes permanently failed.
    for (const auto of standing.values()) if (auto.target.session_id === failed.id) auto.status = "paused";
    const beforeRecovery = sessions.length;
    const recovered = await workforce.changeState(principal, ids[0], "active");
    expect(sessions).toHaveLength(beforeRecovery + 1);
    expect(recovered.work_session_id).toBe(sessions[beforeRecovery].id);
    expect(sessions[beforeRecovery].metadata.aicafe_predecessor).toBe(failed.id);
    expect(memory(beforeRecovery)).toBe(priorMemory);
    expect(history(beforeRecovery)).toBe(priorHistory);
    expect(failed.status).toBe("failed");
    expect((await workforce.changeState(principal, ids[0], "active")).work_session_id).toBe(recovered.work_session_id);
    expect(sessions).toHaveLength(beforeRecovery + 1);
    // Recovery is not permission to evade a native session spending limit.
    sessions[beforeRecovery].status = "budget_reached";
    await expect(workforce.changeState(principal, ids[0], "active")).rejects.toMatchObject({ status: 409 });
    expect(sessions).toHaveLength(beforeRecovery + 1);
    // The earlier hosted session can have all current Skills and memory but
    // still have the retired immutable native subagent configuration.
    const oldDelegate = sessions[1];
    const oldDelegateMemory = memory(1), oldDelegateHistory = history(1);
    const oldDelegateRoutine = [...standing.values()].find(auto => auto.target.session_id === oldDelegate.id)!;
    oldDelegate.agent.multi_agent.enabled = true;
    const beforeDelegationTransition = sessions.length;
    await workforce.changeState(principal, ids[1], "paused");
    expect(oldDelegateRoutine.status).toBe("paused");
    const transitioned = await workforce.changeState(principal, ids[1], "active");
    expect(sessions).toHaveLength(beforeDelegationTransition + 1);
    const successor = sessions[beforeDelegationTransition];
    expect(transitioned.work_session_id).toBe(successor.id);
    expect(successor.metadata.aicafe_predecessor).toBe(oldDelegate.id);
    expect(successor.agent.multi_agent).toEqual({ enabled: false });
    expect(memory(beforeDelegationTransition)).toBe(oldDelegateMemory);
    expect(history(beforeDelegationTransition)).toBe(oldDelegateHistory);
    expect(oldDelegate.agent.multi_agent.enabled).toBe(true);
    expect(oldDelegateRoutine.status).toBe("paused");
    expect([...standing.values()].filter(auto => auto.target.session_id === successor.id && auto.status === "active")).toHaveLength(1);
    expect((await workforce.changeState(principal, ids[1], "active")).work_session_id).toBe(successor.id);
    expect(sessions).toHaveLength(beforeDelegationTransition + 1);
  });

  it("shares source-backed café knowledge through real PostgreSQL, owner HTTP and MCP without delegating", async () => {
    const first = { businessId, userId: "c0430000-0000-4000-8000-000000000001" };
    const other = { businessId: otherBusiness, userId: "c0430000-0000-4000-8000-000000000002" };
    const ids = ["c0431000-0000-4000-8000-000000000001", "c0431000-0000-4000-8000-000000000002",
      "c0431000-0000-4000-8000-000000000003", "c0431000-0000-4000-8000-000000000004"];
    const record = "c0432000-0000-4000-8000-000000000001";
    const competing = "c0432000-0000-4000-8000-000000000002";
    const oat = "c0432000-0000-4000-8000-000000000003";
    const secret = "knowledge-disposable-secret";
    const tokens = ids.map(id => id + "." + createHmac("sha256", secret).update(id).digest("base64url"));
    await admin.query("insert into public.memberships values ($1,$2,'owner',true),($3,$4,'owner',true)",
      [first.businessId, first.userId, other.businessId, other.userId]);
    const addEmployee = async (i: number) => {
      const principal = i === 2 ? other : first;
      await store.lock(ids[i], async connection => {
        let employee = await store.reserve(connection, principal, ids[i], {
          name: "Synthetic knowledge contributor " + i, role: ["Operations","Finance","Marketing","Staffing"][i],
          objectives: "Investigate using current evidence", autonomous: false,
        }, createHash("sha256").update(tokens[i]).digest("hex"));
        employee = await store.providerReference(connection, employee, "agent_id", "knowledge-fixture-" + ids[i]);
        await store.setState(connection, employee, "active");
      });
    };
    await Promise.all([addEmployee(0), addEmployee(1), addEmployee(2)]);
    let nativeRequests = 0;
    const client = new OpenAI({ apiKey: "disposable-key", baseURL: "https://fixture.test/v1",
      fetch: async () => { nativeRequests++; throw Error("Knowledge discovery must not execute a colleague"); } });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"), store, secret);
    const rawCall = async (i: number, name: string, args: object) => {
      const tools = await workforce.tools(tokens[i]);
      if (!tools) return null;
      return serveBusinessMcp(new Request("https://fixture.test/mcp", {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }), tools);
    };
    const call = async (i: number, name: string, args: object) => {
      const response = await rawCall(i, name, args);
      if (!response) throw Error("Expected active fixture grant");
      expect(response.status).toBe(200);
      const { result } = await response.json();
      return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
    };
    // Scoped stable source identities from the synthetic menu and owner evidence.
    // #27 independently binds these same envelope fields to actual Toast responses.
    const restaurant="c0433000-0000-4000-8000-000000000001";
    const itemRef={system:"toast",scope:restaurant,kind:"menuItem",id:"c0433000-0000-4000-8000-000000000002"};
    const modifierRef={system:"toast",scope:restaurant,kind:"modifier",id:"c0433000-0000-4000-8000-000000000003"};
    const recipeRef={system:"cafe-knowledge",scope:businessId,kind:"recipe-evidence",id:record};
    const wholeMilkRef={system:"foodon",scope:"v2025-02-01",kind:"concept",id:"FOODON:03306581"};
    const oatMilkRef={...wholeMilkRef,id:"FOODON:00004515"};
    const links=[{from:itemRef,relation:"uses recipe evidence",to:recipeRef},
      {from:recipeRef,relation:"ingredient classification",to:wholeMilkRef}];
    const value = { subject: "synthetic-menu:whole-milk-latte/large", topic: "Milk recipe amount",
      lesson: "Owner reports 8 fl oz whole milk for this variant", source: "synthetic owner answer A",
      conceptIds: ["FOODON:03306581"], links, effectiveFrom: "2026-01-01T00:00:00Z" };
    const corrected = { ...value, lesson: "Owner corrected to 7.5 fl oz whole milk", source: "synthetic owner answer B",
      effectiveFrom: "2026-02-01T00:00:00Z" };
    const query = { subject: value.subject, search: "milk recipe", asOf: "2026-03-01T00:00:00Z" };
    expect(await call(0,"cafe_knowledge",query)).toEqual([]);
    expect(await call(0,"remember_cafe_knowledge",{ id: record, ...value })).toMatchObject({ id: record, revision: 1, contributor_id: ids[0] });
    expect(await call(0,"remember_cafe_knowledge",{ id: record, ...value })).toMatchObject({ id: record, revision: 1 });
    expect(await call(0,"remember_cafe_knowledge",{ id: record, ...value, source: "conflicting retry" })).toHaveProperty("error");
    expect(await call(0,"remember_cafe_knowledge",{ id: record, ...value, links:[] })).toHaveProperty("error");
    expect(await call(1,"cafe_knowledge",{reference:itemRef})).toMatchObject([{id:record,links}]);
    expect(await call(2,"cafe_knowledge",{reference:itemRef})).toEqual([]);
    expect(await call(1,"cafe_knowledge",{reference:{...itemRef,scope:"wrong-location"}})).toEqual([]);
    expect(await call(1,"cafe_knowledge",query)).toMatchObject([{ id: record, lesson: value.lesson }]);
    expect(await call(2,"cafe_knowledge",query)).toEqual([]);
    expect(await call(1,"revise_cafe_knowledge",{ id: record, revision: 1, replacement: corrected })).toHaveProperty("error");
    expect(await call(2,"revise_cafe_knowledge",{ id: record, revision: 1, replacement: corrected })).toHaveProperty("error");
    expect(await call(0,"remember_cafe_knowledge",{ id: oat, ...value, subject: "synthetic-menu:oat-latte/large",
      lesson: "Oat milk quantity unknown; ask owner", conceptIds: ["FOODON:00004515"], source: "synthetic modifier reference",
      links:[{from:itemRef,relation:"observed substitution option",to:modifierRef},
        {from:modifierRef,relation:"ingredient classification",to:oatMilkRef}] })).toMatchObject({ id: oat });
    expect(await call(1,"cafe_knowledge",{reference:modifierRef})).toMatchObject([{id:oat,lesson:"Oat milk quantity unknown; ask owner"}]);
    expect(await call(1,"cafe_knowledge",{reference:wholeMilkRef})).toMatchObject([{id:record,concept_ids:["FOODON:03306581"]}]);
    // No actual espresso ingredient evidence: never classify this entire variant as espresso.
    expect(await call(1,"cafe_knowledge",{subject:value.subject,search:"espresso"})).toEqual([]);
    expect(await call(1,"cafe_knowledge",query)).toMatchObject([{ id: record }]);
    expect(await call(1,"remember_cafe_knowledge",{ id: competing, ...value, lesson: "Unconfirmed competing amount: 9 fl oz" })).toMatchObject({ id: competing });
    const ownerContext = { owner: first, workforce, business: async () => null };
    const authorization = vi.spyOn(ownerHttp,"authorized").mockResolvedValue(ownerContext);
    try {
      const patch = () => workforceRequest(new Request("https://fixture.test/api/workforce/cafe-knowledge/"+record,{
        method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({revision:1,replacement:corrected}),
      }), ["cafe-knowledge",record]);
      // Two actual competing HTTP CAS requests must admit only one immutable revision.
      const responses = await Promise.all([patch(), patch()]);
      expect(responses.map(response=>response.status).sort()).toEqual([200,409]);
      const response = responses.find(response=>response.status===200)!;
      expect(await response.json()).toMatchObject({ id: record, author: "owner", contributor_id: ids[0], revision: 2 });
      expect((await patch()).status).toBe(409);
    } finally { authorization.mockRestore(); }
    expect(await call(1,"cafe_knowledge",{...query,asOf:"2026-01-15T00:00:00Z"}))
      .toEqual(expect.arrayContaining([expect.objectContaining({id:record,lesson:value.lesson,revision:1})]));
    expect(await call(1,"cafe_knowledge",query)).toMatchObject([
      {id:record,revision:2,lesson:corrected.lesson,links,author:"owner",competing_evidence:true,owner_evidence:true},
      {id:competing,competing_evidence:true,owner_evidence:true},
    ]);
    expect(await call(1,"cafe_knowledge",{reference:recipeRef,asOf:"2026-01-15T00:00:00Z"}))
      .toEqual(expect.arrayContaining([expect.objectContaining({id:record,revision:1,links})]));
    expect(await call(1,"cafe_knowledge",{reference:recipeRef,asOf:query.asOf}))
      .toMatchObject([{id:record,revision:2,links},{id:competing}]);
    expect(await call(0,"revise_cafe_knowledge",{id:record,revision:2,replacement:value})).toHaveProperty("error");
    expect(await call(0,"remember_lesson",{id:record,topic:"Private",lesson:"Private working note",source:"Synthetic"})).toHaveProperty("error");
    expect(await call(1,"employee_lessons",{})).toHaveProperty("error");
    const legacyRows = await admin.query("select count(*)::int as n from aicafe_workforce.lessons where business_id=$1 and id=$2",[businessId,record]);
    expect(legacyRows.rows).toEqual([{n:0}]);
    const admitted = (await workforce.tools(tokens[0]))!;
    await admin.query("update aicafe_workforce.employees set state='removed' where id=$1",[ids[0]]);
    expect(await workforce.tools(tokens[0])).toBeNull();
    await expect(admitted.releaseResponse(Response.json({ synthetic:"protected" }))).rejects.toThrow("inactive or revoked");
    await addEmployee(3);
    expect(await call(3,"cafe_knowledge",query)).toMatchObject([{id:record,contributor_id:ids[0]}, {id:competing}]);
    expect(await call(2,"cafe_knowledge",{})).toEqual([]);
    const persisted = await admin.query("select revision,author,contributor_id,lesson from aicafe_workforce.cafe_knowledge where business_id=$1 and id=$2 order by revision",[businessId,record]);
    expect(persisted.rows).toMatchObject([
      {revision:1,author:"employee",contributor_id:ids[0],lesson:value.lesson},
      {revision:2,author:"owner",contributor_id:ids[0],lesson:corrected.lesson},
    ]);
    const grants = await admin.query("select has_table_privilege('aicafe_fixture_auth','aicafe_workforce.cafe_knowledge','select,insert') as access, has_table_privilege('aicafe_fixture_auth','aicafe_workforce.cafe_knowledge','update,delete') as mutation, has_table_privilege('aicafe_fixture_read','aicafe_workforce.cafe_knowledge','select') as reader");
    expect(grants.rows).toEqual([{access:true,mutation:false,reader:false}]);
    const unscoped = await store.withConnection(connection => connection.query("select id from aicafe_workforce.cafe_knowledge"));
    expect(unscoped.rows).toEqual([]);

    // Accumulated synthetic evidence for AW-43-01. Seed only the disposable DB;
    // measure the real grant-bound MCP read and exact native SQL plan, not a mock ranker.
    await admin.query(`
      insert into aicafe_workforce.cafe_knowledge
        (business_id,id,revision,contributor_id,contributor_kind,author_id,author,subject,topic,lesson,source,effective_from)
      select $1,md5('c043-recall-' || n::text)::uuid,1,$2,'employee',$2,'employee',
        case when n <= 16 then $3 else 'synthetic-recall:unrelated-' || n::text end,
        case when n <= 16 then 'Milk recipe amount' else 'Equipment observations' end,
        case when n <= 16 then 'Competing unconfirmed amount ' || n::text
          else 'Equipment maintenance observation ' || n::text end,
        'synthetic accumulated evidence','2026-01-01T00:00:00Z'
      from generate_series(1,144) as n`,[businessId,ids[1],value.subject]);
    const measuredQuery = {...query,search:"corrected"};
    const started = performance.now();
    const selected = await call(3,"cafe_knowledge",measuredQuery);
    const selectedMs = performance.now()-started;
    const allStarted = performance.now();
    const all = await call(3,"cafe_knowledge",{asOf:query.asOf});
    const allMs = performance.now()-allStarted;
    expect(selected).toHaveLength(18);
    expect(all).toHaveLength(147);
    expect(selected[0]).toMatchObject({id:record,author:"owner",revision:2,competing_evidence:true,owner_evidence:true});
    expect(selected.every((row:{subject:string}) => row.subject === value.subject)).toBe(true);
    expect(await call(2,"cafe_knowledge",measuredQuery)).toEqual([]);
    let plan: unknown;
    await store.withGrant(ids[3],createHash("sha256").update(tokens[3]).digest("hex"),async (employee,connection) => {
      expect(employee?.business_id).toBe(businessId);
      const traced = new Proxy(connection,{
        get(target,property) {
          if (property === "query") return async (sql:string, values?:unknown[]) => {
            if (sql.startsWith("with applicable as")) {
              const explained = await target.query("explain (analyze, buffers, format json) "+sql,values);
              plan=explained.rows[0]["QUERY PLAN"];
            }
            return target.query(sql,values);
          };
          return Reflect.get(target,property);
        },
      });
      expect(await store.cafeKnowledge(businessId,measuredQuery,traced)).toHaveLength(18);
    });
    expect(plan).toBeDefined();
    const pagedStarted=performance.now();
    const firstPage=await call(3,"cafe_knowledge",{...measuredQuery,pageSize:5});
    const pagedMs=performance.now()-pagedStarted;
    expect(firstPage.knowledge).toHaveLength(5);
    expect(firstPage.nextOffset).toBe(5);
    expect(firstPage.knowledge[0]).toMatchObject({id:record,author:"owner",competing_evidence:true,owner_evidence:true});
    const pages=[...firstPage.knowledge];
    let nextOffset=firstPage.nextOffset;
    let pageCalls=1;
    while(nextOffset!==null) {
      const page=await call(3,"cafe_knowledge",{...measuredQuery,pageSize:5,offset:nextOffset});
      pages.push(...page.knowledge);
      nextOffset=page.nextOffset;
      pageCalls++;
      expect(pageCalls).toBeLessThanOrEqual(4);
    }
    expect(pages).toEqual(selected);
    expect(await call(2,"cafe_knowledge",{...measuredQuery,pageSize:5})).toEqual({knowledge:[],nextOffset:null});
    expect(Buffer.byteLength(JSON.stringify(firstPage))).toBeLessThan(Buffer.byteLength(JSON.stringify(selected)));
    const variantId="c0432000-0000-4000-8000-000000000004";
    await call(3,"remember_cafe_knowledge",{id:variantId,subject:"synthetic-recall:receiving",
      topic:"Stock reconciliation",lesson:"Received deliveries verified",source:"synthetic receiving evidence",
      effectiveFrom:"2026-01-01T00:00:00Z"});
    expect(await call(3,"cafe_knowledge",{search:"delivery",asOf:query.asOf})).toMatchObject([{id:variantId}]);
    // A non-inventory method with a durable source relationship; no raw timecard
    // payload or inferred employee hours stored in shared memory.
    const laborId="c0432000-0000-4000-8000-000000000005";
    const laborRef={system:"toast",scope:restaurant,kind:"timeEntry",id:"c0433000-0000-4000-8000-000000000004"};
    const occupationRef={system:"onet",scope:"31.0",kind:"occupation",id:"11-9051.00"};
    const laborLinks=[{from:laborRef,relation:"evidence for labor productivity",to:occupationRef}];
    expect(await call(1,"remember_cafe_knowledge",{id:laborId,subject:"synthetic:worked-hour-productivity",
      topic:"Demand and labor",lesson:"Use actual worked hours and aligned sales, not scheduled hours",
      source:"Synthetic verified source and licensed professional methods",effectiveFrom:"2026-01-01T00:00:00Z",links:laborLinks}))
      .toMatchObject({id:laborId,links:laborLinks});
    expect(await call(3,"cafe_knowledge",{reference:laborRef})).toMatchObject([{id:laborId,links:laborLinks}]);
    expect(await call(2,"cafe_knowledge",{reference:laborRef})).toEqual([]);
    // A linked shared record can be retired by the owner without losing the
    // original contributor, historical evidence or isolation. No resurrection
    // via the original remember request or a stale/current revision.
    expect(await call(2,"revise_cafe_knowledge",{id:laborId,revision:1})).toHaveProperty("error");
    expect(await call(3,"revise_cafe_knowledge",{id:laborId,revision:1})).toHaveProperty("error");
    const retirementAuthorization=vi.spyOn(ownerHttp,"authorized").mockResolvedValue(ownerContext);
    try {
      const response=await workforceRequest(new Request("https://fixture.test/api/workforce/cafe-knowledge/"+laborId,{
        method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({revision:1}),
      }),["cafe-knowledge",laborId]);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({id:laborId,revision:2,retired:true,author:"owner",contributor_id:ids[1],links:laborLinks});
    } finally { retirementAuthorization.mockRestore(); }
    expect(await call(3,"cafe_knowledge",{reference:laborRef})).toEqual([]);
    expect(await call(3,"cafe_knowledge",{reference:laborRef,asOf:query.asOf})).toMatchObject([{id:laborId,revision:1,links:laborLinks}]);
    expect(await call(1,"remember_cafe_knowledge",{id:laborId,subject:"synthetic:worked-hour-productivity",
      topic:"Demand and labor",lesson:"Use actual worked hours and aligned sales, not scheduled hours",
      source:"Synthetic verified source and licensed professional methods",effectiveFrom:"2026-01-01T00:00:00Z",links:laborLinks}))
      .toHaveProperty("error");
    expect(await call(1,"revise_cafe_knowledge",{id:laborId,revision:2})).toHaveProperty("error");
    const retiredRows=await admin.query("select revision,retired,author,contributor_id,links from aicafe_workforce.cafe_knowledge where business_id=$1 and id=$2 order by revision",[businessId,laborId]);
    expect(retiredRows.rows).toMatchObject([
      {revision:1,retired:false,author:"employee",contributor_id:ids[1],links:laborLinks},
      {revision:2,retired:true,author:"owner",contributor_id:ids[1],links:laborLinks},
    ]);
    // Owner-originated durable business facts use the same shared contract. These
    // synthetic owner statements are evidence inputs, not fabricated vendor reads.
    // #27 independently checks live-vendor fixture identifiers and actual calculations.
    const ownerEvidenceRef=(id:string)=>({system:"owner-evidence",scope:businessId,kind:"statement",id});
    const ingredientRef={system:"cafe",scope:businessId,kind:"ingredient",id:"whole-milk"};
    const supplierItemRef={system:"synthetic-supplier",scope:"owner-identified-account",kind:"item",id:"milk-carton-1l"};
    const goalRef={system:"cafe",scope:businessId,kind:"objective",id:"growth-with-positive-contribution"};
    const obligationRef={system:"cafe",scope:businessId,kind:"obligation",id:"rent-due"};
    const ownerFacts=[
      {id:"c0432000-0000-4000-8000-000000000006",subject:"synthetic:milk-supply",topic:"Owner verified facts",
        lesson:"Owner confirms this ingredient is purchased in one-litre cartons, 12 per case; current price, usable yield and physical counts are unknown.",
        source:"Synthetic owner statement A: ingredient and supplier item identifiers and carton specification",
        links:[{from:recipeRef,relation:"ingredient identity",to:ingredientRef},
          {from:ingredientRef,relation:"food classification",to:wholeMilkRef},
          {from:ingredientRef,relation:"packaging specification",to:supplierItemRef},
          {from:supplierItemRef,relation:"owner confirmation",to:ownerEvidenceRef("A")}]},
      {id:"c0432000-0000-4000-8000-000000000007",subject:"synthetic:marketing-objective",topic:"Owner preferences",
        lesson:"The owner wants repeat visits with positive contribution; campaign attribution, conversion and incremental revenue remain unverified.",
        source:"Synthetic owner statement B: growth objective",
        links:[{from:goalRef,relation:"owner preference",to:ownerEvidenceRef("B")},
          {from:goalRef,relation:"professional method",to:{system:"onet",scope:"31.0",kind:"occupation",id:"11-2021.00"}}]},
      {id:"c0432000-0000-4000-8000-000000000008",subject:"synthetic:cash-obligation",topic:"Owner verified facts",
        lesson:"Owner confirms a rent obligation due on the first of the month; amount, payment and available cash are unknown.",
        source:"Synthetic owner statement C: payment terms",
        links:[{from:obligationRef,relation:"owner confirmation",to:ownerEvidenceRef("C")},
          {from:obligationRef,relation:"professional method",to:{system:"onet",scope:"31.0",kind:"occupation",id:"11-3031.00"}}]},
    ].map(fact=>({...fact,effectiveFrom:"2026-01-01T00:00:00Z"}));
    const factsAuthorization=vi.spyOn(ownerHttp,"authorized").mockResolvedValue(ownerContext);
    try {
      for(const fact of ownerFacts) {
        const post=()=>workforceRequest(new Request("https://fixture.test/api/workforce/cafe-knowledge",{
          method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(fact),
        }),["cafe-knowledge"]);
        const saved=await post();
        expect(saved.status).toBe(201);
        expect(await saved.json()).toMatchObject({id:fact.id,revision:1,contributor_id:first.userId,contributor_kind:"owner",author:"owner",links:fact.links});
        const retry=await post();
        expect(retry.status).toBe(201);
        expect(await retry.json()).toMatchObject({id:fact.id,revision:1});
        expect(await call(3,"cafe_knowledge",{subject:fact.subject})).toMatchObject([{id:fact.id,lesson:fact.lesson,links:fact.links}]);
        expect(await call(2,"cafe_knowledge",{subject:fact.subject})).toEqual([]);
        const {id,...replacement}=fact;
        expect(await call(3,"revise_cafe_knowledge",{id,revision:1,replacement:{...replacement,lesson:"Unverified replacement"}})).toHaveProperty("error");
      }
      const params=new URLSearchParams({referenceSystem:supplierItemRef.system,referenceScope:supplierItemRef.scope,
        referenceKind:supplierItemRef.kind,referenceId:supplierItemRef.id});
      const read=await workforceRequest(new Request("https://fixture.test/api/workforce/cafe-knowledge?"+params),["cafe-knowledge"]);
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({knowledge:[{id:ownerFacts[0].id,links:ownerFacts[0].links}]});
    } finally { factsAuthorization.mockRestore(); }
    // A relationship's meaning must be discoverable even when its words are
    // absent from subject/topic/lesson/source. Native lexical recall and exact
    // reference recall both stay tenant scoped; no extra graph traversal.
    expect(await call(3,"cafe_knowledge",{search:"packaging specification",reference:ingredientRef}))
      .toMatchObject([{id:ownerFacts[0].id,links:ownerFacts[0].links}]);
    expect(await call(3,"cafe_knowledge",{reference:supplierItemRef})).toMatchObject([{id:ownerFacts[0].id}]);
    expect(await call(2,"cafe_knowledge",{search:"packaging specification",reference:ingredientRef})).toEqual([]);
    expect(await call(3,"cafe_knowledge",{reference:goalRef})).toMatchObject([{id:ownerFacts[1].id}]);
    expect(await call(3,"cafe_knowledge",{reference:obligationRef})).toMatchObject([{id:ownerFacts[2].id}]);
    expect((await admin.query("select id,revision,contributor_kind,author from aicafe_workforce.cafe_knowledge where business_id=$1 and id=any($2::uuid[]) order by id",
      [businessId,ownerFacts.map(fact=>fact.id)])).rows).toEqual(ownerFacts.map(fact=>({id:fact.id,revision:1,contributor_kind:"owner",author:"owner"})));
    const roleBoundary=await admin.query("select rolname,rolbypassrls,rolsuper from pg_roles where rolname in ('aicafe_workforce_app','aicafe_fixture_auth') order by rolname");
    expect(roleBoundary.rows).toEqual([{rolname:"aicafe_fixture_auth",rolbypassrls:false,rolsuper:false},{rolname:"aicafe_workforce_app",rolbypassrls:false,rolsuper:false}]);
    console.info("cafe-knowledge recall baseline and explicit page",JSON.stringify({
      pageCalls,pagedMs,firstPageBytes:Buffer.byteLength(JSON.stringify(firstPage)),firstPageRows:firstPage.knowledge.length,
      calls:2,selectedRows:selected.length,allRows:all.length,
      selectedBytes:Buffer.byteLength(JSON.stringify(selected)),allBytes:Buffer.byteLength(JSON.stringify(all)),
      selectedMs,allMs,plan,
    }));
    expect(nativeRequests).toBe(0);
  });

  it("keeps native receipts and employee profiles isolated during history, revocation and cancellation", async () => {
    const ids = ["c0010000-0000-4000-8000-000000000001", "c0010000-0000-4000-8000-000000000002"];
    const first = { businessId, userId: "c0020000-0000-4000-8000-000000000001" };
    const second = { businessId: otherBusiness, userId: "c0020000-0000-4000-8000-000000000002" };
    const owners = [first, second];
    const tokens = ids.map(id => id + "." + createHmac("sha256", "fixture-secret").update(id).digest("base64url"));
    await admin.query("insert into public.memberships values ($1,$2,'owner',true),($3,$4,'owner',true)",
      [first.businessId, first.userId, second.businessId, second.userId]);
    for (const [index, id] of ids.entries()) {
      await store.lock(id, async connection => {
        let employee = await store.reserve(connection, owners[index], id,
          { name: `Fixture lead ${index}`, role: "Operations", objectives: "Review vendor supplies", autonomous: true },
          createHash("sha256").update(tokens[index]).digest("hex"));
        employee = await store.providerReference(connection, employee, "agent_id", "auto-reader-" + id);
        await store.setState(connection, employee, "active");
      });
    }
    let historyStarted!: () => void;
    let releaseHistory!: () => void;
    const startedHistory = new Promise<void>(resolve => { historyStarted = resolve; });
    const blockedHistory = new Promise<void>(resolve => { releaseHistory = resolve; });
    const nativeId = "resource-lifecycle-session";
    const requestId = "c0030000-0000-4000-8000-000000000001";
    let sessionCreates = 0;
    let nativeCancels = 0;
    let blockHistory = false;
    let nativeSession: Record<string, unknown> | undefined;
    const historyClient = fixtureOpenAI({ apiKey:"disposable-key",baseURL:"https://fixture.test/v1",maxRetries:0,
      fetch: async (request, init) => {
        const path = new URL(String(request)).pathname;
        if (isSavedAgentRead(path, init?.method))
          return Response.json({ model:"fixture-model", tools:[businessTool] });
        if (path.endsWith("/sessions") && init?.method === "POST") {
          sessionCreates++;
          const body = JSON.parse(String(init.body));
          expect(body.agent_id).toBe("auto-reader-"+ids[0]);
          expect(body.agent.tools).toEqual(expect.arrayContaining([expect.objectContaining({
            server_label:"aicafe", credential_id:expect.any(String)
          })]));
          expect(body.vault_ids).toHaveLength(1);
          await expect(admin.query("select user_id from public.memberships where user_id=$1 for update nowait",[first.userId]))
            .resolves.toMatchObject({rowCount:1});
          nativeSession = { id:nativeId, status:"in_progress", agent:{id:body.agent_id,model:"fixture-model"},
            environment:{type:"none"}, metadata:body.metadata, created_at:1, last_active_at:1 };
          return Response.json(nativeSession);
        }
        if (path.endsWith("/sessions/"+nativeId) && init?.method === "GET") return Response.json(nativeSession);
        if (path.endsWith("/sessions/"+nativeId+"/events") && init?.method === "POST") {
          expect(JSON.parse(String(init.body)).events).toEqual([{type:"agent.session.input.cancel"}]);
          nativeCancels++;
          return new Response(null,{status:202});
        }
        if (path.endsWith("/sessions") && init?.method === "GET") {
          if (blockHistory) {
            historyStarted();
            await blockedHistory;
          }
          return Response.json({data:nativeSession?[nativeSession]:[],has_more:false});
        }
        throw new Error("Unexpected lifecycle provider request "+path);
      },
    }, (employee, token) => {
      expect(employee).toBe(ids[0]);
      expect(token).toBe(tokens[0]);
    });
    const worker = new Workforce(new ManagedAgents(historyClient, "fixture-model", "https://fixture.test/mcp"), store, "fixture-secret");
    const create = () => worker.createConversation(first, ids[0], "Review supplies", "Lifecycle", false, requestId);
    expect(await create()).toMatchObject({ id: nativeId });
    expect(await create()).toMatchObject({ id: nativeId });
    expect((await worker.conversationPage(first, { limit: 1 })).conversations).toMatchObject([{ id: nativeId }]);
    expect((await admin.query("select native_id,native_indexed_at from aicafe_workforce.work_requests where request_id=$1", [requestId])).rows[0])
      .toMatchObject({ native_id: nativeId, native_indexed_at: expect.any(Date) });

    const firstTools = (await worker.tools(tokens[0]))!;
    const otherTools = (await worker.tools(tokens[1]))!;
    expect(await firstTools.profile()).toMatchObject({ name: "Fixture lead 0" });
    expect(await otherTools.profile()).toMatchObject({ name: "Fixture lead 1" });
    expect(await firstTools.coworkers()).toEqual([]);
    await expect(worker.conversation(second, nativeId)).rejects.toMatchObject({ status: 404 });
    const forbidden = await serveBusinessMcp(new Request("https://fixture.test/mcp", {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "query_business", arguments: { sql: "select 1 from aicafe_records.external_records limit 1" },
      } }),
    }), firstTools);
    expect((await forbidden.json()).result).toMatchObject({ isError: true });

    blockHistory = true;
    const history = worker.conversationPage(first, { limit: 1 });
    void history.catch(() => {});
    try {
      await startedHistory;
      await expect(admin.query("select user_id from public.memberships where user_id=$1 for update nowait", [first.userId]))
        .resolves.toMatchObject({ rowCount: 1 });
      expect(await otherTools.profile()).toMatchObject({ name: "Fixture lead 1" });
      await admin.query("update public.memberships set can_see_profit=false where user_id=$1", [first.userId]);
      await admin.query("update public.memberships set can_see_profit=true where user_id=$1", [first.userId]);
      await expect(firstTools.profile()).rejects.toThrow("inactive or revoked");
      releaseHistory();
      await expect(history).rejects.toMatchObject({ status: 403 });
      await worker.cancelConversation(first, ids[0], nativeId);
      expect(nativeCancels).toBe(1);
      expect(sessionCreates).toBe(1);
      expect(await (await worker.tools(tokens[0]))!.profile()).toMatchObject({ name: "Fixture lead 0" });
    } finally {
      releaseHistory();
      await history.catch(() => {});
    }
  });

  it("releases native advisory locks before returning even after failed work", async () => {
    for (let i = 0; i < 12; i++) {
      await expect(store.lock(["starter-lock-test-a", "starter-lock-test-b"], async () => {
        throw new Error("interrupted work");
      })).rejects.toThrow("interrupted work");
      expect(await store.lock(["starter-lock-test-b", "starter-lock-test-a"], async () => true)).toBe(true);
    }
  });

  it("initializes the editable starter roster once, retries incomplete native provisioning and preserves owner changes", async () => {
    const principal = { businessId, userId: "12345678-1234-4234-8234-123456789abc" };
    const existingPrincipal = { businessId, userId: "12345678-1234-4234-8234-123456789abd" };
    await admin.query("insert into public.memberships values ($1, $2, 'owner', true), ($1, $3, 'owner', true)",
      [businessId, principal.userId, existingPrincipal.userId]);
    const workforce = new Workforce(new ManagedAgents(fixtureOpenAI({ apiKey: "disposable-key" }), "fixture-model", "https://fixture.test/mcp"), store, "disposable-secret");
    let fail = true;
    const provision = vi.spyOn(workforce, "provision").mockImplementation(async (scope, id, profile) => {
      if (profile.name === "Luna" && fail) throw new Error("provider temporarily unavailable");
      const updated = await store.lock(id, async (connection) => {
        let employee = await store.employee(scope, id, connection);
        employee = await store.providerReference(connection, employee, "agent_id", `starter-agent-${id}`);
        employee = await store.providerReference(connection, employee, "work_session_id", `starter-work-${id}`);
        return store.setState(connection, employee, "active");
      });
      if (!updated) throw new Error("fixture employee lock unavailable");
      return updated;
    });
    await expect(workforce.initializeStarterWorkforce(principal)).rejects.toThrow("provider temporarily unavailable");
    const initial = await store.employees(principal);
    expect(initial.map((e) => e.name).sort()).toEqual(["Alex", "Leo", "Luna", "Maya", "Olivia"]);
    expect(initial.filter((e) => e.state === "active")).toHaveLength(4);
    expect(provision).toHaveBeenCalledTimes(5);
    const luna = initial.find((e) => e.name === "Luna")!;
    fail = false;
    await workforce.initializeStarterWorkforce(principal);
    expect(provision).toHaveBeenCalledTimes(6);
    expect(provision.mock.calls.at(-1)?.[1]).toBe(luna.id);
    const active = await store.employees(principal);
    expect(new Set(active.map((e) => e.agent_id)).size).toBe(5);
    expect(active.every((e) => e.state === "active" && e.work_session_id)).toBe(true);
    const alex = active.find((e) => e.name === "Alex")!;
    await admin.query("update aicafe_workforce.employees set state = 'removed' where id = $1", [alex.id]);
    await admin.query("update aicafe_workforce.employees set state = 'paused', name = 'New name' where id = $1", [luna.id]);
    await workforce.initializeStarterWorkforce(principal);
    expect(provision).toHaveBeenCalledTimes(6);
    expect(await store.employee(principal, alex.id)).toMatchObject({ state: "removed" });
    expect(await store.employee(principal, luna.id)).toMatchObject({ state: "paused", name: "New name" });
    const customId = "12345678-1234-4234-8234-123456789abe";
    await store.lock(customId, (connection) => store.reserve(connection, existingPrincipal, customId,
      { name: "Custom", role: "Owner choice", objectives: "Existing team", autonomous: false }, "fixture-digest"));
    await workforce.initializeStarterWorkforce(existingPrincipal);
    expect((await store.employees(existingPrincipal)).map((e) => e.id)).toEqual([customId]);
    expect(provision).toHaveBeenCalledTimes(6);
    await expect(workforce.initializeStarterWorkforce({ businessId, userId: "12345678-1234-4234-8234-123456789abf" })).rejects.toMatchObject({ status: 403 });
    provision.mockRestore();
  });

  it("provisions and reuses native Vault resources for arbitrary employees, including a lost create response", async () => {
    const principal = { businessId, userId: "12345678-1234-4234-8234-123456789ac1" };
    await admin.query("insert into public.memberships values ($1, $2, 'owner', true)", [businessId, principal.userId]);
    const firstId = "12345678-1234-4234-8234-123456789ac2";
    const secondId = "12345678-1234-4234-8234-123456789ac3";
    const vaults = new Map<string, { id: string; metadata: Record<string, string> }>();
    const credentials = new Map<string, { id: string; vault_id: string; metadata: Record<string, string>; auth: { type: string; mcp_server_url: string } }>();
    const attached: string[] = [];
    let lost = true;
    let vaultCreates = 0;
    let credentialCreates = 0;
    const client = new OpenAI({ apiKey: "fixture-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        const path = new URL(String(request)).pathname;
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (path === "/v1/agents" && method === "POST") return Response.json({ id: "agent_" + body.metadata.employee_id });
        if (path === "/v1/vaults" && method === "POST") {
          vaultCreates++;
          const vault = { id: "vault_" + body.metadata.employee_id, metadata: body.metadata };
          vaults.set(vault.id, vault);
          if (lost) {
            lost = false;
            return Response.json({ error: { message: "Response lost after creation" } }, { status: 503 });
          }
          return Response.json(vault);
        }
        if (path === "/v1/vaults" && method === "GET") return Response.json({ data: [...vaults.values()], has_more: false });
        if (path.endsWith("/credentials") && method === "POST") {
          credentialCreates++;
          const vault_id = path.split("/").at(-2)!;
          const { token, ...auth } = body.auth;
          expect(token.startsWith(body.metadata.employee_id + ".")).toBe(true);
          const credential = { id: "credential_" + body.metadata.employee_id, vault_id, metadata: body.metadata, auth };
          credentials.set(credential.id, credential);
          return Response.json(credential);
        }
        if (path === "/v1/agents/sessions" && method === "POST") {
          const tool = body.agent.tools.find((t: { server_label: string }) => t.server_label === "aicafe");
          const credential = credentials.get(tool.credential_id)!;
          expect(body.vault_ids).toEqual([credential.vault_id]);
          expect(credential.metadata.employee_id).toBe(body.metadata.employee_id);
          expect(credential.metadata.owner_id).toBe(principal.userId);
          expect(credential.auth.mcp_server_url).toBe(tool.transport.server_url);
          expect(tool.transport).not.toHaveProperty("authorization");
          attached.push(credential.vault_id);
          return Response.json({ id: "native_session_" + attached.length, status: "idle" });
        }
        if (path === "/v1/agents/sessions") return Response.json({ data: [], has_more: false });
        if (path.startsWith("/v1/agents/sessions/")) return Response.json({ status: "idle", metadata: {} });
        if (path.startsWith("/v1/agents/")) return Response.json({ model: "fixture-model", tools: [businessTool] });
        if (path.startsWith("/v1/vaults/") && method === "DELETE") {
          vaults.delete(path.split("/").at(-1)!);
          return Response.json({ deleted: true });
        }
        throw new Error("Unexpected native route " + path);
      } });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"), store, "disposable-secret");
    const profile = { name: "Custom purchasing specialist", role: "Custom owner role", objectives: "Verify supplier terms", autonomous: false };
    await workforce.provision(principal, firstId, profile);
    await workforce.provision(principal, secondId, { ...profile, name: "Custom events specialist" });
    const start = (id: string, request: string) => workforce.createConversation(principal, id, "Check terms", "Work", false, request);
    const firstRequest = "12345678-1234-4234-8234-123456789ac4";
    await expect(start(firstId, firstRequest)).rejects.toMatchObject({ status: 503 });
    expect(vaultCreates).toBe(1);
    await start(firstId, firstRequest);
    await start(firstId, "12345678-1234-4234-8234-123456789ac5");
    await start(secondId, "12345678-1234-4234-8234-123456789ac6");
    expect(vaultCreates).toBe(2);
    expect(credentialCreates).toBe(2);
    expect(attached).toEqual(["vault_" + firstId, "vault_" + firstId, "vault_" + secondId]);
    await workforce.changeState(principal, firstId, "removed");
    expect(vaults.has("vault_" + firstId)).toBe(false);
    expect(vaults.has("vault_" + secondId)).toBe(true);
    await expect(start(firstId, "12345678-1234-4234-8234-123456789ac7")).rejects.toMatchObject({ status: 404 });
  });

  it("keeps owner-private session history and peer results within the authorizing workforce", async () => {
    const requester = "88888888-1111-4888-8888-888888888881";
    const colleague = "88888888-1111-4888-8888-888888888882";
    const requestId = "88888888-1111-4888-8888-888888888883";
    const openRequestId = "88888888-1111-4888-8888-888888888885";
    const other = { businessId, userId: otherOwner };
    const token = `${requester}.disposable-grant`;
    for (const [principal, id] of [[owner, requester], [other, colleague]] as const) {
      await store.lock(id, async (connection) => {
        let employee = await store.reserve(connection, principal, id, {
          name: "Delivery verifier", role: "Vendor terms", objectives: "Verify case counts after receiving.", autonomous: true,
        }, createHash("sha256").update(id === requester ? token : id).digest("hex"));
        employee = await store.providerReference(connection, employee, "agent_id", `agent-${id}`);
        employee = await store.providerReference(connection, employee, "work_session_id", `work-${id}`);
        await store.setState(connection, employee, "active");
      });
    }
    await store.lock(requester, async (connection) => {
      const request = { businessId, kind: "conversation" as const, requesterId: owner.userId, id: openRequestId };
      await store.reserveRequest(connection, request, requester, "confirmed-conversation");
      await store.recordRequest(connection, request, "receiving-check");
    });
    let receiptIndexed = false;
    let filteredReceiptLookups = 0;
    let directReceiptLookups = 0;
    // Already indexed historical receipts must not be individually searched
    // every time the first native page is read.
    await admin.query(`insert into aicafe_workforce.work_requests
      (business_id,kind,requester_id,request_id,recipient_id,input_digest,dispatched,native_id,native_confirmed_at,native_indexed_at)
      select $1,'conversation',$2,gen_random_uuid(),$3,'historical',true,'old-thread-'||i,now(),now()
      from generate_series(1,100) i`,[businessId,owner.userId,requester]);
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        expect(init?.method).toBe("GET");
        const url = new URL(String(request));
        const path = url.pathname;
        if (path.endsWith("/sessions")) {
          expect(url.searchParams.has("agent_id")).toBe(false);
          expect(url.searchParams.get("metadata[business_id]")).toBe(businessId);
          const requestingOwner = url.searchParams.get("metadata[requester]");
          expect([owner.userId, other.userId]).toContain(requestingOwner);
          const id = requestingOwner === owner.userId ? requester : colleague;
          if (url.searchParams.has("metadata[request]")) filteredReceiptLookups++;
          await expect(admin.query("select id from aicafe_workforce.employees where id = $1 for update nowait", [id]))
            .resolves.toMatchObject({ rowCount: 1 });
          return Response.json({ data: receiptIndexed && requestingOwner === owner.userId ? [{ id: "receiving-check", status: "idle", agent: { model: "fixture-model", id: `agent-${requester}` }, metadata: { business_id: businessId, employee_id: requester, kind: "conversation", requester: owner.userId, request: openRequestId, title: "Receiving check" } }] : [], has_more: false });
        }
        if (path.endsWith("/receiving-check")) { directReceiptLookups++; return Response.json({
          id: "receiving-check", status: "idle", agent: { model: "fixture-model", id: `agent-${requester}` },
          metadata: { business_id: businessId, employee_id: requester, kind: "conversation", requester: owner.userId, request: openRequestId, title: "Receiving check" },
        });
        }
        if (path.endsWith(`work-${requester}`)) return Response.json({
          id: `work-${requester}`, status: "idle", agent: { model: "fixture-model", id: `agent-${requester}` },
          metadata: { business_id: businessId, employee_id: requester, kind: "work" },
        });
        throw new Error("The private peer session should not be queried");
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"),
      store, "disposable-secret");
    expect(await workforce.conversation(owner, `work-${requester}`)).toMatchObject({ employee: { id: requester } });
    expect((await workforce.conversationPage(owner, { limit: 1 })).conversations).toMatchObject([{ id: "receiving-check" }]);
    receiptIndexed = true;
    expect((await workforce.conversationPage(owner, { limit: 1 })).conversations).toMatchObject([{ id: "receiving-check" }]);
    expect((await workforce.conversationPage(owner, { limit: 1 })).conversations).toMatchObject([{ id: "receiving-check" }]);
    expect(filteredReceiptLookups).toBe(1);
    expect(directReceiptLookups).toBe(1);
    expect(await workforce.conversations(owner)).toMatchObject([
      { id: `work-${requester}`, employee: { id: requester } },
      { id: "receiving-check", title: "Receiving check", employee: { id: requester } },
    ]);
    expect(await workforce.conversations(other)).toMatchObject([{ id: `work-${colleague}`, employee: { id: colleague } }]);
    await expect(workforce.conversation(other, `work-${requester}`)).rejects.toMatchObject({ status: 404 });
    await expect(workforce.createConversation(other, requester, "Review deliveries", "Deliveries", false, requestId))
      .rejects.toMatchObject({ status: 404 });
    const tools = (await workforce.tools(token))!;
    expect(await tools.coworkers()).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: colleague })]));
    await expect(tools.askCoworker(colleague, requestId, "Check stock")).rejects.toThrow("unavailable");
    await store.lock(requester, async (connection) => {
      const legacyRequest = { businessId, kind: "peer" as const, requesterId: requester, id: requestId };
      await store.reserveRequest(connection, legacyRequest, colleague, "legacy-receipt");
      await store.recordRequest(connection, legacyRequest, "legacy-peer-session");
    });
    await expect(tools.coworkerResult("legacy-peer-session")).rejects.toThrow("unavailable");
    await admin.query("update aicafe_workforce.employees set state = 'removed' where id = $1", [requester]);
    expect(await workforce.conversations(owner)).toEqual([]);
  });

  it("releases control connections during provider history and artifact reads, authorizing delivery", async () => {
    const employeeId = "88888888-1111-4888-8888-888888888884";
    const session = {
      id: "private-evidence", status: "idle", environment: { type: "openai_hosted" }, agent: { model: "fixture-model", id: "evidence-agent" },
      metadata: { business_id: businessId, employee_id: employeeId, kind: "conversation" },
    };
    await store.lock(employeeId, async (connection) => {
      let employee = await store.reserve(connection, owner, employeeId, {
        name: "Delivery verifier", role: "Vendor terms", objectives: "Verify receiving discrepancies.", autonomous: false,
      }, employeeId);
      employee = await store.providerReference(connection, employee, "agent_id", session.agent.id);
      await store.setState(connection, employee, "active");
    });
    const verifyAuthorityReleased = () => expect(admin.query(
      "select user_id from public.memberships where user_id = $1 for update nowait", [owner.userId],
    )).resolves.toMatchObject({ rowCount: 1 });
    let providerCalls = 0;
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request) => {
        providerCalls++;
        await verifyAuthorityReleased();
        const path = new URL(String(request)).pathname;
        if (path.endsWith("/content")) return new Response("Private supplier terms");
        if (path.endsWith(`/${session.id}`)) return Response.json(session);
        return Response.json({ data: [], has_more: false });
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"),
      store, "disposable-secret");
    // Model a REST membership response that was valid before a concurrent revocation.
    const authorized = { owner, workforce, business: async () => null };
    const authorization = vi.spyOn(ownerHttp, "authorized").mockResolvedValue(authorized);
    const route = (path: string[]) => managedConversationRequest(new Request("https://fixture.test/conversations"), path);
    const artifactPath = [session.id, "artifacts", "file-private"];
    try {
      expect((await route([session.id])).status).toBe(200);
      expect(await (await route(artifactPath)).text()).toBe("Private supplier terms");
      const pendingDownload = await route(artifactPath);
      await admin.query("update public.memberships set can_see_profit = false where user_id = $1", [owner.userId]);
      await expect(pendingDownload.text()).rejects.toThrow("cannot access");
      const callsBeforeRevocation = providerCalls;
      for (const path of [[], [session.id], [session.id, "events"], artifactPath]) {
        expect((await route(path)).status).toBe(403);
      }
      expect(providerCalls).toBe(callsBeforeRevocation);
    } finally {
      authorization.mockRestore();
      await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
    }
  });

  it("executes joined native SQL and shows only facts from the bound business", async () => {
    const result = await reader.query(readerPrincipal, `
      with sold as (
        select l.name, sum(l.net_sales_cents) net from order_lines l
        join orders o on o.id = l.order_id group by l.name
      ) select name, net from sold order by net desc
    `);
    expect(result.rows).toEqual([["Latte", "200"]]);
    const second = await reader.query({ businessId: otherBusiness, ownerId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
      "select name, sum(net_sales_cents) from order_lines group by name");
    expect(second.rows).toEqual([["Espresso", "700"]]);
    await expect(reader.query({ ...readerPrincipal, businessId: otherBusiness }, "select * from orders")).rejects.toThrow("not scoped");
    await expect(reader.query(readerPrincipal, "select customer_ref from public.orders")).rejects.toMatchObject({ code: "42501" });
    await expect(reader.query(readerPrincipal, "select * from aicafe_workforce.employees")).rejects.toMatchObject({ code: "42501" });
    await expect(reader.query(readerPrincipal, "select 1; select 2")).rejects.toMatchObject({ code: "42601" });
    await expect(reader.query(readerPrincipal, "delete from aicafe_records.orders")).rejects.toMatchObject({ code: "55000" });
    expect((await reader.query(readerPrincipal, "show transaction_read_only")).rows).toEqual([["on"]]);
    expect((await reader.query(readerPrincipal, "show statement_timeout")).rows).toEqual([["45s"]]);
    expect((await reader.query(readerPrincipal, "select name from business")).rows).toEqual([["Fixture cafe"]]);
  });

  it("retires only screen wrappers while preserving native source reads and shared POS objects", async () => {
    const retired = await admin.query(`
      select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'aicafe_records' and
        (left(relname, 3) = 'cv_' or relname in ('sales_days','inventory','running_cost_months','labor_days'))
    `);
    expect(retired.rows).toEqual([]);
    const functions = await admin.query(`
      select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'aicafe_records' and left(proname, 3) = 'cv_'
    `);
    expect(functions.rows).toEqual([]);
    const sources = await admin.query(`
      select to_regclass('public.orders') is not null as orders,
             to_regclass('public.order_lines') is not null as items,
             to_regclass('public.external_records') is not null as originals,
             to_regclass('public.external_record_changes') is not null as revisions
    `);
    expect(sources.rows).toEqual([{ orders: true, items: true, originals: true, revisions: true }]);
    const legacy = await admin.query(`
      select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname in (
        'financial_periods_as_of','running_cost_lines_for_month','initiative_daily_order_sales_proof',
        'inventory_evidence_for','menu_item_quantities_sold')
    `);
    expect(legacy.rows).toEqual([{count:"0"}]);
    const legacyViews = await admin.query(`
      select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relname in (
        'cv_financial_periods','cv_running_cost_days','cv_running_cost_months','cv_inventory','cv_item_sales_daily',
        'cv_orders','cv_item_sales','cv_payments','cv_staff_clock_entries')
    `);
    expect(legacyViews.rows).toEqual([{count:"0"}]);
    const totals = await reader.query(readerPrincipal, `
      select l.name, sum(l.net_sales_cents)
      from order_lines l join orders o on o.id = l.order_id
      where o.business_date = date '2026-11-28'
        and o.toast_excluded is not true and o.superseded_by is null
        and l.voided is not true
      group by l.name
    `);
    expect(totals.rows).toEqual([["Latte", "200"]]);
    expect((await reader.query(readerPrincipal, "select identity_ref from customer_visits_for()")).rows)
      .toEqual([["visits-a"]]);
    await expect(reader.query(readerPrincipal, "select * from public.orders")).rejects.toMatchObject({ code: "42501" });
  });

  it("answers provider and wage questions with scoped source SQL, without CVs", async () => {
    expect((await reader.query(readerPrincipal, `
      select processing_fee_provider, sum(net_sales_cents)
      from orders where business_date = date '2026-11-28'
      and toast_excluded is not true and superseded_by is null
      group by processing_fee_provider
    `)).rows).toEqual([["toast","200"]]);
    expect((await reader.query(readerPrincipal, `
      select fee_status, count(*), sum(original_processing_fee_cents)
      from toast_payment_facts where business_date = date '2026-11-28'
      group by fee_status order by fee_status
    `)).rows).toEqual([["actual","1","31"],["missing","1",null]]);
    expect((await reader.query(readerPrincipal, `
      select sum(extract(epoch from clock_out-clock_in)/3600*hourly_wage_cents)::bigint,
             count(*) filter (where clock_out is null or hourly_wage_cents is null)
      from timecards where source_type <> 'owner_schedule'
    `)).rows).toEqual([["3500","1"]]);
    expect((await reader.query(readerPrincipal, `
      select r.source_key from external_observation_members m
      join external_records r on (r.business_id,r.provider,r.id)=(m.business_id,m.provider,m.record_id)
      where m.observed_sha256=r.payload_sha256 order by r.source_key
    `)).rows).toEqual([["A"],["B"]]);
    expect((await reader.query({...readerPrincipal,ownerId:otherOwner}, `
      select r.source_key from external_observation_members m
      join external_records r on (r.business_id,r.provider,r.id)=(m.business_id,m.provider,m.record_id)
      where m.observed_sha256=r.payload_sha256 order by r.source_key
    `)).rows).toEqual([["A"],["PRIVATE"]]);
    expect((await reader.query(readerPrincipal, "select kind from toast_payment_day_events")).rows)
      .toEqual([["refunded"]]);
  });

  it("fails closed on effective PUBLIC grants, while allowing schema name lookup", async () => {
    await admin.query(`
      create function public.fixture_definer() returns text language sql security definer
      set search_path to '' as $fn$ select 'protected'::text $fn$
    `);
    await expect(reader.query(readerPrincipal, "select name from business")).rejects.toThrow("not scoped");
    await admin.query("revoke execute on function public.fixture_definer() from public");
    expect((await reader.query(readerPrincipal, "select name from business")).rows).toEqual([["Fixture cafe"]]);

    await admin.query("grant select (customer_ref) on public.orders to public");
    await expect(reader.query(readerPrincipal, "select name from business")).rejects.toThrow("not scoped");
    await admin.query("revoke select (customer_ref) on public.orders from public");
    expect((await reader.query(readerPrincipal, "select name from business")).rows).toEqual([["Fixture cafe"]]);
  });

  it("restores all caller identity settings after fixed canonical reads", async () => {
    const readerUrl = new URL(url!);
    readerUrl.username = "aicafe_fixture_read";
    const connection = new Client({ connectionString: readerUrl.toString() });
    await connection.connect();
    try {
      await connection.query("begin read only");
      const names = ["request.jwt.claim.sub","request.jwt.claims","request.jwt.claim.role","request.jwt.claim.email","app.supervisor_research_business_id"];
      const values = [otherOwner, JSON.stringify({ sub: otherOwner, role: "service_role" }), "service_role",
        "spoof@example.invalid", otherBusiness];
      for (let i = 0; i < names.length; i++) {
        await connection.query("select set_config($1, $2, true)", [names[i], values[i]]);
      }
      const scoped = await connection.query("select identity_ref from aicafe_records.customer_visits_for()");
      expect(scoped.rows).toEqual([{ identity_ref: "visits-a" }]);
      const ranged = await connection.query("select identity_ref from aicafe_records.customer_visits_for(date '2025-01-01', date '2026-11-29')");
      expect(ranged.rows).toEqual([{ identity_ref: "visits-a" }]);
      for (let i = 0; i < names.length; i++) {
        const restored = await connection.query("select current_setting($1) as value", [names[i]]);
        expect(restored.rows[0].value).toBe(values[i]);
      }
    } finally {
      await connection.query("rollback").catch(() => {});
      await connection.end();
    }
  });

  it("finds customer, people, provider and revision evidence without crossing an owner's scope", async () => {
    const identities = await reader.query(readerPrincipal, `
      with supplied_claim as materialized (
        select set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true),
               set_config('request.jwt.claim.role', 'service_role', true),
               set_config('request.jwt.claim.email', 'pretend@example.invalid', true)
      )
      select identity_ref, business_date::text from supplied_claim
      cross join customer_visits_for(date '2025-01-01', date '2026-11-29')
    `);
    expect(identities.rows).toEqual([["visits-a", "2025-01-01"]]);
    expect((await reader.query(readerPrincipal, "select identity_ref from customer_visits_for()")).rows).toEqual([["visits-a"]]);
    expect((await reader.query(readerPrincipal, "select display_name, default_hourly_wage_cents from employees")).rows)
      .toEqual([["Fixture worker", "1750"]]);

    const revised = await reader.query(readerPrincipal, `
      select previous.source_key, current.source_key, previous.payload #>> '{pack,count}',
        current.payload #>> '{pack,count}', delta.changes #>> '{0,path}'
      from external_record_links link
      join external_records previous on previous.id = link.record_id
      join external_records current on current.id = link.target_id
      join external_record_changes delta on delta.record_id = current.id
      where previous.payload_origin = 'historical_provider'
    `);
    expect(revised.rows).toEqual([["A", "B", "7", "11", "pack.count"]]);
    expect((await reader.query(readerPrincipal, `
      select changes #>> '{0,before}', changes #>> '{0,after}'
      from external_record_changes where source_account is null
    `)).rows).toEqual([["5", "7"]]);
    expect((await reader.query(readerPrincipal, "select source_key from external_records order by source_key")).rows)
      .toEqual([["A"], ["B"], ["HISTORY"]]);
    const otherPrincipal = { ...readerPrincipal, ownerId: otherOwner };
    expect((await reader.query(otherPrincipal, "select source_key from external_records order by source_key")).rows)
      .toEqual([["A"], ["HISTORY"], ["PRIVATE"]]);
    await expect(reader.query({ ...readerPrincipal, ownerId: "99999999-9999-4999-8999-999999999999" },
      "select payload from external_records")).rejects.toThrow("not scoped");
    await expect(reader.query(readerPrincipal, "select phone_e164 from employees")).rejects.toMatchObject({ code: "42703" });
    await expect(reader.query(readerPrincipal, "select * from public.connector_credentials")).rejects.toMatchObject({ code: "42501" });
    await expect(reader.query(readerPrincipal, "select public.is_member(business_id) from external_records"))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("rechecks business membership and keeps peer requests scoped and revocable", async () => {
    for (const id of [employeeId, colleagueId]) {
      await store.lock(id, async (connection) => {
        const employee = await store.reserve(connection, owner, id, {
          name: "Fixture employee", role: "Catalog lead", objectives: "Investigate item demand", autonomous: true,
        }, id);
        await store.setState(connection, employee, "active");
      });
    }
    expect(await store.grant(employeeId, "invalid")).toBeUndefined();
    const employee = await store.grant(employeeId, employeeId);
    const colleague = await store.grant(colleagueId, colleagueId);
    expect(await store.employee({ ...owner, businessId: otherBusiness }, employeeId)).toBeUndefined();

    await store.lock("peer-request", async (connection) => {
      const request = { businessId, kind: "peer" as const, requesterId: employee.id, id: lessonId };
      expect(await store.reserveRequest(connection, request, colleague.id, "fixture digest")).toBe(true);
      expect(await store.reserveRequest(connection, request, colleague.id, "fixture digest")).toBe(false);
      expect(await store.workRequest(connection, request)).toMatchObject({ recipient_id: colleague.id, native_id: null, dispatched: false });
      await store.recordRequest(connection, request, "managed-peer-session");
      expect(await store.workRequest(connection, request)).toMatchObject({ native_id: "managed-peer-session", dispatched: true });
    });
    expect(await store.ownsPeerSession(employee, "managed-peer-session")).toBe(true);
    expect(await store.ownsPeerSession(colleague, "managed-peer-session")).toBe(false);

    await admin.query("update public.memberships set can_see_profit = false where user_id = $1", [owner.userId]);
    await expect(store.grant(employeeId, employeeId)).resolves.toBeUndefined();
    expect(await store.authorizedEmployee(owner, employeeId)).toBeUndefined();
  });

  it("answers native approvals only while the owner and employee are authorized", async () => {
    const id = "764473dd-a4c9-4d9c-b116-33c4d9280ed9";
    await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
    await store.lock(id, async (connection) => {
      let employee = await store.reserve(connection, owner, id, {
        name: "Buying lead", role: "Purchasing", objectives: "Check supplier terms.", autonomous: false,
      }, id);
      employee = await store.providerReference(connection, employee, "agent_id", "native-buying-agent");
      await store.setState(connection, employee, "active");
    });
    let decisions = 0;
    let pending = true;
    let foreign = false;
    let acknowledgeStall!: () => void;
    let finishSend!: () => void;
    const dispatching = new Promise<void>((resolve) => { acknowledgeStall = resolve; });
    const stalled = new Promise<void>((resolve) => { finishSend = resolve; });
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        if (init?.method === "GET") {
          expect(String(request)).toBe("https://fixture.test/v1/agents/sessions/native-session");
          return Response.json({ id: "native-session", agent: { id: "native-buying-agent" },
            metadata: { business_id: foreign ? "another-business" : businessId, employee_id: id, kind: "conversation" },
            required_actions: pending ? [{ type: "mcp_approval_request", request_id: "native-approval", turn_id: "native-turn", request: { type: "mcp_tool_call", name: "save_lesson", server_label: "aicafe", arguments: {}, message: "Save a lesson?" } }] : [] });
        }
        expect(String(request)).toBe("https://fixture.test/v1/agents/sessions/native-session/events");
        expect(JSON.parse(String(init?.body)).events).toEqual([{type:"agent.session.input.mcp_approval_request_result",request_id:"native-approval",response:{type:"mcp_tool_call",decision:"approve"}}]);
        await admin.query("select 1 from public.memberships where user_id = $1 for update nowait", [owner.userId]);
        if (++decisions === 2) {
          acknowledgeStall();
          await stalled;
        }
        return new Response(null, { status: 202 });
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"),
      store, "disposable-secret");
    const answer = () => workforce.answerApproval(owner, id, "native-session", "native-approval", "approve");
    await answer();
    pending = false;
    await expect(answer()).rejects.toMatchObject({ status: 409 });
    pending = true;
    foreign = true;
    await expect(answer()).rejects.toMatchObject({ status: 404 });
    foreign = false;
    expect(decisions).toBe(1);
    const inFlight = expect(answer()).rejects.toMatchObject({ status: 403 });
    try {
      await dispatching;
      expect(await store.lock(id, async () => true)).toBe(true);
      await admin.query("update public.memberships set can_see_profit = false where user_id = $1", [owner.userId]);
      finishSend();
      await inFlight;
      await expect(answer()).rejects.toMatchObject({ status: 403 });
    } finally {
      finishSend();
      await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
    }
    await admin.query("update aicafe_workforce.employees set state = 'paused' where id = $1", [id]);
    await expect(answer()).rejects.toMatchObject({ status: 409 });
    expect(decisions).toBe(2);
  });

  it("does not dispatch a prepared native upload after its authority changes", async () => {
    const id = "764473dd-a4c9-4d9c-b116-33c4d9280eda";
    await store.lock(id, async connection => {
      let employee = await store.reserve(connection, owner, id,
        {name:"Upload verifier",role:"Records",objectives:"Verify files",autonomous:false},id);
      employee = await store.providerReference(connection, employee, "agent_id", "upload-agent");
      await store.setState(connection, employee, "active");
    });
    let lookupStarted!: () => void;
    let releaseLookup!: () => void;
    const started = new Promise<void>(resolve=>{lookupStarted=resolve});
    const gate = new Promise<void>(resolve=>{releaseLookup=resolve});
    let uploads = 0;
    const client = fixtureOpenAI({ apiKey:"disposable-key",baseURL:"https://fixture.test/v1",maxRetries:0,
      fetch: async (request,init) => {
        if (init?.method === "GET") {
          lookupStarted();
          await gate;
          return Response.json({id:"native-upload",status:"idle",agent:{id:"upload-agent",model:"fixture-model"},
            metadata:{business_id:businessId,employee_id:id,kind:"conversation",requester:owner.userId},
            environment:{type:"openai_hosted",id:"env-upload"}});
        }
        uploads++;
        return Response.json({path:"/workspace/test.txt",size_bytes:4});
      }});
    const workforce = new Workforce(new ManagedAgents(client,"fixture-model","https://fixture.test/mcp"),store, "disposable-secret");
    const pending = workforce.uploadComputerFile(owner,id,"native-upload","/workspace/test.txt","dGVzdA==");
    void pending.catch(()=>{});
    try {
      await started;
      await expect(admin.query("select id from aicafe_workforce.employees where id=$1 for update nowait",[id]))
        .resolves.toMatchObject({rowCount:1});
      await admin.query("update aicafe_workforce.employees set state='paused' where id=$1",[id]);
      await admin.query("update aicafe_workforce.employees set state='active' where id=$1",[id]);
      releaseLookup();
      await expect(pending).rejects.toMatchObject({status:409});
      expect(uploads).toBe(0);
    } finally {
      releaseLookup();
      await pending.catch(()=>{});
      await admin.query("update aicafe_workforce.employees set state='removed' where id=$1",[id]);
    }
  });

  it("returns the owner's answers to prompt_user only while the owner and employee are authorized", async () => {
    const id = "1a7e0f5c-2b6d-4c8e-9f10-3d4b5a6c7e8f";
    await store.lock(id, async (connection) => {
      let employee = await store.reserve(connection, owner, id, {
        name: "Events lead", role: "Bookings", objectives: "Plan private events.", autonomous: false,
      }, id);
      employee = await store.providerReference(connection, employee, "agent_id", "native-events-agent");
      await store.setState(connection, employee, "active");
    });
    const sent: unknown[] = [];
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        expect(String(request)).toBe("https://fixture.test/v1/agents/sessions/native-session/events");
        await admin.query("select 1 from public.memberships where user_id = $1 for update nowait", [owner.userId]);
        sent.push(JSON.parse(String(init?.body)).events[0]);
        return new Response(null, { status: 202 });
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"),
      store, "disposable-secret");
    const answer = () => workforce.submitToolResult(owner, id, "native-session", { callId: "call_1", turnId: "turn_1", output: '{"label":"Yes"}' });
    await answer();
    expect(sent).toEqual([{ type: "agent.session.input.tool_result", call_id: "call_1", turn_id: "turn_1", success: true, output: '{"label":"Yes"}' }]);
    await admin.query("update public.memberships set can_see_profit = false where user_id = $1", [owner.userId]);
    try {
      await expect(answer()).rejects.toMatchObject({ status: 403 });
    } finally {
      await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
    }
    await admin.query("update aicafe_workforce.employees set state = 'paused' where id = $1", [id]);
    await expect(answer()).rejects.toMatchObject({ status: 409 });
    expect(sent).toHaveLength(1);
  });

  it("keeps an accepted session receipt when membership is revoked during unlocked dispatch", async () => {
    const id = "22c69e17-4a76-425a-aada-4d9c6fcfb5d4";
    const request = { businessId, kind: "conversation" as const, requesterId: owner.userId, id };
    await store.lock(id, async (connection) => {
      const employee = await store.reserve(connection, owner, id, {
        name: "Stock lead", role: "Inventory", objectives: "Read incoming stock.", autonomous: false,
      }, id);
      await store.providerReference(connection, employee, "agent_id", "saved-stock-agent");
      await store.setState(connection, employee, "active");
    });
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (url, init) => {
        if (isSavedAgentRead(new URL(String(url)).pathname, init?.method)) return Response.json({ model: "fixture-model", tools: [businessTool] });
        expect(init?.method).toBe("POST");
        expect(await store.lock(id, (connection) => store.workRequest(connection, request)))
          .toMatchObject({ dispatched: true, native_id: null });
        await admin.query("select user_id from public.memberships where user_id = $1 for update nowait", [owner.userId]);
        await admin.query("update public.memberships set can_see_profit = false where user_id = $1", [owner.userId]);
        return Response.json({ id: "accepted-over-revocation", status: "in_progress" });
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"), store, "disposable-secret");
    try {
      await expect(workforce.createConversation(owner, id, "Read inventory", "Inventory", false, id))
        .rejects.toMatchObject({ status: 403 });
      expect(await store.withConnection((connection) => store.workRequest(connection, request)))
        .toMatchObject({ dispatched: true, native_id: "accepted-over-revocation" });
    } finally {
      await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
    }
  });

  it("uses signed native wakeups to stop work after an external membership revocation", async () => {
    const id = "9621904b-4231-4a5b-aa67-8d6bd79ac43b";
    const sessionId = "native-revoked-session";
    const agentId = "saved-revoked-agent";
    await store.lock(id, async (connection) => {
      let employee = await store.reserve(connection, owner, id, {
        name: "Inventory lead", role: "Stock", objectives: "Check spoilage trends.", autonomous: true,
      }, id);
      employee = await store.providerReference(connection, employee, "agent_id", agentId);
      employee = await store.providerReference(connection, employee, "work_session_id", sessionId);
      await store.setState(connection, employee, "active");
    });
    const session = { id: sessionId, status: "in_progress", agent: { model: "fixture-model", id: agentId },
      metadata: { kind: "work", business_id: businessId, employee_id: id } };
    const automation = { id: "native-revoked-routine", status: "active",
      target: { type: "existing_session", session_id: sessionId } };
    const mutations: string[] = [];
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        const path = new URL(String(request)).pathname;
        if (path.endsWith(`/sessions/${sessionId}`)) return Response.json(session);
        if (path.endsWith("/sessions")) return Response.json({ data: [session], has_more: false });
        if (path.endsWith("/automations")) return Response.json({ data: [automation], has_more: false });
        if (init?.method === "POST") {
          mutations.push(path);
          if (path.endsWith("/pause")) {
            automation.status = "paused";
            return Response.json(automation);
          }
          if (path.endsWith("/events")) {
            session.status = "idle";
            return new Response(null, { status: 202 });
          }
        }
        return Response.json({}, { status: 404 });
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"), store, "disposable-secret");
    const runtime = vi.spyOn(workforceRuntime, "configuredWorkforce").mockReturnValue({ workforce, membership: {} as Membership });
    const signingKey = Buffer.from("disposable-webhook-key");
    vi.stubEnv("OPENAI_WEBHOOK_SECRET", "whsec_" + signingKey.toString("base64"));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const eventId = "msg_disposable_event";
    const deliver = (type: string, valid = true) => {
      const body = JSON.stringify({ type, data: { id: sessionId } });
      const signature = valid ? createHmac("sha256", signingKey).update(`${eventId}.${timestamp}.${body}`).digest("base64") : "forged";
      return managedLifecycleRequest(new Request("https://fixture.test/lifecycle/openai", {
        method: "POST", body, headers: { "webhook-id": eventId, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` },
      }), "openai");
    };
    await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
    try {
      expect((await deliver("agent.session.in_progress")).status).toBe(204);
      expect(mutations).toHaveLength(0);
      await admin.query("update public.memberships set can_see_profit = false where user_id = $1", [owner.userId]);
      expect((await deliver("agent.session.in_progress", false)).status).toBe(401);
      for (const type of ["agent.session.created", "agent.session.idle", "agent.session.failed"]) {
        expect((await deliver(type)).status).toBe(204);
      }
      expect(mutations).toHaveLength(0);
      expect((await deliver("agent.session.action_required")).status).toBe(204);
      expect((await deliver("agent.session.in_progress")).status).toBe(204);
      expect((await store.employee(owner, id)).state).toBe("paused");
      expect(mutations).toEqual([`/v1/agents/automations/${automation.id}/pause`, `/v1/agents/sessions/${sessionId}/events`]);
    } finally {
      runtime.mockRestore();
      vi.unstubAllEnvs();
      await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
    }
  });

  it("recovers the saved agent after a lost response before the first authorized session", async () => {
    const id = "99999999-9999-4999-8999-999999999991";
    const agent = { id: "saved-employee-agent", metadata: { business_id: businessId, employee_id: id } };
    let created = 0;
    let indexed = false;
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        expect(new URL(String(request)).pathname).toMatch(/\/agents$/);
        if (init?.method === "POST") {
          created++;
          expect(JSON.parse(String(init.body)).metadata).toEqual(agent.metadata);
          return Response.json({ error: { message: "Saved agent acknowledgement lost" } }, { status: 503 });
        }
        const unrelated = { id: "unrelated", metadata: { business_id: otherBusiness, employee_id: id } };
        return Response.json({ data: indexed ? [unrelated, agent] : [unrelated], has_more: false });
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"), store, "disposable-secret");
    const provision = () => workforce.provision(owner, id, { name: "Stock lead", role: "Stock", objectives: "Observe stock variance.", autonomous: false });
    await expect(provision()).rejects.toThrow();
    expect(await workforce.changeState(owner, id, "paused")).toMatchObject({ state: "paused" });
    await expect(workforce.changeState(owner, id, "active")).rejects.toMatchObject({ status: 409 });
    expect((await store.employee(owner, id)).state).toBe("paused");
    indexed = true;
    expect(await workforce.changeState(owner, id, "active")).toMatchObject({ agent_id: agent.id, state: "active" });
    expect(created).toBe(1);
  });

  it.each(["retry", "pause"])("reconciles unconfirmed ongoing work during %s", async (operation) => {
    await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
    const id = operation === "retry" ? "99999999-9999-4999-8999-999999999999" : "88888888-8888-4888-8888-888888888888";
    const session = {
      id: "native-ongoing-" + operation, status: "in_progress", metadata: {} as Record<string, string>,
      agent: { model: "fixture-model", tools: [{ type: "automations" }] },
    };
    let starts = 0;
    let indexed = false;
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        const path = new URL(String(request)).pathname;
        if (isSavedAgentRead(path, init?.method)) return Response.json({ model: "fixture-model", tools: [businessTool, { type: "automations" }] });
        if (path.endsWith(`/${session.id}/events`)) {
          session.status = "idle";
          return new Response(null, { status: 202 });
        }
        if (path.endsWith(`/${session.id}`)) return Response.json(session);
        if (path.endsWith("/sessions")) {
          if (init?.method !== "POST") {
            return Response.json({ data: indexed ? [session] : [], has_more: false });
          }
          starts++;
          session.metadata = JSON.parse(String(init.body)).metadata;
          return Response.json({ error: { message: "Provider receipt lost" } }, { status: 503 });
        }
        return init?.method === "POST"
          ? Response.json({ id: "fixture-agent-" + operation })
          : Response.json({ data: [], has_more: false });
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"),
      store, "disposable-secret");
    const provision = () => workforce.provision(owner, id, {
      name: "Traffic lead", role: "Traffic", objectives: "Notice changes in daily demand.", autonomous: true,
    });

    await expect(provision()).rejects.toThrow();
    if (operation === "pause") {
      await expect(workforce.changeState(owner, id, "paused")).rejects.toMatchObject({ status: 409 });
      expect((await store.employee(owner, id)).state).toBe("paused");
      await expect(workforce.changeState(owner, id, "active")).rejects.toMatchObject({ status: 409 });
      indexed = true;
      expect(await workforce.changeState(owner, id, "active")).toMatchObject({ state: "active", work_session_id: session.id });
      expect(starts).toBe(1);
      return;
    }
    await expect(provision()).rejects.toThrow();
    expect(starts).toBe(1);
    indexed = true;
    expect(await provision()).toMatchObject({ work_session_id: session.id });
    expect(starts).toBe(1);
  });

  it.each(["retry", "remove"])("reconciles unconfirmed owner conversation creation during %s", async (operation) => {
    const id = operation === "retry" ? "11111111-2222-4111-8111-111111111115" : "11111111-2222-4111-8111-111111111116";
    const requestId = operation === "retry" ? "11111111-4444-4111-8111-111111111114" : "22222222-4444-4111-8111-111111111114";
    await store.lock(id, async (connection) => {
      let employee = await store.reserve(connection, owner, id, {
        name: "Sales lead", role: "Sales", objectives: "Look for trends in sales.", autonomous: false,
      }, id);
      employee = await store.providerReference(connection, employee, "agent_id", "owner-agent-" + operation);
      await store.setState(connection, employee, "active");
      if (operation === "retry") {
        const digest = createHash("sha256").update(JSON.stringify(["Review the latest sales.", "Daily sales", false])).digest("hex");
        await store.reserveRequest(connection, { businessId, kind: "conversation", requesterId: owner.userId, id: requestId }, id, digest);
      }
    });
    const session = {
      id: "native-owner-conversation-" + operation, status: "in_progress",
      metadata: { kind: "conversation", requester: owner.userId, request: requestId, employee_id: id, business_id: businessId },
    };
    let starts = 0;
    let cancels = 0;
    let indexed = false;
    let providerReads = 0;
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        const path = new URL(String(request)).pathname;
        if (isSavedAgentRead(path, init?.method)) return Response.json({ model: "fixture-model", tools: [businessTool] });
        if (!path.endsWith("/sessions") && init?.method === "POST") {
          cancels++;
          await expect(admin.query("select 1 from public.memberships where user_id = $1 for update nowait", [owner.userId]))
            .rejects.toMatchObject({ code: "55P03" });
          session.status = "idle";
          return Response.json({});
        }
        if (init?.method === "POST") {
          starts++;
          expect(JSON.parse(String(init.body)).metadata).toMatchObject(session.metadata);
          return Response.json({ error: { message: "Provider receipt lost" } }, { status: 503 });
        }
        providerReads++;
        if (operation === "remove") {
          await admin.query("select 1 from public.memberships where user_id = $1 for update nowait", [owner.userId]);
        }
        if (path.endsWith(`/${session.id}`)) return Response.json(session);
        return Response.json({ data: indexed ? [session] : [], has_more: false });
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"),
      store, "disposable-secret");
    const start = () => workforce.createConversation(owner, id, "Review the latest sales.", "Daily sales", false, requestId);

    await expect(start()).rejects.toMatchObject({ status: 502 });
    if (operation === "retry") {
      await expect(start()).rejects.toMatchObject({ status: 409 });
      await expect(workforce.createConversation(owner, id, "Different assignment.", "Daily sales", false, requestId))
        .rejects.toMatchObject({ status: 409 });
      indexed = true;
      const assertRevokedRetry = async () => {
        const before = providerReads;
        await admin.query("update public.memberships set can_see_profit = false where user_id = $1", [owner.userId]);
        try {
          await expect(start()).rejects.toMatchObject({ status: 403 });
          expect(providerReads).toBe(before);
        } finally {
          await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
        }
      };
      await assertRevokedRetry();
      expect(await start()).toMatchObject({ id: session.id });
      await assertRevokedRetry();
    } else {
      await expect(workforce.changeState(owner, id, "removed")).rejects.toMatchObject({ status: 409 });
      expect((await store.employee(owner, id)).state).toBe("removed");
      indexed = true;
      expect(await workforce.changeState(owner, id, "removed")).toMatchObject({ state: "removed" });
      expect(cancels).toBe(1);
    }
    expect(starts).toBe(1);
  });

  it.each(["conversation", "peer"] as const)("requires native cleanup of an unindexed %s before restoring authority", async (kind) => {
    const id = kind === "peer" ? "11111111-7141-4111-8111-111111111111" : "11111111-7141-4111-8111-111111111112";
    const request = { businessId, kind, requesterId: kind === "peer" ? colleagueId : owner.userId, id };
    const standing = { id: `standing-${kind}`, status: "idle", metadata: { kind: "work" } };
    const hidden = { id: `unindexed-${kind}`, status: "in_progress",
      metadata: { kind, requester: request.requesterId, request: request.id } };
    await store.lock(id, async (connection) => {
      let employee = await store.reserve(connection, owner, id, {
        name: "Stock lead", role: "Stock", objectives: "Investigate deliveries.", autonomous: true,
      }, id);
      employee = await store.providerReference(connection, employee, "agent_id", `agent-${kind}`);
      employee = await store.providerReference(connection, employee, "work_session_id", standing.id);
      await store.setState(connection, employee, "active");
      await store.reserveRequest(connection, request, id, "accepted-before-indexing");
      await store.dispatchRequest(connection, request);
    });
    let indexed = false;
    const calls: string[] = [];
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        const path = new URL(String(request)).pathname;
        if (init?.method === "POST") { calls.push(path); return new Response(null, { status: 202 }); }
        if (path.endsWith("/sessions")) return Response.json({ data: indexed ? [standing, hidden] : [standing], has_more: false });
        if (path.endsWith(`/${hidden.id}`)) return Response.json(hidden);
        if (path.endsWith(`/${standing.id}`)) return Response.json(standing);
        return Response.json({ data: [], has_more: false });
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"), store, "disposable-secret");
    await expect(workforce.changeState(owner, id, "paused")).rejects.toMatchObject({ status: 409 });
    await expect(workforce.changeState(owner, id, "active")).rejects.toMatchObject({ status: 409 });
    indexed = true;
    await expect(workforce.changeState(owner, id, "active")).rejects.toMatchObject({ status: 409 });
    expect((await store.employee(owner, id)).state).toBe("paused");
    expect(calls).toEqual([`/v1/agents/sessions/${hidden.id}/events`]);
    hidden.status = "idle";
    expect(await workforce.changeState(owner, id, "active")).toMatchObject({ state: "active" });
    expect(calls).toHaveLength(1);
  });

  it("reconciles an accepted native routine before a retry or pause can create duplicate work", async () => {
    const id = "33663333-2222-4333-8333-333333333336";
    const requestId = "33663333-2222-4333-8333-333333333337";
    const session = {
      id: "native-delivery-terms", status: "idle", agent: { model: "fixture-model", tools: [{ type: "automations" }] },
      metadata: { kind: "work", business_id: businessId, employee_id: id },
    };
    await store.lock(id, async (connection) => {
      let employee = await store.reserve(connection, owner, id, {
        name: "Purchasing lead", role: "Delivery verification", objectives: "Follow up on changes to original supplier invoices.", autonomous: true,
      }, id);
      employee = await store.providerReference(connection, employee, "agent_id", "native-purchasing-agent");
      employee = await store.providerReference(connection, employee, "work_session_id", session.id);
      await store.setState(connection, employee, "active");
    });
    let creates = 0;
    let pauses = 0;
    let indexed = false;
    let automation = { id: "native-invoice-verification", status: "active" };
    const timing = { type: "periodic", name: "Confirm invoice revisions", expression: "30 9 * * 1", timezone: "America/New_York" } as const;
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        const path = new URL(String(request)).pathname;
        if (path.endsWith("/automations") && init?.method === "POST") {
          creates++;
          const body = JSON.parse(String(init.body));
          expect(body.metadata).toMatchObject({ aicafe_request_id: requestId, aicafe_request_digest: expect.any(String) });
          expect(body.target).toEqual({ type: "existing_session", session_id: session.id, instructions: "Compare new invoices to the receiving report." });
          automation = { ...automation, ...body };
          return Response.json({ error: { message: "Routine created, but acknowledgement was lost" } }, { status: 503 });
        }
        if (path.endsWith("/automations")) return Response.json({ data: indexed ? [automation] : [], has_more: false });
        if (path.endsWith("/pause")) {
          pauses++;
          automation.status = "paused";
          return Response.json(automation);
        }
        if (path.endsWith(`/${automation.id}`)) return Response.json(automation);
        if (path.endsWith(`/${session.id}`)) return Response.json(session);
        return Response.json({ data: [session], has_more: false });
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"),
      store, "disposable-secret");
    const create = () => workforce.createRoutine(owner, id, requestId, timing, "Compare new invoices to the receiving report.");
    await expect(create()).rejects.toMatchObject({ status: 502 });
    await expect(create()).rejects.toMatchObject({ status: 409 });
    await expect(workforce.createRoutine(owner, id, requestId, timing, "A different request")).rejects.toMatchObject({ status: 409 });
    await expect(workforce.changeState(owner, id, "paused")).rejects.toMatchObject({ status: 409 });
    expect((await store.employee(owner, id)).state).toBe("paused");
    await expect(workforce.changeState(owner, id, "active")).rejects.toMatchObject({ status: 409 });
    indexed = true;
    expect(await workforce.changeState(owner, id, "paused")).toMatchObject({ state: "paused" });
    expect(await create()).toMatchObject({ id: automation.id, status: "paused" });
    expect({ creates, pauses }).toEqual({ creates: 1, pauses: 1 });
  });

  it.each(["employee", "owner membership"])("releases %s authorization while reading and fences stale results after revocation and restoration", async (authority) => {
    const id = authority === "employee" ? "33333333-2222-4333-8333-333333333334" : "33333333-2222-4333-8333-333333333335";
    const token = id + ".disposable-query";
    await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
    await store.lock(id, async (connection) => {
      let employee = await store.reserve(connection, owner, id, {
        name: "Inventory lead", role: "Inventory", objectives: "Verify supply coverage.", autonomous: true,
      }, createHash("sha256").update(token).digest("hex"));
      employee = await store.providerReference(connection, employee, "agent_id", "read-agent-" + id);
      await store.setState(connection, employee, "active");
    });
    const client = fixtureOpenAI({ apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0 });
    let markStarted = () => {};
    let finishRead = () => {};
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const release = new Promise<void>((resolve) => { finishRead = resolve; });
    const vendorRead = async () => {
      markStarted();
      await release;
      return { source: "synthetic vendor", cups: 84 };
    };
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"),
      store, "disposable-secret", async () => ({ read: vendorRead, operations: async () => ({}) }));
    const tools = (await workforce.tools(token))!;
    const input = { restaurantId: "fixture-location", operation: "inventory" };
    const run = () => tools.toast!.read(input);
    const pending = run();
    await started;
    try {
      const attempt = authority === "employee"
        ? admin.query("select id from aicafe_workforce.employees where id = $1 for update nowait", [id])
        : admin.query("select user_id from public.memberships where user_id = $1 for update nowait", [owner.userId]);
      await expect(attempt).resolves.toMatchObject({rowCount:1});
      // Revoke and restore during the same in-flight request, in two commits.
      if (authority === "employee") {
        await admin.query("update aicafe_workforce.employees set state = 'paused' where id = $1", [id]);
        await admin.query("update aicafe_workforce.employees set state = 'active' where id = $1", [id]);
      } else {
        await admin.query("update public.memberships set can_see_profit = false where user_id = $1", [owner.userId]);
        await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
      }
    } finally {
      finishRead();
      await pending;
    }
    expect(await pending).toMatchObject({ source: "synthetic vendor", cups: 84 });
    await expect(tools.releaseResponse(new Response("Private evidence already materialized"))).rejects.toThrow("inactive or revoked");
    await expect(run()).rejects.toThrow("inactive or revoked");
    const fresh = (await workforce.tools(token))!;
    expect(await fresh.toast!.read(input)).toMatchObject({ source: "synthetic vendor", cups: 84 });
    expect(await (await fresh.releaseResponse(new Response("New authorized result"))).text()).toBe("New authorized result");
  });

  it("carries an unfamiliar business objective into native work and a named handoff", async () => {
    const requester = "55555555-2222-4555-8555-555555555551";
    const colleague = "55555555-2222-4555-8555-555555555552";
    const requestId = "55555555-2222-4555-8555-555555555553";
    const assignment = "Check whether pickup packaging will last through the shifted ferry departures.";
    const tokens = new Map<string, string>();
    const savedTools = new Map<string, unknown>();
    const starts: Array<Record<string, unknown>> = [];
    let peerCompleted = false;
    let turnReads = 0;
    await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [owner.userId]);
    const client = fixtureOpenAI({
      apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        const path = new URL(String(request)).pathname;
        if (init?.method === "GET") {
          if (isSavedAgentRead(path, init?.method)) return Response.json({ model: "fixture-model", tools: savedTools.get(path.split("/agent_").at(-1)!) });
          if (path.endsWith("/sessions/session_3")) return Response.json({ id: "session_3", status: "in_progress", metadata: starts[2].metadata });
          if (path.endsWith("/session_3/turns")) {
            expect(new URL(String(request)).searchParams.get("order")).toBe("asc");
            return Response.json({ data: [
              { id: "delegate", subagent_id: "delegate", status: "completed" },
              { id: "peer-root", subagent_id: null, status: peerCompleted ? "completed" : "in_progress" },
              ...(peerCompleted ? [{ id: "later-root", subagent_id: null, status: "completed" }] : []),
            ], has_more: false });
          }
          if (path.endsWith("/session_3/turns/peer-root/items")) {
            turnReads++;
            return Response.json({ data: [
              { type: "message", role: "assistant", turn_id: "peer-root", phase: "commentary", content: [{ type: "output_text", text: "Working on it." }] },
              { type: "message", role: "assistant", turn_id: "delegate", phase: "final_answer", content: [{ type: "output_text", text: "Unrelated delegated detail." }] },
              { type: "message", role: "assistant", turn_id: "peer-root", phase: "final_answer", content: [{ type: "output_text", text: "Verified packaging count: 84." }] },
            ], has_more: false });
          }
          if (path.endsWith("/session_3/items")) throw new Error("Do not retrieve the colleague's entire transcript");
          return Response.json({ data: [], has_more: false });
        }
        const body = JSON.parse(String(init?.body));
        if (path.endsWith("/agents")) {
          await expect(admin.query("select user_id from public.memberships where user_id = $1 for update nowait", [owner.userId]))
            .rejects.toMatchObject({ code: "55P03" });
          savedTools.set(body.metadata.employee_id, body.tools);
          return Response.json({ id: `agent_${body.metadata.employee_id}` });
        }
        if (path.endsWith("/sessions")) {
          await admin.query("select user_id from public.memberships where user_id = $1 for update nowait", [owner.userId]);
          expect(body.agent.tools.find((tool: { server_label?: string }) => tool.server_label === "aicafe").transport).not.toHaveProperty("authorization");
          starts.push(body);
          return Response.json({ id: `session_${starts.length}`, status: "in_progress" });
        }
        return Response.json({ id: path.split("/").at(-1) });
      },
    }, (employee, token) => tokens.set(employee, token));
    const agents = new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp");
    const workforce = new Workforce(agents, store, "disposable-secret");
    const profile = {
      name: "Noor", role: "Ferry demand coordinator", objectives: "Investigate the new ferry timetable.", autonomous: true,
    };
    await workforce.provision(owner, requester, profile);
    await workforce.provision(owner, colleague, {
      name: "Ibrahim", role: "Packaging and waste investigator", objectives: assignment, autonomous: true,
    });
    await workforce.edit(owner, requester, { ...profile, objectives: assignment });
    const tools = (await workforce.tools(tokens.get(requester)!))!;
    expect(await tools.profile()).toMatchObject({ role: profile.role, objectives: assignment });
    expect(starts[0]).toMatchObject({ agent_id: `agent_${requester}`, metadata: { kind: "work" }, agent: { instructions: expect.stringContaining(profile.objectives) } });
    expect(starts[0].input).not.toContain(profile.objectives);
    expect(await tools.coworkers()).toEqual(expect.arrayContaining([expect.objectContaining({ id: colleague })]));

    // These calls exercise the provider boundary. Model-selected delegation and scheduling are live acceptance.
    expect(await tools.askCoworker(colleague, requestId, assignment)).toMatchObject({ sessionId: "session_3" });
    expect(starts[2]).toMatchObject({
      agent_id: `agent_${colleague}`, input: expect.stringContaining(assignment),
      agent: { tools: expect.arrayContaining([expect.objectContaining({ server_label: "aicafe",
        credential_id: expect.any(String), transport: { type: "http", server_url: "https://fixture.test/mcp", headers: { "x-aicafe-presentation-scope": expect.any(String) } } })]) },
    });
    expect(starts[2].vault_ids).toEqual(starts[1].vault_ids);
    expect(starts[2].vault_ids).not.toEqual(starts[0].vault_ids);
    expect(savedTools.get(colleague)).toEqual(expect.arrayContaining([{ type: "automations" }]));
    expect(await tools.coworkerResult("session_3")).toEqual({ status: "in_progress", messages: [] });
    expect(turnReads).toBe(0);
    peerCompleted = true;
    expect(await tools.coworkerResult("session_3")).toEqual({ status: "completed", messages: ["Verified packaging count: 84."] });
    expect(turnReads).toBe(1);
    const indexed = [];
    for await (const sessionId of workforce.employeeSessionIds(await workforce.employee(owner, colleague))) indexed.push(sessionId);
    expect(indexed).toEqual(["session_2", "session_3"]);
    await workforce.cancelConversation(owner, requester, "session_1");
    await admin.query("update public.memberships set can_see_profit = false where user_id = $1", [owner.userId]);
    await expect(workforce.cancelConversation(owner, requester, "session_1")).rejects.toMatchObject({ status: 403 });
    await expect(workforce.edit(owner, requester, profile)).rejects.toMatchObject({ status: 403 });
  });

  it.skipIf(!process.env.AICAFE_TEST_PGMQ_SQL)("redelivers a committed revocation without another OpenAI wakeup", async () => {
    const principal = { businessId: otherBusiness, userId: "ceeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" };
    const id = "cddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const session = { id: "native-queued-work", status: "in_progress", agent: { model: "fixture-model", id: "native-queued-agent" },
      metadata: { kind: "work", business_id: principal.businessId, employee_id: id } };
    const client = fixtureOpenAI({ apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (request, init) => {
        const path = new URL(String(request)).pathname;
        if (path.endsWith(`/sessions/${session.id}`)) return Response.json(session);
        if (path.endsWith("/sessions")) return Response.json({ data: [session], has_more: false });
        if (path.endsWith("/events") && init?.method === "POST") {
          session.status = "idle";
          return new Response(null, { status: 202 });
        }
        throw new Error(`Unexpected OpenAI fixture request ${path}`);
      },
    });
    const workforce = new Workforce(new ManagedAgents(client, "fixture-model", "https://fixture.test/mcp"), store, "disposable-secret");
    const count = async () => (await admin.query("select count(*)::int as size from pgmq.q_aicafe_membership_revocations")).rows[0].size;
    const revoke = () => admin.query("update public.memberships set can_see_profit = false where business_id = $1 and user_id = $2",
      [principal.businessId, principal.userId]);
    const send = (headers: HeadersInit) => managedLifecycleRequest(new Request("https://fixture.test/lifecycle/supabase", { headers }), "supabase");

    // PGMQ itself is the pinned upstream SQL. A disposable empty net schema
    // satisfies the historical migration before applying the corrective drop.
    await admin.query("create schema net");
    await admin.query(readFileSync(process.env.AICAFE_TEST_PGMQ_SQL!, "utf8"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261130100000_workforce_membership_webhook.sql", import.meta.url), "utf8"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261130185958_remove_unsafe_workforce_pg_net_transport.sql", import.meta.url), "utf8").replace("drop extension pg_net;", "drop schema net;"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261130190422_workforce_native_queue_claim.sql", import.meta.url), "utf8"));
    await admin.query(readFileSync(new URL("../../supabase/migrations/20261201084400_workforce_shared_revocation_queue.sql", import.meta.url), "utf8"));
    await admin.query("insert into public.memberships values ($1, $2, 'owner', true)", [principal.businessId, principal.userId]);
    await store.lock(id, async (connection) => {
      let employee = await store.reserve(connection, principal, id, {
        name: "Stock lead", role: "Stock", objectives: "Observe variance.", autonomous: false,
      }, createHash("sha256").update(id).digest("hex"));
      employee = await store.providerReference(connection, employee, "agent_id", session.agent.id);
      employee = await store.providerReference(connection, employee, "work_session_id", session.id);
      // Removed employees may still have unsettled native work after an interrupted removal.
      await store.setState(connection, employee, "removed");
      await expect(connection.query("select * from pgmq.q_aicafe_membership_revocations")).rejects.toMatchObject({ code: "42501" });
    });
    await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [principal.userId]);
    expect(await count()).toBe(0);
    await admin.query("begin");
    try {
      await revoke();
      expect(await count()).toBe(1);
    } finally {
      await admin.query("rollback");
    }
    expect(await count()).toBe(0);
    await revoke();
    expect(await store.claimMembershipRevocations(businessId)).toEqual([]);
    const runtime = vi.spyOn(workforceRuntime, "configuredWorkforce").mockReturnValue({ workforce, membership: {} as Membership });
    vi.stubEnv("CRON_SECRET", "fixture-cron-secret");
    vi.stubEnv("CAFE_BUSINESS_ID", undefined);
    const headers = { Authorization: "Bearer fixture-cron-secret" };
    try {
      expect((await send({})).status).toBe(401);
      const receipt = String((await admin.query("select msg_id from pgmq.q_aicafe_membership_revocations")).rows[0].msg_id);
      await store.acknowledgeMembershipRevocation(owner, receipt);
      expect(await count()).toBe(1);
      await store.lock(id, async () => expect((await send(headers)).status).toBe(503));
      expect(session.status).toBe("in_progress");
      expect(await count()).toBe(1);
      expect(await store.claimMembershipRevocations()).toEqual([]);
      // Advance native visibility without waiting for the production lease duration.
      await admin.query("select pgmq.set_vt('aicafe_membership_revocations', $1, 0)", [receipt]);
      expect((await send(headers)).status).toBe(204);
      expect(session.status).toBe("idle");
      expect((await store.employee(principal, id)).state).toBe("removed");
      expect(await count()).toBe(0);
      expect((await send(headers)).status).toBe(204);
      await admin.query("update public.memberships set can_see_profit = true where user_id = $1", [principal.userId]);
      await admin.query("delete from public.memberships where user_id = $1", [principal.userId]);
      expect(await count()).toBe(1);
      expect((await send(headers)).status).toBe(204);
      expect(await count()).toBe(0);
    } finally {
      runtime.mockRestore();
      vi.unstubAllEnvs();
    }
  });


  it("joins current Toast evidence, shared café correction, native owner decisions, supplier receipt and grant fencing", async () => {
    const fixtures = [toastFixture.createToastFixture(), toastFixture.createToastFixture({ secondCafe: true })];
    const principals = [businessId, otherBusiness].map(businessId => ({ businessId, userId: randomUUID() }));
    const ids = Array.from({ length: 4 }, () => randomUUID());
    const knowledgeIds = Array.from({ length: 4 }, () => randomUUID());
    const ownerTokens = principals.map(() => "synthetic-owner-" + randomUUID());
    const tokens = ids.map(id => id + "." + createHmac("sha256", "team5-disposable-secret").update(id).digest("base64url"));
    const control = "https://supabase.fixture.test";
    const clients: McpClient[] = [];
    const unexpected: string[] = [];
    let rotateOnRead = false, lockProbe = 0, revokedStatus = 0, deliveredVendorResponses = 0;
    let revokedBody = "";
    const endpoint = "https://mcp.fixture.test/api/employee-mcp";
    const input = (restaurantId: string) => ({ restaurantId, operation: "stock/v1/inventory" });
    const rawRead = (token: string, restaurantId: string) => employeeMcpPost(new Request(endpoint, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name: "toast_read", arguments: input(restaurantId) } }),
    }));
    // Recorded native provider boundary only: actual owner handlers, SDK
    // dispatch, membership, receipts, and vendor HTTP remain under test.
    const supplier = supplierFixture.createSupplierFixture();
    const supplierGet = async (path: string) => {
      const response = await supplier.fetch(supplier.origin + path);
      expect(response.status).toBe(200);
      return response.json();
    };
    const sessionId = "sess_" + randomUUID(), turnId = "turn_" + randomUUID(), callId = "call_" + randomUUID();
    const creationId = randomUUID();
    const workSessionId = "sess_" + randomUUID(), followupTurn = "turn_" + randomUUID();
    const routineId = "auto_" + randomUUID(), routineRequestId = randomUUID();
    const workItems: any[] = [];
    const followupRunAt = Math.floor(Date.now() / 1000) + 3600;
    let automation: any, routineCreates = 0, scheduledExecutions = 0;
    let nativeRequests = 0, creates = 0, orderWrites = 0;
    const nativeEvents: any[] = [], items: any[] = [];
    let metadata: Record<string, string> = {};
    let required: any[] = [], sessionTools: any[] = [];
    let settled = false;
    // Same native Assistant UI form vocabulary and action/$input envelope as
    // the existing owner-app fixture; blank/unknown evidence is not zero.
    const promptArgs = { _type: "Card", title: "Confirm actual recipe and ingredient evidence", asForm: true,
      confirm: { label: "Submit known amounts", _action: { type: "submit_recipe" } },
      children: [
        { _type: "Text", value: "Only provide known quantities and units. Leave unknown values blank.", color: "secondary" },
        { _type: "Input", name: "wholeMilkFlOz", label: "Whole milk per serving (fl oz)" },
        { _type: "Input", name: "oatMilkFlOz", label: "Oat milk substitution (fl oz)" },
        { _type: "Input", name: "supplierIngredientId", label: "Confirmed supplier ingredient ID for this whole-milk recipe" },
        { _type: "Input", name: "packConversion", label: "Ingredient-specific supplier pack conversion" },
        { _type: "Input", name: "openingCount", label: "Opening ingredient count and unit" },
        { _type: "Input", name: "closingCount", label: "Closing ingredient count and unit" },
      ],
    };
    // A recorded external MCP declaration, not an installed supplier
    // connector. The provider double executes the existing HTTP fixture only.
    const supplierTool = { type: "mcp", server_label: "synthetic_supplier", connection_origin: "service",
      required: false, allowed_tools: ["place_order"], transport: { type: "http", server_url: supplier.origin + "/mcp" } };
    const page = (data: unknown[]) => Response.json({ object: "list", data, has_more: false });
    const native = fixtureOpenAI({ apiKey: "disposable-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
      fetch: async (resource, init) => {
        nativeRequests++;
        const request = new Request(resource, init), path = new URL(request.url).pathname;
        if (isSavedAgentRead(path, request.method)) {
          expect(path.endsWith("/team5-vendor-" + ids[1])).toBe(true);
          return Response.json({ model: "fixture-model", tools: [{ ...businessTool,
            transport: { type: "http", server_url: endpoint } }, supplierTool] });
        }
        // Recorded already-provisioned standing-work session and native
        // automation transport. No timer or scheduler in the application.
        const workPath = "/v1/agents/sessions/" + workSessionId;
        const workView = { id: workSessionId, status: "idle",
          metadata: { business_id: principals[1].businessId, employee_id: ids[1], kind: "work" },
          agent: { id: "team5-vendor-" + ids[1], model: "fixture-model",
            tools: [...sessionTools, { type: "automations" }] },
          environment: { type: "openai_hosted", id: "env_" + workSessionId }, required_actions: [] };
        if (path === workPath && request.method === "GET") return Response.json(workView);
        if (path === workPath + "/items") return page(workItems);
        if (path === workPath + "/turns") return page(workItems.length ? [{ id: followupTurn, status: "completed", subagent_id: null }] : []);
        if (path === workPath + "/artifacts") return page([]);
        if (path === "/v1/agents/automations" && request.method === "POST") {
          const body = await request.json();
          expect(++routineCreates).toBe(1);
          expect(body).toMatchObject({ type: "once", run_at: followupRunAt,
            metadata: { aicafe_request_id: routineRequestId, aicafe_request_digest: expect.any(String) },
            target: { type: "existing_session", session_id: workSessionId,
              instructions: "Verify actual delivery, receiving quantity and current stock evidence." } });
          automation = { ...body, id: routineId, object: "agent.automation", status: "active" };
          return Response.json(automation);
        }
        if (path === "/v1/agents/automations/" + routineId && request.method === "GET" && automation) return Response.json(automation);
        if (path === "/v1/agents/sessions" && request.method === "POST") {
          const body = await request.json();
          expect(++creates).toBe(1);
          expect(body.agent_id).toBe("team5-vendor-" + ids[1]);
          expect(body.metadata).toMatchObject({ business_id: principals[1].businessId, employee_id: ids[1],
            requester: principals[1].userId, kind: "conversation", request: creationId });
          expect(body.vault_ids).toHaveLength(1);
          expect(body.agent.tools).toEqual(expect.arrayContaining([
            expect.objectContaining({ type: "mcp", server_label: "aicafe", credential_id: expect.any(String) }),
            expect.objectContaining({ type: "function", name: "prompt_user" }),
            supplierTool,
          ]));
          metadata = body.metadata; sessionTools = body.agent.tools;
          items.push({ type: "function_call", id: "item_" + callId, call_id: callId, turn_id: turnId,
            name: "prompt_user", arguments: JSON.stringify(promptArgs), status: "completed" });
          required = [{ type: "function_call", name: "prompt_user", call_id: callId, turn_id: turnId, arguments: JSON.stringify(promptArgs) }];
        } else if (path !== "/v1/agents/sessions/" + sessionId && !path.startsWith("/v1/agents/sessions/" + sessionId + "/")) {
          throw Error("Unexpected recorded native request " + path);
        }
        if (path.endsWith("/items")) return page(items);
        if (path.endsWith("/turns")) return page([{ id: turnId, status: required.length ? "waiting" : settled ? "completed" : "in_progress", subagent_id: null }]);
        if (path.endsWith("/artifacts")) return page([]);
        if (path.endsWith("/events") && request.method === "POST") {
          const { events } = await request.json();
          expect(events).toHaveLength(1);
          const event = events[0];
          const pending = required[0];
          if (event.type === "agent.session.input.tool_result" && pending?.type === "function_call" &&
              event.call_id === callId && event.turn_id === turnId && event.success === true) {
            items.push({ type: "function_call_output", id: "result_" + callId, call_id: callId,
              turn_id: turnId, status: "completed", error: null, output: event.output });
          } else if (event.type === "agent.session.input.mcp_approval_request_result" &&
              pending?.type === "mcp_approval_request" && event.request_id === pending.request_id &&
              event.response?.type === "mcp_tool_call" && ["approve", "deny"].includes(event.response.decision)) {
            if (event.response.decision === "approve") {
              const { quoteId } = JSON.parse(pending.request.arguments);
              const grant = supplier.ownerAuthorize(quoteId);
              const result = await supplier.fetch(supplier.origin + "/orders", {
                method: "POST", headers: { "Content-Type": "application/json",
                  "Idempotency-Key": event.request_id, "X-Fixture-Approval": grant },
                body: JSON.stringify({ quoteId }),
              });
              expect(result.status).toBe(201);
              orderWrites++;
              // Do not pass the write response or order ID to the evaluator.
            }
            settled = true;
          } else {
            return Response.json({ error: { message: "No matching pending native action" } }, { status: 409 });
          }
          nativeEvents.push(event); required = [];
          return new Response(null, { status: 202 });
        }
        return Response.json({ id: sessionId, metadata, agent: { id: "team5-vendor-" + ids[1],
          model: "fixture-model", tools: sessionTools }, status: required.length ? "requires_action" : settled ? "idle" : "in_progress",
          environment: { type: "openai_hosted", id: "env_" + sessionId }, required_actions: required });
      },
    }, (employee, token) => {
      expect(employee).toBe(ids[1]); expect(token).toBe(tokens[1]);
    });
    const workforce = new Workforce(new ManagedAgents(native, "fixture-model", endpoint,
      [{ type: "function", async: false, defer_loading: true, ...promptUserTool, parameters: { ...promptUserTool.parameters } }]),
      store, "team5-disposable-secret", connectLiveToast);
    const runtime = vi.spyOn(workforceRuntime, "configuredWorkforce").mockReturnValue({
      workforce, membership: new Membership(control, "team5-fixture-publishable"),
    });
    const addEmployee = async (index: number, principalIndex: number) => {
      await store.lock(ids[index], async connection => {
        let employee = await store.reserve(connection, principals[principalIndex], ids[index], {
          name: "Synthetic vendor investigator " + index, role: ["Operations", "Purchasing", "Finance", "Staffing"][index],
          objectives: "Investigate using current authorized evidence.", autonomous: true,
        }, createHash("sha256").update(tokens[index]).digest("hex"));
        employee = await store.providerReference(connection, employee, "agent_id", "team5-vendor-" + ids[index]);
        if (index === 1) employee = await store.providerReference(connection, employee, "work_session_id", workSessionId);
        await store.setState(connection, employee, "active");
      });
    };
    try {
      for (const [index, principal] of principals.entries()) {
        await admin.query("insert into public.memberships values ($1,$2,'owner',true)", [principal.businessId, principal.userId]);
        await addEmployee(index, index);
      }
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", control);
      vi.stubEnv("SUPABASE_SERVICE_ROLE", "team5-fixture-service-role");
      vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 29).toString("base64"));
      vi.stubEnv("TOAST_ALLOWED_API_HOSTS", new URL(fixtures[0].origin).hostname);
      const { encryptToken } = await import("../integration/pos/security/tokenCrypto");
      const connections = principals.map((principal, index) => ({
        location: { business_id: principal.businessId, restaurant_guid: fixtures[index].restaurantId,
          verified_at: "2026-11-01T00:00:00Z", toast_time_zone: "America/Los_Angeles", closeout_hour: 4 },
        credential: { api_origin: fixtures[index].origin, client_id: "synthetic-" + randomUUID(),
          client_secret_enc: encryptToken("synthetic-secret"), bearer_token_enc: encryptToken(fixtures[index].bearer),
          bearer_expires_at: new Date(Date.now() + 3600000).toISOString(), retry_after: null,
          state: "connected", configuration_version: 1, scopes_available: { orders: true, stock: true, labor: true } },
      }));
      vi.stubGlobal("fetch", async (resource: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(resource, init), url = new URL(request.url);
        if (url.origin === fixtures[0].origin) {
          const index = fixtures.findIndex(f => f.restaurantId === request.headers.get("toast-restaurant-external-id"));
          if (index < 0) return Response.json({ message: "Forbidden" }, { status: 403 });
          const response = await fixtures[index].fetch(request);
          if (response.ok) deliveredVendorResponses++;
          if (index === 0 && rotateOnRead && response.ok) {
            rotateOnRead = false;
            // The connector has received protected evidence, but MCP has not
            // released it. A DB lock must not span this vendor call.
            const principal = principals[0];
            lockProbe = (await admin.query("select user_id from public.memberships where business_id=$1 and user_id=$2 for update nowait",
              [principal.businessId, principal.userId])).rowCount ?? 0;
            await admin.query("update public.memberships set can_see_profit=false where business_id=$1 and user_id=$2", [principal.businessId, principal.userId]);
            try {
              const revoked = await rawRead(tokens[0], fixtures[0].restaurantId);
              revokedStatus = revoked.status;
              revokedBody = await revoked.text();
            } finally {
              await admin.query("update public.memberships set can_see_profit=true where business_id=$1 and user_id=$2", [principal.businessId, principal.userId]);
            }
          }
          return response;
        }
        // Owner Auth/REST transport is synthetic; memberships come from the
        // same disposable PostgreSQL database, not a second authority.
        const ownerIndex = ownerTokens.findIndex(token => request.headers.get("authorization") === "Bearer " + token);
        if (url.origin === control && ownerIndex >= 0 && request.method === "GET") {
          const principal = principals[ownerIndex];
          if (url.pathname === "/auth/v1/user")
            return Response.json({ id: principal.userId, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {} });
          if (url.pathname === "/rest/v1/memberships") {
            expect(url.searchParams.get("user_id")).toBe("eq." + principal.userId);
            expect(url.searchParams.get("role")).toBe("eq.owner");
            expect(url.searchParams.get("can_see_profit")).toBe("eq.true");
            const selected = url.searchParams.get("business_id");
            const { rows } = await admin.query("select business_id,role,can_see_profit from public.memberships where user_id=$1 and role='owner' and can_see_profit", [principal.userId]);
            return Response.json(rows.filter(row => !selected || selected === "eq." + row.business_id));
          }
        }
        if (url.origin === control && request.headers.get("authorization") === "Bearer team5-fixture-service-role") {
          if (request.method === "POST" && url.pathname === "/rest/v1/rpc/toast_claim_client_budget") return Response.json(null);
          const row = connections.find(row => url.searchParams.get("business_id") === "eq." + row.location.business_id);
          if (request.method === "GET" && url.pathname === "/rest/v1/toast_location_mappings") {
            const restaurant = url.searchParams.get("restaurant_guid");
            return Response.json(row && (!restaurant || restaurant === "eq." + row.location.restaurant_guid) ? [row.location] : []);
          }
          if (request.method === "GET" && url.pathname === "/rest/v1/toast_api_credentials") return Response.json(row ? [row.credential] : []);
        }
        unexpected.push(request.method + " " + url.origin + url.pathname);
        return Response.json({ message: "Unexpected synthetic request" }, { status: 403 });
      });
      const connectEmployee = async (index: number) => {
        const token = tokens[index];
        const client = new McpClient({ name: "team5-disposable-grant", version: "1.0.0" });
        clients[index] = client;
        await client.connect(new StreamableHTTPClientTransport(new URL(endpoint), {
          requestInit: { headers: { Authorization: "Bearer " + token } },
          fetch: async (url, init) => {
            const request = new Request(url, init);
            return request.method === "POST" ? employeeMcpPost(request) : new Response(null, { status: 405 });
          },
        }));
        return client;
      };
      await connectEmployee(0);
      await connectEmployee(1);
      const read = async (index: number) => {
        const result = await clients[index].callTool({ name: "toast_read", arguments: input(fixtures[index].restaurantId) });
        expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
        const content = result.content as Array<{ text: string }>;
        const evidence = JSON.parse(content[0].text);
        expect(evidence).toMatchObject({ source: "Live Toast API", restaurantId: fixtures[index].restaurantId, status: 200,
          payload: [{ guid: expect.any(String), status: "OUT_OF_STOCK" }] });
        return evidence.payload[0].guid;
      };
      const firstStock = await read(0);
      const secondStock = await read(1);
      expect(firstStock).not.toBe(secondStock);
      const beforeDenials = fixtures.map(f => f.requests.length);
      for (const index of [0, 1]) {
        const { tools } = await clients[index].listTools();
        expect(tools.map(t => t.name)).toContain("toast_read");
        expect(tools.map(t => t.name)).not.toContain("query_business");
        const denied = await clients[index].callTool({ name: "toast_read", arguments: input(fixtures[1 - index].restaurantId) });
        expect(denied.isError).toBe(true);
        expect(JSON.stringify(denied.content)).toContain("unauthorized_location");
      }
      expect(fixtures.map(f => f.requests.length)).toEqual(beforeDenials);
      rotateOnRead = true;
      const stale = await rawRead(tokens[0], fixtures[0].restaurantId);
      expect(rotateOnRead).toBe(false);
      expect(lockProbe).toBe(1);
      expect(revokedStatus).toBe(401);
      expect(revokedBody).toBe("");
      expect(stale.status).toBe(401);
      expect(await stale.text()).toBe("");
      expect(stale.headers.get("cache-control")).toBe("no-store");
      // A successful vendor response was withheld, not an unrelated error.
      expect(deliveredVendorResponses).toBe(3);
      expect(fixtures.map(f => f.requests.length)).toEqual([beforeDenials[0] + 1, beforeDenials[1]]);
      expect(await read(1)).toBe(secondStock);
      expect(await read(0)).toBe(firstStock);
      expect(deliveredVendorResponses).toBe(5);
      // Continue this same journey through the exact #43 contract. All
      // calls and arithmetic are recorded evaluator actions, not model choice.
      const tool = async (index: number, name: string, args: Record<string, unknown> = {}) => {
        const result = await clients[index].callTool({ name, arguments: args });
        expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
        return JSON.parse((result.content as Array<{ text: string }>)[0].text);
      };
      const vendor = async (index: number, operation: string, query: Record<string, string>) => {
        const body = await tool(index, "toast_read", { restaurantId: fixtures[1].restaurantId, operation, query });
        expect(body).toMatchObject({ source: "Live Toast API", restaurantId: fixtures[1].restaurantId, operation, status: 200 });
        return body.payload;
      };
      const salesDay = async (index: number, date: string) => {
        const rows: any[] = [], sizes: number[] = [];
        for (let page = 1; ; page++) {
          const batch = await vendor(index, "orders/v2/ordersBulk", { businessDate: date, page: String(page), pageSize: "100" });
          sizes.push(batch.length);
          rows.push(...batch);
          if (batch.length < 100) break;
          expect(page).toBeLessThan(2);
        }
        expect(sizes).toEqual([100, 0]);
        expect(new Set(rows.map(row => row.guid)).size).toBe(100);
        expect(rows.every(row => row.businessDate === Number(date))).toBe(true);
        return { rows, items: rows.flatMap(row => row.checks.flatMap((check: any) => check.selections)) };
      };
      const firstDay = await salesDay(1, "20261109");
      const whole = firstDay.items.filter(item => item.displayName === "Whole milk latte");
      const oat = firstDay.items.filter(item => item.displayName === "Oat latte");
      const substituted = whole.filter(item => item.modifiers?.some((m: any) => m.displayName === "Substitute oat milk"));
      expect([whole.length, oat.length, substituted.length]).toEqual([40, 20, 10]);
      const wholeGuid = whole[0].item.guid, oatGuid = oat[0].item.guid, modifierGuid = substituted[0].modifiers[0].item.guid;
      expect(new Set([wholeGuid, oatGuid, modifierGuid]).size).toBe(3);
      expect(oatGuid).toBe(secondStock);
      expect(whole.every(item => item.item.guid === wholeGuid)).toBe(true);
      expect(substituted.every(item => item.modifiers[0].item.guid === modifierGuid)).toBe(true);
      // Stable café-specific subject references derive from actual returned
      // restaurant/item/modifier identities. Labels cannot supply recipes.
      const subject = "toast:" + fixtures[1].restaurantId + "/item:" + wholeGuid;
      const oatSubject = "toast:" + fixtures[1].restaurantId + "/item:" + oatGuid;
      const modifierSubject = subject + "/modifier:" + modifierGuid;
      const laborSubject = "toast:" + fixtures[1].restaurantId + "/worked-hour-efficiency";
      const recipeQuery = { subject, search: "recipe whole milk", asOf: "2026-11-21T23:59:59Z" };
      const wholeConcepts = ["FOODON:03306581"], oatConcepts = ["FOODON:00004515"];
      // Use the one #43 structured source-link contract, with IDs actually
      // returned by the authorized vendor, not fabricated mapping fixtures.
      const toastRef = (kind: string, id: string) => ({ system: "toast", scope: fixtures[1].restaurantId, kind, id });
      const itemRef = toastRef("menuItem", wholeGuid), oatRef = toastRef("menuItem", oatGuid);
      const modifierRef = toastRef("modifier", modifierGuid);
      const recipeRef = { system: "cafe-knowledge", scope: principals[1].businessId, kind: "recipe-evidence", id: knowledgeIds[0] };
      const foodRef = (id: string) => ({ system: "foodon", scope: "v2025-02-01", kind: "concept", id });
      // Only the owner's explicit milk answer establishes a recipe ingredient.
      // FoodOn's espresso class is not an identity for the entire latte.
      const recipeLinks = [{ from: itemRef, relation: "uses verified recipe evidence", to: recipeRef },
        { from: recipeRef, relation: "ingredient classification", to: foodRef(wholeConcepts[0]) }];
      const modifierLinks = [{ from: itemRef, relation: "observed substitution option", to: modifierRef },
        { from: modifierRef, relation: "substitution classification; amount unknown", to: foodRef(oatConcepts[0]) }];
      const projection = readFileSync(new URL("../../skills/workforce/cafe-operations/references/foodon-v2025-02-01.tsv", import.meta.url), "utf8");
      for (const id of [...wholeConcepts, ...oatConcepts, "FOODON:00005575"])
        expect(projection.split("\n").some(line => line.startsWith(id + "\t"))).toBe(true);
      expect(await tool(1, "cafe_knowledge", recipeQuery)).toEqual([]);
      expect(await tool(1, "cafe_knowledge", { reference: itemRef })).toEqual([]);
      expect(await tool(1, "cafe_knowledge", { subject: oatSubject })).toEqual([]);
      expect(nativeRequests).toBe(0);
      const ownerHeaders = (index: number) => ({ Authorization: "Bearer " + ownerTokens[index],
        "x-aicafe-business-id": principals[index].businessId, "Content-Type": "application/json" });
      const conversationRequest = (index: number, operation?: string, body?: object) => {
        const path = [sessionId, ...(operation ? [operation] : [])];
        return managedConversationRequest(new Request("https://mcp.fixture.test/api/conversations/" + path.join("/"),
          { method: body ? "POST" : "GET", headers: ownerHeaders(index), ...(body ? { body: JSON.stringify(body) } : {}) }), path);
      };
      // Owner opens an actual conversation; the recorded native function call
      // asks for missing evidence instead of inventing a recipe or conversion.
      const create = () => workforceRequest(new Request("https://mcp.fixture.test/api/workforce/" + ids[1] + "/conversations", {
        method: "POST", headers: ownerHeaders(1), body: JSON.stringify({ requestId: creationId,
          title: "Verify unfamiliar milk recipe and supply", input: "Investigate the actual menu variant, recipe and missing stock evidence." }),
      }), [ids[1], "conversations"]);
      const created = await create();
      expect(created.status, await created.clone().text()).toBe(201);
      expect(await created.json()).toMatchObject({ id: sessionId, status: "requires_action" });
      const persistedSession = await admin.query("select native_id,dispatched,recipient_id from aicafe_workforce.work_requests where business_id=$1 and request_id=$2", [principals[1].businessId, creationId]);
      expect(persistedSession.rows).toEqual([{ native_id: sessionId, dispatched: true, recipient_id: ids[1] }]);
      const replayedCreate = await create();
      expect(replayedCreate.status).toBe(201);
      expect(await replayedCreate.json()).toMatchObject({ id: sessionId });
      expect(creates).toBe(1);
      const history = async () => {
        const response = await conversationRequest(1);
        expect(response.status, await response.clone().text()).toBe(200);
        return response.json();
      };
      const pendingHistory = await history();
      expect(pendingHistory.promptActions).toEqual([{ callId, turnId }]);
      expect(pendingHistory.items).toEqual(expect.arrayContaining([expect.objectContaining({
        type: "function_call", name: "prompt_user", call_id: callId, arguments: promptArgs,
      })]));
      // The fixture owner explicitly confirms which supplier ingredient is used
      // by this specific recipe. The ID comes from the source, not its label.
      const [supplierIdentityEvidence] = await supplierGet("/ingredient-counts");
      expect(supplierIdentityEvidence.ingredientId).toEqual(expect.any(String));
      const answer = { type: "submit_recipe", $input: { wholeMilkFlOz: "8", oatMilkFlOz: "",
        supplierIngredientId: supplierIdentityEvidence.ingredientId, packConversion: "", openingCount: "", closingCount: "" } };
      const answerBody = { callId, turnId, output: answer };
      expect((await conversationRequest(0, "tool-results", answerBody)).status).toBe(404);
      expect((await conversationRequest(1, "tool-results", { ...answerBody, callId: "unknown" })).status).toBe(409);
      expect((await conversationRequest(1, "tool-results", { ...answerBody, turnId: "unknown" })).status).toBe(409);
      expect(nativeEvents).toHaveLength(0);
      expect((await conversationRequest(1, "tool-results", answerBody)).status).toBe(202);
      expect(nativeEvents).toEqual([{ type: "agent.session.input.tool_result", call_id: callId, turn_id: turnId,
        success: true, output: JSON.stringify(answer) }]);
      const answered = await history();
      expect(answered.promptActions).toEqual([]);
      const ownerAnswer = answered.items.find((item: any) => item.call_id === callId).output;
      expect(ownerAnswer).toEqual(answer);
      expect((await conversationRequest(1, "tool-results", answerBody)).status).toBe(409);
      expect(nativeEvents).toHaveLength(1);
      // Actual native form output is the source for the remembered amount.
      // Blank fields remain unknown: no calculated conversion, stock balance or waste.
      const afterAnswerRequests = nativeRequests;
      expect(ownerAnswer.$input.wholeMilkFlOz).toBe("8");
      expect(ownerAnswer.$input.supplierIngredientId).toBe(supplierIdentityEvidence.ingredientId);
      expect([ownerAnswer.$input.oatMilkFlOz, ownerAnswer.$input.packConversion,
        ownerAnswer.$input.openingCount, ownerAnswer.$input.closingCount]).toEqual(["", "", "", ""]);
      const recipe = { subject, topic: "Recipe whole milk", lesson: ownerAnswer.$input.wholeMilkFlOz + " fl oz whole milk",
        source: "Synthetic owner answer, November 9; native call " + callId, conceptIds: wholeConcepts, links: recipeLinks, effectiveFrom: "2026-11-01T00:00:00Z" };
      expect(await tool(1, "remember_cafe_knowledge", { id: knowledgeIds[0], ...recipe })).toMatchObject({
        id: knowledgeIds[0], revision: 1, contributor_id: ids[1], subject, concept_ids: wholeConcepts, links: recipeLinks,
      });
      const modifier = { subject: modifierSubject, topic: "Recipe oat substitution", lesson: "Oat milk amount unknown; ask owner",
        source: "Observed Toast modifier " + modifierGuid, conceptIds: oatConcepts, links: modifierLinks, effectiveFrom: recipe.effectiveFrom };
      expect(await tool(1, "remember_cafe_knowledge", { id: knowledgeIds[1], ...modifier })).toMatchObject({ id: knowledgeIds[1] });
      await addEmployee(2, 1);
      await connectEmployee(2);
      expect(await tool(2, "cafe_knowledge", recipeQuery)).toMatchObject([{ id: knowledgeIds[0], revision: 1, lesson: recipe.lesson }]);
      expect(await tool(0, "cafe_knowledge", recipeQuery)).toEqual([]);
      const itemMatches = await tool(2, "cafe_knowledge", { reference: itemRef, asOf: recipeQuery.asOf });
      expect(itemMatches).toHaveLength(2);
      expect(itemMatches).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: knowledgeIds[0], links: recipeLinks }),
        expect.objectContaining({ id: knowledgeIds[1], links: modifierLinks }),
      ]));
      expect(await tool(2, "cafe_knowledge", { reference: modifierRef })).toMatchObject([{ id: knowledgeIds[1], links: modifierLinks }]);
      expect(await tool(2, "cafe_knowledge", { reference: oatRef })).toEqual([]);
      expect(await tool(2, "cafe_knowledge", { reference: foodRef("FOODON:00005575") })).toEqual([]);
      expect(await tool(2, "cafe_knowledge", { reference: { ...itemRef, scope: fixtures[0].restaurantId } })).toEqual([]);
      expect(await tool(0, "cafe_knowledge", { reference: itemRef })).toEqual([]);
      const corrected = { ...recipe, lesson: "7.5 fl oz whole milk", source: "Synthetic owner correction, November 20",
        effectiveFrom: "2026-11-20T00:00:00Z" };
      const ownerRequest = (index: number, path: string[], body: object) =>
        workforceRequest(new Request("https://mcp.fixture.test/api/workforce/" + path.join("/"), {
          method: "PATCH", headers: { Authorization: "Bearer " + ownerTokens[index],
            "x-aicafe-business-id": principals[index].businessId, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }), path);
      const correctionPath = ["cafe-knowledge", knowledgeIds[0]];
      const correctionBody = { revision: 1, replacement: corrected };
      expect((await ownerRequest(0, correctionPath, correctionBody)).status).toBe(409);
      const correction = await ownerRequest(1, correctionPath, correctionBody);
      expect(correction.status).toBe(200);
      expect(await correction.json()).toMatchObject({ id: knowledgeIds[0], revision: 2, author: "owner", contributor_id: ids[1] });
      expect((await ownerRequest(1, correctionPath, correctionBody)).status).toBe(409);
      const current = await tool(2, "cafe_knowledge", recipeQuery);
      const historical = await tool(2, "cafe_knowledge", { reference: recipeRef, asOf: "2026-11-09T23:59:59Z" });
      expect(await tool(2, "cafe_knowledge", { reference: recipeRef, asOf: recipeQuery.asOf })).toMatchObject([{ id: knowledgeIds[0], revision: 2, links: recipeLinks }]);
      const firstPage = await tool(2, "cafe_knowledge", { reference: itemRef, asOf: recipeQuery.asOf, pageSize: 1 });
      expect(firstPage.knowledge).toHaveLength(1);
      expect(firstPage.nextOffset).toBe(1);
      const secondPage = await tool(2, "cafe_knowledge", { reference: itemRef, asOf: recipeQuery.asOf, pageSize: 1, offset: firstPage.nextOffset });
      expect(secondPage.nextOffset).toBeNull();
      expect([...firstPage.knowledge, ...secondPage.knowledge]).toEqual(await tool(2, "cafe_knowledge", { reference: itemRef, asOf: recipeQuery.asOf }));
      expect(await tool(0, "cafe_knowledge", { reference: itemRef, pageSize: 1 })).toEqual({ knowledge: [], nextOffset: null });
      const ownerRead = (index: number) => {
        const filters = new URLSearchParams({ referenceSystem: itemRef.system, referenceScope: itemRef.scope,
          referenceKind: itemRef.kind, referenceId: itemRef.id, asOf: recipeQuery.asOf, pageSize: "1" });
        return workforceRequest(new Request("https://mcp.fixture.test/api/workforce/cafe-knowledge?" + filters, { headers: ownerHeaders(index) }), ["cafe-knowledge"]);
      };
      const ownerPage = await ownerRead(1);
      expect(ownerPage.status).toBe(200);
      expect(await ownerPage.json()).toMatchObject(firstPage);
      const foreignPage = await ownerRead(0);
      expect(foreignPage.status).toBe(200);
      expect(await foreignPage.json()).toEqual({ knowledge: [], nextOffset: null });
      expect(current).toMatchObject([{ id: knowledgeIds[0], revision: 2, lesson: corrected.lesson, author: "owner" }]);
      expect(historical).toMatchObject([{ id: knowledgeIds[0], revision: 1, lesson: recipe.lesson }]);
      expect(await tool(2, "cafe_knowledge", { subject: oatSubject, search: "whole milk" })).toEqual([]);
      expect(await tool(2, "cafe_knowledge", { subject: modifierSubject, search: "oat substitution" })).toMatchObject([
        { id: knowledgeIds[1], lesson: modifier.lesson, concept_ids: oatConcepts },
      ]);
      // Evaluator-only arithmetic from actual scoped recall and full pages;
      // no ingredient inventory, physical waste or inferred oat amount.
      const laterDay = await salesDay(2, "20261121");
      const laterWhole = laterDay.items.filter(item => item.item.guid === wholeGuid);
      const laterSubstituted = laterWhole.filter(item => item.modifiers?.some((m: any) => m.item.guid === modifierGuid));
      expect([laterWhole.length, laterSubstituted.length]).toEqual([50, 10]);
      expect((whole.length - substituted.length) * Number.parseFloat(historical[0].lesson)).toBe(240);
      expect((laterWhole.length - laterSubstituted.length) * Number.parseFloat(current[0].lesson)).toBe(300);
      expect(await tool(2, "cafe_knowledge", { subject: oatSubject })).toEqual([]);
      const firstHours = await vendor(2, "labor/v1/timeEntries", { businessDate: "20261109" });
      const laterHours = await vendor(2, "labor/v1/timeEntries", { businessDate: "20261121" });
      const hours = (rows: any[]) => rows.reduce((sum, row) => sum + row.regularHours + row.overtimeHours, 0);
      const cents = (rows: any[]) => rows.reduce((sum, row) => sum + Math.round(row.checks[0].amount * 100), 0);
      expect([cents(firstDay.rows), cents(laterDay.rows), hours(firstHours), hours(laterHours)]).toEqual([53000, 54750, 8, 10]);
      expect(cents(laterDay.rows) / hours(laterHours)).toBeLessThan(cents(firstDay.rows) / hours(firstHours));
      const laborRefs = [...firstHours, ...laterHours].map(row => toastRef("timeEntry", row.guid));
      expect(laborRefs).toHaveLength(2);
      expect(new Set(laborRefs.map(ref => ref.id)).size).toBe(2);
      const occupationRef = { system: "onet", scope: "31.0", kind: "occupation", id: "11-9051.00" };
      const laborLinks = laborRefs.map(from => ({ from, relation: "source evidence for labor productivity method", to: occupationRef }));
      const methods = readFileSync(new URL("../../skills/workforce/cafe-operations/references/cafe-activities-and-methods.md", import.meta.url), "utf8");
      expect(methods).toContain(occupationRef.id);
      const lesson = { subject: laborSubject, topic: "Labor efficiency", links: laborLinks,
        lesson: "Compare complete sales with actual worked hours; obtain loaded labor cost before payroll or causal conclusions.",
        source: "Synthetic reviewed worked-hour investigation, November 9 and 21", effectiveFrom: "2026-11-21T00:00:00Z" };
      expect(await tool(2, "remember_cafe_knowledge", { id: knowledgeIds[2], ...lesson })).toMatchObject({ id: knowledgeIds[2] });
      expect(await tool(2, "cafe_knowledge", recipeQuery)).toMatchObject([{ id: knowledgeIds[0], revision: 2 }]);
      expect(await tool(0, "cafe_knowledge", { subject: laborSubject })).toEqual([]);
      expect(nativeRequests).toBe(afterAnswerRequests);
      // Explicit recorded provider action requests, not model-generated
      // procurement. The owner decides; the fixture vendor is independent.
      const quotes = await supplierGet("/quotes");
      const [early, late] = quotes;
      expect([early.totalCents, late.totalCents]).toEqual([5400, 4800]);
      expect(await supplierGet("/orders")).toEqual([]);
      const openingEvidence = await supplierGet("/ingredient-counts");
      expect(openingEvidence).toMatchObject([{ phase: "opening", unit: "fl oz", quantity: 192 }]);
      expect(openingEvidence).toHaveLength(1);
      const requestApproval = (quote: { id: string }) => {
        expect(required).toEqual([]);
        settled = false;
        const requestId = "approval_" + randomUUID();
        required = [{ type: "mcp_approval_request", request_id: requestId, turn_id: turnId,
          request: { type: "mcp_tool_call", server_label: supplierTool.server_label, name: "place_order", arguments: JSON.stringify({ quoteId: quote.id }),
            message: "Authorize this specific 12-liter synthetic supplier order?" } }];
        return requestId;
      };
      const deniedId = requestApproval(late);
      expect((await history()).approvals).toMatchObject([{ id: deniedId, tool: "place_order", server: "synthetic_supplier" }]);
      expect((await conversationRequest(0, "approvals", { requestId: deniedId, decision: "approve" })).status).toBe(404);
      expect(orderWrites).toBe(0);
      expect((await conversationRequest(1, "approvals", { requestId: deniedId, decision: "deny" })).status).toBe(202);
      expect((await history()).approvals).toEqual([]);
      expect(await supplierGet("/orders")).toEqual([]);
      const approvedId = requestApproval(early);
      expect((await history()).approvals).toMatchObject([{ id: approvedId }]);
      expect((await conversationRequest(1, "approvals", { requestId: deniedId, decision: "approve" })).status).toBe(409);
      // Current owner authority, not the stored recipe, gates dispatch.
      await admin.query("update public.memberships set can_see_profit=false where user_id=$1", [principals[1].userId]);
      try {
        expect((await conversationRequest(1, "approvals", { requestId: approvedId, decision: "approve" })).status).toBe(403);
        expect(await supplierGet("/orders")).toEqual([]);
      } finally {
        await admin.query("update public.memberships set can_see_profit=true where user_id=$1", [principals[1].userId]);
      }
      expect((await conversationRequest(1, "approvals", { requestId: approvedId, decision: "approve" })).status).toBe(202);
      expect((await history()).approvals).toEqual([]);
      expect((await conversationRequest(1, "approvals", { requestId: approvedId, decision: "approve" })).status).toBe(409);
      expect(nativeEvents.slice(1)).toEqual([
        { type: "agent.session.input.mcp_approval_request_result", request_id: deniedId, response: { type: "mcp_tool_call", decision: "deny" } },
        { type: "agent.session.input.mcp_approval_request_result", request_id: approvedId, response: { type: "mcp_tool_call", decision: "approve" } },
      ]);
      expect(orderWrites).toBe(1);
      const orders = await supplierGet("/orders");
      expect(orders).toMatchObject([{ quoteId: early.id, quantityLiters: 12, totalCents: 5400, status: "accepted" }]);
      expect(orders).toHaveLength(1);
      const orderId = orders[0].id;
      expect(await supplierGet("/orders/" + orderId)).not.toHaveProperty("receiptId");
      // Actual owner HTTP schedule creation and native request receipt, not
      // an in-app timer. Replaying the same request cannot create a second routine.
      const routineBody = { requestId: routineRequestId, type: "once", name: "Verify supplier receiving",
        run_at: followupRunAt, instructions: "Verify actual delivery, receiving quantity and current stock evidence." };
      const createFollowup = (index: number) => workforceRequest(new Request(
        "https://mcp.fixture.test/api/workforce/" + ids[1] + "/routines",
        { method: "POST", headers: ownerHeaders(index), body: JSON.stringify(routineBody) }), [ids[1], "routines"]);
      const scheduled = await createFollowup(1);
      expect(scheduled.status, await scheduled.clone().text()).toBe(201);
      expect(await scheduled.json()).toMatchObject({ id: routineId, type: "once", run_at: followupRunAt, status: "active" });
      expect((await createFollowup(0)).status).toBe(404);
      const repeated = await createFollowup(1);
      expect(repeated.status).toBe(201);
      expect(await repeated.json()).toMatchObject({ id: routineId });
      expect(routineCreates).toBe(1);
      const routineReceipt = await admin.query("select native_id,dispatched,recipient_id from aicafe_workforce.work_requests where business_id=$1 and request_id=$2",
        [principals[1].businessId, routineRequestId]);
      expect(routineReceipt.rows).toEqual([{ native_id: routineId, dispatched: true, recipient_id: ids[1] }]);
      // Owner is absent from this point until reading the completed native work
      // history. The recorded provider's due event is a test input, not proof
      // of live scheduler timing or autonomous model reasoning.
      const requestsBeforeDue = nativeRequests;
      const eventsBeforeDue = nativeEvents.length;
      expect(workItems).toEqual([]);
      expect(await supplierGet("/orders/" + orderId)).toMatchObject({ status: "accepted" });
      supplier.vendorDeliver(orderId); // external fixture event, not an agent assertion
      expect(automation).toMatchObject({ status: "active", run_at: followupRunAt,
        target: { session_id: workSessionId, type: "existing_session" } });
      const recordedDue = async (now: number) => {
        if (automation.status !== "active" || now < automation.run_at) return false;
        expect(++scheduledExecutions).toBe(1);
        const delivered = await supplierGet("/orders/" + orderId);
        const physical = await supplierGet("/ingredient-counts");
        expect(delivered.status).toBe("delivered");
        expect(physical).toHaveLength(2);
        const authorizedStock = await tool(1, "toast_read", input(fixtures[1].restaurantId));
        expect(authorizedStock.payload).toBeDefined();
        workItems.push({ type: "message", id: "msg_" + randomUUID(), turn_id: followupTurn, role: "assistant",
          status: "completed", phase: null, content: [{ type: "output_text",
            text: "Delivery receipt " + delivered.receiptId + " independently verified; " +
              delivered.receiving.receivedContainers + " containers of " + delivered.receiving.containerFlOz +
              " fl oz received. Opening and closing physical counts are available; reconcile before attributing variance." }] });
        automation.status = "completed";
        return true;
      };
      expect(await recordedDue(followupRunAt - 1)).toBe(false);
      expect(await recordedDue(followupRunAt)).toBe(true);
      expect(await recordedDue(followupRunAt + 1)).toBe(false);
      expect(nativeRequests).toBe(requestsBeforeDue);
      expect(nativeEvents).toHaveLength(eventsBeforeDue);
      const receipt = await supplierGet("/orders/" + orderId);
      const workRead = (index: number) => managedConversationRequest(new Request(
        "https://mcp.fixture.test/api/conversations/" + workSessionId, { headers: ownerHeaders(index) }), [workSessionId]);
      const returnedOwner = await workRead(1);
      expect(returnedOwner.status, await returnedOwner.clone().text()).toBe(200);
      expect((await returnedOwner.json()).items).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: "message", turn_id: followupTurn, role: "assistant",
          content: [{ type: "output_text", text: expect.stringContaining(receipt.receiptId) }] }),
      ]));
      expect((await workRead(0)).status).toBe(404);
      expect(scheduledExecutions).toBe(1);
      expect(receipt).toMatchObject({ id: orderId, status: "delivered", receiptId: expect.any(String), quantityLiters: 12, totalCents: 5400 });
      // Follow-up must use independently received pack/count records, not a
      // conversion inferred from a nominal supplier quote or the Toast menu.
      const [pack] = await supplierGet("/ingredient-packs");
      const counts = await supplierGet("/ingredient-counts");
      expect(counts).toHaveLength(2);
      expect(counts[0]).toEqual(openingEvidence[0]);
      const [opening, closing] = counts;
      expect(receipt.receiving).toMatchObject({ id: receipt.receiptId, ingredientId: pack.ingredientId,
        packId: pack.id, receivedContainers: pack.containers, containerFlOz: pack.containerFlOz, unit: "fl oz" });
      expect([opening.ingredientId, closing.ingredientId]).toEqual([pack.ingredientId, pack.ingredientId]);
      expect([opening.unit, closing.unit, receipt.receiving.unit]).toEqual(["fl oz", "fl oz", "fl oz"]);
      const received = receipt.receiving.receivedContainers * receipt.receiving.containerFlOz;
      const observedUse = opening.quantity + received - closing.quantity;
      const theoreticalUse = (laterWhole.length - laterSubstituted.length) * Number.parseFloat(current[0].lesson);
      expect([received, observedUse, theoreticalUse, observedUse - theoreticalUse]).toEqual([384, 316, 300, 16]);
      // Use the explicit owner answer and actual independently observed vendor
      // identifiers to connect the existing recipe evidence to durable source
      // relationships. Do not infer identity from a display name or retain raw
      // receipt/count/price payloads as current business authority.
      expect(ownerAnswer.$input.supplierIngredientId).toBe(pack.ingredientId);
      expect(opening).toEqual(supplierIdentityEvidence);
      const supplierRef = (kind: string, id: string) => ({
        system: "synthetic-supplier", scope: supplier.origin + "/" + principals[1].businessId, kind, id,
      });
      const ingredientRef = supplierRef("ingredient", ownerAnswer.$input.supplierIngredientId);
      const packRef = supplierRef("pack", pack.id);
      const receiptRef = supplierRef("receipt", receipt.receiptId);
      const orderRef = supplierRef("order", receipt.id);
      const supplyLinks = [
        { from: recipeRef, relation: "owner confirmed ingredient", to: ingredientRef },
        { from: ingredientRef, relation: "food classification", to: foodRef(wholeConcepts[0]) },
        { from: ingredientRef, relation: "packaging identity", to: packRef },
        { from: packRef, relation: "observed receiving evidence", to: receiptRef },
        { from: receiptRef, relation: "received against order", to: orderRef },
      ];
      const supply = { subject: subject + "/supplier-evidence", topic: "Verified ingredient supply",
        lesson: "Owner confirmed the ingredient used in this recipe. Consult current authorized supplier evidence for receipt quantity, effective price, usable yield and counts.",
        source: "Synthetic owner response " + callId + "; independent delivery receipt " + receipt.receiptId,
        conceptIds: wholeConcepts, links: supplyLinks, effectiveFrom: "2026-11-21T00:00:00Z" };
      expect(await tool(1, "remember_cafe_knowledge", { id: knowledgeIds[3], ...supply })).toMatchObject({
        id: knowledgeIds[3], revision: 1, contributor_id: ids[1], links: supplyLinks,
      });
      expect(await tool(1, "remember_cafe_knowledge", { id: knowledgeIds[3], ...supply })).toMatchObject({
        id: knowledgeIds[3], revision: 1,
      });
      expect(await tool(2, "cafe_knowledge", { reference: ingredientRef, search: "packaging identity" }))
        .toMatchObject([{ id: knowledgeIds[3], links: supplyLinks }]);
      expect(await tool(2, "cafe_knowledge", { reference: receiptRef, asOf: "2026-11-09T23:59:59Z" })).toEqual([]);
      for (const reference of [ingredientRef, packRef, receiptRef, orderRef]) {
        expect(await tool(2, "cafe_knowledge", { reference })).toMatchObject([{ id: knowledgeIds[3], links: supplyLinks }]);
        expect(await tool(0, "cafe_knowledge", { reference })).toEqual([]);
      }
      expect(await tool(2, "cafe_knowledge", { reference: { ...ingredientRef, scope: supplier.origin + "/" + principals[0].businessId } })).toEqual([]);
      // Difference remains unexplained, not waste, shrinkage or causal proof.
      // The recorded supplier effect is not proof of physical consumption.
      // Independently observe a later menu availability change through MCP.
      fixtures[1].releaseFollowup();
      const followup = await tool(2, "toast_read", input(fixtures[1].restaurantId));
      expect(followup.payload).toMatchObject([{ guid: oatGuid, status: "QUANTITY", quantity: 40 }]);
      expect(await tool(2, "cafe_knowledge", { subject: oatSubject })).toEqual([]);
      const afterApprovalRequests = nativeRequests;
      // A different role replaces the original contributor and directly
      // discovers the current fact and selective experience in a fresh client.
      await admin.query("update aicafe_workforce.employees set state='removed' where id=$1", [ids[1]]);
      expect((await rawRead(tokens[1], fixtures[1].restaurantId)).status).toBe(401);
      await addEmployee(3, 1);
      await connectEmployee(3);
      expect(await tool(3, "cafe_knowledge", recipeQuery)).toMatchObject([{ id: knowledgeIds[0], revision: 2, contributor_id: ids[1] }]);
      expect(await tool(3, "cafe_knowledge", { subject: laborSubject, search: "labor efficiency" })).toMatchObject([
        { id: knowledgeIds[2], lesson: lesson.lesson },
      ]);
      const linkedRecipe = await tool(3, "cafe_knowledge", { reference: recipeRef });
      expect(linkedRecipe).toHaveLength(2);
      expect(linkedRecipe).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: knowledgeIds[0], revision: 2, links: recipeLinks, contributor_id: ids[1] }),
        expect.objectContaining({ id: knowledgeIds[3], revision: 1, links: supplyLinks, contributor_id: ids[1] }),
      ]));
      const recalled = await tool(3, "cafe_knowledge", { reference: packRef, search: "packaging identity" });
      expect(recalled).toMatchObject([{ id: knowledgeIds[3], links: supplyLinks, contributor_id: ids[1] }]);
      // Resolve the receipt/order using the replacement employee's recalled
      // stable source links, then read the current source again. The evaluator
      // performs the arithmetic; no inference or automatic workflow is claimed.
      const recalledReceipt = recalled[0].links.find((link: any) => link.from.kind === "pack" && link.to.kind === "receipt").to;
      const recalledOrder = recalled[0].links.find((link: any) => link.from.id === recalledReceipt.id && link.to.kind === "order").to;
      const freshReceipt = await supplierGet("/orders/" + recalledOrder.id);
      expect(freshReceipt.receiptId).toBe(recalledReceipt.id);
      expect(freshReceipt.receiving).toMatchObject({ ingredientId: ingredientRef.id, packId: packRef.id });
      const freshCounts = await supplierGet("/ingredient-counts");
      expect(freshCounts.every((count: any) => count.ingredientId === ingredientRef.id)).toBe(true);
      const freshReceived = freshReceipt.receiving.receivedContainers * freshReceipt.receiving.containerFlOz;
      const freshRecipe = linkedRecipe.find((row: any) => row.id === knowledgeIds[0]);
      const freshTheoretical = (laterWhole.length - laterSubstituted.length) * Number.parseFloat(freshRecipe.lesson);
      expect([freshReceived, freshCounts[0].quantity + freshReceived - freshCounts[1].quantity, freshTheoretical])
        .toEqual([384, 316, 300]);
      expect(freshReceipt.totalCents / freshReceived).toBeCloseTo(14.0625);
      expect(await tool(0, "cafe_knowledge", { reference: receiptRef })).toEqual([]);
      expect(await tool(3, "cafe_knowledge", { reference: oatRef })).toEqual([]);
      console.info("team5 linked supplier recall", JSON.stringify({ persistedSourceLinks: supplyLinks.length,
        replacementContributorPreserved: recalled[0].contributor_id === ids[1],
        receivedFlOz: freshReceived, observedFlOz: 316, theoreticalFlOz: freshTheoretical, unexplainedFlOz: 16,
        receiptCentsPerNominalFlOz: freshReceipt.totalCents / freshReceived, mode: "recorded evaluator; synthetic sources" }));
      expect(await tool(3, "cafe_knowledge", { reference: laborRefs[1] })).toMatchObject([{ id: knowledgeIds[2], links: laborLinks }]);
      expect(await tool(0, "cafe_knowledge", { reference: laborRefs[1] })).toEqual([]);
      expect(await workforce.nativeLessons(principals[1], ids[3])).toEqual([]);
      expect(await tool(3, "cafe_knowledge", { subject: laborSubject, search: "whole milk" })).toEqual([]);
      const persisted = await admin.query("select id,revision,author,contributor_id,business_id,links from aicafe_workforce.cafe_knowledge where id=any($1::uuid[]) order by revision", [knowledgeIds]);
      expect(persisted.rows).toHaveLength(5);
      expect(persisted.rows.every(row => row.business_id === principals[1].businessId)).toBe(true);
      expect(persisted.rows.filter(row => row.id === knowledgeIds[3])).toMatchObject([
        { revision: 1, author: "employee", contributor_id: ids[1], links: supplyLinks },
      ]);
      expect(persisted.rows.filter(row => row.id === knowledgeIds[0])).toMatchObject([
        { revision: 1, author: "employee", contributor_id: ids[1], links: recipeLinks },
        { revision: 2, author: "owner", contributor_id: ids[1], links: recipeLinks },
      ]);
      expect(nativeRequests).toBe(afterApprovalRequests);
      expect(creates).toBe(1);
      expect(unexpected).toEqual([]);
    } finally {
      for (const client of clients) if (client) await client.close();
      runtime.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await admin.query("delete from aicafe_workforce.cafe_knowledge where id=any($1::uuid[])", [knowledgeIds]);
      await admin.query("delete from aicafe_workforce.work_requests where recipient_id=any($1::uuid[])", [ids]);
      await admin.query("delete from aicafe_workforce.employees where id=any($1::uuid[])", [ids]);
      await admin.query("delete from public.memberships where user_id=any($1::uuid[])", [principals.map(p => p.userId)]);
    }
  }, 60000);

});
