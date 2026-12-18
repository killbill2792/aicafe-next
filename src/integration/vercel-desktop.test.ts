import { describe, expect, it, vi } from "vitest";
import { desktopName, desktopSites, vercelDesktop } from "./vercel-desktop";
import { desktopController } from "./desktop/browser.mjs";

const site = "https://shop.example";
const scope = { businessId: "cafe-a", ownerId: "owner-a", employeeId: "employee-a", sessionId: "session-a", authorizationVersion: "v1" };
function fixture() {
  const click = vi.fn();
  const screenshot = vi.fn(async () => Buffer.from("visible"));
  const page = { url: () => site, goto: vi.fn(), on: vi.fn(), frames: () => [], mainFrame: vi.fn(),
    screenshot, mouse: { click }, keyboard: { insertText: vi.fn() } };
  const close = vi.fn();
  const addCookies = vi.fn();
  const browser = { newContext: vi.fn(async () => {
    let opened: (page: unknown) => void;
    return { route: vi.fn(), routeWebSocket: vi.fn(), close, addCookies, cookies: async () => [{ name: "signed-in" }],
      on: (_: string, fn: typeof opened) => { opened = fn; }, newPage: async () => opened(page) };
  }), close: vi.fn() };
  const control = desktopController(browser, [site]);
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
  return { owner, agent: desktop.agent, control, vm, provider, box, authorize, screenshot, click, browser, page, close, addCookies };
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
    await expect(f.owner({ type: "view" })).rejects.toThrow("stopped");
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
