// Disposable end-to-end fixture for the owner application. Development only.
// Real PostgreSQL with the product migrations, a local stand-in for Supabase
// Auth/REST and a deterministic emulator of the OpenAI Agents API. The Next.js
// application runs unmodified against them. No paid model calls are made.
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "../..");
const businessId = "11111111-1111-4111-8111-111111111111";
const ownerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ownerEmail = "owner@example.test";
const adminEmail = "admin@example.test";
const ownerPassword = "fixture-password";

function pgBin(name) {
  for (const dir of ["/usr/lib/postgresql/17/bin", "/usr/lib/postgresql/16/bin", "/usr/local/bin", "/usr/bin"]) {
    if (fs.existsSync(path.join(dir, name))) return path.join(dir, name);
  }
  return name;
}
const freePort = () => new Promise((resolve) => {
  const server = require("node:net").createServer();
  server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

async function startPostgres() {
  // Fail before opening a PostgreSQL process if the pinned upstream fixture is
  // missing. All callers (including the sanitized learning child) use this input.
  if (!process.env.AICAFE_TEST_PGMQ_SQL) throw Error("Set AICAFE_TEST_PGMQ_SQL to the pinned upstream PGMQ SQL.");
  const pgmqSql = fs.readFileSync(process.env.AICAFE_TEST_PGMQ_SQL, "utf8");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aicafe-pg-"));
  const port = await freePort();
  // PostgreSQL refuses to run as root; containers that run as root use the postgres account.
  const asServer = (bin, args) => process.getuid?.() === 0
    ? execFileSync("runuser", ["-u", "postgres", "--", bin, ...args], { stdio: "ignore" })
    : execFileSync(bin, args, { stdio: "ignore" });
  if (process.getuid?.() === 0) execFileSync("chown", ["postgres", dir]);
  asServer(pgBin("initdb"), ["-D", path.join(dir, "data"), "-U", "postgres", "--auth=trust", "-E", "UTF8"]);
  asServer(pgBin("pg_ctl"), ["-D", path.join(dir, "data"), "-l", path.join(dir, "log"), "-o", `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1`, "-w", "start"]);
  const { Client } = require(path.join(root, "node_modules/pg"));
  const admin = new Client({ host: "127.0.0.1", port, user: "postgres", database: "postgres" });
  await admin.connect();
  await admin.query("create database aicafe_app_fixture");
  await admin.end();
  const db = new Client({ host: "127.0.0.1", port, user: "postgres", database: "aicafe_app_fixture" });
  await db.connect();
  // Run the shared transaction-scoped revocation proof before fixture roles exist.
  execFileSync(pgBin("psql"), ["-X", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1",
    "-p", String(port), "-U", "postgres", "-d", "aicafe_app_fixture",
    "-f", path.join(root, "supabase/tests/employee_pos_reader_revocation.sql")], { stdio: "inherit" });
  await db.query(fs.readFileSync(path.join(root, "src/business/test/workforce-fixture.sql"), "utf8"));
  // Use the same pinned upstream PGMQ as the disposable workforce regression.
  await db.query(pgmqSql);
  // Supabase Realtime's database side: what the app sends to an owner's private topic reaches the stand-in below.
  await db.query(`create schema realtime; grant usage on schema realtime to public;
    create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
      language sql as $$ select pg_notify('fixture_realtime', json_build_object('topic', topic, 'event', event)::text) $$;
    listen fixture_realtime`);
  // The separate workforce regression exercises the entire revocation migration chain.
  const deliveryOnly = new Set([
    "20261130095959_workforce_delivery_extensions.sql",
    "20261130100000_workforce_membership_webhook.sql",
    "20261130185958_remove_unsafe_workforce_pg_net_transport.sql",
    "20261130190422_workforce_native_queue_claim.sql",
    "20261201084400_workforce_shared_revocation_queue.sql",
  ]);
  // These five production-only retirements require the actual legacy catalog,
  // exact stored routine bodies and original source receipts. The synthetic
  // fixture never contained them. Establish the equivalent post-retirement
  // fixture schema while retaining the actual workforce and reader security DDL.
  // This browser fixture does not certify production migration safety.
  const legacyRetirements = new Set([
    "20261202073257_retire_reproducible_legacy_sales_snapshots.sql",
    "20261202073448_retire_unreferenced_legacy_screen_views.sql",
    "20261202075929_retire_remaining_legacy_daily_financial_summaries.sql",
    "20261202080207_retire_legacy_rollup_refresh_queue.sql",
    "20261202081519_retire_verified_legacy_runtime_tables.sql",
  ]);
  for (const file of fs.readdirSync(path.join(root, "supabase/migrations")).sort()) {
    if (deliveryOnly.has(file) || legacyRetirements.has(file)) continue;
    await db.query(fs.readFileSync(path.join(root, "supabase/migrations", file), "utf8"));
  }
  await db.query(`
    drop view public.cv_bills, public.cv_card_fees, public.cv_cash, public.cv_dining_options,
      public.cv_discounts, public.cv_employee_sales, public.cv_kitchen, public.cv_menu,
      public.cv_menu_product_costs, public.cv_owner_facts, public.cv_sales_hours,
      public.cv_sales_live, public.cv_shifts, public.cv_staff, public.cv_toast_records,
      public.cv_voids_refunds restrict;
    drop table public.cv_expenses, public.cv_labor_entries, public.cv_sales_days,
      public.employee_sales_rollup, public.hourly_sales_rollup, public.daily_rollups,
      public.processing_fee_daily_candidates, public.processing_fee_daily_facts restrict;
  `);
  // The minute check starts with the revocation queue, which the workforce regression covers; here it is empty.
  await db.query(`create function aicafe_workforce.claim_membership_revocations(uuid)
    returns table(receipt text, business_id uuid, owner_id uuid) language sql as 'select null::text, null::uuid, null::uuid where false'`);
  await db.query(`
    create role aicafe_fixture_auth login in role aicafe_workforce_app;
    create role aicafe_fixture_read login in role aicafe_business_reader;
    insert into aicafe_workforce.reader_businesses (login, business_id, owner_id)
    values ('aicafe_fixture_read', '${businessId}', '${ownerId}');
    update public.businesses set name = 'Harbor Quay Café', timezone = 'America/Los_Angeles', currency = 'USD' where id = '${businessId}';
  `);
  const url = (user) => `postgres://${user}@127.0.0.1:${port}/aicafe_app_fixture`;
  return {
    db, app: url("aicafe_fixture_auth"), reader: url("aicafe_fixture_read"),
    stop: async () => { await db.end().catch(() => {}); try { asServer(pgBin("pg_ctl"), ["-D", path.join(dir, "data"), "-m", "immediate", "stop"]); } catch { /* already stopped */ } fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

/* ---------------- Supabase Auth + REST stand-in ---------------- */
function b64(value) { return Buffer.from(JSON.stringify(value)).toString("base64url"); }
function token(sub, email = ownerEmail) {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub, aud: "authenticated", role: "authenticated", exp: now + 3600, iat: now, email })}.fixture`;
}
const serviceRole = "fixture-service-role";
async function startSupabase(db) {
  // NEXT_PUBLIC_* values are compiled into the build, so the stand-in keeps a stable address.
  const port = Number(process.env.FIXTURE_SUPABASE_PORT) || 54329;
  const user = { id: ownerId, aud: "authenticated", role: "authenticated", email: ownerEmail, app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-11-01T00:00:00Z" };
  // Accounts a test creates on the sign-up page, beside the seeded owner.
  const accounts = new Map([[ownerEmail, { user, password: ownerPassword, confirmed: true }]]);
  // AI Cafe's own admin: the mark is in app metadata, which an account cannot change itself.
  const admin = { ...user, id: crypto.randomUUID(), email: adminEmail, app_metadata: { provider: "email", aicafe_admin: true } };
  accounts.set(adminEmail, { user: admin, password: ownerPassword, confirmed: true });
  await db.query("insert into auth.users (id, email) values ($1, $2), ($3, $4) on conflict (id) do nothing", [ownerId, ownerEmail, admin.id, adminEmail]);
  const valid = new Map();
  const session = (account) => {
    const access = token(account.user.id, account.user.email); valid.set(access, account);
    return { access_token: access, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: account.user.id, user: account.user };
  };
  const body = (req) => new Promise((resolve) => { let s = ""; req.on("data", (c) => s += c); req.on("end", () => resolve(s ? JSON.parse(s) : {})); });
  const send = (res, status, value, headers = {}) => { res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*", ...headers }); res.end(value === undefined ? "" : JSON.stringify(value)); };
  const bearer = (req) => (req.headers.authorization ?? "").replace(/^Bearer /i, "");
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (req.method === "OPTIONS") return send(res, 204);
    if (url.pathname === "/auth/v1/token") {
      const input = await body(req);
      const account = url.searchParams.get("grant_type") === "password" ? accounts.get(input.email)
        : [...accounts.values()].find(a => a.user.id === input.refresh_token) ?? accounts.get(ownerEmail);
      if (!account || (url.searchParams.get("grant_type") === "password" && input.password !== account.password)) {
        return send(res, 400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
      }
      if (!account.confirmed) return send(res, 400, { code: "email_not_confirmed", error_code: "email_not_confirmed", msg: "Email not confirmed" });
      return send(res, 200, session(account));
    }
    // As production is configured: a new account has no session until its owner follows the emailed link.
    if (url.pathname === "/auth/v1/signup") {
      const input = await body(req);
      const created = { ...user, id: crypto.randomUUID(), email: input.email, user_metadata: input.data ?? {}, created_at: new Date().toISOString() };
      await db.query("insert into auth.users (id, email) values ($1, $2)", [created.id, created.email]);
      accounts.set(input.email, { user: created, password: input.password, confirmed: false, link: url.searchParams.get("redirect_to") });
      return send(res, 200, created);
    }
    // The link in that email.
    if (url.pathname === "/auth/v1/verify") {
      const account = accounts.get(url.searchParams.get("email"));
      if (!account?.link) return send(res, 404, { message: "No link was sent" });
      account.confirmed = true;
      const { access_token, refresh_token, expires_in, expires_at, token_type } = session(account);
      return send(res, 303, undefined, { Location: account.link + "#" + new URLSearchParams({ access_token, refresh_token, expires_in, expires_at, token_type, type: "signup" }) });
    }
    if (url.pathname === "/auth/v1/user") {
      if (!valid.has(bearer(req))) return send(res, 401, { code: 401, msg: "invalid JWT" });
      if (req.method === "PUT") {
        const input = await body(req);
        const signedIn = valid.get(bearer(req)).user;
        if (input.data) signedIn.user_metadata = { ...signedIn.user_metadata, ...input.data };
      }
      return send(res, 200, valid.get(bearer(req)).user);
    }
    if (url.pathname === "/auth/v1/logout") { valid.delete(bearer(req)); return send(res, 204); }
    if (url.pathname === "/auth/v1/recover") return send(res, 200, {});
    // Account administration: only the server, with the service role, reaches these.
    const call = url.pathname.match(/^\/rest\/v1\/rpc\/(open_owner_cafe|redeem_free_access_code|admin_change_cafe_access|admin_cafes)$/)?.[1];
    const access = req.method === "PATCH" && url.pathname === "/rest/v1/cafe_access";
    if (call || access || url.pathname === "/rest/v1/free_access_codes") {
      if (bearer(req) !== serviceRole) return send(res, 403, { code: "42501", message: "permission denied" });
      const p = await body(req), names = Object.keys(p);
      const values = names.map(name => p[name] && typeof p[name] === "object" ? JSON.stringify(p[name]) : p[name]);
      try {
        if (call) return send(res, 200, (await db.query(`select public.${call}(${names.map((name, n) => `${name} => $${n + 1}`).join(", ")}) as result`, values)).rows[0].result || null);
        if (access) return send(res, 200, (await db.query(`update public.cafe_access set ${names.map((name, n) => `${name} = $${n + 2}`).join(", ")} where business_id = $1 returning business_id`,
          [url.searchParams.get("business_id").slice(3), ...values])).rows);
        if (req.method === "PATCH") await db.query("update public.free_access_codes set active = $1 where id = $2", [p.active, url.searchParams.get("id").slice(3)]);
        else await db.query(`insert into public.free_access_codes (${names.join(", ")}) values (${names.map((_, n) => "$" + (n + 1)).join(", ")})`, values);
        return send(res, 201);
      } catch (error) { return send(res, 400, { code: error.code, message: error.message }); }
    }
    if (url.pathname.startsWith("/rest/v1/")) {
      if (bearer(req) !== serviceRole && !valid.has(bearer(req))) return send(res, 401, { message: "JWT invalid" });
      const table = url.pathname.slice("/rest/v1/".length);
      const eq = (k) => (url.searchParams.get(k) ?? "").replace(/^eq\./, "");
      let rows = [];
      if (table === "memberships") rows = (await db.query(
        "select business_id, user_id, role, can_see_profit from public.memberships where ($1::uuid is null or business_id = $1) and ($2::uuid is null or user_id = $2)",
        [eq("business_id") || null, eq("user_id") || null])).rows.filter(row =>
          (!eq("role") || row.role === eq("role")) && (!eq("can_see_profit") || String(row.can_see_profit) === eq("can_see_profit")));
      else if (table === "businesses") rows = (await db.query("select name, timezone, currency from public.businesses where id = $1", [eq("id")])).rows;
      const single = (req.headers.accept ?? "").includes("vnd.pgrst.object");
      if (single) return rows.length === 1 ? send(res, 200, rows[0]) : send(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `The result contains ${rows.length} rows` });
      return send(res, 200, rows);
    }
    send(res, 404, { message: "Not found" });
  });
  const realtime = startRealtime(server, db, (access) => valid.get(access)?.user.id);
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${port}`, stop: () => { realtime.stop(); return new Promise((r) => server.close(r)); }, revoke: () => valid.clear() };
}

/** Supabase Realtime's private broadcast, in the wire format the app's own client speaks (protocol 2.0.0). Production tells
 * every open page "changed" this way, so a journey without it does not see what the owner's own message sets off. */
function startRealtime(server, db, accountOf) {
  const sockets = new Map();
  const frame = (opcode, data) => Buffer.concat([data.length < 126 ? Buffer.from([0x80 | opcode, data.length])
    : Buffer.from([0x80 | opcode, 126, data.length >> 8, data.length & 255]), data]);
  const write = (socket, message) => socket.write(frame(1, Buffer.from(JSON.stringify(message))));
  server.on("upgrade", (req, socket) => {
    const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
    const topics = new Set();
    sockets.set(socket, topics);
    const receive = ([joinRef, ref, topic, event, payload]) => {
      const answer = (status, response = {}) => write(socket, [joinRef, ref, topic, "phx_reply", { status, response }]);
      if (event === "phx_join") {
        if (topic !== "realtime:workspace:" + accountOf(payload.access_token)) return answer("error", { reason: "Unauthorized" });
        topics.add(topic);
        return answer("ok", { postgres_changes: [] });
      }
      if (event === "phx_leave") topics.delete(topic);
      if (event === "phx_leave" || event === "heartbeat") answer("ok");
    };
    let read = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      read = Buffer.concat([read, chunk]);
      while (read.length >= 6) {
        const short = read[1] & 127, head = short === 126 ? 4 : short === 127 ? 10 : 2;
        if (read.length < head + 4) return;
        const size = short === 126 ? read.readUInt16BE(2) : short === 127 ? Number(read.readBigUInt64BE(2)) : short;
        if (read.length < head + 4 + size) return;
        const opcode = read[0] & 15, mask = read.subarray(head, head + 4);
        const data = Buffer.from(read.subarray(head + 4, head + 4 + size)).map((byte, i) => byte ^ mask[i & 3]);
        read = read.subarray(head + 4 + size);
        if (opcode === 8) return socket.end(frame(8, data));
        if (opcode === 9) socket.write(frame(10, data));
        if (opcode === 1) receive(JSON.parse(data.toString("utf8")));
      }
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
  });
  db.on("notification", ({ payload }) => {
    const { topic, event } = JSON.parse(payload);
    for (const [socket, topics] of sockets) if (topics.has("realtime:" + topic))
      write(socket, [null, null, "realtime:" + topic, "broadcast", { type: "broadcast", event, payload: {} }]);
  });
  return { stop: () => { for (const socket of sockets.keys()) socket.destroy(); } };
}

/* ---------------- OpenAI Agents API emulator ---------------- */
const id = (prefix) => prefix + "_" + crypto.randomBytes(8).toString("hex");
const now = () => Math.floor(Date.now() / 1000);

function emulator() {
  const agents = new Map(), sessions = new Map(), automations = new Map(), vaults = new Map(), credentials = new Map();
  // Test-only provider emulation; the application calls the pinned native SDK.
  const memoryStores = new Map(), historyStores = new Map();
  const subscribers = new Map();
  let sessionPages = 0, itemPages = 0;
  const reconnectProofs = new Map();
  let webhook;
  const signDelivery=(sessionId,type)=>{
    const webhookId=id("evt"), timestamp=String(now());
    const payload=JSON.stringify({id:webhookId,object:"event",type,created_at:Number(timestamp),data:{id:sessionId}});
    const signature=crypto.createHmac("sha256",Buffer.from(webhook.secret.slice(6),"base64")).update(webhookId+"."+timestamp+"."+payload).digest("base64");
    return (invalid=false)=>fetch(webhook.url,{method:"POST",headers:{"content-type":"application/json","webhook-id":webhookId,"webhook-timestamp":timestamp,"webhook-signature":"v1,"+(invalid?"invalid":signature)},body:payload});
  };
  const emit = (sessionId, event) => {
    for (const res of subscribers.get(sessionId) ?? []) res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const sessionView = (s) => ({
    id: s.id, object: "agent.session", agent: { id: s.agentId, model: s.model, instructions: s.instructions ?? null, tools: s.tools.map((tool) => {
      if (tool.type !== "mcp" || tool.transport.type !== "http") return tool;
      const { authorization, headers, ...transport } = tool.transport;
      return { ...tool, transport };
    }) }, created_at: s.created, last_active_at: s.active,
    environment: { type: "none" }, error: null, metadata: s.metadata, required_actions: s.required ?? [],
    spend_control: { consumed: s.spent ?? null, limit: s.limit ?? null }, status: s.status, usage: null, vault_ids: s.vaultIds,
  });
  const text = (turn, role, value, phase = null) => ({ type: "message", id: id("msg"), turn_id: turn, role, status: "completed", content: [{ type: role === "user" ? "input_text" : "output_text", text: value }], phase });
  const userInput = (turn, input) => {
    const content = typeof input === "string" ? [{ type: "input_text", text: input }] : input ?? [];
    return { ...text(turn, "user", ""), content };
  };
  const inputText = (messages) => messages.flatMap(message => message.content)
    // The café's time comes with every message. The saved item keeps it, so the screens prove that they never show it.
    .filter(part => part.type === "input_text" && !part.text.startsWith("<cafe_time>")).map(part => part.text).join("\n");
  // Assistant UI's generative UI tools: `present` runs on the business MCP server and returns at once; `prompt_user`
  // is a native async function call: the turn ends while it waits, and the owner's later answer starts a new turn.
  const present = (turn, tree) => ({
    type: "mcp_call", id: id("mcp"), turn_id: turn, server_label: "aicafe", name: "present", status: "completed",
    arguments: JSON.stringify(tree), output: "Shown to the owner.", error: null,
  });
  const generated = (turn,name,args,output={ok:true}) => ({type:"mcp_call",id:id("mcp"),turn_id:turn,server_label:"aicafe",name,status:"completed",arguments:JSON.stringify(args),output:JSON.stringify(output),error:null});
  const reasoning = (turn,value) => ({type:"reasoning",id:id("reasoning"),turn_id:turn,status:"completed",summary:[{type:"summary_text",text:value}]});
  const prompt = (turn, tree) => ({
    type: "function_call", id: id("fc"), call_id: id("call"), turn_id: turn, name: "prompt_user", status: "completed",
    arguments: JSON.stringify(tree),
  });

  // A native MCP approval request: the session holds it as a required action until the owner answers.
  const approvalRequest = (turn, request) => ({ type: "__approval", action: {
    type: "mcp_approval_request", request_id: id("req"), turn_id: turn,
    request: { type: "mcp_tool_call", server_label: "aicafe", ...request },
  } });

  // An async function call never holds its turn: the provider ends the turn and accepts the result later.
  const asyncCall = (s, item) => s.tools.some((tool) => tool.type === "function" && tool.name === item.name && tool.async);
  function openPrompt(s, turn) {
    return s.items.some((item) => item.type === "function_call" && ["prompt_user","manage_routine","request_desktop_handoff"].includes(item.name) && !asyncCall(s, item) && item.turn_id === turn
      && !s.items.some((result) => result.type === "function_call_output" && result.call_id === item.call_id && result.turn_id === turn));
  }

  function reply(s, input, answer, turn = id("turn")) {
    const agent = agents.get(s.agentId);
    const script = require("./app-fixture-script.cjs");
    // Native provider-shaped delegation history. Keep the root turn last so
    // existing cancellation and owner-action fixtures retain their semantics.
    const task = (value) => {
      const child = id("subagent"), childTurn = id("turn");
      s.turns.push({ id: childTurn, status: "completed", subagent_id: child });
      return [{ type: "send_subagent_input_call", id: id("call"), turn_id: turn, status: "completed", sender_agent_id: s.agentId, recipient_agent_id: child, content: [{ type: "input_text", text: "Inspect the reserve quantity" }] }, text(childTurn, "assistant", value, "final_answer")];
    };
    return { turn, items: script.respond({ agent, session: s, input, answer, task, text: (...a) => text(turn, ...a), present: (...a) => present(turn, ...a), generated: (...a) => generated(turn,...a), reasoning: (...a) => reasoning(turn,...a), prompt: (...a) => prompt(turn, ...a), preview: args => ({...prompt(turn,args),name:"preview_widget"}), document: (name,args) => ({...prompt(turn,args),name}), approve: (...a) => approvalRequest(turn, ...a) }) };
  }

  const pendingFinishes = new WeakMap();
  function completeTurn(s, input, { stream, answer }) {
    const last = s.turns.at(-1);
    const continuing = ["in_progress", "waiting"].includes(last?.status) && (answer || openPrompt(s, last.id));
    const { turn, items: scripted } = reply(s, input, answer, continuing ? last.id : undefined);
    const pendingApproval = scripted.find((item) => item.type === "__approval");
    const items = scripted.filter((item) => item.type !== "__approval");
    const preview = items.some(item=>item.type==="function_call"&&["preview_widget","document_draft","update_document_draft"].includes(item.name));
    if (!continuing) s.turns.push({ id: turn, status: "in_progress", subagent_id: null });
    s.status = "in_progress"; s.active = now(); s.required = [];
    s.turns.at(-1).status = "in_progress";
    // A rapid answer can continue the same turn before the question's
    // timer fires. Only the latest continuation may declare the session idle.
    clearTimeout(pendingFinishes.get(s));
    const finish = () => {
      if (openPrompt(s, turn)) {
        s.required = s.items.filter(item => item.type === "function_call" && ["prompt_user","manage_routine","request_desktop_handoff"].includes(item.name) && !asyncCall(s, item) && item.turn_id === turn && !s.items.some(result => result.type === "function_call_output" && result.call_id === item.call_id && result.turn_id === turn)).map(item => ({ type: "function_call", name: item.name, call_id: item.call_id, turn_id: item.turn_id, arguments: item.arguments }));
        s.status = "requires_action"; s.turns.at(-1).status = "waiting";
        emit(s.id, { type: "agent.session.requires_action", session: sessionView(s) });
        // The recorded provider could report idle while the root turn was waiting.
        if (input === "Make sure our next oat milk delivery is covered") {
          s.status = "idle";
          emit(s.id, { type: "agent.session.idle" });
        }
        return;
      }
      s.turns.at(-1).status = "completed";
      s.status = s.holdOpen ? "in_progress" : "idle"; s.active = now();
      emit(s.id, { type: "agent.session.idle" });
    };
    if (!stream) {
      s.items.push(...items);
      for (const auto of require("./app-fixture-script.cjs").routines({ agent: agents.get(s.agentId), session: s }) ?? []) {
        // Recorded historical provider schedules exercise the existing Work controls;
        // new proposals must create schedules through the application API.
        const created = { id: id("auto"), object: "agent.automation", created_at: now() - 86400 * 3, created_by: { type: "agent" }, metadata: {}, status: "active", target: { type: "existing_session", session_id: s.id, instructions: auto.instructions }, ...auto };
        delete created.instructions;
        automations.set(created.id, created);
      }
      // The initial native create response can precede completion, just like a follow-up.
      // Independent work continues whether a browser returns a result or not.
      if (preview) { pendingFinishes.set(s, setTimeout(finish, 12000)); return; }
      return finish();
    }
    emit(s.id, { type: "agent.session.turn.in_progress", turn_id: turn, turn: { id: turn, subagent_id: null } });
    // Synthetic provider sequence: live text outruns saved history, the
    // subscription closes, and the next stream receives an overlapping delta.
    // Native completion deliberately corrects the displayed text to a prefix.
    if (input.startsWith("UI native reconnect proof ")) {
      const label = input.slice("UI native reconnect proof ".length);
      const prefix = "Reconnect " + label + ": I checked";
      const corrected = prefix + " the stock";
      const shown = corrected + " ledger.";
      const savedOnly = label.startsWith("saved-only-");
      const missingItem = label.startsWith("missing-item-");
      const finalText = missingItem ? shown + " Delivery is due tomorrow." : savedOnly ? prefix : corrected;
      const proof = reconnectProofs.get(label);
      proof.initialSubscriptions = subscribers.get(s.id)?.size ?? 0;
      s.activeReconnectProof = proof;
      const item = { ...text(turn, "assistant", prefix, "final_answer"), status: "in_progress" };
      proof.itemId = item.id;
      const delta = value => ({ type: "agent.session.turn.output_text.delta", turn_id: turn, item_id: item.id, content_index: 0, delta: value });
      const save = (value, status = "in_progress") => {
        const updated = { ...item, status, content: [{ type: "output_text", text: value }] };
        const index = s.items.findIndex(existing => existing.id === item.id);
        if (index < 0) s.items.push(updated);
        else s.items[index] = updated;
        return updated;
      };
      setTimeout(() => {
        if (!missingItem) save(prefix);
        emit(s.id, { type: "agent.session.turn.item.added", item: { ...item, content: [] } });
        emit(s.id, delta(shown));
      }, 250);
      setTimeout(() => {
        proof.disconnected = true;
        s.reconnectProof = () => {
          setTimeout(() => {
            if (!missingItem) save(corrected);
            emit(s.id, delta(missingItem ? "tomorrow." : " the stock"));
            const marker = text(turn, "assistant", "Supplier confirmation is pending (" + label + ").", "commentary");
            s.items.push(marker);
            emit(s.id, { type: "agent.session.turn.item.done", item: marker });
          }, 1000);
          if (savedOnly) {
            setTimeout(() => {
              // A distinct observed saved correction, shorter than the earlier
              // saved progress. The offset-less live delta is not itself the correction.
              save(finalText);
              proof.correctionEmitted = true;
              emit(s.id, delta(" "));
            }, 3500);
          }
          setTimeout(() => {
            const settled = save(finalText, "completed");
            if (!savedOnly) {
              emit(s.id, { type: "agent.session.turn.output_text.done", turn_id: turn, item_id: item.id, content_index: 0, text: finalText });
              emit(s.id, { type: "agent.session.turn.item.done", item: settled });
              proof.terminalTextEvents = 2;
            }
            proof.completed = true;
            // In the saved-only case the normal idle refresh must recover the
            // terminal item and outcome without any text/item completion event.
            finish();
          }, savedOnly ? 9000 : 5000);
        };
        for (const res of [...(subscribers.get(s.id) ?? [])]) res.end();
      }, 2200);
      return;
    }
    let delay = 250;
    for (const item of items) {
      const at = delay;
      const childTurn = s.turns.find(value => value.id === item.turn_id && value.subagent_id);
      if (childTurn) setTimeout(() => emit(s.id, {type:"agent.session.turn.in_progress",turn_id:childTurn.id,turn:{...childTurn,status:"in_progress"}}), at);
      if (item.type === "message" && item.role === "assistant" && item.phase !== "commentary") {
        const full = item.content[0].text;
        const words = full.split(/(?<= )/);
        setTimeout(() => emit(s.id, { type: "agent.session.turn.item.added", item: { ...item, status: "in_progress", content: [] } }), at);
        words.forEach((w, i) => setTimeout(() => emit(s.id, { type: "agent.session.turn.output_text.delta", turn_id: item.turn_id, item_id: item.id, content_index: 0, delta: w }), at + 40 + i * 35));
        delay = at + 80 + words.length * 35;
        setTimeout(() => {
          s.items.push(item);
          emit(s.id, { type: "agent.session.turn.output_text.done", turn_id: item.turn_id, item_id: item.id, content_index: 0, text: full });
          emit(s.id, { type: "agent.session.turn.item.done", item });
        }, delay);
      } else {
        setTimeout(() => { s.items.push(item); emit(s.id, { type: "agent.session.turn.item.done", item }); }, at);
        delay = at + 600;
      }
    }
    if (pendingApproval) {
      setTimeout(() => {
        s.required = [pendingApproval.action];
        s.turns.at(-1).status = "waiting";
        s.status = "requires_action"; s.active = now();
        emit(s.id, { type: "agent.session.requires_action", session: sessionView(s) });
      }, delay + 120);
      return;
    }
    // A synthetic async preview keeps this turn busy with independent work.
    // It does not wait for a browser result to finish.
    pendingFinishes.set(s, setTimeout(finish, delay + (preview ? 12000 : 120)));
  }

  // OpenAI as the owner's own messages met it (December 2026): it accepts an input at once, starts about three seconds later
  // and only then says so, sends each piece of the answer once, to whoever is listening, and lists what a turn said when that
  // turn ends. Until it starts the session still reads idle. An input that arrives while a turn runs joins that turn.
  const startMs = 3000, pieceMs = 100;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // Only for the journeys that ask for it, and for what joins their work or answers their question: other journeys share these chats.
  const started = (s, input = "") => input.startsWith("UI one connection ") || !input && s.asOpenAI?.asks || s.asOpenAI?.running;
  function startAsOpenAI(s, input, messages = [], answer, result) {
    s.asOpenAI ??= { inputs: 0, waiting: [], running: false, finished: 0 };
    const work = s.asOpenAI;
    work.inputs++;
    work.asks = input === "UI one connection question";
    work.waiting.push({ input, messages, answer, result });
    if (work.running) return;
    work.running = true;
    void (async () => {
      await wait(startMs);
      const turn = id("turn"), said = [];
      s.turns.push({ id: turn, status: "in_progress", subagent_id: null });
      s.status = "in_progress"; s.active = now(); s.required = [];
      emit(s.id, { type: "agent.session.turn.in_progress", turn_id: turn, turn: { id: turn, subagent_id: null } });
      void signDelivery(s.id, "agent.session.in_progress")();
      while (work.waiting.length) {
        const next = work.waiting.shift();
        for (const user of next.messages) {
          user.turn_id = turn;
          s.items.push(user);
          emit(s.id, { type: "agent.session.turn.item.added", item: user });
        }
        if (next.result) {
          next.result.turn_id = turn;
          s.items.push(next.result);
          emit(s.id, { type: "agent.session.turn.item.added", item: next.result });
        }
        for (const item of reply(s, next.input, next.answer, turn).items) {
          if (item.type === "message") {
            emit(s.id, { type: "agent.session.turn.item.added", item: { ...item, status: "in_progress", content: [] } });
            for (const piece of item.content[0].text.split(/(?<= )/)) {
              emit(s.id, { type: "agent.session.turn.output_text.delta", turn_id: turn, item_id: item.id, content_index: 0, delta: piece });
              await wait(pieceMs);
            }
            emit(s.id, { type: "agent.session.turn.output_text.done", turn_id: turn, item_id: item.id, content_index: 0, text: item.content[0].text });
          }
          emit(s.id, { type: "agent.session.turn.item.done", item });
          said.push(item);
        }
      }
      s.items.push(...said);
      Object.assign(s.turns.find((value) => value.id === turn), { status: "completed" });
      s.status = "idle"; s.active = now(); work.running = false; work.finished++;
      emit(s.id, { type: "agent.session.turn.completed", turn: { id: turn, status: "completed", subagent_id: null, error: null } });
      emit(s.id, { type: "agent.session.idle" });
      void signDelivery(s.id, "agent.session.idle")();
    })();
  }

  const handler = async (req, res, url) => {
    const p = url.pathname.replace(/^\/v1/, "");
    const body = req.method === "GET" || req.method === "DELETE" ? {} : await new Promise((resolve) => { let s = ""; req.on("data", (c) => s += c); req.on("end", () => resolve(s ? JSON.parse(s) : {})); });
    const send = (status, value) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
    const list = (data) => send(200, { object: "list", data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null });
    if (p === "/fixture/reconnect-proof" && req.method === "GET") {
      const proof = reconnectProofs.get(url.searchParams.get("label"));
      return proof ? send(200, proof) : send(404, { error: "Unknown fixture replay" });
    }
    if (p === "/fixture/history" && req.method === "GET" && url.searchParams.has("activity")) {
      return send(200, { sessionPages, itemPages, observers: subscribers.get(url.searchParams.get("id"))?.size ?? 0 });
    }
    if (p === "/fixture/one-connection" && req.method === "GET") {
      const { inputs, finished } = sessions.get(url.searchParams.get("id"))?.asOpenAI ?? {};
      return send(200, { inputs, finished, observers: subscribers.get(url.searchParams.get("id"))?.size ?? 0 });
    }
    // A finished turn's cost in whole cents, as the provider reports it, with its signed idle event.
    if (p === "/fixture/spend" && req.method === "POST") {
      const session = sessions.get(body.id);
      if (!session) return send(404, { error: "No such session" });
      session.spent = body.cents;
      return send(200, { status: (await signDelivery(body.id, "agent.session.idle")()).status, limit: session.limit ?? null });
    }
    if (p === "/fixture/history" && req.method === "POST" && body.completedWhileAway) {
      const session = sessions.get(body.id);
      if (!session?.historyProof || session.status !== "idle" || subscribers.get(body.id)?.size)
        return send(409, { error: "Expected a parked supplier conversation" });
      const turn = id("turn");
      // A new native result in the same timestamp second. No input, client
      // stream or Supabase socket. Deliver the very same signed event twice.
      session.turns.push({ id: turn, status: "completed", subagent_id: null });
      if (body.lostDelivery) {
        session.active = Math.max(session.active + 1, now());
        session.items.push(text(turn, "assistant", "Supplier moved delivery to Sunday.", "final_answer"));
        return send(204);
      }
      session.items.push(text(turn, "assistant", "Supplier confirmed Saturday delivery.", "final_answer"));
      const deliver = signDelivery(body.id, "agent.session.idle");
      return send(200, [(await deliver()).status, (await deliver()).status]);
    }
    if (p === "/fixture/history" && req.method === "POST") {
      const session = sessions.get(body.id);
      if (!session || session.historyProof || session.status !== "idle") return send(409, { error: "Expected one settled fixture conversation" });
      const archived = Array.from({ length: 80 }, (_, index) => {
        const turn = id("turn");
        return { turn: { id: turn, status: "completed", subagent_id: null }, items: [
          text(turn, "user", `Archived supplier check ${index}`),
          text(turn, "assistant", `Archived supplier confirmation ${index}. ${"Supplier paperwork is filed. ".repeat(64)}`, "final_answer"),
        ] };
      });
      session.turns.unshift(...archived.map(entry => entry.turn));
      session.items.unshift(...archived.flatMap(entry => entry.items));
      session.historyProof = [];
      return send(204);
    }
    if (p === "/fixture/history" && req.method === "GET") {
      const proof = sessions.get(url.searchParams.get("id"))?.historyProof;
      return proof ? send(200, proof) : send(404, { error: "Missing history fixture" });
    }
    let m;
    const matchesMetadata = (value) => [...url.searchParams].filter(([k]) => k.startsWith("metadata["))
      .every(([k, v]) => value.metadata?.[k.slice(9, -1)] === v);
    if ((m = p.match(/^\/agents\/(memory_stores|history_stores)(?:\/([^/]+))?(?:\/notes(?:\/([^/]+))?)?$/))) {
      const stores = m[1] === "memory_stores" ? memoryStores : historyStores;
      if (!m[2] && req.method === "POST") {
        const store = { ...body, id: id(m[1] === "memory_stores" ? "memstore" : "histstore"), created_at: now(), notes: new Map() };
        stores.set(store.id, store);
        return send(200, store);
      }
      if (!m[2] && req.method === "GET") return list([...stores.values()].filter(matchesMetadata));
      const store = stores.get(m[2]);
      if (!store) return send(404, { error: { message: "Missing native learning store" } });
      if (!p.includes("/notes")) return send(200, store);
      if (!m[3]) {
        if (req.method === "POST") {
          const note = { ...body, id: id("note"), revision: 1, created_at: now(), updated_at: now() };
          store.notes.set(note.id, note); return send(200, note);
        }
        return list([...store.notes.values()].map(({content,...note}) => note));
      }
      const note = store.notes.get(m[3]);
      if (!note) return send(404, { error: { message: "Missing native note" } });
      if (req.method === "GET") return send(200, note);
      if (Number(req.method === "DELETE" ? url.searchParams.get("expected_revision") : body.expected_revision) !== note.revision)
        return send(409, {error:{message:"Stale native note revision"}});
      if (req.method === "DELETE") { store.notes.delete(note.id); return send(200,{id:note.id,deleted:true}); }
      if (req.method === "POST") { note.content=body.content; note.revision++; note.updated_at=now(); return send(200,note); }
    }
    if (p === "/vaults" && req.method === "POST") {
      const vault = { id: id("vault"), object: "vault", ...body }; vaults.set(vault.id, vault); return send(200, vault);
    }
    if (p === "/vaults" && req.method === "GET") return list([...vaults.values()].filter(matchesMetadata));
    if ((m = p.match(/^\/vaults\/(vault_[a-f0-9]+)\/credentials$/))) {
      if (!vaults.has(m[1])) return send(404, { error: { message: "Missing Vault" } });
      if (req.method === "POST") {
        const credential = { id: id("cred"), vault_id: m[1], ...body };
        credentials.set(credential.id, credential);
        const { token, ...auth } = credential.auth; return send(200, { ...credential, auth });
      }
      return list([...credentials.values()].filter(c => c.vault_id === m[1] && matchesMetadata(c)).map(c => {
        const { token, ...auth } = c.auth; return { ...c, auth };
      }));
    }
    if ((m = p.match(/^\/vaults\/(vault_[a-f0-9]+)$/)) && req.method === "DELETE") {
      vaults.delete(m[1]); for (const c of credentials.values()) if (c.vault_id === m[1]) credentials.delete(c.id);
      return send(200, { id: m[1], deleted: true });
    }
    if (p === "/agents" && req.method === "POST") { const a = { id: id("agent"), object: "agent", ...body }; agents.set(a.id, a); return send(200, a); }
    if ((m = p.match(/^\/agents\/(agent_[a-f0-9]+)$/))) { const a = agents.get(m[1]); if (!a) return send(404, { error: { message: "No agent" } }); Object.assign(a, body); return send(200, a); }
    // OpenAI's hosted environment is retired here: the café computer (business MCP) is the only computer.
    if (p.startsWith("/agents/environments")) return send(400, { error: { message: "Hosted environments are not used" } });
    if (p === "/agents/sessions" && req.method === "POST") {
      const s = { id: id("sess"), limit: body.spend_control?.limit, agentId: body.agent_id, model: body.agent?.model ?? agents.get(body.agent_id)?.model, vaultIds: body.vault_ids ?? [], metadata: body.metadata ?? {}, tools: body.agent?.tools ?? agents.get(body.agent_id)?.tools ?? [], created: now(), active: now(), status: "idle", items: [], turns: [] };
      const mcp = s.tools.find(t => t.type === "mcp" && t.server_label === "aicafe");
      const credential = credentials.get(mcp?.credential_id);
      if (mcp?.transport.authorization || !credential || !s.vaultIds.includes(credential.vault_id) ||
          credential.auth.mcp_server_url !== mcp.transport.server_url ||
          credential.metadata.employee_id !== s.metadata.employee_id ||
          credential.metadata.business_id !== s.metadata.business_id) {
        return send(400, { error: { message: "MCP credentials must come from the scoped session Vault" } });
      }
      // The café computer (business MCP computer and shell tools) is the only computer: no provider computer,
      // no hosted environment, no hosted task delegate. The provider requires input without an environment.
      if (s.tools.some(t=>t.type==="computer_use"||t.name==="run_hosted_task"))
        return send(400,{error:{message:"Expected no provider computer or hosted task"}});
      if (body.environment?.type!=="none" || Object.keys(body.environment).length!==1 || body.input==null || body.input==="")
        return send(400,{error:{message:"Expected an environment-free session with its initial input"}});
      const memory = s.tools.filter(tool => tool.type === "memory");
      const history = s.tools.filter(tool => tool.type === "history");
      const scope = s.metadata.aicafe_learning_scope;
      const memoryMeta = memoryStores.get(memory[0]?.store_id)?.metadata;
      const historyMeta = historyStores.get(history[0]?.store_id)?.metadata;
      // Every session carries the employee's own memory ("private" identity) and
      // its own history (per-employee "cafe"-labelled identity); never a business-wide store.
      if (memory.length !== 1 || history.length !== 1 || scope !== "employee" || memory[0].instructions ||
          memoryMeta?.business_id !== s.metadata.business_id || memoryMeta?.scope !== "private" ||
          memoryMeta?.employee_id !== s.metadata.employee_id ||
          historyMeta?.business_id !== s.metadata.business_id || historyMeta?.employee_id !== s.metadata.employee_id || historyMeta?.scope !== "cafe")
        return send(400, {error:{message:"Expected scoped native memory and history"}});
      s.instructions = body.agent?.instructions;
      sessions.set(s.id, s);
      const messages = typeof body.input === "string"
        ? [userInput("t0", body.input)]
        : (body.input ?? []).map(message => userInput("t0", message.content));
      const input = inputText(messages);
      if (started(s, input)) { startAsOpenAI(s, input, messages); return send(200, sessionView(s)); }
      s.turns.push({ id: "t0", status: "completed", subagent_id: null });
      const proactive = s.metadata.kind === "work";
      if (!proactive) s.items.push(...messages);
      completeTurn(s, input, { stream: false });
      if (!proactive) for (const message of messages) message.turn_id = s.turns.at(-1).id;
      return send(200, sessionView(s));
    }
    if (p === "/agents/sessions" && req.method === "GET") {
      sessionPages++;
      const filters = [...url.searchParams].filter(([k]) => k.startsWith("metadata[")).map(([k, v]) => [k.slice(9, -1), v]);
      const matches = [...sessions.values()].filter((s) => (!url.searchParams.get("agent_id") || s.agentId === url.searchParams.get("agent_id")) && filters.every(([k, v]) => s.metadata[k] === v));
      const after = url.searchParams.get("after");
      const start = after ? matches.findIndex((s) => s.id === after) + 1 : 0;
      const limit = Number(url.searchParams.get("limit")) || matches.length || 1;
      const data = matches.slice(start, start + limit).map(sessionView);
      return send(200, { object: "list", data, has_more: start + limit < matches.length, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null });
    }
    if ((m = p.match(/^\/agents\/sessions\/(sess_[a-f0-9]+)(?:\/(.*))?$/))) {
      const s = sessions.get(m[1]);
      if (!s) return send(404, { error: { message: "No such session" } });
      const rest = m[2] ?? "";
      if (!rest && req.method === "GET") return send(200, sessionView(s));
      if (!rest && req.method === "POST") { if (body.spend_control) s.limit = body.spend_control.limit; if (body.agent?.tools) s.tools = body.agent.tools; if (body.agent?.model) s.model = body.agent.model; if (body.metadata) s.metadata = body.metadata; return send(200, sessionView(s)); }
      if (!rest && req.method === "DELETE") { sessions.delete(s.id); return send(200, { id: s.id, deleted: true, object: "agent.session.deleted" }); }
      if (rest === "items") {
        itemPages++;
        const descending = url.searchParams.get("order") === "desc";
        const limit = Number(url.searchParams.get("limit")) || 100;
        const proof = s.activeReconnectProof;
        if (proof?.disconnected && proof.renewedSubscriptions && subscribers.get(s.id)?.size) {
          if (proof.completed) proof.settledReads++;
          else if (descending && limit !== 32) proof.progressReads++;
          else {
            proof.snapshotReads++;
            if (!s.items.some(item => item.id === proof.itemId)) proof.missingSnapshotReads++;
          }
        }
        const items = descending ? [...s.items].reverse() : s.items;
        const after = url.searchParams.get("after");
        const position = after ? items.findIndex(item => item.id === after) + 1 : 0;
        if (after && !position) return send(400, { error: "Invalid native cursor" });
        const data = items.slice(position, position + limit);
        s.historyProof?.push({ descending, after: !!after, count: data.length, bytes: Buffer.byteLength(JSON.stringify(data)) });
        return send(200, { object: "list", data, has_more: position + limit < items.length, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null });
      }
      if (rest === "turns") return list([...s.turns].reverse());
      if (rest === "artifacts") return list(s.artifacts ?? []);
      if ((m = rest.match(/^artifacts\/([^/]+)\/content$/))) {
        const file = (s.artifacts ?? []).find((a) => a.id === m[1]);
        if (!file) return send(404, { error: { message: "No artifact" } });
        res.writeHead(200, { "Content-Type": "application/octet-stream" }); return res.end(file.content);
      }
      if (rest === "events" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
        res.write(": connected\n\n");
        if (!subscribers.has(s.id)) subscribers.set(s.id, new Set());
        subscribers.get(s.id).add(res);
        req.on("close", () => subscribers.get(s.id)?.delete(res));
        const proof = s.activeReconnectProof;
        if (proof?.disconnected && !proof.completed) proof.renewedSubscriptions++;
        const resume = s.reconnectProof;
        if (resume) {
          delete s.reconnectProof;
          resume();
        }
        return;
      }
      if (rest === "events" && req.method === "POST") {
        const nativeKey=req.headers["idempotency-key"];
        if(nativeKey&&s.handoffKeys?.has(nativeKey))return send(200,{object:"list",data:[]});
        for (const event of body.events ?? []) {
          if (event.type === "agent.session.input.cancel") {
            const turn = s.turns.at(-1);
            if (["in_progress", "waiting"].includes(turn?.status)) {
              turn.status = "cancelled";
              emit(s.id, { type: "agent.session.turn.cancelled", turn });
            }
            s.status = "idle"; s.required = []; s.holdOpen = false; emit(s.id, { type: "agent.session.idle" });
            continue;
          }
          if (event.type === "agent.session.input.mcp_approval_request_result") {
            const asked = (s.required ?? []).find((action) => action.request_id === event.request_id);
            if (!asked) return send(400, { error: { message: "No such approval request" } });
            s.required = [];
            s.turns.at(-1).status = "completed";
            completeTurn(s, "", { stream: true, answer: { approval: event.response?.decision, tool: asked.request.name } });
            continue;
          }
          if (event.type === "agent.session.input.tool_result") {
            // The owner answered a `prompt_user` call: record its native result, then the employee continues.
            const call = s.items.find((item) => item.type === "function_call" && item.call_id === event.call_id && item.turn_id === event.turn_id)
              ?? (s.onBrowserTurn && s.required?.find(action => action.type === "function_call" && action.name === "request_desktop_handoff"
                && action.call_id === event.call_id && action.turn_id === event.turn_id));
            if (!call || !asyncCall(s, call) && (s.turns.at(-1)?.id !== event.turn_id || !["in_progress", "waiting"].includes(s.turns.at(-1)?.status))) {
              return send(409, { error: { message: "No pending function call" } });
            }
            if (s.items.some((item) => item.type === "function_call_output" && item.call_id === event.call_id)) continue;
            // As in OpenAI, a result for an async call whose turn has ended is recorded in the turn it starts.
            const late = asyncCall(s, call) && !(s.turns.at(-1)?.id === event.turn_id && ["in_progress", "waiting"].includes(s.turns.at(-1)?.status));
            const output = JSON.parse(event.output);
            const result = { type: "function_call_output", id: id("fco"), call_id: event.call_id, turn_id: event.turn_id, status: "completed", error: null, output: event.output };
            if (started(s)) {
              s.required = (s.required ?? []).filter(action => action.call_id !== event.call_id);
              startAsOpenAI(s, "", [], { callId: event.call_id, output }, result);
              continue;
            }
            s.items.push(result);
            s.required = (s.required ?? []).filter(action => action.call_id !== event.call_id);
            if (s.onBrowserTurn && call.name === "request_desktop_handoff") {
              s.onBrowserTurn({ result, emit, sessionView });
              continue;
            }
            if(["preview_widget","document_draft","update_document_draft"].includes(call.name)){emit(s.id,{type:"agent.session.turn.item.added",item:result});continue;}
            completeTurn(s, "", { stream: true, answer: { callId: event.call_id, output } });
            if (late) result.turn_id = s.turns.at(-1).id;
            continue;
          }
          const messages = (event.input ?? []).map(message => userInput("pending", message.content));
          const input = inputText(messages);
          if (s.onBrowserTurn) {
            s.onBrowserTurn({ input, messages, emit, sessionView });
            continue;
          }
          if (input.startsWith("UI native reconnect proof ")) {
            const label = input.slice("UI native reconnect proof ".length);
            const proof = reconnectProofs.get(label) ?? { inputs: 0, initialSubscriptions: 0, disconnected: false, renewedSubscriptions: 0, snapshotReads: 0, missingSnapshotReads: 0, progressReads: 0, correctionEmitted: false, terminalTextEvents: 0, completed: false, settledReads: 0 };
            proof.inputs++;
            reconnectProofs.set(label, proof);
          }
          const key = req.headers["idempotency-key"];
          if (key && s.keys?.has(key)) continue;
          (s.keys ??= new Set()).add(key);
          if (started(s, input)) { startAsOpenAI(s, input, messages); continue; }
          completeTurn(s, input, { stream: true });
          for (const user of messages) {
            user.turn_id = s.turns.at(-1)?.id ?? user.turn_id;
            s.items.push(user);
            emit(s.id, { type: "agent.session.turn.item.added", item: user });
            emit(s.id, { type: "agent.session.turn.item.done", item: user });
          }
        }
        return send(200, { object: "list", data: [] });
      }
    }
    if (p === "/agents/automations" && req.method === "GET") {
      const sessionId = url.searchParams.get("session_id");
      return list([...automations.values()].filter((a) => !sessionId || a.target.session_id === sessionId));
    }
    if ((m = p.match(/^\/agents\/automations\/(auto_[a-f0-9]+)\/invocations$/)) && req.method === "GET") {
      const a = automations.get(m[1]);
      if (!a) return send(404, { error: { message: "No automation" } });
      // Recorded native delivery only; it does not establish a business result.
      return list([{ id: "invocation_" + a.id, automation_id: a.id, session_id: a.target.session_id, status: "completed",
        created_at: now(), scheduled_at: a.run_at ?? now(), source: { type: "automation", automation: a } }]);
    }
    if ((m = p.match(/^\/agents\/automations\/(auto_[a-f0-9]+)(?:\/(pause|resume))?$/))) {
      const a = automations.get(m[1]);
      if (!a) return send(404, { error: { message: "No automation" } });
      if (req.method === "DELETE") { automations.delete(a.id); return send(200, { id: a.id, deleted: true, object: "agent.automation.deleted" }); }
      if (m[2] === "pause") a.status = "paused";
      if (m[2] === "resume") a.status = "active";
      if (req.method === "POST" && !m[2]) Object.assign(a, body);
      return send(200, a);
    }
    if (p === "/agents/automations" && req.method === "POST") {
      const a = { id: id("auto"), object: "agent.automation", created_at: now(), created_by: { type: "developer" }, metadata: {}, status: "active", ...body };
      automations.set(a.id, a);
      return send(200, a);
    }
    send(404, { error: { message: "Emulator route not implemented: " + req.method + " " + p } });
  };
  return { handler, sessions, automations, agents, vaults, credentials, memoryStores, historyStores,
    signDelivery,
    loseNextEnvironmentAck:()=>{loseEnvironmentAcknowledgement=true;},
    setWebhook:(url,secret)=>{webhook={url,secret};} };
}

async function startAgents() {
  const port = await freePort();
  const api = emulator();
  const server = http.createServer((req, res) => {
    api.handler(req, res, new URL(req.url, "http://fixture")).catch((error) => { res.writeHead(500); res.end(String(error)); });
  });
  // A client may reuse its connection at any time: closing idle ones after Node's default five seconds resets that request.
  server.keepAliveTimeout = 0;
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${port}/v1`, api, stop: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); } };
}

/* ---------------- application ---------------- */
async function startApp({ port, build = true } = {}) {
  const pg = await startPostgres();
  const supabase = await startSupabase(pg.db);
  const agents = await startAgents();
  const appPort = port ?? await freePort();
  const webhookSecret="whsec_"+Buffer.from("fixture-native-webhook-secret-32bytes").toString("base64");
  const env = {
    ...process.env,
    OPENAI_WEBHOOK_SECRET: webhookSecret,
    CRON_SECRET: "fixture-cron-secret",
    COMPOSIO_API_KEY: "isolated-fixture-only",
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_SUPABASE_URL: supabase.url,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-anon-key",
    SUPABASE_SERVICE_ROLE: serviceRole,
    CAFE_BUSINESS_ID: businessId,
    OPENAI_API_KEY: "fixture-key",
    NVIDIA_TTS_ENDPOINT: "https://speech.fixture.test/v1/audio/synthesize_online",
    DOTWAVE_API_KEY: "fixture-key",
    NVIDIA_API_KEY: "fixture-key",
    OPENAI_BASE_URL: agents.url,
    OPENAI_AGENT_MODEL: "gpt-6-luna",
     AICAFE_MCP_URL: "https://mcp.fixture.test/api/employee-mcp",
    AICAFE_WORKFORCE_DATABASE_URL: pg.app,
    AICAFE_EMPLOYEE_GRANT_SECRET: "fixture-grant-secret-0123456789",
  };
  const next = path.join(root, "node_modules/next/dist/bin/next");
  if (build) {
    try {
      execFileSync(process.execPath, [next, "build"], { cwd: root, env, stdio: "inherit" });
    } catch (error) {
      console.error("Owner-app build failed: exit=" + String(error.status) + ", signal=" + String(error.signal));
      // A failed build never returns a fixture handle to the test teardown.
      // Release each already-started local service even if another cleanup fails.
      for (const service of [agents, supabase, pg]) {
        try { await service.stop(); } catch (cleanupError) {
          console.error("Fixture cleanup failed: " + cleanupError.message);
        }
      }
      throw error;
    }
  }
  const server = spawn(process.execPath, [next, "start", "-p", String(appPort), "-H", "127.0.0.1"], { cwd: root, env, stdio: process.env.FIXTURE_VERBOSE ? "inherit" : "ignore" });
  const url = `http://127.0.0.1:${appPort}`;
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(url)).ok) break; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  agents.api.setWebhook(url+"/api/managed-lifecycle/openai",webhookSecret);
  return {
    url, ownerEmail, ownerPassword, pg, supabase, agents,
    async stop() { server.kill("SIGTERM"); await agents.stop(); await supabase.stop(); await pg.stop(); },
  };
}

