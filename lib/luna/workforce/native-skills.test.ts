import OpenAI from "openai";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { expect, it } from "vitest";
import { ManagedAgents } from "../../../src/ai/managed-agents";
import { professionalGuidance, programs, universalReference, workingContext, workingContextHeader } from "../../../src/application/workforce";
import { createHash } from "node:crypto";
import { workforceRoster } from "./roster";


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
  const nativeTools = agents.learningTools(tools, { memory: memory.id, history: history.id });
  const input = { agentId: "fixture-agent", tools: nativeTools, metadata: { business_id: "fixture-cafe", employee_id: "fixture-employee" }, input: "Start" };
  const first = await agents.createSession(input);
  const second = await agents.createSession(input);
  expect(first.id).not.toBe(second.id);
  expect(calls.map(({ path, method }) => [method, path])).toEqual([
    ["POST", "/v1/agents/memory_stores"], ["POST", "/v1/agents/history_stores"],
    ["POST", "/v1/agents/sessions"], ["POST", "/v1/agents/sessions"],
  ]);
  for (const call of calls.slice(2)) {
    expect(call.body).toMatchObject({ agent: { model: "gpt-6-luna", tools: [
      ...nativeTools,
    ] }, metadata: input.metadata });
    expect(JSON.stringify(call.body)).not.toContain("computer_use");
  }
  expect(nativeTools.filter(t => t.type === "memory")).toHaveLength(1);
  expect(nativeTools.filter(t => t.type === "history")).toHaveLength(1);
  expect(nativeTools.find(t => t.type === "memory")).toEqual({ type: "memory", store_id: memory.id });
});

