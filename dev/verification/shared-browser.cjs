// Run with the development kit's Playwright on NODE_PATH. All services use loopback.
const assert = require("node:assert/strict");
const { createHmac, randomBytes, randomUUID } = require("node:crypto");
const { createServer } = require("node:http");

// Only in the fixture's Next.js child. The Vercel SDK derives the HTTPS domain
// from the subdomain returned by our local provider, even with a local API URL.
if (process.env.AICAFE_FIXTURE_BROWSER) {
  const endpoint = process.env.AICAFE_FIXTURE_BROWSER;
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
  const original = global.fetch;
  global.fetch = (url, options) => original(String(url) === "https://sb-fixture.vercel.run" ? endpoint : url, options);
} else if (require.main === module) {
  run().catch(error => { console.error(error); process.exitCode = 1; });
}

async function listen(server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

async function run() {
  const shots = process.env.AICAFE_SHOTS;
  const { chromium } = require("playwright");
  const { Client, StreamableHTTPClientTransport } = require("@modelcontextprotocol/client");
  const { startApp, seed, ownerEmail, ownerPassword, businessId } = require("./app-fixture.cjs");
  const { desktopController, desktopServer } = await import("../../src/integration/desktop/browser.mjs");
  const site = "https://shop.example";
  const relay = "https://sb-relay.vercel.run";
  const launch = { executablePath: process.env.AICAFE_CHROMIUM || undefined };
  const browser = await chromium.launch(launch);
  // The dummy shop, served locally. A cookie it sets stands for a sign-in.
  const serveShop = async request => {
    const signed = (await request.request().headerValue("cookie") ?? "").includes("signed=yes");
    await request.fulfill({ contentType: "text/html", body:
      '<style>body{font:36px system-ui;margin:70px}input,button{font:inherit;padding:16px}</style>' +
      (signed ? `<h1>Welcome back</h1><button onclick="document.body.innerText='Order checked. Invoice INV-5419. 12 cartons for $48.'">Check order</button>` :
        `<h1>Sign in</h1><input type=password><button onclick="if(document.querySelector('input').value==='dummy-123'){document.cookie='signed=yes; Secure';location.reload()}">Sign in</button>`) });
  };
  // The café computer stands in as two Chromium contexts sharing one profile (its storage state): the employee's
  // Chrome, driven by the production controller, and the owner's clean screen. Each screen has its own relay,
  // so switching screens ends every pass of the other. The log proves the owner's control pass comes only
  // from the owner's relay, after the employee's relay (and its watch passes) ended.
  const grantLog = [];
  let grantId = 0, profile, employeeContext, ownerContext;
  const machine = {
    relay: { base: "employee", token: "employee-relay" },
    async employee() {
      const next = await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState: profile });
      const route = next.route.bind(next), close = next.close.bind(next);
      // Registered after the controller's own routes, so the shop is fulfilled locally.
      next.route = async (...args) => { await route(...args); if (args[0] === "**/*") await route(site + "/**", serveShop); };
      next.close = async () => { profile = await next.storageState(); return close(); };
      return employeeContext = next;
    },
    async toOwner(url) {
      grantLog.push(["relay-down", "employee"]);
      ownerContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState: profile });
      await ownerContext.route(site + "/**", serveShop);
      await (await ownerContext.newPage()).goto(url ?? "about:blank");
      return { base: "owner", token: "owner-relay" };
    },
    async toEmployee() {
      grantLog.push(["relay-down", "owner"]);
      profile = await ownerContext.storageState();
      await ownerContext.close();
      ownerContext = undefined;
      return { base: "employee", token: "employee-relay" };
    },
    async stop() {},
  };
  // Screen Relay's screenshot and input on the employee's screen: positions arrive as fractions of the screen.
  const screenPage = () => employeeContext.pages().at(-1);
  const connect = ({ base }) => ({
    grants: {
      async mint(scope, ttl) {
        const grant = { id: String(++grantId), token: randomBytes(32).toString("hex"), scope, expiresAt: Date.now() + ttl * 1000 };
        grantLog.push(["mint", grant.id, scope, base]);
        return grant;
      },
      async revoke(id) { grantLog.push(["revoke", id]); },
    },
    screen: {
      screenshot: async () => await screenPage().screenshot({ type: "png" }),
      click: async (x, y, options) => await screenPage().mouse.click(x * 1280, y * 800, options),
      scroll: async (x, y, { dx, dy }) => { await screenPage().mouse.move(x * 1280, y * 800); await screenPage().mouse.wheel(dx * 100, dy * 100); },
      type: async text => await screenPage().keyboard.insertText(text),
      key: async (...keys) => { for (const key of keys) await screenPage().keyboard.press(key.replace(/\bctrl\b/i, "Control")); },
    },
  });
  const control = await desktopController(machine, connect);
  let worker, ui, app, gatewayUrl;
  const gateway = createServer((req, res) => worker ? worker.emit("request", req, res) : res.writeHead(503).end());
  const api = createServer((req, res) => {
    const name = new URL(req.url, "http://local").pathname.split("/").at(-1);
    const networkPolicy = { mode: "allow-all" };
    const common = { createdAt: Date.now(), updatedAt: Date.now(), status: "running", networkPolicy };
    const session = { ...common, id: "sbx_fake", memory: 4096, vcpus: 2, timeout: 900000, cwd: "/workspace", requestedAt: Date.now(), region: "iad1" };
    const token = createHmac("sha256", "fixture-grant-secret-0123456789")
      .update(JSON.stringify(["browser-worker", name, session.id])).digest("hex");
    worker ??= desktopServer(control, token);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      session, sandbox: { ...common, name, persistent: true, currentSessionId: session.id },
      routes: [{ port: 8080, subdomain: "sb-relay", url: relay }, { port: 8081, subdomain: "sb-fixture", url: "https://sb-fixture.vercel.run" }],
    }));
  });
  const client = new Client({ name: "browser-journey", version: "1" });
  try {
    // Start the synthetic app without any ambient provider credentials.
    const allowed = new Set(["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "TMP", "TEMP", "LANG",
      "LC_ALL", "CI", "FIXTURE_SUPABASE_PORT", "SystemRoot", "WINDIR", "USERPROFILE", "AICAFE_TEST_PGMQ_SQL"]);
    for (const key of Object.keys(process.env)) if (!allowed.has(key)) delete process.env[key];
    Object.assign(process.env, {
      AICAFE_DESKTOP_ACCOUNT: businessId + ":aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      VERCEL_SANDBOX_API_URL: await listen(api), VERCEL_TOKEN: "fixture", VERCEL_TEAM_ID: "team_fixture", VERCEL_PROJECT_ID: "prj_fixture",
      AICAFE_FIXTURE_BROWSER: gatewayUrl = await listen(gateway), NODE_OPTIONS: '--require="' + __filename + '"',
    });
    app = await startApp();
    const { ids, bearer } = await seed(app);
    const { sessions, credentials } = app.agents.api;
    const session = [...sessions.values()].find(s => s.metadata.kind === "conversation" && s.metadata.employee_id === ids.Luna);
    assert(session.tools.some(t => t.name === "request_desktop_handoff" && !t.async));
    const mcp = session.tools.find(t => t.server_label === "aicafe");
    const headers = { ...mcp.transport.headers, Authorization: "Bearer " + credentials.get(mcp.credential_id).auth.token };
    await client.connect(new StreamableHTTPClientTransport(new URL("/api/employee-mcp", app.url), { requestInit: { headers } }));

    // Work sessions use the same café computer (and its sign-ins) through the business tools, and can ask the
    // owner to take over too (the request reaches the owner in Work). No session has a hosted environment.
    const scheduled = [...sessions.values()].filter(s => s.metadata.kind === "work");
    assert(scheduled.length && scheduled.every(s => s.tools.some(t => t.name === "request_desktop_handoff")));
    assert([...sessions.values()].every(s => !s.tools.some(t => t.name === "run_hosted_task" || t.type === "computer_use")));
    const counts = () => [...sessions.values()].map(s => [s.id, s.items.length, s.turns.length]);
    const before = counts();
    for (const name of ["employee_profile", "cafe_knowledge"]) {
      assert(!(await client.callTool({ name, arguments: {} })).isError, name);
    }
    assert.deepEqual(counts(), before);
    assert.equal(worker, undefined, "ordinary reads must not reach the sandbox API");

    const question = "Check my order in the shared browser and send me a screenshot.";
    const turn = { id: "turn_" + randomUUID(), status: "in_progress", subagent_id: null };
    const pending = { type: "function_call", name: "request_desktop_handoff", turn_id: turn.id, call_id: "call_handoff",
      arguments: JSON.stringify({ reason: "Sign in to check your order." }) };
    const shop = () => (ownerContext ?? employeeContext).pages().at(-1);
    const finished = Promise.withResolvers();
    // Simulate only model decisions and provider events. Each action must
    // succeed through the application's signed HTTP MCP connection.
    session.onBrowserTurn = ({ input, messages, result, emit, sessionView }) => {
      const send = event => emit(session.id, event);
      const publish = item => {
        session.items.push(item);
        send({ type: "agent.session.turn.item.done", item });
      };
      async function call(name, args) {
        const output = await client.callTool({ name, arguments: args });
        assert(!output.isError, name + ": " + JSON.stringify(output.content));
        publish({ type: "mcp_call", server_label: "aicafe", id: randomUUID(), name, status: "completed",
          turn_id: turn.id, arguments: JSON.stringify(args), output: JSON.stringify(output), error: null });
      }
      async function respond() {
        session.status = turn.status = "in_progress";
        if (!result) {
          assert.equal(input, question);
          session.turns.push(turn);
          for (const m of messages) publish({ ...m, turn_id: turn.id });
          await call("computer", { action: "open", url: site });
          // The live provider exposed the required action before publishing its item.
          session.status = "requires_action";
          turn.status = "waiting";
          session.required = [pending];
          send({ type: "agent.session.requires_action", session: sessionView(session) });
          // The waiting call also appears among the saved items, still open and without output.
          publish({ ...pending, id: randomUUID(), status: "in_progress" });
          return;
        }
        assert.equal(result.call_id, pending.call_id);
        assert.equal(result.turn_id, turn.id);
        assert.deepEqual(JSON.parse(result.output), { status: "control_returned" });
        await shop().getByText("Welcome back").waitFor();
        const button = await shop().locator("button").boundingBox();
        // The employee looks, then points in pixels of what it saw.
        await call("computer", { action: "screenshot" });
        await call("computer", { action: "click", x: Math.round(button.x + 32), y: Math.round(button.y + 25) });
        await shop().getByText("Order checked. Invoice INV-5419. 12 cartons for $48.").waitFor();
        await call("computer", { action: "screenshot", share: true });
        turn.status = "completed";
        session.status = "idle";
        send({ type: "agent.session.idle" });
        finished.resolve();
      }
      void respond().catch(error => { console.error(error); finished.resolve(error); });
    };
    ui = await chromium.launch(launch);
    const page = await ui.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(15000);
    // Screen Relay's own viewer, served by the app with its socket aimed at the VM's relay.
    const served = await fetch(app.url + "/api/desktop-viewer");
    assert.equal(served.status, 200);
    assert.match(served.headers.get("content-security-policy"), /connect-src wss:\/\/\*\.vercel\.run/);
    assert.match(served.headers.get("content-security-policy"), /frame-ancestors 'self'/);
    assert.equal(served.headers.get("cache-control"), "no-store");
    const viewerHtml = await served.text();
    assert(!viewerHtml.includes('src="viewer.js"') && viewerHtml.includes("new URL(relayOrigin)"));
    await page.goto(app.url);
    await page.locator("#email").fill(ownerEmail);
    await page.locator("#password").fill(ownerPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.locator(".conv-item", { hasText: "Ready for Saturday" }).first().click();
    const composer = page.locator(".aui-composer-root textarea");
    await composer.fill(question);
    await composer.press("Enter");
    await page.getByText("Sign in to check your order.", { exact: true }).first().waitFor();
    await page.reload();
    await page.getByText("Luna needs your help").waitFor();
    await page.getByText("Luna needs your help").scrollIntoViewIfNeeded();
    await page.screenshot({ path: shots && shots + "/handoff.png" });
    // One request, one prompt: the handoff card is the only control for it.
    // The card's own Allow and Decline answer the employee's request; no second Allow/Deny for the same call.
    assert.equal(await page.getByRole("button", { name: "Allow", exact: true }).count(), 1, "one Allow for the handoff");
    assert.equal(await page.getByRole("button", { name: "Decline", exact: true }).count(), 1, "one Decline for the handoff");
    assert.equal(await page.getByRole("button", { name: "Deny", exact: true }).count(), 0, "duplicate Allow/Deny for the handoff");
    // Take control on the request opens the Computer panel, where the computer is live.
    await page.getByRole("button", { name: "Take control", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "Computer", exact: true });
    await panel.waitFor();
    await page.getByText(/You're in control/).first().waitFor();
    // The live desktop is Screen Relay's viewer with a single-connection control pass.
    const viewer = page.locator("iframe.desktop-viewer.control");
    await viewer.waitFor();
    const hash = new URLSearchParams((await viewer.getAttribute("src")).split("#")[1]);
    assert.equal(hash.get("scope"), "control");
    assert.equal(hash.get("relay"), relay);
    assert.equal(hash.get("transport"), "ws");
    assert.match(hash.get("token"), /^[0-9a-f]{64}$/);
    const controlAt = grantLog.findIndex(([op, , scope]) => op === "mint" && scope === "control");
    assert.equal(grantLog[controlAt][3], "owner", "the control pass must come from the owner's screen");
    const down = grantLog.findIndex(([op, relay]) => op === "relay-down" && relay === "employee");
    assert(down >= 0 && down < controlAt, "a viewer pass outlived the take-over");
    assert(grantLog.slice(0, down).every(([op, , scope, relay]) => op !== "mint" || scope === "watch" && relay === "employee"));
    // No screenshot, typing box or key buttons: the owner uses the real desktop.
    assert.equal(await page.locator(".browser-screen, .browser-keys, textarea.browser-keys").count(), 0);
    // One viewer only: the live computer is in the panel, never inline in the chat as well.
    assert.equal(await page.locator("iframe.desktop-viewer").count(), 1);
    assert.equal(await panel.getByRole("button", { name: "Allow", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: /^(Larger|Smaller)$/ }).count(), 0);
    await page.screenshot({ path: shots && shots + "/control.png" });
    for (const args of [{ action: "screenshot", share: true }, { action: "click", x: 20, y: 30 }, { action: "type", text: "x" }]) {
      const denied = await client.callTool({ name: "computer", arguments: args });
      assert(denied.isError);
      assert.match(denied.content[0].text, /private control/);
    }
    // The owner's input reaches the page through Screen Relay; drive it directly here.
    await shop().locator("input").fill("dummy-123");
    await shop().locator("button").click();
    await shop().getByText("Welcome back").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole("button", { name: "Give control back to Luna" }).click();
    const result = page.getByAltText("Screenshot shared by your employee");
    await result.waitFor();
    assert.equal(await finished.promise, undefined);
    assert(!JSON.stringify(session.items).includes("dummy-123"));
    await page.reload();
    await result.waitFor();
    assert(await result.evaluate(async image => { await image.decode(); return image.naturalWidth === 1280; }));
    // Take control without a pending call, from the header's computer icon. Simulate newer completed turns
    // pushing the browser open outside the recent history window.
    const button = name => page.getByRole("button", { name, exact: true });
    const openComputer = async () => { if (!await panel.isVisible()) await button("Open computer").click(); };
    await openComputer();
    await page.locator("iframe.desktop-viewer:not(.control)").waitFor();
    await button("Take control").click();
    await page.getByText(/You're in control ·/).waitFor();
    for (let i = 0; i < 40; i++) {
      const id = "turn_" + randomUUID();
      session.turns.push({ id, status: "completed", subagent_id: null });
      session.items.push({ id: randomUUID(), type: "message", role: "assistant", phase: "final_answer",
        status: "completed", content: [{ type: "output_text", text: "Later message " + i }], turn_id: id });
    }
    await page.reload();
    await page.getByText("Later message 39", { exact: true }).first().waitFor();
    assert.equal(await result.count(), 0);
    await openComputer();
    await page.getByText("You're in control on another screen").waitFor();
    await button("Take control").click();
    await page.getByText(/You're in control ·/).waitFor();
    assert((await client.callTool({ name: "computer", arguments: { action: "screenshot" } })).isError);
    await button("Give control back to Luna").click();
    await button("Take control").waitFor();
    assert(!(await client.callTool({ name: "computer", arguments: { action: "screenshot" } })).isError);
    console.log("PASS reclaim and return after a manual takeover outside the recent window.");
    // The employee's own work session reaches the same café computer (and its sign-ins) through the same tool.
    const work = scheduled.find(s => s.metadata.employee_id === ids.Luna);
    const workMcp = work.tools.find(t => t.server_label === "aicafe");
    const workClient = new Client({ name: "browser-journey-work", version: "1" });
    await workClient.connect(new StreamableHTTPClientTransport(new URL("/api/employee-mcp", app.url), { requestInit: { headers: {
      ...workMcp.transport.headers, Authorization: "Bearer " + credentials.get(workMcp.credential_id).auth.token } } }));
    try {
      assert((await workClient.listTools()).tools.some(t => t.name === "computer"), "work session lacks the café computer");
      // The conversation used it moments ago, so the shared computer reports itself busy rather than missing.
      const busy = await workClient.callTool({ name: "computer", arguments: { action: "screenshot" } });
      assert(busy.isError && /in use in another conversation/.test(busy.content[0].text), JSON.stringify(busy.content));
    } finally { await workClient.close(); }
    console.log("PASS the employee's work session shares the café computer.");
    // Use the existing knowledge tools after verifying the result. Only the
    // redacted supplier fact belongs in another employee's new conversation.
    const fact = { id: randomUUID(), subject: "synthetic:oatcartons", topic: "Supplier case",
      lesson: "12 cartons for 48 dollars", source: "Verified test invoice INV-5419", effectiveFrom: "2026-01-01" };
    assert(!(await client.callTool({ name: "remember_cafe_knowledge", arguments: fact })).isError);
    // No employee knowledge write for the owner's separate observation.
    // Keep the private browser and its authentication out of the shared record.
    await page.getByText("Share a verified fact with the team",{exact:true}).click();
    const form=page.locator(".work-report[open]");
    await form.getByLabel("Subject").fill("Oatcartons invoice verification");
    await form.getByLabel("Verified fact").fill("Owner checked the carton count.");
    await form.getByLabel("Source reference").fill("Invoice INV-5419");
    await form.getByLabel("Effective date").fill("2026-01-01");
    await form.getByRole("button",{name:"Share with team"}).click();
    await page.getByText("Shared with your team · Revision 1",{exact:true}).waitFor();
    const fresh = await fetch(app.url + "/api/workforce/" + ids.Olivia + "/conversations", {
      method: "POST", headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: randomUUID(), title: "Supplier check", input: "Check the oatcartons case price." }),
    });
    assert(fresh.ok, String(fresh.status));
    const next = sessions.get((await fresh.json()).id);
    assert(next && next.id !== session.id);
    assert(next.instructions.includes("Owner checked the carton count."));
    assert(next.instructions.includes(fact.source) && next.instructions.includes(fact.lesson));
    assert(!/dummy-123|signed=yes|shop\.example|data:image/.test(next.instructions));
    console.log("PASS fresh employee session reuses the redacted invoice.");
    console.log("PASS chat request, private login, denied captures and clicks, same-turn return and saved result.");
  } finally {
    await client.close();
    await ui?.close();
    await employeeContext?.close().catch(() => {});
    await ownerContext?.close().catch(() => {});
    await browser.close();
    await app?.stop();
    api.close();
    gateway.close();
  }
}
