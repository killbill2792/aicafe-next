import { describe, expect, it, vi } from "vitest";
import { desktopName, desktopSites, desktopUrl, vercelDesktop } from "./vercel-desktop";
import { desktopController } from "./desktop/browser.mjs";

const site = "https://shop.example";
const scope = { businessId: "cafe-a", ownerId: "owner-a", employeeId: "employee-a", sessionId: "session-a", authorizationVersion: "v1" };
function fixture() {
  const click = vi.fn();
  const screenshot = vi.fn(async () => Buffer.from("visible"));
  const page = { url: (): string => site, goto: vi.fn(), on: vi.fn(), frames: () => [], mainFrame: vi.fn(),
    screenshot, mouse: { click }, keyboard: { insertText: vi.fn() } };
  const close = vi.fn();
  const addCookies = vi.fn();
  const route = vi.fn();
  const browser = { newContext: vi.fn(async () => {
    let opened: (page: unknown) => void;
    return { route, routeWebSocket: vi.fn(), close, addCookies, cookies: async () => [{ name: "signed-in" }],
      on: (_: string, fn: typeof opened) => { opened = fn; }, newPage: async () => opened(page) };
  }), close: vi.fn() };
  const control = desktopController(browser, [site], [site + "/login"]);
  const vm = { networkPolicy: { allow: ["registry.npmjs.org", "shop.example"] }, domain: () => "https://sb-test.vercel.run", sessionId: "vm-1", stop: vi.fn() };
  const box = { persistent: false, status: "running", currentSession: () => vm, networkPolicy: { allow: ["registry.npmjs.org", "shop.example"] } };
  const provider = { getOrCreate: vi.fn(async () => box), get: vi.fn(async () => box) };
  const authorize = vi.fn(async () => {});
  const fetcher = vi.fn(async (_url, init) => {
    const { actor, action } = JSON.parse(init.body);
    if (actor === "health") return new Response("ready");
    try { return Response.json(await control(actor, action)); }
    catch (error) { return new Response(null, { status: (error as Error).message === "private" ? 423 : 409 }); }
  });
  const desktop = vercelDesktop(scope, "secret", [site], authorize, provider as never, fetcher as never);
  const owner = (action: { type: string; [key: string]: unknown }) => desktop.owner(action, scope.sessionId);
  return { route, owner, agent: desktop.agent, control, vm, provider, box, authorize, screenshot, click, browser, page, close, addCookies };
}

