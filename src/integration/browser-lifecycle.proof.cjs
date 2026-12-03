const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const http = require("node:http");
const { createRequire } = require("node:module");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const fromVerification = createRequire(join(__dirname, "../../dev/verification/package.json"));
const { chromium } = fromVerification("playwright");
const cli = join(dirname(fromVerification.resolve("playwright/package.json")), "cli.js");
const venues = new Map([["cedar", new Set()], ["larch", new Set()]]);
const users = new Map([
  ["shift-lead", { cafe: "cedar", permission: "write", active: true }],
  ["stock-viewer", { cafe: "larch", permission: "read", active: true }],
]);
const sessions = new Map();
const login = '<h1>Sign in to inventory</h1><form method="post"><label>Username<input name="user"></label><label>Passcode<input type="password" name="pass"></label><button>Sign in</button></form>';
function html(response, status, content) {
  response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  response.end(`<!doctype html><html lang="en"><title>Inventory portal</title><main>${content}</main></html>`);
}
function redirect(response, destination, cookie) {
  response.writeHead(303, { Location: destination, ...(cookie && { "Set-Cookie": cookie }) }).end();
}
const server = http.createServer(async (request, response) => {
  const address = new URL(request.url, "http://loopback.test");
  const sid = request.headers.cookie?.match(/(?:^|; )session=([\w-]+)/)?.[1];
  const user = users.get(sessions.get(sid));
  const post = request.method === "POST";
  let form = "";
  if (post) for await (const part of request) form += part;
  const values = new URLSearchParams(form);
  if (address.pathname === "/sign-in") {
    const username = values.get("user");
    if (!post) return html(response, 200, login);
    if (values.get("pass") !== "synthetic-demo-code" || !users.get(username)?.active) {
      return html(response, 401, "<h1>Sign-in denied</h1>");
    }
    const id = randomUUID();
    sessions.set(id, username);
    return redirect(response, "/inventory", `session=${id}; Path=/; HttpOnly; SameSite=Strict`);
  }
  if (address.pathname === "/sign-out" && post) {
    sessions.delete(sid);
    return redirect(response, "/sign-in", "session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict");
  }
  if (!user) return redirect(response, "/sign-in");
  if (!user.active || (address.searchParams.has("cafe") && address.searchParams.get("cafe") !== user.cafe)) {
    return html(response, 403, "<h1>Access denied</h1>");
  }
  const inventory = venues.get(user.cafe);
  const item = values.get("item");
  if (post) {
    if (user.permission !== "write") return html(response, 403, "<h1>Access denied</h1>");
    if (!item || !/^[\w ]{1,35}$/.test(item)) return html(response, 400, "<h1>Invalid item</h1>");
    inventory.add(item);
    return redirect(response, "/inventory");
  }
  html(response, 200, `<h1>${user.cafe} inventory</h1>
    <ul>${[...inventory].map(name => `<li>${name}</li>`).join("")}</ul>
    ${user.permission === "write" ? '<form method="post"><label>Item<input name="item"></label><button>Add inventory item</button></form>' : "<p>Read-only inventory</p>"}
    <form action="/sign-out" method="post"><button>Sign out</button></form>`);
});
const clients = [];
const browsers = [];
async function browser(workspace) {
  const browserServer = await chromium.launchServer({
    host: "127.0.0.1",
    port: 0,
    executablePath: process.env.AICAFE_FIXTURE_CHROMIUM,
  });
  browsers.push(browserServer);
  const client = new Client({ name: "synthetic-browser-lifecycle", version: "1.0.0" });
  clients.push(client);
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [cli, "mcp", "--isolated", "--endpoint", browserServer.wsEndpoint(), "--block-service-workers"],
    cwd: workspace,
    stderr: "pipe",
  }));
  return async (action, args = {}) => {
    const result = await client.callTool({ name: `browser_${action}`, arguments: args });
    const text = result.content.filter(part => part.type === "text").map(part => part.text).join("\n");
    assert.ok(!result.isError, text);
    return text;
  };
}
function ref(snapshot, role, label) {
  const match = snapshot.match(new RegExp(`${role} "${label}"[^\\n]*\\[ref=((?:f\\d+)?e\\d+)\\]`));
  assert.ok(match, `Missing ${role} ${label} in snapshot\n${snapshot}`);
  return match[1];
}
async function signIn(call, base, username) {
  await call("navigate", { url: base + "/inventory" });
  const screen = await call("snapshot");
  assert.match(screen, /heading "Sign in to inventory"/);
  await call("type", { target: ref(screen, "textbox", "Username"), text: username });
  await call("type", { target: ref(screen, "textbox", "Passcode"), text: "synthetic-demo-code" });
  await call("click", { target: ref(screen, "button", "Sign in") });
  return call("snapshot");
}
async function main(workspace) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const owner = await browser(workspace);
  const viewer = await browser(workspace);
  const home = await signIn(owner, base, "shift-lead");
  assert.match(home, /heading "cedar inventory"/);
  await owner("type", { target: ref(home, "textbox", "Item"), text: "Rooibos carton" });
  await owner("click", { target: ref(home, "button", "Add inventory item") });
  const saved = await owner("snapshot");
  assert.match(saved, /listitem(?: \[ref=[^\]]+\])?: Rooibos carton/);
  const view = await signIn(viewer, base, "stock-viewer");
  assert.match(view, /heading "larch inventory"/);
  assert.match(view, /Read-only inventory/);
  assert.doesNotMatch(view, /Rooibos carton|Add inventory item/);
  await viewer("navigate", { url: base + "/inventory?cafe=cedar" });
  assert.match(await viewer("snapshot"), /heading "Access denied"/);
  await owner("click", { target: ref(saved, "button", "Sign out") });
  assert.match(await owner("snapshot"), /heading "Sign in to inventory"/);
  assert.match(await signIn(owner, base, "shift-lead"), /listitem(?: \[ref=[^\]]+\])?: Rooibos carton/);
  users.get("shift-lead").active = false;
  await owner("navigate", { url: base + "/inventory" });
  assert.match(await owner("snapshot"), /heading "Access denied"/);
  await viewer("navigate", { url: base + "/inventory" });
  assert.match(await viewer("snapshot"), /heading "larch inventory"/);
  console.log("Native Playwright MCP and Chromium passed sign-in, create, read, tenant and role isolation, recovery, and revocation. Zero model calls.");
}
async function run() {
  const workspace = await mkdtemp(join(tmpdir(), "aicafe-browser-fixture-"));
  try {
    await main(workspace);
  } finally {
    await Promise.allSettled(clients.map(client => client.close()));
    await Promise.allSettled(browsers.map(browser => browser.close()));
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(workspace, { force: true, recursive: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
