import { describe, expect, it, vi } from "vitest";
import { computerAction, desktopAvailable, desktopName, desktopRetention, desktopUrl, vercelDesktop } from "./vercel-desktop";
import { allowedKey, desktopController, desktopLaunchers, freshRelay, lockDesktop, pngSize, relayGrants, unlockDesktop } from "./desktop/browser.mjs";

const site = "https://shop.example";
const scope = { businessId: "cafe-a", ownerId: "owner-a", employeeId: "employee-a", sessionId: "session-a", authorizationVersion: "v1" };
// The first bytes of a PNG: signature, then the IHDR chunk with the width and height.
function png(width = 1280, height = 800): Buffer<ArrayBuffer> {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}
// A persistent Chrome profile on the café computer, Screen Relay's screen and input, and its viewer passes.
function browserFixture(url = site) {
  const screen = { screenshot: vi.fn(async () => png()), click: vi.fn(async () => {}), scroll: vi.fn(async () => {}),
    key: vi.fn(async () => {}), type: vi.fn(async () => {}), setClipboard: vi.fn(async (_text: string) => {}) };
  const pages: unknown[] = [];
  let opened: (page: unknown) => void = () => {};
  const makePage = () => {
    const page = { url: (): string => url, goto: vi.fn(), on: vi.fn(), close: vi.fn(async () => { pages.splice(pages.indexOf(page), 1); }),
      bringToFront: vi.fn(async () => {}), evaluate: vi.fn(async () => true), isClosed: () => !pages.includes(page) };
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
  return { screen, click: screen.click, screenshot: screen.screenshot, pages, first, route, routeWebSocket, close, context, grants };
}
async function fixture() {
  const b = browserFixture();
  const control = await desktopController(b.context, b.grants, b.screen);
  const vm = { networkPolicy: "allow-all" as unknown, domain: (port: number) => port === 8080 ? "https://sb-relay.vercel.run" : "https://sb-worker.vercel.run",
    sessionId: "vm-1", stop: vi.fn(), writeFiles: vi.fn(), runCommand: vi.fn() };
  const box = { persistent: true, status: "running", currentSession: () => vm, networkPolicy: "allow-all" as unknown, delete: vi.fn() };
  const provider = { getOrCreate: vi.fn(async () => box), get: vi.fn(async () => box) };
  const authorize = vi.fn(async () => {});
  const fetcher = vi.fn(async (_url, init) => {
    const { actor, action, session } = JSON.parse(init.body);
    if (actor === "health") return new Response("ready");
    try { return Response.json(await control(actor, action, session)); }
    catch (error) { const m = (error as Error).message; return new Response(null, { status: m === "private" ? 423 : m === "busy" ? 429 : 409 }); }
  });
  const make = (s = scope) => vercelDesktop(s, "secret", authorize, provider as never, fetcher as never);
  const desktop = make();
  const owner = async (action: { type: string; [key: string]: unknown }) => await desktop.owner(action, scope.sessionId) as Record<string, any>;
  // The employee looks before it points: positions are pixels of the last screenshot.
  const look = () => desktop.agent({ type: "screenshot" });
  return { ...b, owner, agent: desktop.agent, look, make, control, vm, provider, box, authorize, fetcher };
}

describe("Shared browser", () => {
  it("gives each café owner one computer, separate from every other café and owner", () => {
    const name = desktopName(scope, "secret");
    const other = { ...scope, employeeId: "employee-b", sessionId: "session-b", authorizationVersion: "v2" };
    expect(name).toBe(desktopName(other, "secret"));
    for (const key of ["businessId", "ownerId"]) expect(desktopName({ ...scope, [key]: "other" }, "secret")).not.toBe(name);
    expect(desktopName(scope, "other-secret")).not.toBe(name);
    expect(desktopAvailable("cafe-a", "owner-a", { AICAFE_DESKTOP_ACCOUNT: "*" })).toBe(true);
    expect(desktopAvailable("cafe-b", "owner-b", { AICAFE_DESKTOP_ACCOUNT: "*" })).toBe(true);
    expect(desktopAvailable("cafe-a", "owner-a", { AICAFE_DESKTOP_ACCOUNT: "cafe-a:owner-a" })).toBe(true);
    expect(desktopAvailable("cafe-a", "owner-b", { AICAFE_DESKTOP_ACCOUNT: "cafe-a:owner-a" })).toBe(false);
    expect(desktopAvailable("", "owner-a", { AICAFE_DESKTOP_ACCOUNT: "*" })).toBe(false);
    expect(desktopAvailable("cafe-a", "owner-a", {})).toBe(false);
    for (const url of ["https://www.google.com/maps/search/?api=1&query=cafe", "http://example.org/form"]) expect(desktopUrl(url)).toBe(true);
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "https://user:pass@example.org", "not a url"]) expect(desktopUrl(url)).toBe(false);
  });
  it("starts a persistent computer with Screen Relay's desktop and keeps its storage for 30 days", async () => {
    const f = await fixture();
    f.fetcher.mockImplementationOnce(async () => new Response("starting")).mockImplementationOnce(async () => new Response("ready"));
    await f.agent({ type: "open", url: site });
    expect(f.provider.getOrCreate).toHaveBeenCalledWith(expect.objectContaining({ persistent: true, snapshotExpiration: desktopRetention,
      ports: [8080, 8081], networkPolicy: "allow-all", image: expect.stringContaining("screen-relay/sandbox-desktop") }));
    expect(desktopRetention).toBe(30 * 24 * 60 * 60 * 1000);
    expect(f.vm.writeFiles).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ path: "aicafe/start.mjs" })]));
    const run = f.vm.runCommand.mock.calls[0]![0];
    // No site list or sign-in list: the computer opens any web address.
    expect(run.env).toEqual({ VERCEL: "1", DESKTOP_TOKEN: expect.any(String), DESKTOP_RELAY_URL: "https://sb-relay.vercel.run" });
    expect(run.args.join(" ")).toContain("screen-relay install --yes");
    // The employee's controller is reached only on its own port, with the per-incarnation capability.
    expect(f.fetcher.mock.calls.at(-1)![0]).toBe("https://sb-worker.vercel.run");
    f.box.persistent = false;
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("own storage");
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
  it("shows a stopped computer as off, without resuming it, and starts it again in the owner's control", async () => {
    const f = await fixture();
    f.box.status = "stopped";
    expect(await f.owner({ type: "view" })).toEqual({ expired: true });
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
    await expect(f.owner({ type: "reopen", url: "file:///etc/passwd" })).rejects.toThrow();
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
    for (const action of [{ type: "screenshot" }, { type: "open", url: site }, { type: "click", x: 1, y: 1 }, { type: "double_click", x: 1, y: 1 },
      { type: "type", text: "x" }, { type: "key", keys: ["Enter"] }, { type: "scroll", x: 1, y: 1, dy: 1 }, { type: "stop" }, { type: "release", lease }])
      await expect(f.agent(action)).rejects.toThrow("private control");
    for (const input of Object.values(f.screen)) expect(input).not.toHaveBeenCalled();
    expect(f.vm.stop).not.toHaveBeenCalled();
  });
  it("hands back on a fresh page with the sign-in and rejects stale handbacks", async () => {
    const f = await fixture();
    await f.look();
    f.screenshot.mockClear();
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
    expect(f.click).toHaveBeenCalledWith(0, 0, { button: "left" });
    expect(await f.agent({ type: "screenshot" })).toMatchObject({ image: expect.any(String), width: 1280, height: 800 });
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
    await f.look();
    const { lease } = await f.owner({ type: "take" });
    f.context.newPage.mockRejectedValueOnce(new Error("page crashed"));
    await expect(f.owner({ type: "release", lease })).rejects.toThrow();
    // The private page is still open: the employee may neither look nor act.
    expect(f.first.close).not.toHaveBeenCalled();
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow();
    await expect(f.agent({ type: "click", x: 0, y: 0 })).rejects.toThrow();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.screenshot).toHaveBeenCalledOnce();
    // Giving back again finishes the cleanup; only then does the employee get the computer back.
    expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
    expect(f.first.close).toHaveBeenCalledOnce();
    await f.agent({ type: "click", x: 0, y: 0 });
    expect(f.click).toHaveBeenCalledOnce();
  });
  it("empties the desktop clipboard before the employee gets the computer back, and stays locked if that fails", async () => {
    const f = await fixture();
    const { lease } = await f.owner({ type: "take" });
    f.screen.setClipboard.mockRejectedValueOnce(new Error("clipboard_unavailable"));
    await expect(f.owner({ type: "release", lease })).rejects.toThrow();
    await expect(f.look()).rejects.toThrow(/private control/);
    await expect(f.owner({ type: "release", lease })).resolves.toEqual({ released: true });
    expect(f.screen.setClipboard).toHaveBeenLastCalledWith("");
    await expect(f.look()).resolves.toBeTruthy();
  });
  it("opens a new tab when the employee closed Chrome's last one", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: "https://shop.example" });
    for (const tab of [...f.pages]) await (tab as { close: () => Promise<void> }).close();
    expect(f.pages).toHaveLength(0);
    await expect(f.agent({ type: "open", url: "https://shop.example/account" })).resolves.toMatchObject({ url: site });
    expect(f.pages).toHaveLength(1);
    for (const tab of [...f.pages]) await (tab as { close: () => Promise<void> }).close();
    await expect(f.agent({ type: "open" })).resolves.toBeTruthy();
    expect(f.pages).toHaveLength(1);
  });
  it("never lets the employee middle-click, which pastes the desktop's selection", () => {
    expect(computerAction.safeParse({ action: "click", x: 1, y: 1, button: "middle" }).success).toBe(false);
    expect(computerAction.safeParse({ action: "click", x: 1, y: 1, button: "right" }).success).toBe(true);
  });
  it("keeps the employee locked out while a private tab refuses to close", async () => {
    const f = await fixture();
    await f.look();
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
    capture.resolve(png());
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
    // The computer runs only on Vercel's open-web policy, never forwarding or header-injection rules.
    f.box.networkPolicy = { allow: ["shop.example"] };
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("policy");
    f.box.networkPolicy = "allow-all";
    f.vm.networkPolicy = { allow: ["shop.example"] };
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("policy");
    f.vm.networkPolicy = "allow-all";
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

describe("Café computer tool", () => {
  it("reads a screenshot's size from its PNG header", () => {
    expect(pngSize(png(1920, 1080))).toEqual({ width: 1920, height: 1080 });
    expect(() => pngSize(Buffer.from("not an image"))).toThrow();
  });

  it("accepts the industry's computer actions, in pixels, and nothing else", () => {
    for (const action of [{ action: "screenshot" }, { action: "screenshot", share: true }, { action: "open", url: site }, { action: "click", x: 10, y: 20 },
      { action: "click", x: 10, y: 20, button: "right" }, { action: "double_click", x: 1, y: 2 }, { action: "type", text: "hello" },
      { action: "key", keys: ["ctrl+l", "Enter"] }, { action: "scroll", x: 5, y: 5, dy: 3 }, { action: "close" }])
      expect(computerAction.safeParse(action).success).toBe(true);
    for (const action of [{ action: "click", x: 0.5, y: 0.5 }, { action: "click", x: -1, y: 0 }, { action: "type", text: "" }, { action: "key", keys: [] },
      { action: "open", url: "file:///etc/passwd" }, { action: "drag" }, { action: "screenshot", lease: "x" } as never])
      expect(computerAction.safeParse(action).success, JSON.stringify(action)).toBe(action.action === "screenshot");
  });

  it("drives the same desktop the owner sees, through Screen Relay's screenshot and input", async () => {
    const f = await fixture();
    // No position means anything before the employee has looked.
    await expect(f.agent({ type: "click", x: 640, y: 400 })).rejects.toThrow();
    expect(f.click).not.toHaveBeenCalled();
    expect(await f.look()).toEqual({ image: png().toString("base64"), width: 1280, height: 800, url: site });
    expect(await f.agent({ type: "click", x: 640, y: 400 })).toEqual({ done: true, url: site });
    expect(f.click).toHaveBeenLastCalledWith(0.5, 0.5, { button: "left" });
    await f.agent({ type: "click", x: 320, y: 200, button: "right" });
    expect(f.click).toHaveBeenLastCalledWith(0.25, 0.25, { button: "right" });
    f.click.mockClear();
    await f.agent({ type: "double_click", x: 0, y: 0 });
    expect(f.click.mock.calls).toEqual([[0, 0], [0, 0]]);
    await f.agent({ type: "scroll", x: 640, y: 400, dy: 3 });
    expect(f.screen.scroll).toHaveBeenCalledWith(0.5, 0.5, { dx: 0, dy: 3 });
    await f.agent({ type: "type", text: "Seiyun order" });
    expect(f.screen.type).toHaveBeenCalledWith("Seiyun order");
    await f.agent({ type: "key", keys: ["ctrl+l", "Enter"] });
    expect(f.screen.key).toHaveBeenCalledWith("ctrl+l", "Enter");
    // A position off the last screenshot is refused, not guessed.
    await expect(f.agent({ type: "click", x: 1280, y: 10 })).rejects.toThrow();
    // A larger screen changes what a pixel means.
    f.screenshot.mockImplementationOnce(async () => png(2560, 1600));
    await f.look();
    await f.agent({ type: "click", x: 640, y: 400 });
    expect(f.click).toHaveBeenLastCalledWith(0.25, 0.25, { button: "left" });
  });

  it("leaves Chrome as the only program the employee can reach, failing closed", () => {
    const calls: [string, string[]][] = [];
    const run = (cmd: string, args: string[]) => { calls.push([cmd, args]); };
    // The desktop session needs its panel and desktop to start; they are runnable only until it is up.
    unlockDesktop(run);
    lockDesktop(run);
    const [unlock, lock, ...rest] = calls;
    expect(unlock).toEqual(["sudo", [...lock![1].slice(0, -3), "a+x", "{}", "+"]]);
    expect(lock![0]).toBe("sudo");
    expect(lock![1].slice(0, 4)).toEqual(["find", "/usr/bin", "/usr/local/bin", "-maxdepth"]);
    expect(lock![1].slice(-4)).toEqual(["chmod", "a-x", "{}", "+"]);
    // Terminals, the file manager, launchers, panel and desktop menus, and settings tools (application shortcuts, autostart).
    for (const name of ["xfce4-terminal*", "thunar*", "exo-*", "xfce4-panel", "xfdesktop*", "xfce4-*-settings", "xfce4-settings-*", "foot", "xterm"])
      expect(desktopLaunchers).toContain(name);
    // The session, window manager, settings daemon and Chrome keep running.
    for (const kept of ["xfce4-session", "xfwm4", "xfsettingsd", "google-chrome", "screen-relay"])
      expect(desktopLaunchers.some(pattern => new RegExp("^" + pattern.replace(/\*/g, ".*") + "$").test(kept)), kept).toBe(false);
    expect(rest.filter(([cmd]) => cmd === "pkill").map(([, args]) => args[1])).toEqual(["xfce4-panel", "xfdesktop", "Thunar", "xfce4-terminal"]);
    expect(rest.at(-1)![1].join(" ")).toContain("/usr/bin/xfce4-terminal");
    // A missing process is fine; a terminal that can still start stops the worker.
    expect(() => lockDesktop((cmd: string) => { if (cmd === "pkill") throw new Error("no process"); })).not.toThrow();
    expect(() => lockDesktop((cmd: string) => { if (cmd === "sh") throw new Error("still executable"); })).toThrow();
  });

  it("refuses window-manager and desktop shortcuts, and passes page and Chrome keys", async () => {
    for (const combo of ["Enter", "Tab", "ctrl+l", "ctrl+a", "shift+Tab", "alt+Left", "ctrl+shift+i", "F5", "Escape", "PageDown"])
      expect(allowedKey(combo), combo).toBe(true);
    for (const combo of ["super", "Super_L", "meta+e", "ctrl+alt+t", "ctrl+alt+Delete", "alt+F2", "alt+f3", "ctrl+Escape", "win+r"])
      expect(allowedKey(combo.replace("Super_L", "super")), combo).toBe(false);
    const f = await fixture();
    await f.look();
    await expect(f.agent({ type: "key", keys: ["ctrl+l", "ctrl+alt+t"] })).rejects.toThrow();
    // Nothing is pressed when any combination in the request is refused.
    expect(f.screen.key).not.toHaveBeenCalled();
  });

  it("opens any web address, reads every page and holds every send for the owner", async () => {
    const f = await fixture();
    expect(await f.agent({ type: "open", url: "https://www.google.com/maps/search/?api=1&query=cafe" })).toEqual({ url: site });
    expect(f.first.goto).toHaveBeenCalledWith("https://www.google.com/maps/search/?api=1&query=cafe", expect.anything());
    await expect(f.agent({ type: "open", url: "file:///etc/passwd" })).rejects.toThrow("Only web addresses");
    const handler = f.route.mock.calls[0]![1] as (route: unknown) => Promise<void>;
    const request = (method: string, url = "https://shop.example/checkout", navigation = false) => ({
      request: () => ({ method: () => method, url: () => url, isNavigationRequest: () => navigation }),
      continue: vi.fn(async () => {}), abort: vi.fn(async () => {}), fulfill: vi.fn(async () => {}) });
    const read = request("GET", "https://maps.example/search?q=cafe");
    await handler(read);
    expect(read.continue).toHaveBeenCalled();
    const submit = request("POST");
    await handler(submit);
    expect(submit.abort).toHaveBeenCalled();
    expect(submit.continue).not.toHaveBeenCalled();
    // A held form submission keeps the filled form on screen and is reported once, as a plain fact.
    const form = request("POST", "https://shop.example/checkout", true);
    await handler(form);
    expect(form.fulfill).toHaveBeenCalledWith({ status: 204, body: "" });
    expect(await f.look()).toMatchObject({ held: ["POST https://shop.example"] });
    expect(await f.agent({ type: "click", x: 4, y: 4 })).toEqual({ done: true, url: site });
    const socket = { close: vi.fn(), connectToServer: vi.fn() };
    (f.routeWebSocket.mock.calls[0]![1] as (socket: unknown) => void)(socket);
    expect(socket.close).toHaveBeenCalled();
    const { lease } = await f.owner({ type: "take" });
    expect(lease).toBeTruthy();
    // Only the owner, in control, sends.
    const ownerSubmit = request("POST");
    await handler(ownerSubmit);
    expect(ownerSubmit.continue).toHaveBeenCalled();
    const ownerSocket = { close: vi.fn(), connectToServer: vi.fn() };
    (f.routeWebSocket.mock.calls[0]![1] as (socket: unknown) => void)(ownerSocket);
    expect(ownerSocket.connectToServer).toHaveBeenCalled();
  });

  it("ends the owner's send rights before the handed-back page loads", async () => {
    const f = await fixture();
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

});
