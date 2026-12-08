import OpenAI, { toFile } from "openai";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { expect, it } from "vitest";
import { ManagedAgents, nativeWorkforceSkillTemplateId } from "../../../src/ai/managed-agents";
import { createHash } from "node:crypto";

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
  const responsibility = "Own the continuing improvement of this café.";
  await new ManagedAgents(client, "gpt-6-luna", "https://cafe.test/mcp", [], undefined, template.id, responsibility).createSession(input);
  await new ManagedAgents(client, "gpt-6-luna", "https://cafe.test/mcp", [], undefined, undefined, responsibility).createSession(input);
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
  expect(first).toMatchObject({ agent: { model: "gpt-6-luna", instructions: responsibility, tools: [
    { ...mcp, credential_id: "fixture-credential" }, { type: "web_search" },
    { type: "computer_use", include_screenshots: true },
  ] }, vault_ids: ["fixture-vault"], metadata: input.metadata });
});

// The exact canonical operations bundle travels through the official SDK's
// directory upload and immutable version API, then the existing template path.
// The recorded response proves the transport and pin, not hosted model discovery.
it("registers the complete café knowledge reference bundle as an immutable native Skill version", async () => {
  const root="skills/workforce/cafe-operations/";
  const filesOnDisk=readdirSync(root,{recursive:true,encoding:"utf8"})
    .filter(name=>statSync(join(root,name)).isFile())
    .map(name=>({ diskPath:join(root,name), archivePath:name.split(sep).join("/") }))
    .sort((a,b)=>a.archivePath<b.archivePath?-1:a.archivePath>b.archivePath?1:0);
  const names=filesOnDisk.map(file=>file.archivePath);
  expect(names).toEqual([
    "SKILL.md","references/cafe-activities-and-methods.md",
    "references/foodon-source.md","references/foodon-v2025-02-01.tsv",
  ]);
  const skillId="skill_fixture_operations";
  const paths:string[]=[];
  const calls:Array<Record<string,unknown>>=[];
  let upload="";
  const client=new OpenAI({
    apiKey:"fixture-key",baseURL:"https://fixture.test/v1",maxRetries:0,
    fetch:async (request,init)=>{
      const url=new URL(String(request));
      expect(url.origin).toBe("https://fixture.test");
      paths.push(url.pathname);
      if(url.pathname==="/v1/skills/"+skillId+"/versions") {
        expect(init?.method).toBe("POST");
        upload=await new Request(String(request),init).text();
        return Response.json({skill_id:skillId,version:"3",name:"cafe-operations",description:"Recorded version"});
      }
      if(url.pathname==="/v1/skills/"+skillId+"/versions/2")
        return Response.json({skill_id:skillId,version:"2",name:"cafe-operations",description:"Recorded previous version"});
      const body=JSON.parse(String(init?.body));
      calls.push(body);
      if(url.pathname==="/v1/agents/environments/templates")
        return Response.json({id:"fixture-cafe-intelligence-template",skills:body.skills});
      if(url.pathname==="/v1/agents/sessions")
        return Response.json({id:"fixture-cafe-intelligence-session"});
      throw new Error("Unexpected recorded provider request "+url.pathname);
    },
  });
  const files=await Promise.all(filesOnDisk.map(({diskPath,archivePath})=>toFile(readFileSync(diskPath),"cafe-operations/"+archivePath)));
  const version=await client.skills.versions.create(skillId,{files,default:false});
  const previous=await client.skills.versions.retrieve("2",{skill_id:skillId});
  expect(previous.version).toBe("2");
  expect(version.version).toBe("3");
  for(const {diskPath,archivePath} of filesOnDisk) {
    expect(upload).toContain('filename="cafe-operations/'+archivePath+'"');
    expect(upload).toContain(readFileSync(diskPath,"utf8"));
  }
  const skills=[
    {type:"skill_reference" as const,skill_id:"skill_fixture_general",version:"1"},
    {type:"skill_reference" as const,skill_id:"skill_fixture_growth",version:"1"},
    {type:"skill_reference" as const,skill_id:"skill_fixture_people",version:"1"},
    {type:"skill_reference" as const,skill_id:skillId,version:version.version},
    {type:"skill_reference" as const,skill_id:"skill_fixture_finance",version:"2"},
  ];
  const template=await client.beta.agents.environments.templates.create({skills});
  const mcp={type:"mcp" as const,server_label:"aicafe",transport:{type:"http" as const,server_url:"https://cafe.test/mcp"}};
  const input={agentId:"fixture-agent",tools:[mcp,{type:"web_search" as const}],
    businessVault:{vaultId:"fixture-vault",credentialId:"fixture-credential"},
    metadata:{employee_id:"fixture-employee",business_id:"fixture-tenant"},
    files:[{type:"inline" as const,path:"/workspace/notes.txt",data:"bm90ZXM="}]};
  await new ManagedAgents(client,"gpt-6-luna","https://cafe.test/mcp",[],undefined,template.id).createSession(input);
  expect(paths).toEqual(["/v1/skills/"+skillId+"/versions","/v1/skills/"+skillId+"/versions/2",
    "/v1/agents/environments/templates","/v1/agents/sessions"]);
  expect(calls[0]).toEqual({skills});
  expect(calls[1]).toMatchObject({
    agent:{model:"gpt-6-luna",tools:[{...mcp,credential_id:"fixture-credential"},{type:"web_search"},
      {type:"computer_use",include_screenshots:true}]},
    environment:{type:"openai_hosted",desktop:{enabled:true},network:{access:"enabled"},
      environment_template_id:template.id,files:input.files},
    vault_ids:["fixture-vault"],metadata:input.metadata,
  });
});

