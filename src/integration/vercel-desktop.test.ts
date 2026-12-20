import { describe, expect, it, vi } from "vitest";
import { desktopName, desktopRetention, desktopSites, desktopUrl, vercelDesktop } from "./vercel-desktop";
import { desktopController, freshRelay, relayGrants } from "./desktop/browser.mjs";

const site = "https://shop.example";
const scope = { businessId: "cafe-a", ownerId: "owner-a", employeeId: "employee-a", sessionId: "session-a", authorizationVersion: "v1" };
// A persistent Chrome profile on the café computer, and Screen Relay's viewer passes.
function browserFixture(url = site) {
  const click = vi.fn();
  const screenshot = vi.fn(async () => Buffer.from("visible"));
  const pages: unknown[] = [];
  let opened: (page: unknown) => void = () => {};
  const makePage = () => {
    const page = { url: (): string => url, goto: vi.fn(), on: vi.fn(), close: vi.fn(async () => { pages.splice(pages.indexOf(page), 1); }),
      bringToFront: vi.fn(async () => {}), evaluate: vi.fn(async () => ({ width: 1280, height: 600 })),
      screenshot, mouse: { click, wheel: vi.fn() }, keyboard: { insertText: vi.fn(), press: vi.fn() } };
    return page;
  };
  const first = makePage();
  pages.push(first);
  const route = vi.fn(), routeWebSocket = vi.fn(), close = vi.fn();
  const context = { route, routeWebSocket, close, pages: () => [...pages],
    on: (_: string, fn: typeof opened) => { opened = fn; },
    newPage: vi.fn(async () => { const page = makePage(); pages.push(page); opened(page); return page; }) };
  let next = 0;
  const grants = { mint: vi.fn(async (scope: string) => ({ id: String(++next), token: String(next).padStart(64, "0"), scope, expiresAt: Date.now() + 600_000 })),
    revoke: vi.fn(async () => {}) };
  return { click, screenshot, pages, first, route, routeWebSocket, close, context, grants };
}
async function fixture(sites = [site]) {
  const b = browserFixture(sites[0] === "*" ? "https://www.google.com/maps" : site);
  const control = await desktopController(b.context, sites, sites[0] === "*" ? [] : [site + "/login"], b.grants);
  const open = sites[0] === "*";
  const policy = open ? "allow-all" : { allow: ["archive.ubuntu.com", "dl.google.com", "registry.npmjs.org", "security.ubuntu.com", "shop.example"] };
  const vm = { networkPolicy: policy, domain: (port: number) => port === 8080 ? "https://sb-relay.vercel.run" : "https://sb-worker.vercel.run",
    sessionId: "vm-1", stop: vi.fn(), writeFiles: vi.fn(), runCommand: vi.fn() };
  const box = { persistent: true, status: "running", currentSession: () => vm, networkPolicy: structuredClone(policy), delete: vi.fn() };
  const provider = { getOrCreate: vi.fn(async () => box), get: vi.fn(async () => box) };
  const authorize = vi.fn(async () => {});
  const fetcher = vi.fn(async (_url, init) => {
    const { actor, action, session } = JSON.parse(init.body);
    if (actor === "health") return new Response("ready");
    try { return Response.json(await control(actor, action, session)); }
    catch (error) { const m = (error as Error).message; return new Response(null, { status: m === "private" ? 423 : m === "busy" ? 429 : 409 }); }
  });
  const make = (s = scope) => vercelDesktop(s, "secret", sites, authorize, provider as never, fetcher as never);
  const desktop = make();
  const owner = async (action: { type: string; [key: string]: unknown }) => await desktop.owner(action, scope.sessionId) as Record<string, any>;
  return { ...b, owner, agent: desktop.agent, make, control, vm, provider, box, authorize, fetcher };
}

