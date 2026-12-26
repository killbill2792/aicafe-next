import OpenAI from "openai";
import { expect, it } from "vitest";
import { ManagedAgents } from "../ai/managed-agents";


it("updates the existing session's Google MCP and vault references without replacing other tools", async () => {
  const { googleTools, googleScopes, googleSessionTool, googleEndpoints } = await import("../integration/google-workspace");
  const tools = googleTools(googleScopes).map(p => googleSessionTool(p, "credential-" + p.service));
  const native = { id: "session-1", status: "idle", environment: { type: "none" }, vault_ids: ["business-vault"], agent: { tools: [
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
  const verified: Session[] = [];
  const observe = (session: Session) => { verified.push(session); };
  expect(await agents.updateExternalMcp({ ...native, status: "in_progress" } as unknown as Session, { vaultIds: ["google-vault"], managedVaultIds: ["google-vault"] }, tools, googleEndpoints, "signed-binding", "x-test-binding", observe)).toBe(false);
  expect(verified).toHaveLength(0);
  expect(calls).toHaveLength(0);
  expect(await agents.updateExternalMcp(native as unknown as Session, { vaultIds: ["google-vault"], managedVaultIds: ["google-vault"] }, tools, googleEndpoints, "signed-binding", "x-test-binding", observe)).toBe(true);
  expect(verified[0].id).toBe(native.id);
  expect(await agents.updateExternalMcp(verified[0], { vaultIds: ["google-vault"], managedVaultIds: ["google-vault"] },tools,googleEndpoints,"signed-binding","x-test-binding",observe)).toBe(true);
  expect(verified[1]).toBe(verified[0]);
  expect(calls).toHaveLength(1);
  expect(calls[0].vault_ids).toEqual(["business-vault", "google-vault"]);
  expect(calls[0].agent.tools).toHaveLength(8);
  expect(calls[0].agent.tools[0].transport.headers["x-test-binding"]).toBe("signed-binding");
  expect(calls[0].agent.tools).toEqual(expect.arrayContaining(native.agent.tools.slice(1)));
  const connected = { ...native, vault_ids: ["business-vault", "google-vault"], agent: { tools: [...native.agent.tools, ...tools] } };
  expect(await agents.updateExternalMcp(connected as unknown as Session, { vaultIds: ["google-vault"], managedVaultIds: ["google-vault"] }, [], googleEndpoints, "signed-binding", "x-test-binding")).toBe(true);
  expect(calls[1].vault_ids).toEqual(["business-vault"]);
  expect(calls[1].agent.tools).toHaveLength(3);
});


it("round-trips only the confirmed Google grant through model, learning and document updates", async () => {
  const { googleTools, googleScopes, googleSessionTool } = await import("../integration/google-workspace");
  const external = { vaultIds: ["google-vault"], tools: googleTools(googleScopes).map(p => googleSessionTool(p, "credential-" + p.service)) };
  const scope = { header: "x-test-binding", value: "signed-receipt", external };
  let native: any = { id: "session-1", status: "idle", environment: { type: "none" }, vault_ids: ["business-vault", ...external.vaultIds], metadata: {},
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
  expect(await agents.restoreLearning(native, { memory: "memory", history: "history" }, scope)).toBe(true);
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


it("uses one native session update for Google Vault and encrypted Composio headers, preserving history on either disconnect",async()=>{
  const {googleTools,googleScopes,googleSessionTool,googleEndpoints}=await import("../integration/google-workspace");
  const google=googleTools(googleScopes).map(p=>googleSessionTool(p,"credential-"+p.service));
  const endpoint="https://app.composio.dev/tool_router/v3/trs_test/mcp";
  const instagram={type:"mcp" as const,server_label:"composio_instagram",connection_origin:"service" as const,
    transport:{type:"http" as const,server_url:endpoint,headers:{"x-api-key":"fixture-key"}},
    request_metadata:{aicafe_external_ref:"trs_test"},allowed_tools:["INSTAGRAM_GET_USER_INFO"]};
  const endpoints={...googleEndpoints,composio_instagram:endpoint};
  let native:any={id:"native-session",status:"idle",environment:{type:"none"},vault_ids:["business-vault"],agent:{model:"old",tools:[
    {type:"mcp",server_label:"aicafe",credential_id:"business-credential",transport:{type:"http",server_url:"https://cafe.test/api/employee-mcp"}},
    {type:"memory",store_id:"memory"},{type:"history",store_id:"history"}]}};
  const writes:any[]=[];
  const api=new OpenAI({apiKey:"fixture",baseURL:"https://fixture.test/v1",maxRetries:0,fetch:async(_request,init)=>{
    if(init?.method==="GET")return Response.json(native);
    const body=JSON.parse(String(init?.body));writes.push(body);
    const tools=body.agent.tools?.map((t:any)=>t.type==="mcp"?{...t,transport:{type:"http",server_url:t.transport.server_url}}:t);
    native={...native,...(body.vault_ids?{vault_ids:body.vault_ids}:{}),agent:{...native.agent,...body.agent,...(tools?{tools}:{})}};
    return Response.json(native);
  }});
  const agents=new ManagedAgents(api,"new","https://cafe.test/api/employee-mcp");
  const all=[...google,instagram],scope={header:"x-test",value:"signed",external:{vaultIds:["google-vault"],tools:all}};
  expect(await agents.updateExternalMcp(native, { vaultIds: ["google-vault"], managedVaultIds: ["google-vault"] },all,endpoints,"signed","x-test")).toBe(true);
  expect(native.vault_ids).toEqual(["business-vault","google-vault"]);
  await agents.ensureSessionModel(native.id,scope);
  // Model-only updates must not rewrite the current native tools or credentials.
  expect(writes.at(-1).agent).toEqual({model:"new"});
  expect(native.agent.tools.find((t:any)=>t.server_label==="composio_instagram").request_metadata.aicafe_external_ref).toBe("trs_test");
  // A real signed scope change must recompose both native provider credentials.
  await agents.ensureSessionModel(native.id,{...scope,value:"signed-new"});
  expect(writes.at(-1).agent.tools.find((t:any)=>t.server_label==="composio_instagram").transport.headers).toEqual({"x-api-key":"fixture-key"});
  expect(await agents.updateExternalMcp(native, { vaultIds: ["google-vault"], managedVaultIds: ["google-vault"] },[instagram],endpoints,"signed","x-test")).toBe(true);
  expect(native.vault_ids).toEqual(["business-vault"]);
  expect(native.agent.tools.some((t:any)=>t.server_label==="composio_instagram")).toBe(true);
  const attached=native.agent.tools.find((t:any)=>t.server_label==="composio_instagram");
  attached.request_metadata.aicafe_external_ref="other-owner";
  await expect(agents.ensureSessionModel(native.id,{...scope,external:{tools:[instagram]}})).rejects.toThrow("Cannot safely preserve");
  attached.request_metadata.aicafe_external_ref="trs_test";
  expect(await agents.updateExternalMcp(native,{},[],endpoints,"signed","x-test")).toBe(true);
  expect(native.id).toBe("native-session");
  expect(native.agent.tools.filter((t:any)=>t.type==="memory"||t.type==="history")).toHaveLength(2);
});

it("keeps Google and Square on one session and detaches only the Vault being disconnected",async()=>{
  const {googleTools,googleScopes,googleSessionTool,googleEndpoints}=await import("../integration/google-workspace");
  const {squareSessionTool}=await import("../integration/square-mcp");
  const google=googleTools(googleScopes).map(p=>googleSessionTool(p,"credential-"+p.service));
  const square=squareSessionTool({environment:"production",redirectUri:"https://cafe.test/api/workspace/square/callback"},"square-credential");
  const endpoints={...googleEndpoints,square:"https://mcp.squareup.com/mcp"};
  let native:any={id:"native-session",status:"idle",environment:{type:"none"},vault_ids:["business-vault"],agent:{model:"m",tools:[
    {type:"mcp",server_label:"aicafe",credential_id:"business-credential",transport:{type:"http",server_url:"https://cafe.test/api/employee-mcp"}},
    {type:"memory",store_id:"memory"},{type:"history",store_id:"history"}]}};
  const api=new OpenAI({apiKey:"fixture",baseURL:"https://fixture.test/v1",maxRetries:0,fetch:async(_request,init)=>{
    if(init?.method==="GET")return Response.json(native);
    const body=JSON.parse(String(init?.body));
    const tools=body.agent.tools?.map((t:any)=>t.type==="mcp"?{...t,transport:{type:"http",server_url:t.transport.server_url}}:t);
    native={...native,...(body.vault_ids?{vault_ids:body.vault_ids}:{}),agent:{...native.agent,...body.agent,...(tools?{tools}:{})}};
    return Response.json(native);
  }});
  const agents=new ManagedAgents(api,"m","https://cafe.test/api/employee-mcp");
  const managedVaultIds=["google-vault","square-vault"];
  const credentialVaults={...Object.fromEntries(google.map(t=>[t.credential_id!,"google-vault"])),"square-credential":"square-vault"};
  const labels=()=>native.agent.tools.filter((t:any)=>t.type==="mcp"&&t.server_label!=="aicafe").map((t:any)=>t.server_label).sort();
  expect(await agents.updateExternalMcp(native,{vaultIds:managedVaultIds,managedVaultIds,credentialVaults},[...google,square],endpoints,"signed","x-test")).toBe(true);
  expect(native.vault_ids).toEqual(["business-vault","google-vault","square-vault"]);
  // Disconnecting Square leaves Google's Vault and tools in place.
  expect(await agents.updateExternalMcp(native,{vaultIds:["google-vault"],managedVaultIds,credentialVaults},google,endpoints,"signed","x-test")).toBe(true);
  expect(native.vault_ids).toEqual(["business-vault","google-vault"]);
  expect(labels()).toEqual(google.map(t=>t.server_label).sort());
  // And disconnecting Google leaves Square's.
  expect(await agents.updateExternalMcp(native,{vaultIds:managedVaultIds,managedVaultIds,credentialVaults},[...google,square],endpoints,"signed","x-test")).toBe(true);
  expect(await agents.updateExternalMcp(native,{vaultIds:["square-vault"],managedVaultIds,credentialVaults},[square],endpoints,"signed","x-test")).toBe(true);
  expect(native.vault_ids).toEqual(["business-vault","square-vault"]);
  expect(labels()).toEqual(["square"]);
  expect(native.agent.tools.filter((t:any)=>t.type==="memory"||t.type==="history")).toHaveLength(2);
});

it("keeps a running Google session's access while a newly connected Square grant waits to be attached",async()=>{
  const {credentialVaultAttached}=await import("../ai/managed-agents");
  // Square was just connected: both Vaults are active, but this session is mid-turn and still holds only Google's.
  const binding={vaultIds:["google-vault","square-vault"],credentialVaults:{"credential-gmail":"google-vault","square-credential":"square-vault"}};
  const running={vault_ids:["business-vault","google-vault"]};
  expect(credentialVaultAttached(running,binding,"credential-gmail")).toBe(true);
  expect(credentialVaultAttached(running,binding,"square-credential")).toBe(false);
  // A credential whose own Vault left the session is not current, whatever other Vault is attached.
  expect(credentialVaultAttached({vault_ids:["business-vault","square-vault"]},binding,"credential-gmail")).toBe(false);
  expect(credentialVaultAttached(running,binding,"unknown-credential")).toBe(false);
});

it("sends a Sandbox Square tool's preview authentication to OpenAI and accepts the readback that omits it",async()=>{
  const {squareConfig,squareSessionTool}=await import("../integration/square-mcp");
  const config=squareConfig({SQUARE_OAUTH_REDIRECT_URI:"https://cafe.test/api/workspace/square/callback",SQUARE_ENVIRONMENT:"sandbox",
    SQUARE_SANDBOX_APPLICATION_ID:"sandbox-app",SQUARE_SANDBOX_APPLICATION_SECRET:"secret",VERCEL_AUTOMATION_BYPASS_SECRET:"bypass-secret"})!;
  const square=squareSessionTool(config,"square-credential");
  const endpoints={square:"https://cafe.test/api/square-sandbox-mcp"};
  let native:any={id:"native-session",status:"idle",environment:{type:"none"},vault_ids:["business-vault"],agent:{model:"m",tools:[
    {type:"mcp",server_label:"aicafe",credential_id:"business-credential",transport:{type:"http",server_url:"https://cafe.test/api/employee-mcp"}}]}};
  const writes:any[]=[];
  const api=new OpenAI({apiKey:"fixture",baseURL:"https://fixture.test/v1",maxRetries:0,fetch:async(_request,init)=>{
    if(init?.method==="GET")return Response.json(native);
    const body=JSON.parse(String(init?.body));writes.push(body);
    // OpenAI's readback omits write-only transport headers.
    const tools=body.agent.tools?.map((t:any)=>t.type==="mcp"?{...t,transport:{type:"http",server_url:t.transport.server_url}}:t);
    native={...native,...(body.vault_ids?{vault_ids:body.vault_ids}:{}),agent:{...native.agent,...body.agent,...(tools?{tools}:{})}};
    return Response.json(native);
  }});
  const agents=new ManagedAgents(api,"m","https://cafe.test/api/employee-mcp");
  const vaults={vaultIds:["square-vault"],managedVaultIds:["square-vault"],credentialVaults:{"square-credential":"square-vault"}};
  expect(await agents.updateExternalMcp(native,vaults,[square],endpoints,"signed","x-test")).toBe(true);
  expect(writes[0].agent.tools.find((t:any)=>t.server_label==="square").transport.headers).toEqual({"x-vercel-protection-bypass":"bypass-secret"});
  // Again with the same grant: the readback without headers is recognized, so nothing is rewritten.
  expect(await agents.updateExternalMcp(native,vaults,[square],endpoints,"signed","x-test")).toBe(true);
  expect(writes).toHaveLength(1);
  // A header the application did not confirm is not preserved.
  native.agent.tools.find((t:any)=>t.server_label==="square").transport.headers={"x-vercel-protection-bypass":"other"};
  await expect(agents.ensureSessionModel(native.id,{header:"x-test",value:"signed-new",external:{...vaults,tools:[square]}})).rejects.toThrow("Cannot safely preserve");
});

it("offers draft requests in owner conversations and standing work only, without limits of its own on recipients, subject or message", async () => {
  const { emailFunctions, parseEmailRequest } = await import("./email");
  expect(emailFunctions({ kind: "work" })).toMatchObject([{ name:"send_email", async:true }]);
  expect(emailFunctions({ kind: "peer" })).toEqual([]);
  expect(emailFunctions({ kind: "conversation" })).toMatchObject([{ name: "send_email", async: true }]);
  const many = Array.from({ length: 40 }, (_, i) => "guest" + i + "@example.test");
  const long = parseEmailRequest(JSON.stringify({ to: many, cc: many, subject: "S".repeat(1000), body: "B".repeat(50_000) }));
  expect(long?.success).toBe(true);
  // An email still needs someone to send to, a subject and a message.
  expect(parseEmailRequest(JSON.stringify({ to: [], subject: "Hi", body: "Hello" }))?.success).toBe(false);
});