it("places the exact reviewed professional guidance files in every employee session's instructions", () => {
  const hashes: Record<string,string> = {
    "cafe-experiential-learning/SKILL.md": "e4ac4f303b2a2ceb9a0f3b7658e35df1ee7aad51d4784067b5880a49efe7c4ef",
    "cafe-finance/SKILL.md": "e9533c0e013791588d5a2fad8f14ad03c384a7e814bd73dc1f36580e49915e6f",
    "cafe-finance/references/methods.md": "f7b8b541e981a1e3468408b52703575d1962ad1e85b7a72bd6faf1ce7d1d99bc",
    "cafe-general-management/SKILL.md": "c81bdf6ab00d1e3d9bf1607f9bee8452ca285810b0b3dadb3ea1dfb35e3f1e0d",
    "cafe-general-management/references/methods.md": "e7c367860cfc86db9b98904903b2fcbf840f17f318297fd884ef3584bfcc4628",
    "cafe-general-management/references/cafe-lessons.tsv": "b0d50f160ce6d62d81579366a2b1f675aa53479a31de2fb682b1563494d88723",
    "cafe-general-management/references/cafe-programs.tsv": "5291e3b5593f28b600178e91d091908e108fb47b82c33cf05375c026a2129786",
    "cafe-operations/SKILL.md": "f1342b176f9ced1189eeb59f4f7b2ae4f16e3a0a06142c1e025e180cbef10257",
    "cafe-operations/references/methods.md": "22e827cbccd6e41853366bd9d94c8134698c7606e6954bc0bb503022eb5d07bb",
    "cafe-operations/references/cafe-activities-and-methods.md": "7b1336c86a2fc8d416a658121eb2794fb3999d4de2b326bdf34d557fedeb8cf1",
    "cafe-operations/references/foodon-source.md": "b6e934385e71d6c981fc1e11cabe3ca52b907a009241ccd596b6b466a6410cc9",
    "cafe-operations/references/foodon-v2025-02-01.tsv": "89c1df0b09dc409c88fced33b5372e05420069a07de3af4d913f90b8166cc0ae",
    "cafe-operations/references/menu-roles.tsv": "842b14c82e45ce4a06977b75f82416c2006fa5fad141e859381e2c46aa853136",
    "cafe-people-management/SKILL.md": "37ecf9eb20d3bc4a71912cff0e9e5cd9cefaf52556b7ef556950eb237e7fef67",
    "cafe-people-management/references/methods.md": "c6a92c63c4dd7fbe05e1f4b370288ea052202b3e90e0f61329853130961c9430",
    "cafe-revenue-growth/SKILL.md": "84a1dcbe5ffec0f76eb53bf67e257ab623272880784b26d6c0048181d89e412a",
    "cafe-revenue-growth/references/methods.md": "57e788d5bbcca7135b8b48745d4ce9a968ec56c40a7fde07c696a740c8325ac7",
  };
  const root = "skills/workforce/";
  const files = readdirSync(root, {recursive:true,encoding:"utf8"}).filter(name => statSync(join(root,name)).isFile()).map(name => name.split(sep).join("/")).sort();
  expect(files).toEqual(Object.keys(hashes).sort());
  for (const name of files) expect(createHash("sha256").update(readFileSync(join(root,name))).digest("hex"), name).toBe(hashes[name]);
  const guidance = professionalGuidance();
  for (const name of files.filter(name => name.endsWith("/SKILL.md"))) {
    const body = readFileSync(join(root, name), "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
    expect(guidance, name).toContain(body);
    expect(guidance, name).not.toContain("\nname: ");
  }
});

it("searches the versioned universal references with their source, including linked concepts", () => {
  const oat = universalReference({ search: "oat milk" });
  expect(oat).toContainEqual({ source: "skills/workforce/cafe-operations/references/foodon-v2025-02-01.tsv",
    record: expect.objectContaining({ concept_id: "FOODON:00004515", label: "oat milk", parent_ids: "FOODON:00001189|FOODON:00001253" }) });
  const linked = universalReference({ id: "FOODON:00001139" }).map(({ record }) => typeof record === "string" ? record : record.concept_id);
  expect(linked).toEqual(expect.arrayContaining(["FOODON:00001139", "FOODON:00001244", "FOODON:03301477"]));
  expect(universalReference({ search: "food" }).length).toBeGreaterThan(50);
  expect(universalReference({ search: "menu engineering" })[0].source).toBe("skills/workforce/cafe-operations/references/cafe-activities-and-methods.md");
  expect(universalReference({ search: "no-such-café-term" })).toEqual([]);
  expect(() => universalReference({})).toThrow();
});

it("rechecks a ranked date against the final shared snapshot before handing it to another employee", () => {
  const hit = { id: "one", revision: 1, kind: "fact" as const, status: "confirmed" as const, role: null,
    recorded_at: "2026-01-03T01:00:00Z", subject: "meters:2026-01-01", lesson: "Original amount" };
  const correction = { ...hit, revision: 2, lesson: "Corrected amount" };
  const snapshot = (latest: typeof hit[]) =>
    workingContext([], latest, "Operations", Date.parse("2026-01-04"), 12_000, [], [hit, hit]);
  expect(snapshot([correction])).toContain("Corrected amount");
  expect(snapshot([correction])).not.toContain("Original amount");
  expect(snapshot([])).not.toContain("Original amount");
  expect(snapshot([hit]).match(/Original amount/g)).toHaveLength(1);
  const retired = { ...correction, retired: true };
  expect(workingContext([], [], "Operations", Date.now(), 12_000, [], [retired])).toContain('"retired":true');
});

it("auto-loads own notes and role-applicable café knowledge as the tool's own records, trusted first and within budget", () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const entry = (over: Record<string, unknown>) => ({
    id: String(over.subject ?? "subject"), revision: 1, kind: "fact" as const, status: "proposed" as const, role: null as string | null, author: "employee",
    subject: "subject", topic: "general", lesson: "lesson", source: "source", recorded_at: "2026-12-10T12:00:00Z",
    competing_evidence: false, ...over,
  });
  const records = [
    entry({ subject: "Bank timing", lesson: "Deposits post two business days late" }),
    entry({ subject: "Supplier", lesson: "Milk arrives Tuesdays", status: "confirmed", author: "owner" }),
    entry({ subject: "Old price", lesson: "Oat milk was $4", status: "contradicted", competing_evidence: true }),
    entry({ subject: "Weekly post", lesson: "Draft, get approval, post", kind: "playbook", role: "Growth and Marketing Manager" }),
    entry({ subject: "Close", lesson: "Count drawer at 3pm", kind: "playbook", role: "Finance Manager", status: "confirmed" }),
  ];
  const context = workingContext([{ path: "prefs.md", content: "Owner prefers short summaries", updated_at: now / 1000 }],
    records, "finance manager", now);
  const lines = context.split("\n");
  const clock = "Loaded Friday, Dec 11, 2026, 4:00 AM (Pacific Time), café time. The café's time zone is America/Los_Angeles, and the times here are on its clock. A UTC date from anywhere else can already be the next day.";
  expect(lines[0]).toBe(`${workingContextHeader} ${clock}`);
  expect(lines[1]).toBe("- your note prefs.md (updated Dec 11, 2026, 4:00 AM): Owner prefers short summaries");
  // Every recalled record is exactly what cafe_knowledge returns, its times on the café's clock, so no field (topic, id, revision) can drift.
  expect(lines.slice(2).map(line => JSON.parse(line.replace("- café knowledge: ", ""))))
    .toEqual([records[4], records[1], records[0], records[2]].map(record => ({ ...record, recorded_at: "2026-12-10T04:00:00-08:00" })));
  expect(context).not.toContain("Weekly post");
  // What the session is about comes first, in cafe_knowledge's own ranked order, without duplicates;
  // a relevant playbook for another role is still excluded.
  const freezer = entry({ subject: "Freezer", lesson: "Off Friday 7-11am", status: "proposed" });
  const ranked = workingContext([], [...records, freezer], "Finance Manager", now, 12_000, [], [freezer, records[3]]);
  const order = ranked.split("\n").slice(1).map(line => JSON.parse(line.replace("- café knowledge: ", "")).subject);
  expect(order).toEqual(["Freezer", "Close", "Supplier", "Bank timing", "Old price"]);
  // Where the café keeps things is standing knowledge, recalled with playbooks ahead of other facts;
  // an entry found both by search and through a shared link appears once.
  const recipes = entry({ subject: "Recipes", lesson: "Kept in the Kitchen spreadsheet", kind: "source" });
  const mapped = workingContext([], [...records, recipes, freezer], "Finance Manager", now, 12_000, [], [freezer, freezer]);
  expect(mapped.split("\n").slice(1).map(line => JSON.parse(line.replace("- café knowledge: ", "")).subject))
    .toEqual(["Freezer", "Close", "Recipes", "Supplier", "Bank timing", "Old price"]);
  const small = workingContext([], [entry({ lesson: "a".repeat(400) }), entry({ lesson: "b".repeat(400) })], "Finance Manager", now,
    workingContextHeader.length + 1100);
  expect(small).toContain("a".repeat(400));
  expect(small).not.toContain("b".repeat(400));
  expect(small.endsWith("(1 more entries are not shown; search your notes or cafe_knowledge for them.)")).toBe(true);
  expect(workingContext([], [], "Finance Manager", now)).toBe(clock);
  // What the team is waiting on from people comes first, so a fresh session neither asks nor chases it again.
  const waiting = workingContext([], records, "Finance Manager", now, 12_000, [], [],
    [{ at: now / 1000 - 3600, text: "Find December actual costs: Where are the café's December costs kept?", by: "Leo" },
      { at: now / 1000 - 7200, staffId: "staff-1", text: "" }]);
  expect(waiting.split("\n").slice(1, 3)).toEqual([
    "- the team is waiting on the owner's answer to a question Leo asked (Dec 11, 2026, 3:00 AM); nothing new has come from the owner since. The answer returns to the session that asked on its own and the app reminds the owner, so do not ask or chase it again, and a timer to check on it is a reply_check: Find December actual costs: Where are the café's December costs kept?",
    "- the general manager is waiting for a staff reply (since Dec 11, 2026, 2:00 AM)"]);
  // An oversized first entry is skipped, not a reason to stop: later entries that fit still load.
  const packed = workingContext([{ path: "huge.md", content: "x".repeat(20_000), updated_at: now / 1000 }],
    [entry({ subject: "Correction", lesson: "Use 4°C", status: "confirmed", author: "owner" })], "Finance Manager", now);
  expect(packed).toContain('"lesson":"Use 4°C"');
  expect(packed).not.toContain("x".repeat(100));
  expect(packed).toContain("(1 more entries are not shown");
  // A large private notebook + a backlog of questions must not evict the
  // shared decision or the source of the physical observation.
  const crowded = workingContext(Array.from({length: 10}, (_,i)=>({
    path: i+".md", content: "n".repeat(2400), updated_at: now/1000-i
  })), [entry({subject:"Repair",kind:"decision",lesson:"Technician booked Tuesday"}),
    entry({subject:"Physical count",kind:"source",lesson:"Closing staff"}),
    ...Array.from({length:25},(_,i)=>entry({subject:"Guide"+i,kind:"playbook",lesson:"g".repeat(500)})),
    records[3]], "Finance Manager", now, 12000, [], [],
    Array.from({length:80},(_,i)=>({at: now/1000-i, text:"Pending "+i})));
  expect(crowded.length).toBeLessThanOrEqual(12000);
  expect(crowded).toContain("Pending 0");
  expect(crowded).toContain("your note 0.md");
  expect(crowded).toContain("Technician booked Tuesday");
  expect(crowded).toContain("Closing staff");
  expect(crowded).not.toContain("Weekly post");
  // A failed source is named; the other source still loads.
  const partial = workingContext([], [entry({ subject: "Bank", lesson: "Late deposits" })], "Finance Manager", now, 12_000, ["memory notes"]);
  expect(partial).toContain('"lesson":"Late deposits"');
  expect(partial).toContain("(Your memory notes could not be loaded for this session; search it directly if needed.)");
  expect(workingContext([], [], "Finance Manager", now, 12_000, ["shared café knowledge"])).toContain("shared café knowledge could not be loaded");
});