describe("Shared browser", () => {
  it("isolates every tenant, owner, employee, receipt, grant version and site list", () => {
    const name = desktopName(scope, "secret", [site]);
    expect(name).toBe(desktopName(scope, "secret", [site]));
    for (const key of Object.keys(scope)) expect(desktopName({ ...scope, [key]: "other" }, "secret", [site])).not.toBe(name);
    expect(desktopName(scope, "secret", [])).not.toBe(name);
    const env = { AICAFE_DESKTOP_ACCOUNT: "cafe-a:owner-a", AICAFE_DESKTOP_ORIGINS: site };
    expect(desktopSites("cafe-a", "owner-a", env)).toEqual([site]);
    expect(desktopSites("cafe-a", "owner-b", env)).toBeUndefined();
    for (const value of ["http://shop.example", site + "/login", "https://*.example", "https://a@shop.example", "https://127.0.0.1"])
      expect(desktopSites("cafe-a", "owner-a", { ...env, AICAFE_DESKTOP_ORIGINS: value })).toBeUndefined();
  });
  it("checks each redirect before starting a fresh navigation and rejects redirected subresources", async () => {
    const f = fixture();
    await f.agent({ type: "open", url: site });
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
    const f = fixture();
    expect(await f.owner({ type: "status" })).toEqual({ running: true });
    f.box.status = "stopped";
    expect(await f.owner({ type: "status" })).toEqual({ running: false });
    expect(f.provider.get).toHaveBeenCalledWith(expect.objectContaining({ resume: false }));
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
    expect(f.screenshot).not.toHaveBeenCalled();
    expect(f.browser.newContext).not.toHaveBeenCalled();
  });

  it("keeps sign-in separate from purchase, publish and send authorization", async () => {
    const f = fixture();
    await f.agent({ type: "open", url: site });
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
    expect(await attempt("POST", "/login", 303, site + "/secure")).toBe(1);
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
  it("requires an explicit reopen after expiry and starts again in private control", async () => {
    const f = fixture();
    f.box.status = "stopped";
    expect(await f.owner({ type: "view" })).toEqual({ expired: true, sites: [site] });
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
    await expect(f.owner({ type: "reopen", url: site + "/action" })).rejects.toThrow();
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
    f.provider.getOrCreate.mockImplementationOnce(async () => { f.box.status = "running"; return f.box; });
    f.page.url = () => "about:blank";
    const { lease } = await f.owner({ type: "reopen", url: site });
    expect(lease).toBeTruthy();
    expect(f.page.goto).toHaveBeenCalledWith(site, expect.anything());
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("private control");
  });
  it("blocks screenshots after the owner takes control", async () => {
    const f = fixture();
    await f.agent({ type: "open", url: site });
    const { lease } = await f.owner({ type: "take" });
    for (const type of ["screenshot", "open", "click", "type", "key", "stop", "scroll", "release", "back"])
      await expect(f.agent({ type, lease })).rejects.toThrow("private control");
    expect(f.screenshot).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.vm.stop).not.toHaveBeenCalled();
    expect(await f.owner({ type: "view" })).toEqual({ locked: true });
  });
  it("resumes with cookies in a fresh page and rejects stale input and handbacks", async () => {
    const f = fixture();
    const { lease } = await f.owner({ type: "take" });
    const { documentId, origin } = await f.owner({ type: "view", lease });
    await expect(f.owner({ type: "type", lease, documentId: crypto.randomUUID(), origin, text: "wrong" })).rejects.toThrow();
    await f.owner({ type: "type", lease, documentId, origin, text: "fixture" });
    expect(f.page.keyboard.insertText).toHaveBeenCalledExactlyOnceWith("fixture");
    const second = await f.owner({ type: "take" });
    await expect(f.owner({ type: "release", lease })).rejects.toThrow();
    await f.owner({ type: "release", lease: second.lease });
    expect(f.close).toHaveBeenCalledOnce();
    expect(f.addCookies).toHaveBeenLastCalledWith([{ name: "signed-in" }]);
    await f.agent({ type: "click", x: 0, y: 0 });
    expect(f.click).toHaveBeenCalledOnce();
    expect(await f.agent({ type: "screenshot" })).toHaveProperty("image");
  });
  it("drains an in-flight capture before granting control and locks every subsequent capture", async () => {
    const f = fixture();
    const capture = Promise.withResolvers<Buffer<ArrayBuffer>>();
    f.screenshot.mockImplementationOnce(() => capture.promise);
    const first = f.control("agent", { type: "screenshot" });
    const taken = vi.fn();
    const taking = f.control("owner", { type: "take" }).then(taken);
    const after = f.control("agent", { type: "screenshot" });
    await vi.waitFor(() => expect(f.screenshot).toHaveBeenCalledOnce());
    expect(taken).not.toHaveBeenCalled();
    capture.resolve(Buffer.from("public"));
    await first;
    await taking;
    await expect(after).rejects.toThrow("private");
    expect(f.screenshot).toHaveBeenCalledOnce();
  });
  it("does not resume from a view and checks network and authority before release", async () => {
    const f = fixture();
    f.box.status = "stopped";
    expect(await f.owner({ type: "view" })).toMatchObject({ expired: true });
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
    expect(f.provider.get).toHaveBeenCalledWith(expect.objectContaining({ resume: false }));
    f.box.status = "running";
    f.box.networkPolicy.allow.push("unknown.example");
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("policy");
    f.box.networkPolicy.allow.pop();
    f.vm.networkPolicy.allow.push("unknown.example");
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("policy");
    f.vm.networkPolicy.allow.pop();
    f.box.persistent = true;
    await expect(f.owner({ type: "take" })).rejects.toThrow("temporary");
    f.box.persistent = false;
    f.authorize.mockResolvedValueOnce().mockResolvedValueOnce().mockRejectedValueOnce(Error("revoked"));
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("revoked");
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
    const click = vi.fn();
    const page = { url: (): string => "https://www.google.com/maps", goto: vi.fn(), on: vi.fn(), frames: () => [], mainFrame: vi.fn(),
      screenshot: vi.fn(async () => Buffer.from("visible")), mouse: { click }, keyboard: { insertText: vi.fn() } };
    const route = vi.fn(), routeWebSocket = vi.fn();
    const browser = { newContext: vi.fn(async () => {
      let opened: (page: unknown) => void;
      return { route, routeWebSocket, close: vi.fn(), addCookies: vi.fn(), cookies: async () => [],
        on: (_: string, fn: typeof opened) => { opened = fn; }, newPage: async () => opened(page) };
    }), close: vi.fn() };
    const control = desktopController(browser, ["*"]);
    const vm = { networkPolicy: "allow-all", domain: () => "https://sb-open.vercel.run", sessionId: "vm-open", stop: vi.fn() };
    const box = { persistent: false, status: "running", currentSession: () => vm, networkPolicy: "allow-all" };
    const provider = { getOrCreate: vi.fn(async () => box), get: vi.fn(async () => box) };
    const fetcher = vi.fn(async (_url, init) => {
      const { actor, action } = JSON.parse(init.body);
      if (actor === "health") return new Response("ready");
      try { return Response.json(await control(actor, action)); }
      catch (error) { return new Response(null, { status: (error as Error).message === "private" ? 423 : 409 }); }
    });
    const desktop = vercelDesktop(scope, "secret", ["*"], vi.fn(async () => {}), provider as never, fetcher as never);
    await desktop.agent({ type: "open", url: "https://www.google.com/maps/search/?api=1&query=cafe" });
    expect(provider.getOrCreate).toHaveBeenCalledWith(expect.objectContaining({ networkPolicy: "allow-all", persistent: false }));
    // Service workers would bypass request routing.
    expect(browser.newContext).toHaveBeenCalledWith(expect.objectContaining({ serviceWorkers: "block" }));
    expect(page.goto).toHaveBeenCalledWith("https://www.google.com/maps/search/?api=1&query=cafe", expect.anything());
    const handler = route.mock.calls[0][1] as (route: unknown) => Promise<void>;
    const request = (method: string, url = "https://shop.example/checkout", navigation = false) => {
      const fake = { request: () => ({ method: () => method, url: () => url, isNavigationRequest: () => navigation }),
        continue: vi.fn(async () => {}), abort: vi.fn(async () => {}), fulfill: vi.fn(async () => {}) };
      return fake;
    };
    // Reading: any GET, including other origins and query strings, reaches the site.
    const read = request("GET", "https://maps.example/search?q=cafe");
    await handler(read);
    expect(read.continue).toHaveBeenCalled();
    // Sending while the employee is in control is refused at the browser boundary and reported once.
    await desktop.agent({ type: "click", x: 0.5, y: 0.5 });
    expect(click).toHaveBeenCalled();
    const submit = request("POST");
    await handler(submit);
    expect(submit.abort).toHaveBeenCalled();
    expect(submit.continue).not.toHaveBeenCalled();
    // A held form submission keeps the filled form on screen (no browser error page), so the
    // next screenshot still works and carries the notice.
    const form = request("POST", "https://shop.example/checkout", true);
    await handler(form);
    expect(form.fulfill).toHaveBeenCalledWith({ status: 204, body: "" });
    expect(form.abort).not.toHaveBeenCalled();
    expect(form.continue).not.toHaveBeenCalled();
    expect(await desktop.agent({ type: "screenshot" })).toMatchObject({ held: ["POST https://shop.example"], notice: expect.stringMatching(/request_desktop_handoff/) });
    await handler(request("POST"));
    const after = await desktop.agent({ type: "click", x: 0.4, y: 0.4 });
    expect(after).toMatchObject({ applied: true, held: ["POST https://shop.example"], notice: expect.stringMatching(/request_desktop_handoff/) });
    expect(await desktop.agent({ type: "click", x: 0.4, y: 0.4 })).toEqual({ applied: true });
    const socket = { close: vi.fn(), connectToServer: vi.fn() };
    (routeWebSocket.mock.calls[0][1] as (socket: unknown) => void)(socket);
    expect(socket.close).toHaveBeenCalled();
    await expect(desktop.agent({ type: "open", url: "file:///etc/passwd" })).rejects.toThrow("Only web addresses");
    const { lease } = await desktop.owner({ type: "take" }, scope.sessionId);
    expect(lease).toBeTruthy();
    await expect(desktop.agent({ type: "click", x: 0.1, y: 0.1 })).rejects.toThrow();
    // Only the owner, in private control, sends.
    const ownerSubmit = request("POST");
    await handler(ownerSubmit);
    expect(ownerSubmit.continue).toHaveBeenCalled();
    const ownerSocket = { close: vi.fn(), connectToServer: vi.fn() };
    (routeWebSocket.mock.calls[0][1] as (socket: unknown) => void)(ownerSocket);
    expect(ownerSocket.connectToServer).toHaveBeenCalled();
    box.networkPolicy = { allow: ["example.org"] } as never;
    await expect(vercelDesktop(scope, "secret", ["*"], vi.fn(async () => {}), provider as never, fetcher as never)
      .agent({ type: "open", url: "https://example.org" })).rejects.toThrow("Unverified browser network policy.");
  });

  it("offers no wildcard restart after the open-web browser expires", async () => {
    const box = { persistent: false, status: "stopped", currentSession: vi.fn(), networkPolicy: "allow-all" };
    const provider = { getOrCreate: vi.fn(), get: vi.fn(async () => box) };
    const desktop = vercelDesktop(scope, "secret", ["*"], vi.fn(async () => {}), provider as never, vi.fn() as never);
    expect(await desktop.owner({ type: "view" }, scope.sessionId)).toEqual({ expired: true, sites: [] });
  });
});