/** Seeds the workspace through the application's own owner API. */
async function seed(app) {
  const login = await fetch(app.supabase.url + "/auth/v1/token?grant_type=password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: ownerEmail, password: ownerPassword }) });
  const { access_token: bearer } = await login.json();
  const call = async (p, init = {}) => {
    const r = await fetch(app.url + p, { ...init, headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" } });
    if (!r.ok) throw new Error(`${init.method ?? "GET"} ${p} -> ${r.status} ${await r.text()}`);
    return r.status === 204 ? null : r.json();
  };
  await call("/api/workforce/initialize", { method: "POST" });
  const { employees } = await call("/api/workforce");
  const ids = Object.fromEntries(employees.map((employee) => [employee.name, employee.id]));
  if (Object.keys(ids).sort().join(",") !== "Alex,Leo,Luna,Maya,Olivia" || employees.some((employee) => employee.state !== "active" || !employee.conversationId)) throw new Error("Starter workforce did not initialize native standing work");
  await call("/api/workforce/initialize", { method: "POST" });
  const repeated = (await call("/api/workforce")).employees;
  if (repeated.length !== employees.length || repeated.some((employee) => ids[employee.name] !== employee.id)) throw new Error("Starter workforce was duplicated on retry");
  if (app.agents.api.agents.size !== employees.length) throw new Error("Starter workforce native identity count changed on retry");
  if (app.agents.api.vaults.size !== employees.length || app.agents.api.credentials.size !== employees.length) throw new Error("Starter workforce native credentials were missing or duplicated");
  const standing = [...app.agents.api.sessions.values()].filter(s => s.metadata.kind === "work");
  if (standing.length !== employees.length || employees.some(employee =>
    !standing.some(s => s.metadata.employee_id === employee.id && s.instructions?.includes("Café professional guidance")))) {
    throw new Error("Every starter employee's standing work must carry the café professional guidance");
  }
  console.log("Recorded workforce: all five independent standing sessions carry the café professional guidance");
  // Starter reservations share a transaction timestamp; UUID ordering is not
  // the order assumed by the shared decision journeys. Give fixture employees
  // explicit creation times, without changing the product's decision ordering.
  for (const [index, name] of ["Luna", "Leo", "Olivia", "Maya", "Alex"].entries()) {
    await app.pg.db.query("update aicafe_workforce.employees set created_at = $1 where id = $2",
      [new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString(), ids[name]]);
  }
  const { ownerConversations } = require("./app-fixture-script.cjs");
  for (const c of ownerConversations) {
    await call(`/api/workforce/${ids[c.employee]}/conversations`, { method: "POST", body: JSON.stringify({ requestId: crypto.randomUUID(), title: c.title, input: c.input }) });
  }
  // Seed provider-owned fixture notes through the actual SDK, not Supabase.
  const OpenAI = require("openai").default;
  const sdk = new OpenAI({apiKey:"fixture-key",baseURL:app.agents.url,maxRetries:0});
  // Each employee's own native memory holds its notes; there is no business-wide memory store.
  const leoMemory = [...app.agents.api.memoryStores.values()].find(store => store.metadata.scope === "private" && store.metadata.business_id === businessId && store.metadata.employee_id === ids.Leo);
  if (!leoMemory) throw Error("Leo's own native memory was not attached");
  if ([...app.agents.api.memoryStores.values()].some(store => store.metadata.scope === "cafe")) throw Error("No business-wide memory store may be created");
  for (const [path,content] of [["sales.md","Count card tips separately from sales"],["banking.md","Bank deposits land two working days after Square payouts"]])
    await sdk.beta.agents.memoryStores.notes.create(leoMemory.id,{path,content});
  const {rows:[legacy]}=await app.pg.db.query("select count(*)::int as total from aicafe_workforce.lessons");
  if (legacy.total !== 0) throw Error("Native owner journey must not write Supabase lessons");
  // Some work is still running when the owner opens the app.
  for (const s of app.agents.api.sessions.values()) {
    if (s.agentId && app.agents.api.agents.get(s.agentId)?.name === "Alex" && s.metadata.kind === "work") { s.status = "in_progress"; s.holdOpen = true; }
  }
  return { bearer, ids };
}

/** Drives the deployed application handler with the SDK and the native session’s Vault-backed fixture credential. */
async function verifyEmployeeMcp(app) {
  const assert = require("node:assert/strict");
  const { Client } = await import("@modelcontextprotocol/client");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
  const deniedViews = ["aicafe_records.external_records", "aicafe_records.external_record_changes"];
  for (const relation of deniedViews) {
    const { rows: [row] } = await app.pg.db.query("select to_regclass($1) is not null as present", [relation]);
    assert.equal(row.present, true, "The negative probe must target an existing synthetic view");
  }
  const credentials = [...app.agents.api.credentials.values()];
  assert.equal(credentials.length, 5, "The emulator received five employee credentials");
  for (const { auth: { token } } of credentials) {
    assert.ok(token);
    const client = new Client({ name: "owner-app-fixture", version: "1.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL("/api/employee-mcp", app.url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }));
      const { tools } = await client.listTools();
      assert.ok(tools.some(tool => tool.name === "employee_profile"));
      assert.ok(!tools.some(tool => tool.name === "query_business"));
      assert.ok(!tools.some(tool => tool.name === "edit_widget"), "Legacy unbound MCP transport must not advertise stateful edits");
      for (const name of ["employee_lessons","remember_lesson","revise_lesson","private_notes"])
        assert.ok(!tools.some(tool => tool.name === name), "Legacy AI memory tool must not be exposed: "+name);
      for (const name of ["employee_profile"]) {
        const result = await client.callTool({ name, arguments: {} });
        assert.equal(result.isError ?? false, false, `Authorized ${name} must be available`);
      }
      for (const relation of deniedViews) {
        await assert.rejects(client.callTool({ name: "query_business", arguments: {
          sql: `select 1 from ${relation} limit 1`,
        } }), /Tool query_business not found/, `Employee MCP allowed ${relation}`);
      }
    } finally {
      await client.close();
    }
  }
  // Use the actual native session-create header and Vault credential captured by
  // the emulator. Exercise the real application route, grant, receipt, provider
  // history retrieval, official MCP transport and upstream executor together.
  const scopedSessions=[...app.agents.api.sessions.values()].filter(s=>s.metadata.kind==="work").slice(0,2);
  assert.equal(scopedSessions.length,2);
  const clients=[];
  const savedHistories=scopedSessions.map(s=>s.items.slice());
  try {
    for(const s of scopedSessions) {
      const tool=s.tools.find(t=>t.type==="mcp"&&t.server_label==="aicafe");
      const credential=app.agents.api.credentials.get(tool.credential_id);
      assert.ok(tool.transport.headers?.["x-aicafe-presentation-scope"]);
      const client=new Client({name:"native-presentation-fixture",version:"1.0.0"});
      clients.push(client);
      await client.connect(new StreamableHTTPClientTransport(new URL("/api/employee-mcp",app.url),{
        requestInit:{headers:{...tool.transport.headers,Authorization:"Bearer "+credential.auth.token}}
      }));
      assert.ok((await client.listTools()).tools.some(t=>t.name==="edit_widget"));
    }
    const execute=async(index,name,args)=>{
      const s=scopedSessions[index];
      const output=await clients[index].callTool({name,arguments:args});
      assert.equal(output.isError??false,false);
      s.items.push({type:"mcp_call",id:"mcp_"+crypto.randomUUID().replaceAll("-",""),turn_id:s.turns.at(-1).id,server_label:"aicafe",status:"completed",name,arguments:JSON.stringify(args),output:JSON.stringify(output),error:null});
      return JSON.parse(output.content[0].text);
    };
    const title="fixture_same_title";
    assert.equal((await execute(0,"show_widget",{title,widget_code:"<p>First scope</p>"})).version,1);
    assert.equal((await execute(1,"show_widget",{title,widget_code:"<p>Second scope</p>"})).version,1);
    assert.equal((await execute(1,"edit_widget",{title,edits:[{old_string:"First scope",new_string:"Forbidden cross-thread edit"}]})).ok,false);
    assert.equal((await execute(0,"edit_widget",{title,edits:[{old_string:"First scope",new_string:"First scope updated"}]})).version,2);
    const spec={root:"fact",elements:{fact:{type:"Fact",props:{label:"Stock",value:"10"}}}};
    assert.equal((await execute(0,"render_spec",{title,spec})).version,1);
    assert.equal((await execute(0,"render_spec",{title,patches:JSON.stringify({op:"replace",path:"/elements/fact/props/value",value:"15"})})).version,2);
    console.log("Native presentation MCP: real app route, separate session scopes, widget edit and spec patch passed");
  } finally {
    for(const client of clients) await client.close();
    // These are disposable provider fixture items, not production records.
    for(const [index,s] of scopedSessions.entries()) s.items=savedHistories[index];
  }
}

module.exports = { startApp, seed, verifyEmployeeMcp, adminEmail, ownerEmail, ownerPassword, businessId };

if (require.main === module) {
  (async () => {
    const app = await startApp({ port: Number(process.env.PORT) || 3100, build: process.env.SKIP_BUILD !== "1" });
    await seed(app);
    console.log("AI Cafe fixture ready at " + app.url + " — sign in as " + ownerEmail + " / " + ownerPassword);
    const stop = () => app.stop().then(() => process.exit(0));
    process.on("SIGINT", stop); process.on("SIGTERM", stop);
  })().catch((error) => { console.error(error); process.exit(1); });
}