describe("Shared browser", () => {
  it("gives each café owner one computer, separate from every other café, owner and site list", () => {
    const name = desktopName(scope, "secret", [site]);
    expect(name).toBe(desktopName({ ...scope, employeeId: "employee-b", sessionId: "session-b", authorizationVersion: "v2" } as typeof scope, "secret", [site]));
    for (const key of ["businessId", "ownerId"]) expect(desktopName({ ...scope, [key]: "other" }, "secret", [site])).not.toBe(name);
    expect(desktopName(scope, "other-secret", [site])).not.toBe(name);
    expect(desktopName(scope, "secret", [])).not.toBe(name);
    const env = { AICAFE_DESKTOP_ACCOUNT: "cafe-a:owner-a", AICAFE_DESKTOP_ORIGINS: site };
    expect(desktopSites("cafe-a", "owner-a", env)).toEqual([site]);
    expect(desktopSites("cafe-a", "owner-b", env)).toBeUndefined();
    for (const value of ["http://shop.example", site + "/login", "https://*.example", "https://a@shop.example", "https://127.0.0.1"])
      expect(desktopSites("cafe-a", "owner-a", { ...env, AICAFE_DESKTOP_ORIGINS: value })).toBeUndefined();
  });
  it("starts a persistent computer with Screen Relay's desktop and keeps its storage for 30 days", async () => {
    const f = await fixture();
    f.fetcher.mockImplementationOnce(async () => new Response("starting")).mockImplementationOnce(async () => new Response("ready"));
    await f.agent({ type: "open", url: site });
    expect(f.provider.getOrCreate).toHaveBeenCalledWith(expect.objectContaining({ persistent: true, snapshotExpiration: desktopRetention,
      ports: [8080, 8081], image: expect.stringContaining("screen-relay/sandbox-desktop") }));
    expect(desktopRetention).toBe(30 * 24 * 60 * 60 * 1000);
    expect(f.vm.writeFiles).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ path: "aicafe/start.mjs" })]));
    const run = f.vm.runCommand.mock.calls[0]![0];
    expect(run.env).toMatchObject({ DESKTOP_RELAY_URL: "https://sb-relay.vercel.run", DESKTOP_ORIGINS: JSON.stringify([site]) });
    expect(run.args.join(" ")).toContain("screen-relay install --yes");
    // The employee's controller is reached only on its own port, with the per-incarnation capability.
    expect(f.fetcher.mock.calls.at(-1)![0]).toBe("https://sb-worker.vercel.run");
    f.box.persistent = false;
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("own storage");
  });
  it("checks each redirect before starting a fresh navigation and rejects redirected subresources", async () => {
    const f = await fixture();
    const route = f.route.mock.calls[0]![1];
    async function redirect(method: string, location: string, navigation = true) {
      const fetch = vi.fn(async () => ({ status: () => method === "POST" ? 303 : 302, headers: () => ({ location }) }));
      const fulfill = vi.fn(), abort = vi.fn(), proceed = vi.fn();
      await route({ request: () => ({ url: () => site + "/login", method: () => method,
        isNavigationRequest: () => navigation }), fetch, fulfill, abort, continue: proceed });
      expect(proceed).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ maxRedirects: 0 }));
      return fulfill.mock.calls[0]?.[0];
    }
    for (const method of ["GET", "HEAD"]) {
      expect(await redirect(method, "https://registry.npmjs.org/")).toBeUndefined();
      expect(await redirect(method, "/next", false)).toBeUndefined();
    }
    await f.owner({ type: "take" });
    for (const method of ["GET", "POST"]) {
      expect(await redirect(method, "/next")).toMatchObject({ status: 200, headers: { refresh: "0;url=" + site + "/next" } });
      expect(await redirect("GET", "//other.example/")).toBeUndefined();
    }
  });
  it("checks running status without starting a VM or taking a screenshot", async () => {
    const f = await fixture();
    expect(await f.owner({ type: "status" })).toEqual({ running: true });
    f.box.status = "stopped";
    expect(await f.owner({ type: "status" })).toEqual({ running: false });
    expect(f.provider.get).toHaveBeenCalledWith(expect.objectContaining({ resume: false }));
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
    expect(f.screenshot).not.toHaveBeenCalled();
  });
  it("keeps sign-in separate from purchase, publish and send authorization", async () => {
    const f = await fixture();
    const route = f.route.mock.calls[0]![1];
    const attempt = async (method: string, path: string, status = 200, location?: string) => {
      const next = vi.fn(), abort = vi.fn();
      const fetch = vi.fn(async () => ({ status: () => status, headers: () => ({ location }) }));
      await route({ request: () => ({ url: () => site + path, method: () => method, isNavigationRequest: () => true }), continue: next, abort, fetch, fulfill: next });
      if (fetch.mock.calls.length) expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ maxRedirects: 0 }));
      return next.mock.calls.length;
    };
    const { lease } = await f.owner({ type: "take" });
    expect(await attempt("POST", "/login")).toBe(1);
    expect(await attempt("POST", "/login", 303, "/secure")).toBe(1);
    for (const location of [undefined, "//other.example", "http://shop.example", "https://a@shop.example", "/secure?token=private", "/#private"])
      expect(await attempt("POST", "/login", 303, location)).toBe(0);
    for (const status of [301, 302, 307, 308])
      expect(await attempt("POST", "/login", status, "/secure")).toBe(0);
    expect(await attempt("POST", "/purchase")).toBe(0);
    await f.owner({ type: "release", lease });
    expect(await attempt("POST", "/login")).toBe(0);
    for (const method of ["POST", "PATCH", "PUT", "DELETE"])
      expect(await attempt(method, "/purchase")).toBe(0);
    expect(await attempt("GET", "/invoice")).toBe(1);
  });
  it("shows a stopped computer as off, without resuming it, and starts it again in the owner's control", async () => {
    const f = await fixture();
    f.box.status = "stopped";
    expect(await f.owner({ type: "view" })).toEqual({ expired: true, sites: [site] });
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
    await expect(f.owner({ type: "reopen", url: site + "/action" })).rejects.toThrow();
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
    f.provider.getOrCreate.mockImplementationOnce(async () => { f.box.status = "running"; return f.box; });
    f.first.url = () => "about:blank";
    const { lease, viewer } = await f.owner({ type: "reopen", url: site });
    expect(lease).toBeTruthy();
    expect(viewer).toMatchObject({ scope: "control", url: "https://sb-relay.vercel.run" });
    expect(f.first.goto).toHaveBeenCalledWith(site, expect.anything());
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("private control");
  });
  it("gives the owner a watch pass, then on taking control revokes every viewer before a single control pass", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site });
    const watching = await f.owner({ type: "view" });
    expect(watching).toEqual({ running: true, private: false, viewer: { token: "1".padStart(64, "0"), scope: "watch", expiresAt: expect.any(Number), url: "https://sb-relay.vercel.run" } });
    await f.owner({ type: "view" });
    expect(f.grants.mint).toHaveBeenCalledWith("watch", 120);
    const { lease, viewer } = await f.owner({ type: "take" });
    // Both watch passes end before the control pass exists.
    expect(f.grants.revoke.mock.calls.map((c: unknown[]) => c[0])).toEqual(["1", "2"]);
    expect(f.grants.revoke.mock.invocationCallOrder.at(-1)).toBeLessThan(f.grants.mint.mock.invocationCallOrder.at(-1)!);
    expect(f.grants.mint).toHaveBeenLastCalledWith("control", 300);
    expect(viewer.scope).toBe("control");
    // A second screen sees that the owner is in control elsewhere and gets no pass.
    expect(await f.owner({ type: "view" })).toEqual({ locked: true });
    // Reconnecting the controlling screen replaces its single-connection pass.
    expect(await f.owner({ type: "view", lease })).toMatchObject({ private: true, viewer: { scope: "control" } });
    expect(f.grants.revoke).toHaveBeenLastCalledWith("3");
    await f.owner({ type: "release", lease });
    expect(f.grants.revoke).toHaveBeenLastCalledWith("4");
  });
  it("never grants control or resumes the employee while a viewer pass may still work", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site });
    await f.owner({ type: "view" });
    await f.owner({ type: "view" });
    // The relay fails to confirm one watch pass is gone: no control pass is minted.
    f.grants.revoke.mockRejectedValueOnce(new Error("revoke"));
    await expect(f.owner({ type: "take" })).rejects.toThrow();
    expect(f.grants.mint).not.toHaveBeenCalledWith("control", 300);
    expect(await f.agent({ type: "screenshot" })).toMatchObject({ image: expect.any(String) });
    // The unconfirmed pass is retried, not forgotten.
    const { lease } = await f.owner({ type: "take" });
    expect(f.grants.revoke.mock.calls.map((c: unknown[]) => c[0])).toEqual(["1", "2", "1"]);
    // Give-back waits for the control pass to be revoked; until then the employee stays locked out.
    f.grants.revoke.mockRejectedValueOnce(new Error("revoke"));
    await expect(f.owner({ type: "release", lease })).rejects.toThrow();
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("private control");
    expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
    expect(f.grants.revoke).toHaveBeenLastCalledWith("3");
    expect(await f.agent({ type: "screenshot" })).toMatchObject({ image: expect.any(String) });
  });
  it("blocks every employee action and screenshot while the owner is in control", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site });
    const { lease } = await f.owner({ type: "take" });
    for (const type of ["screenshot", "open", "click", "type", "key", "stop", "scroll", "release", "back"])
      await expect(f.agent({ type, lease })).rejects.toThrow("private control");
    expect(f.screenshot).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.vm.stop).not.toHaveBeenCalled();
  });
  it("hands back on a fresh page with the sign-in and rejects stale handbacks", async () => {
    const f = await fixture();
    const { lease } = await f.owner({ type: "take" });
    const second = await f.owner({ type: "take" });
    await expect(f.owner({ type: "release", lease })).rejects.toThrow();
    await f.owner({ type: "release", lease: second.lease });
    // The private page, with whatever was typed into it, is closed; a new page opens at the same address.
    expect(f.first.close).toHaveBeenCalledOnce();
    expect(f.pages).toHaveLength(1);
    expect((f.pages[0] as { goto: ReturnType<typeof vi.fn> }).goto).toHaveBeenCalledWith(site + "/", expect.anything());
    expect(f.close).not.toHaveBeenCalled();
    await f.agent({ type: "click", x: 0, y: 0 });
    expect(f.click).toHaveBeenCalledOnce();
    expect(await f.agent({ type: "screenshot" })).toMatchObject({ image: expect.any(String), width: 1280, height: 600 });
    // The owner no longer types through the server.
    await expect(f.owner({ type: "type", lease: second.lease, text: "relayed" })).rejects.toThrow();
  });
  it("hands back the tab the owner left on screen, not the last one opened", async () => {
    const f = await fixture();
    const { lease } = await f.owner({ type: "take" });
    // The owner opens a help tab in the desktop, then switches back to checkout.
    const help = await f.context.newPage() as unknown as { url: () => string; evaluate: unknown };
    help.url = () => site + "/help";
    help.evaluate = vi.fn(async () => false);
    (f.first as { url: () => string }).url = () => site + "/checkout";
    (f.first as { evaluate: unknown }).evaluate = vi.fn(async () => true);
    expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
    expect(f.pages).toHaveLength(1);
    expect((f.pages[0] as { goto: ReturnType<typeof vi.fn> }).goto).toHaveBeenCalledWith(site + "/checkout", expect.anything());
  });
  it("keeps the employee locked out until the private page is gone, and lets the owner retry a failed handback", async () => {
    const f = await fixture();
    const { lease } = await f.owner({ type: "take" });
    f.context.newPage.mockRejectedValueOnce(new Error("page crashed"));
    await expect(f.owner({ type: "release", lease })).rejects.toThrow();
    // The private page is still open: the employee may neither look nor act.
    expect(f.first.close).not.toHaveBeenCalled();
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow();
    await expect(f.agent({ type: "click", x: 0, y: 0 })).rejects.toThrow();
    expect(f.click).not.toHaveBeenCalled();
    // Giving back again finishes the cleanup; only then does the employee get the computer back.
    expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
    expect(f.first.close).toHaveBeenCalledOnce();
    await f.agent({ type: "click", x: 0, y: 0 });
    expect(f.click).toHaveBeenCalledOnce();
  });
  it("keeps the employee locked out while a private tab refuses to close", async () => {
    const f = await fixture();
    const { lease } = await f.owner({ type: "take" });
    // New tabs start blank, as in Chrome.
    const open = f.context.newPage.getMockImplementation()!;
    f.context.newPage.mockImplementation(async () => Object.assign(await open() as object, { url: () => "about:blank" }) as never);
    const close = f.first.close.getMockImplementation()!;
    f.first.close.mockRejectedValue(new Error("tab hung"));
    await expect(f.owner({ type: "release", lease })).rejects.toThrow();
    expect(f.pages).toContain(f.first);
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow();
    await expect(f.agent({ type: "click", x: 0, y: 0 })).rejects.toThrow();
    expect(f.click).not.toHaveBeenCalled();
    f.first.close.mockImplementation(close);
    expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
    expect(f.pages).not.toContain(f.first);
    expect(f.pages).toHaveLength(1);
    // The retry still hands back the owner's page, not the blank tab opened by the failed attempt.
    expect((f.pages[0] as { goto: ReturnType<typeof vi.fn> }).goto).toHaveBeenCalledWith(site + "/", expect.anything());
    expect(await f.agent({ type: "screenshot" })).toMatchObject({ image: expect.any(String) });
  });
  it("closes popups a private tab opens during give-back before the employee gets the computer back", async () => {
    const f = await fixture();
    const { lease } = await f.owner({ type: "take" });
    const open = f.context.newPage.getMockImplementation()!;
    let popup: { close: ReturnType<typeof vi.fn> } | undefined;
    f.context.newPage.mockImplementationOnce(async () => {
      popup = await open() as never; // the private tab opens a popup while the fresh page is being made
      return await open();
    });
    expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
    expect(popup!.close).toHaveBeenCalled();
    expect(f.pages).toHaveLength(1);
    expect(f.pages).not.toContain(popup);
  });
  it("stops a relay left running by an earlier controller, so none of its viewer passes outlive the restart", () => {
    const calls: string[][] = [];
    const run = (status: string) => (args: string[]) => { calls.push(args); return args[0] === "status" ? status : ""; };
    freshRelay(run(JSON.stringify({ session: { running: true } })), "https://sb-relay.vercel.run");
    expect(calls.map(args => args[0])).toEqual(["status", "down", "up"]);
    expect(calls[2]).toContain("https://sb-relay.vercel.run");
    calls.length = 0;
    freshRelay(run(JSON.stringify({ session: { running: false } })), "https://sb-relay.vercel.run");
    expect(calls.map(args => args[0])).toEqual(["status", "up"]);
  });
  it("hands the computer to the conversation the owner gave it back to", async () => {
    const f = await fixture();
    await f.control("agent", { type: "screenshot" }, "session-old");
    const { lease } = await f.control("owner", { type: "take" }, "session-a") as unknown as { lease: string };
    await f.control("owner", { type: "release", lease }, "session-a");
    await f.control("agent", { type: "click", x: 0, y: 0 }, "session-a");
    expect(f.click).toHaveBeenCalledOnce();
    await expect(f.control("agent", { type: "click", x: 0, y: 0 }, "session-old")).rejects.toThrow("busy");
  });
  it("drains an in-flight capture before granting control and locks every subsequent capture", async () => {
    const f = await fixture();
    const capture = Promise.withResolvers<Buffer<ArrayBuffer>>();
    f.screenshot.mockImplementationOnce(() => capture.promise);
    const first = f.control("agent", { type: "screenshot" }, "session-a");
    const taken = vi.fn();
    const taking = f.control("owner", { type: "take" }, "session-a").then(taken);
    const after = f.control("agent", { type: "screenshot" }, "session-a");
    await vi.waitFor(() => expect(f.screenshot).toHaveBeenCalledOnce());
    expect(taken).not.toHaveBeenCalled();
    expect(f.grants.mint).not.toHaveBeenCalled();
    capture.resolve(Buffer.from("public"));
    await first;
    await taking;
    await expect(after).rejects.toThrow("private");
    expect(f.screenshot).toHaveBeenCalledOnce();
  });
  it("lets one conversation use the café computer at a time until it has been idle for five minutes", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site });
    const other = f.make({ ...scope, employeeId: "employee-b", sessionId: "session-b" });
    await expect(other.agent({ type: "screenshot" })).rejects.toThrow("in use in another conversation");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 300_001);
      expect(await other.agent({ type: "screenshot" })).toHaveProperty("image");
      await expect(f.agent({ type: "screenshot" })).rejects.toThrow("in use");
    } finally { vi.useRealTimers(); }
  });
  it("turns the computer off keeping its sign-ins, and erases it only when the owner asks", async () => {
    const f = await fixture();
    const { lease } = await f.owner({ type: "take" });
    expect(await f.owner({ type: "stop", lease })).toEqual({ stopped: true });
    expect(f.close).toHaveBeenCalledOnce();
    expect(f.vm.stop).toHaveBeenCalledOnce();
    expect(f.box.delete).not.toHaveBeenCalled();
    expect(await f.owner({ type: "forget" })).toEqual({ forgotten: true });
    expect(f.box.delete).toHaveBeenCalledWith({ deleteOrphanSnapshots: true });
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
  });
  it("checks network and authority on every call", async () => {
    const f = await fixture();
    (f.box.networkPolicy as { allow: string[] }).allow.push("unknown.example");
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("policy");
    (f.box.networkPolicy as { allow: string[] }).allow.pop();
    (f.vm.networkPolicy as { allow: string[] }).allow.push("unknown.example");
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("policy");
    (f.vm.networkPolicy as { allow: string[] }).allow.pop();
    f.authorize.mockResolvedValueOnce().mockResolvedValueOnce().mockRejectedValueOnce(Error("revoked"));
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("revoked");
  });
  it("never returns a viewer pass to the employee", async () => {
    const f = await fixture();
    f.fetcher.mockImplementationOnce(async () => Response.json({ status: "running", viewer: { token: "x" } }));
    expect(await f.agent({ type: "open", url: site })).not.toHaveProperty("viewer");
  });
  it("mints and revokes Screen Relay passes with the session token, one connection each", async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => init.method === "POST"
      ? Response.json({ id: "7", token: "a".repeat(64), scope: "control", expires_in: 900 }) : new Response(null));
    const grants = relayGrants("http://127.0.0.1:8080", "relay-secret", fetcher as never);
    expect(await grants.mint("control", 900)).toMatchObject({ id: "7", token: "a".repeat(64), scope: "control" });
    expect(fetcher).toHaveBeenCalledWith("http://127.0.0.1:8080/grants/control?ttl=900&connections=1",
      expect.objectContaining({ method: "POST", headers: { Authorization: "Bearer relay-secret" } }));
    await grants.revoke("7");
    expect(fetcher).toHaveBeenLastCalledWith("http://127.0.0.1:8080/grants/7", expect.objectContaining({ method: "DELETE" }));
    // Revoking resolves only when the relay confirms; an already expired pass (404) counts as gone.
    fetcher.mockImplementationOnce(async () => new Response(null, { status: 500 }));
    await expect(grants.revoke("7")).rejects.toThrow();
    fetcher.mockImplementationOnce(async () => { throw new TypeError("fetch failed"); });
    await expect(grants.revoke("7")).rejects.toThrow();
    fetcher.mockImplementationOnce(async () => new Response(null, { status: 404 }));
    await grants.revoke("7");
    fetcher.mockImplementationOnce(async () => Response.json({ id: "8", token: "relay-secret", scope: "watch", expires_in: 60 }));
    await expect(grants.mint("control", 900)).rejects.toThrow();
  });
});

