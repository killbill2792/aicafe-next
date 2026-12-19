// Run with the development kit's Playwright on NODE_PATH. All services use loopback.
const assert = require("node:assert/strict");
const { createHmac, randomUUID } = require("node:crypto");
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
  const launch = { executablePath: process.env.AICAFE_CHROMIUM || undefined };
  const browser = await chromium.launch(launch);
  // Fulfill only the dummy shop locally. All application controls and screenshots
  // run on the production controller with a separate, real Chromium process.
  const control = desktopController({
    async newContext(options) {
      const context = await browser.newContext(options);
      const route = context.route.bind(context);
      context.route = async (...args) => {
        await route(...args);
        await route(site + "/**", async request => {
          const signed = (await context.cookies()).some(cookie => cookie.name === "signed");
          await request.fulfill({ contentType: "text/html", body:
            '<style>body{font:36px system-ui;margin:70px}input,button{font:inherit;padding:16px}</style>' +
            (signed ? `<h1>Welcome back</h1><button onclick="document.body.innerText='Order checked. Invoice INV-5419. 12 cartons for $48.'">Check order</button>` :
              `<h1>Sign in</h1><input type=password><button onclick="if(document.querySelector('input').value==='dummy-123'){document.cookie='signed=yes; Secure';location.reload()}">Sign in</button>`) });
        });
      };
      return context;
    },
    close: () => browser.close(),
  }, [site]);
  let worker, ui, app, gatewayUrl;
  const gateway = createServer((req, res) => worker ? worker.emit("request", req, res) : res.writeHead(503).end());
  const api = createServer((req, res) => {
    const name = new URL(req.url, "http://local").pathname.split("/").at(-1);
    const networkPolicy = { mode: "custom", allowedDomains: ["registry.npmjs.org", "shop.example"] };
    const common = { createdAt: Date.now(), updatedAt: Date.now(), status: "running", networkPolicy };
    const session = { ...common, id: "sbx_fake", memory: 4096, vcpus: 2, timeout: 900000, cwd: "/workspace", requestedAt: Date.now(), region: "iad1" };
    const token = createHmac("sha256", "fixture-grant-secret-0123456789")
      .update(JSON.stringify(["browser-worker", name, session.id])).digest("hex");
    worker ??= desktopServer(control, token);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      session, sandbox: { ...common, name, persistent: false, currentSessionId: session.id },
      routes: [{ port: 8080, subdomain: "sb-fixture", url: "https://sb-fixture.vercel.run" }],
    }));
  });
  const client = new Client({ name: "browser-journey", version: "1" });
  try {
    // Start the synthetic app without any ambient provider credentials.
    const allowed = new Set(["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "TMP", "TEMP", "LANG",
      "LC_ALL", "CI", "FIXTURE_SUPABASE_PORT", "SystemRoot", "WINDIR", "USERPROFILE", "AICAFE_TEST_PGMQ_SQL"]);
    for (const key of Object.keys(process.env)) if (!allowed.has(key)) delete process.env[key];
    Object.assign(process.env, {
      AICAFE_DESKTOP_ACCOUNT: businessId + ":aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", AICAFE_DESKTOP_ORIGINS: site,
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

    const scheduled = [...sessions.values()].filter(s => s.metadata.kind === "work");
    assert(scheduled.length && scheduled.every(s => !s.tools.some(t => t.name === "request_desktop_handoff")));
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
    const shop = () => browser.contexts().at(-1).pages().at(-1);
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
        assert(!output.isError, name);
        publish({ type: "mcp_call", server_label: "aicafe", id: randomUUID(), name, status: "completed",
          turn_id: turn.id, arguments: JSON.stringify(args), output: JSON.stringify(output), error: null });
      }
      async function respond() {
        session.status = turn.status = "in_progress";
        if (!result) {
          assert.equal(input, question);
          session.turns.push(turn);
          for (const m of messages) publish({ ...m, turn_id: turn.id });
          await call("open_live_desktop", { url: site });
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
        await call("live_desktop_click", { x: (button.x + 32) / 1279, y: (button.y + 25) / 799 });
        await shop().getByText("Order checked. Invoice INV-5419. 12 cartons for $48.").waitFor();
        await call("live_desktop_screenshot", { share: true });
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
    // The owner's browser reaches the VM directly. Locally the VM's HTTPS address
    // points at the same worker on loopback, so the live stream flows continuously.
    await page.addInitScript(base => {
      const vm = "https://sb-fixture.vercel.run";
      const Source = window.EventSource;
      window.EventSource = class extends Source { constructor(url, init) { super(String(url).replace(vm, base), init); } };
      const send = window.fetch;
      window.fetch = (url, init) => send(typeof url === "string" ? url.replace(vm, base) : url, init);
    }, gatewayUrl);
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
    assert.equal(await page.getByRole("button", { name: "Allow", exact: true }).count(), 0, "duplicate Allow/Deny for the handoff");
    await page.getByRole("button", { name: "Take control", exact: true }).click();
    await page.getByText(/You're in control/).first().waitFor();
    const screen = page.locator(".browser-screen.live");
    await screen.locator("img").waitFor();
    const at = async element => {
      const target = await shop().locator(element).boundingBox(), box = await screen.boundingBox();
      return { x: (target.x + 20) * box.width / 1280, y: (target.y + 20) * box.height / 800 };
    };
    // The owner clicks and types on the live page directly, like any browser.
    const freshScreen = page.locator(".browser-screen.live:not(.stale)");
    await freshScreen.waitFor();
    await screen.click({ position: await at("input") });
    await page.keyboard.type("dummy-123");
    await shop().waitForFunction(() => document.querySelector("input")?.value === "dummy-123", null, { timeout: 5000 });
    // A long paste arrives whole, in order.
    await page.locator(".browser-keys").evaluate(field => {
      const data = new DataTransfer(); data.setData("text", "p".repeat(2500));
      field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await shop().waitForFunction(() => document.querySelector("input")?.value === "dummy-123" + "p".repeat(2500), null, { timeout: 5000 });
    await page.screenshot({ path: shots && shots + "/control.png" });
    for (const [name, args] of [["live_desktop_screenshot", { share: true }], ["live_desktop_click", { x: .2, y: .3 }]]) {
      const denied = await client.callTool({ name, arguments: args });
      assert(denied.isError);
      assert.match(denied.content[0].text, /private control/);
    }
    // Clear the pasted text so the fixture accepts the sign-in.
    await page.locator(".browser-keys").press("Control+a");
    await page.locator(".browser-keys").press("Backspace");
    await shop().waitForFunction(() => document.querySelector("input")?.value === "", null, { timeout: 5000 });
    await page.keyboard.type("dummy-123");
    await shop().waitForFunction(() => document.querySelector("input")?.value === "dummy-123", null, { timeout: 5000 });
    await freshScreen.waitFor();
    await screen.click({ position: await at("button") });
    await shop().getByText("Welcome back").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole("button", { name: "Give control back to Luna" }).click();
    const result = page.getByAltText("Browser screenshot shared by your employee");
    await result.waitFor();
    assert.equal(await finished.promise, undefined);
    assert(!JSON.stringify(session.items).includes("dummy-123"));
    await page.reload();
    await result.waitFor();
    assert(await result.evaluate(async image => { await image.decode(); return image.naturalWidth === 1280; }));
    // Take control without a pending call. Simulate newer completed turns
    // pushing the browser open outside the recent history window.
    const button = name => page.getByRole("button", { name, exact: true });
    await button("Show browser").click();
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
    await button("Show browser").click();
    await page.getByText("You're in control on another screen").waitFor();
    await button("Take control").click();
    await page.getByText(/You're in control ·/).waitFor();
    assert((await client.callTool({ name: "live_desktop_screenshot" })).isError);
    await button("Give control back to Luna").click();
    await button("Show browser").waitFor();
    assert(!(await client.callTool({ name: "live_desktop_screenshot" })).isError);
    console.log("PASS reclaim and return after a manual takeover outside the recent window.");
    // Use the existing knowledge tools after verifying the result. Only the
    // redacted supplier fact belongs in another employee's new conversation.
    const fact = { id: randomUUID(), subject: "synthetic:oatcartons", topic: "Supplier case",
      lesson: "12 cartons for 48 dollars", source: "Verified test invoice INV-5419", effectiveFrom: "2026-01-01" };
    assert(!(await client.callTool({ name: "remember_cafe_knowledge", arguments: fact })).isError);
    const fresh = await fetch(app.url + "/api/workforce/" + ids.Olivia + "/conversations", {
      method: "POST", headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: randomUUID(), title: "Supplier check", input: "Check the oatcartons case price." }),
    });
    assert(fresh.ok, String(fresh.status));
    const next = sessions.get((await fresh.json()).id);
    assert(next && next.id !== session.id);
    assert(next.instructions.includes(fact.source) && next.instructions.includes(fact.lesson));
    assert(!/dummy-123|signed=yes|shop\.example|data:image/.test(next.instructions));
    console.log("PASS fresh employee session reuses the redacted invoice.");
    console.log("PASS chat request, private login, denied captures and clicks, same-turn return and saved result.");
  } finally {
    await client.close();
    await ui?.close();
    await browser.close();
    await app?.stop();
    api.close();
    gateway.close();
  }
}