// Native memory/history transport compatibility only: provider execution and
 // tenant/employee revocation are separate live acceptance gates.
it("preserves explicitly configured native memory and history stores across fresh sessions", async () => {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const client = new OpenAI({
    apiKey: "fixture-key", baseURL: "https://fixture.test/v1", maxRetries: 0,
    fetch: async (request, init) => {
      const url = new URL(String(request));
      expect(url.origin).toBe("https://fixture.test");
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path: url.pathname, method, body });
      if (method === "POST" && url.pathname === "/v1/agents/memory_stores") return Response.json({ id: "memstore_fixture" });
      if (method === "POST" && url.pathname === "/v1/agents/history_stores") return Response.json({ id: "histstore_fixture" });
      if (method === "POST" && url.pathname === "/v1/agents/sessions") return Response.json({ id: "fixture-session-" + calls.length });
      throw new Error("Unexpected recorded provider request " + method + " " + url.pathname);
    },
  });
  const memory = await client.beta.agents.memoryStores.create({ name: "Synthetic private employee memory" });
  const history = await client.beta.agents.historyStores.create({ name: "Synthetic private employee history" });
  const tools = [
    { type: "memory" as const, store_id: memory.id },
    { type: "history" as const, store_id: history.id },
    { type: "web_search" as const },
  ];
  const agents = new ManagedAgents(client, "gpt-6-luna", "https://cafe.test/mcp");
  const nativeTools = agents.learningTools(tools, { memory: memory.id, history: history.id, memoryScope: "private", historyScope: "private" });
  const input = { agentId: "fixture-agent", tools: nativeTools, metadata: { business_id: "fixture-cafe", employee_id: "fixture-employee" } };
  const first = await agents.createSession(input);
  const second = await agents.createSession(input);
  expect(first.id).not.toBe(second.id);
  expect(calls.map(({ path, method }) => [method, path])).toEqual([
    ["POST", "/v1/agents/memory_stores"], ["POST", "/v1/agents/history_stores"],
    ["POST", "/v1/agents/sessions"], ["POST", "/v1/agents/sessions"],
  ]);
  for (const call of calls.slice(2)) {
    expect(call.body).toMatchObject({ agent: { model: "gpt-6-luna", tools: [
      ...nativeTools, { type: "computer_use", include_screenshots: true },
    ] }, metadata: input.metadata });
  }
  expect(nativeTools.filter(t => t.type === "memory")).toHaveLength(1);
  expect(nativeTools.filter(t => t.type === "history")).toHaveLength(1);
  expect(nativeTools.find(t => t.type === "memory")).toEqual({ type: "memory", store_id: memory.id });
  const sharedMemory = agents.learningTools(tools, { memory: memory.id, history: history.id, memoryScope: "cafe", historyScope: "cafe" }).find(t => t.type === "memory");
  expect(sharedMemory).toMatchObject({ store_id: memory.id, instructions: expect.stringContaining("employee-specific instructions, preferences and confidential or private information out of it") });
  expect(sharedMemory).toMatchObject({ instructions: expect.stringContaining("shareable verified experience and corrections only") });
  const personalWorkTools = agents.learningTools(tools, { memory: memory.id, history: history.id, memoryScope: "work", historyScope: "shared" });
  expect(personalWorkTools.find(t => t.type === "memory")).toEqual({ type: "memory", store_id: memory.id });
  expect(personalWorkTools.find(t => t.type === "history")).toEqual({ type: "history", store_id: history.id });
});