describe("Open web browser", () => {
  it("enables every café's owner conversations and any web address when configured with *", () => {
    const env = { AICAFE_DESKTOP_ACCOUNT: "*", AICAFE_DESKTOP_ORIGINS: "*" };
    expect(desktopSites("cafe-a", "owner-a", env)).toEqual(["*"]);
    expect(desktopSites("cafe-b", "owner-b", env)).toEqual(["*"]);
    expect(desktopSites("", "owner-b", env)).toBeUndefined();
    expect(desktopSites("cafe-a", "owner-a", { AICAFE_DESKTOP_ORIGINS: "*" })).toBeUndefined();
    for (const url of ["https://www.google.com/maps/search/?api=1&query=cafe", "http://example.org/form"])
      expect(desktopUrl(["*"], url)).toBe(true);
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "https://user:pass@example.org", "not a url"])
      expect(desktopUrl(["*"], url)).toBe(false);
  });

  it("starts the VM with an open network, reads any page, holds every send for the owner and keeps owner control", async () => {
    const f = await fixture(["*"]);
    await f.agent({ type: "open", url: "https://www.google.com/maps/search/?api=1&query=cafe" });
    expect(f.provider.getOrCreate).toHaveBeenCalledWith(expect.objectContaining({ networkPolicy: "allow-all", persistent: true }));
    expect(f.first.goto).toHaveBeenCalledWith("https://www.google.com/maps/search/?api=1&query=cafe", expect.anything());
    const handler = f.route.mock.calls[0]![1] as (route: unknown) => Promise<void>;
    const request = (method: string, url = "https://shop.example/checkout", navigation = false) => ({
      request: () => ({ method: () => method, url: () => url, isNavigationRequest: () => navigation }),
      continue: vi.fn(async () => {}), abort: vi.fn(async () => {}), fulfill: vi.fn(async () => {}) });
    const read = request("GET", "https://maps.example/search?q=cafe");
    await handler(read);
    expect(read.continue).toHaveBeenCalled();
    await f.agent({ type: "click", x: 0.5, y: 0.5 });
    expect(f.click).toHaveBeenCalledWith(0.5 * 1279, 0.5 * 599, expect.anything());
    const submit = request("POST");
    await handler(submit);
    expect(submit.abort).toHaveBeenCalled();
    expect(submit.continue).not.toHaveBeenCalled();
    // A held form submission keeps the filled form on screen and is reported once, as a plain fact.
    const form = request("POST", "https://shop.example/checkout", true);
    await handler(form);
    expect(form.fulfill).toHaveBeenCalledWith({ status: 204, body: "" });
    const shot = await f.agent({ type: "screenshot" });
    expect(shot).toMatchObject({ held: ["POST https://shop.example"] });
    expect(shot).not.toHaveProperty("notice");
    expect(await f.agent({ type: "click", x: 0.4, y: 0.4 })).toEqual({ applied: true });
    const socket = { close: vi.fn(), connectToServer: vi.fn() };
    (f.routeWebSocket.mock.calls[0]![1] as (socket: unknown) => void)(socket);
    expect(socket.close).toHaveBeenCalled();
    await expect(f.agent({ type: "open", url: "file:///etc/passwd" })).rejects.toThrow("Only web addresses");
    const { lease } = await f.owner({ type: "take" });
    expect(lease).toBeTruthy();
    await expect(f.agent({ type: "click", x: 0.1, y: 0.1 })).rejects.toThrow();
    // Only the owner, in control, sends.
    const ownerSubmit = request("POST");
    await handler(ownerSubmit);
    expect(ownerSubmit.continue).toHaveBeenCalled();
    const ownerSocket = { close: vi.fn(), connectToServer: vi.fn() };
    (f.routeWebSocket.mock.calls[0]![1] as (socket: unknown) => void)(ownerSocket);
    expect(ownerSocket.connectToServer).toHaveBeenCalled();
    f.box.networkPolicy = { allow: ["example.org"] } as never;
    await expect(f.make().agent({ type: "open", url: "https://example.org" })).rejects.toThrow("Unverified browser network policy.");
  });

  it("ends the owner's send rights before the handed-back page loads", async () => {
    const f = await fixture(["*"]);
    await f.agent({ type: "open", url: "https://shop.example/account" });
    const handler = f.route.mock.calls[0]![1] as (route: unknown) => Promise<void>;
    const sockets = f.routeWebSocket.mock.calls[0]![1] as (socket: unknown) => void;
    const { lease } = await f.owner({ type: "take" });
    // A script on the page sends data and opens a socket while the fresh page loads.
    const send = { request: () => ({ method: () => "POST", url: () => "https://shop.example/track", isNavigationRequest: () => false }),
      continue: vi.fn(async () => {}), abort: vi.fn(async () => {}), fulfill: vi.fn(async () => {}) };
    const socket = { close: vi.fn(), connectToServer: vi.fn() };
    const open = f.context.newPage.getMockImplementation()!;
    f.context.newPage.mockImplementationOnce(async () => {
      const page = await open() as { goto: unknown };
      page.goto = vi.fn(async () => { await handler(send); sockets(socket); });
      return page as never;
    });
    expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
    expect(send.abort).toHaveBeenCalled();
    expect(send.continue).not.toHaveBeenCalled();
    expect(socket.close).toHaveBeenCalled();
    expect(socket.connectToServer).not.toHaveBeenCalled();
    expect(await f.agent({ type: "screenshot" })).toMatchObject({ held: ["POST https://shop.example"] });
  });

  it("offers no wildcard restart after the open-web computer stops", async () => {
    const box = { persistent: true, status: "stopped", currentSession: vi.fn(), networkPolicy: "allow-all" };
    const provider = { getOrCreate: vi.fn(), get: vi.fn(async () => box) };
    const desktop = vercelDesktop(scope, "secret", ["*"], vi.fn(async () => {}), provider as never, vi.fn() as never);
    expect(await desktop.owner({ type: "view" }, scope.sessionId)).toEqual({ expired: true, sites: [] });
  });
});