it("keeps safety, café evidence and commitments at startup and retrieves detailed sources by reviewed path", () => {
  const guidance = professionalGuidance();
  expect(guidance).toContain("before reading the POS for a past day");
  expect(guidance).toContain("Actual ingredient consumption requires inventory reconciliation");
  expect(guidance).toContain("Keep private staff communications");
  expect(guidance.match(/Professional boundaries:/g)).toHaveLength(5);
  expect(guidance).not.toContain("- Knowledge sources:");
  for (const skill of ["finance", "general-management", "operations", "people-management", "revenue-growth"]) {
    const source = "skills/workforce/cafe-" + skill + "/references/methods.md";
    expect(guidance).toContain(source);
    const lines = readFileSync(source, "utf8").split(/\r?\n/).filter(line => line.trim());
    expect(lines.some(line => line.includes("Knowledge sources:"))).toBe(true);
    expect(universalReference({ id: source })).toEqual(lines.map(record => ({ source, record })));
    for (const line of lines) expect(guidance).not.toContain(line);
  }
  expect(universalReference({ id: "skills/workforce/../../package.json" })).toEqual([]);
  expect(universalReference({ id: "skills/workforce/cafe-operations/references/foodon-v2025-02-01.tsv" })).toEqual([]);
});

it("gives employees each program's name at startup and its method on lookup, from one catalogue", () => {
  const guidance = professionalGuidance();
  const titles = workforceRoster().map(role => role.title);
  const all = programs();
  expect(new Set(all.map(p => p.concept_id)).size).toBe(all.length);
  for (const program of all) {
    expect(Object.keys(program)).toEqual(["concept_id", "label", "role", "summary", "start", "measure", "needs", "method"]);
    expect(Object.values(program).every(value => value.trim())).toBe(true);
    // Every program ID is found by the owner's responsibility log, which searches for the shared prefix.
    expect(program.concept_id).toMatch(/^AICAFE:[a-z-]+$/);
    for (const role of program.role.split("|")) expect(["Everyone", ...titles]).toContain(role);
    expect(guidance).toContain(`- ${program.concept_id} ${program.label} (`);
    expect(guidance).not.toContain(program.method);
    expect(program.summary).not.toBe(program.method);
    expect(universalReference({ id: program.concept_id }).map(({ record }) => record)).toEqual([program]);
  }
  for (const title of titles) expect(all.some(p => p.role === title)).toBe(true);
});