it("pins the actual reviewed native workforce template to exact professional Skill source files", async () => {
  const hashes: Record<string,string> = {
    "cafe-experiential-learning/SKILL.md": "2fea7b822b27fcc19da7318b231270d46de731ebe140e6be4263357098c328e1",
    "cafe-finance/SKILL.md": "2384b5e144c702c6ef71d6beb067a8419ac2bde4c2fd7807ee2fd58bb6512a1e",
    "cafe-general-management/SKILL.md": "1f9becef5b030d78b6ee62c53e7d171737ef3902e3bbc5d34cf67e0406a0d54e",
    "cafe-operations/SKILL.md": "304de3c3e314da7028fb55ed5e9a75e1186d55b7c9617bd5a31348f6bcad7934",
    "cafe-operations/references/cafe-activities-and-methods.md": "55837fc47005f2f12563f5084f533f4bafc2283f20770d7e8a96f3aa34799a71",
    "cafe-operations/references/foodon-source.md": "566f4cefceabb96ead5521f35357434a93a57e102e9e303aa412eb1b162bdf59",
    "cafe-operations/references/foodon-v2025-02-01.tsv": "bd7b741d8047ea7e1a3529c14b082fd706384471d6248e4d6ece15aad11080c9",
    "cafe-people-management/SKILL.md": "b0f60b5b779b29c165493eb64dc090344bad00200741fca2e6df0fd8427d69d3",
    "cafe-revenue-growth/SKILL.md": "a48dbfba5ff814f614c5ea760869136dd58f50f1e9efbb33a7e653be27ddf33d",
  };
  const root = "skills/workforce/";
  const files = readdirSync(root, {recursive:true,encoding:"utf8"}).filter(name => statSync(join(root,name)).isFile()).map(name => name.split(sep).join("/")).sort();
  expect(files).toEqual(Object.keys(hashes).sort());
  for (const name of files) expect(createHash("sha256").update(readFileSync(join(root,name))).digest("hex"), name).toBe(hashes[name]);
  expect(nativeWorkforceSkillTemplateId).toBe("envtmpl_6b15c3e4942081918f3f9a56f4aa46da");
  const client = new OpenAI({apiKey:"fixture",baseURL:"https://fixture.test/v1",maxRetries:0,fetch:async (_request, init)=>{
    const body=JSON.parse(String(init?.body));
    expect(body).toMatchObject({agent:{model:"gpt-6-luna"},environment:{type:"openai_hosted",desktop:{enabled:true},network:{access:"enabled"},environment_template_id:nativeWorkforceSkillTemplateId}});
    expect(body.agent.tools).toEqual(expect.arrayContaining([{type:"computer_use",include_screenshots:true}]));
    return Response.json({id:"fixture-pinned-native-session"});
  }});
  await new ManagedAgents(client,"gpt-6-luna","https://fixture.test/mcp",[],undefined,nativeWorkforceSkillTemplateId).createSession({
    agentId:"fixture-employee",tools:[{type:"automations"},{type:"web_search"}],metadata:{kind:"work"},input:"Start your standing work",
  });
});
