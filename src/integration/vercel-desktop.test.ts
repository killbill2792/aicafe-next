import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createServer as createHttp, get } from "node:http";
import { connect, createServer as createTcp, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { computerAction, desktopAvailable, desktopDeadline, desktopName, desktopRetention, desktopUrl, desktopUse, downloadsFolder, idleTime, sharedImage, sharedImageId, sharingScreenshots, shellAction, shellLimit, uploadsFolder, vercelDesktop, workspaceFolder, workspacePath, type DesktopUse } from "./vercel-desktop";
import { CAFE, CARRY_SCRIPT, CHROME_CLOSE_WAIT, DOWNLOADED, DOWNLOADS, DOWNLOAD_WAIT, KEEP_SCRIPT, OWNER, OWNER_PROFILE, OWNER_WRAPPER, openGate, OUTPUT_LIMIT, PROFILE, SHELL_SCRIPT, SIGN_IN_WAITS, TOOLS, WORKSPACE, cafeMachine, desktopController, employeePolicy, fileName, inWorkspace, ownerPolicy, pngSize, relayGrants, setupScript } from "./desktop/browser.mjs";

const site = "https://shop.example";
const scope = { businessId: "cafe-a", ownerId: "owner-a", employeeId: "employee-a", sessionId: "session-a", authorizationVersion: "v1" };
// The first bytes of a PNG: signature, then the IHDR chunk with the width and height.
function png(width = 1280, height = 720): Buffer<ArrayBuffer> {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}
type Route = { request: () => { method: () => string; url: () => string; isNavigationRequest: () => boolean };
  continue: ReturnType<typeof vi.fn>; fulfill: ReturnType<typeof vi.fn>; abort: ReturnType<typeof vi.fn> };
// The employee's Chrome (a Playwright persistent context on the café profile).
function chrome(url = site) {
  const pages: any[] = [];
  const listeners: Record<string, ((value?: unknown) => void)[]> = {};
  let handler: (route: Route) => Promise<void> = async () => {};
  let socket: (ws: { connectToServer: () => void; close: () => void }) => void = () => {};
  const makePage = () => {
    const page: any = { address: url, url: () => page.address, goto: vi.fn(async (to: string) => { page.address = to; }), on: vi.fn((event: string, fn: (value: unknown) => void) => { if (event === "download") page.download = fn; }),
      close: vi.fn(async () => { pages.splice(pages.indexOf(page), 1); }), bringToFront: vi.fn(async () => {}), isClosed: () => !pages.includes(page) };
    return page;
  };
  pages.push(makePage());
  const context = {
    pages: () => [...pages],
    route: vi.fn(async (_: string, fn: typeof handler) => { handler = fn; }),
    routeWebSocket: vi.fn(async (_: string, fn: typeof socket) => { socket = fn; }),
    on: (event: string, fn: (value?: unknown) => void) => { (listeners[event] ??= []).push(fn); },
    close: vi.fn(async () => { for (const fn of listeners.close ?? []) fn(); }),
    newPage: vi.fn(async () => { const page = makePage(); pages.push(page); for (const fn of listeners.page ?? []) fn(page); return page; }),
  };
  // A request the page makes; returns what Chrome did with it.
  const request = async (method: string, to = site + "/order", navigation = true) => {
    const route: Route = { request: () => ({ method: () => method, url: () => to, isNavigationRequest: () => navigation }),
      continue: vi.fn(async () => {}), fulfill: vi.fn(async () => {}), abort: vi.fn(async () => {}) };
    await handler(route);
    return route.continue.mock.calls.length ? "sent" : route.fulfill.mock.calls.length ? "held-on-page" : "aborted";
  };
  const websocket = () => { const ws = { connectToServer: vi.fn(), close: vi.fn() }; socket(ws); return ws; };
  return { context, pages, request, websocket };
}
// Chrome on the owner's clean screen, at a website with an ordinary sign-in form. It is signed in once the password is right.
// What a real page does with it is tested in a real browser (dev/verification/sign-in.spec.cjs).
const loginOf = { username: "owner@cafe.test", password: "made-up pass+word 1" };
const quick = { open: 50, form: 50, submit: 20, refused: 0, settled: 0, answer: 2_000 };
function signInChrome({ right = loginOf.password, opens = true, gate = Promise.resolve() } = {}) {
  let at = "about:blank", inside = false;
  const typed: Record<string, string> = {}, main = { url: () => at };
  const field = (type: string, name: string) => ({
    ownerFrame: async () => main, isVisible: async () => !inside,
    evaluate: async (read: (el: unknown, own?: string) => unknown, own?: string) => own ? new URL(at).origin === own
      : read({ type, name, id: "", placeholder: "", autocomplete: "", disabled: false, readOnly: false, labels: [], getAttribute: () => null }),
    fill: async (value: string) => { typed[name] = value; },
    press: async () => { if (typed.password === right) { inside = true; at = new URL("/orders?token=1", at).href; } },
    evaluateHandle: async () => ({ asElement: () => null }),
  });
  const fields = [field("email", "email"), field("password", "password")];
  const page = { url: () => at, mainFrame: () => main, on: vi.fn(), title: async () => "Sign in", evaluate: async () => "complete",
    goto: vi.fn(async (to: string) => { await gate; if (!opens) throw Error("could not open " + JSON.stringify(loginOf)); at = to; }),
    locator: (what: string) => ({ elementHandles: async () => inside || !what.startsWith("input") ? [] : fields, count: async () => 0 }),
    getByRole: () => ({ first: () => ({ elementHandle: async () => null }) }) };
  return { typed, page, context: { pages: () => [page], route: vi.fn(async () => {}), routeWebSocket: vi.fn(async () => {}), addInitScript: vi.fn(async () => {}), close: vi.fn(async () => {}) } };
}
// The café computer as the controller sees it: switching screens restarts the relay, which ends every pass.
function machineFixture() {
  const chromes: ReturnType<typeof chrome>[] = [];
  const screen = { screenshot: vi.fn(async () => png()), click: vi.fn(async () => {}), scroll: vi.fn(async () => {}),
    key: vi.fn(async () => {}), type: vi.fn(async () => {}) };
  let next = 0;
  const grants = { mint: vi.fn(async (scope: string) => ({ id: String(++next), token: String(next).padStart(64, "0"), scope, expiresAt: Date.now() + 120_000 })),
    revoke: vi.fn(async () => {}) };
  const machine = {
    relay: { base: "http://127.0.0.1:1", token: "employee-relay" },
    employee: vi.fn(async () => { const c = chrome(); chromes.push(c); return c.context; }),
    toOwner: vi.fn(async (_url?: string) => ({ base: "http://127.0.0.1:2", token: "owner-relay" })),
    toSignIn: vi.fn(async (_proxy?: string) => signInChrome().context as object),
    toEmployee: vi.fn(async () => ({ base: "http://127.0.0.1:1", token: "employee-relay-2" })),
    stop: vi.fn(async () => {}),
  };
  const connect = vi.fn((_relay: { base: string; token: string }) => ({ grants, screen }));
  return { machine, connect, screen, grants, chromes, latest: () => chromes.at(-1)! };
}
async function fixture(options?: { checkInWait?: number; signInWaits?: typeof quick }) {
  const m = machineFixture();
  const control = await desktopController(m.machine, m.connect, options);
  const vm = { networkPolicy: "allow-all" as unknown, domain: (port: number) => port === 8080 ? "https://sb-relay.vercel.run" : "https://sb-worker.vercel.run",
    sessionId: "vm-1", stop: vi.fn(), writeFiles: vi.fn(), runCommand: vi.fn(),
    startedAt: new Date(), createdAt: new Date(), timeout: idleTime, extendTimeout: vi.fn(async (_ms: number) => {}) };
  const box = { name: desktopName(scope, "secret"), createdAt: new Date(1_000), totalActiveCpuDurationMs: 60_000, totalDurationMs: 300_000, persistent: true, status: "running", currentSession: () => vm, networkPolicy: "allow-all" as unknown, delete: vi.fn(),
    timeout: idleTime, keepLastSnapshots: { count: 1 } as { count: number } | undefined, update: vi.fn(async (_settings: object) => {}), currentSnapshotId: "snap_new",
    listSnapshots: vi.fn(async () => ({ snapshots: [{ id: "snap_new", status: "created", sizeBytes: 1e9, createdAt: 2_000 }, { id: "snap_old", status: "deleted", sizeBytes: 1e9, createdAt: 1_500 }] })) };
  const provider = { getOrCreate: vi.fn(async () => box), get: vi.fn(async () => box) };
  const authorize = vi.fn(async () => {});
  const fetcher = vi.fn(async (_url, init) => {
    const { actor, action, session } = JSON.parse(init.body);
    if (actor === "health") return new Response("ready");
    try { return Response.json(await control(actor, action, session)); }
    catch (error) { const e = (error as Error).message; return new Response(null, { status: e === "private" ? 423 : e === "busy" ? 429 : 409 }); }
  });
  const meter = { admit: vi.fn(async () => {}), record: vi.fn(async (_use: DesktopUse) => {}) };
  const make = (s: Parameters<typeof vercelDesktop>[0] = scope) => vercelDesktop(s, "secret", authorize, meter, provider as never, fetcher as never);
  const desktop = make();
  const owner = async (action: { type: string; [key: string]: unknown }) => await desktop.owner(action, scope.sessionId) as Record<string, any>;
  const agent = async (action: { type: string; [key: string]: unknown }) => await desktop.agent(action) as Record<string, any>;
  return { ...m, owner, agent, make, control, vm, provider, box, meter, authorize, fetcher };
}

describe("Café computer", () => {
  it("installs no copy of zod or Next.js that a known security advisory names, the copies its own tools bring included", () => {
    // GHSA advisories of December 2026: zod before 4.6.6 (memory exhaustion) and Next.js 16 before 16.5.2.
    const patched: Record<string, number[]> = { zod: [4, 6, 6], next: [16, 5, 2] };
    const { packages } = JSON.parse(readFileSync("package-lock.json", "utf8")) as { packages: Record<string, { version?: string }> };
    const older = (version: string, least: number[]) => {
      const parts = version.split(/[.-]/).map(Number), at = least.findIndex((number, index) => number !== parts[index]);
      return at !== -1 && parts[at] < least[at];
    };
    for (const [name, least] of Object.entries(patched)) {
      const copies = Object.entries(packages).filter(([place]) => place.endsWith("node_modules/" + name));
      expect(copies.length).toBeGreaterThan(0);
      expect(copies.filter(([, { version }]) => older(version ?? "0", least)).map(([place, { version }]) => place + " " + version)).toEqual([]);
    }
  });

  it("counts what the computer used, and does not start past the café's weekly limit", async () => {
    const { agent, owner, meter, provider, box } = await fixture();
    await agent({ type: "open", url: "https://example.test" });
    const use = { id: box.name + "@1000", started: new Date(1_000), activeCpuMs: 60_000, runningMs: 300_000, running: true,
      saved: [{ id: "snap_new", bytes: 1e9, since: new Date(2_000) }] };
    expect(meter.record).toHaveBeenCalledWith(use);
    meter.admit.mockRejectedValue(new Error("limit"));
    provider.getOrCreate.mockClear();
    for (const action of [{ type: "open", url: "https://example.test" }, { type: "shell", command: "date" }]) await expect(agent(action)).rejects.toThrow("limit");
    expect(provider.getOrCreate).not.toHaveBeenCalled();
    // What is already open can still be looked at, turned off and erased; erasing keeps what it cost.
    await owner({ type: "status" });
    meter.record.mockClear();
    await owner({ type: "forget" });
    expect(meter.record).toHaveBeenCalledWith(use);
    // A later read finds the same computer, never one made anew under its name.
    expect(await desktopUse(use.id, provider as never)).toEqual(use);
    expect(await desktopUse(box.name + "@999", provider as never)).toBeUndefined();
    provider.get.mockRejectedValue({ json: { error: { code: "not_found" } } });
    expect(await desktopUse(use.id, provider as never)).toBeUndefined();
  });

  it("gives each café owner one computer, separate from every other café and owner", () => {
    const name = desktopName(scope, "secret");
    const other = { ...scope, employeeId: "employee-b", sessionId: "session-b", authorizationVersion: "v2" };
    expect(name).toBe(desktopName(other, "secret"));
    for (const key of ["businessId", "ownerId"]) expect(desktopName({ ...scope, [key]: "other" }, "secret")).not.toBe(name);
    expect(desktopName(scope, "other-secret")).not.toBe(name);
    expect(desktopAvailable("cafe-a", "owner-a", { AICAFE_DESKTOP_ACCOUNT: "*" })).toBe(true);
    expect(desktopAvailable("cafe-a", "owner-a", { AICAFE_DESKTOP_ACCOUNT: "cafe-a:owner-a" })).toBe(true);
    expect(desktopAvailable("cafe-a", "owner-b", { AICAFE_DESKTOP_ACCOUNT: "cafe-a:owner-a" })).toBe(false);
    expect(desktopAvailable("", "owner-a", { AICAFE_DESKTOP_ACCOUNT: "*" })).toBe(false);
    expect(desktopAvailable("cafe-a", "owner-a", {})).toBe(false);
    for (const url of ["https://www.google.com/maps/search/?api=1&query=cafe", "http://example.org/form"]) expect(desktopUrl(url)).toBe(true);
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "https://user:pass@example.org", "not a url"]) expect(desktopUrl(url)).toBe(false);
  });
  it("starts a persistent computer with Screen Relay and keeps its storage for 30 days", async () => {
    const f = await fixture();
    f.fetcher.mockImplementationOnce(async () => new Response("starting")).mockImplementationOnce(async () => new Response("ready"));
    await f.agent({ type: "open", url: site });
    expect(f.provider.getOrCreate).toHaveBeenCalledWith(expect.objectContaining({ persistent: true, snapshotExpiration: desktopRetention,
      ports: [8080, 8081], networkPolicy: "allow-all", image: expect.stringContaining("screen-relay/sandbox-desktop") }));
    expect(f.vm.writeFiles).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ path: "aicafe/start.mjs" })]));
    const run = f.vm.runCommand.mock.calls[0]![0];
    expect(run.env).toEqual({ VERCEL: "1", DESKTOP_TOKEN: expect.any(String), DESKTOP_RELAY_URL: "https://sb-relay.vercel.run" });
    expect(run.args.join(" ")).toContain("screen-relay install --yes");
    // Its clock is the café's, for what a command and a page say the time is.
    const local = await fixture();
    local.fetcher.mockImplementationOnce(async () => new Response("starting")).mockImplementationOnce(async () => new Response("ready"));
    await local.make({ ...scope, timeZone: "America/Los_Angeles" }).agent({ type: "open", url: site });
    expect(local.vm.runCommand.mock.calls[0]![0].env).toMatchObject({ TZ: "America/Los_Angeles" });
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
    expect(f.screen.screenshot).not.toHaveBeenCalled();
  });
  it("shows a stopped computer as off, and starts it again on the owner's clean screen at the waiting page", async () => {
    const f = await fixture();
    f.box.status = "stopped";
    expect(await f.owner({ type: "view" })).toEqual({ expired: true });
    await expect(f.owner({ type: "reopen", url: "file:///etc/passwd" })).rejects.toThrow();
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
    f.provider.getOrCreate.mockImplementationOnce(async () => { f.box.status = "running"; return f.box; });
    const { lease, viewer } = await f.owner({ type: "reopen", url: site + "/login" });
    expect(lease).toBeTruthy();
    expect(viewer).toMatchObject({ scope: "control", url: "https://sb-relay.vercel.run" });
    expect(f.machine.toOwner).toHaveBeenCalledWith(site + "/login");
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("private control");
  });
  it("turns off five minutes after the last use: every use by the employee or the owner's open screen moves the deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const f = await fixture();
      Object.assign(f.machine, { shell: vi.fn(async () => ({ exitCode: 0 })), files: vi.fn(() => ({ files: [] })) });
      f.vm.extendTimeout.mockImplementation(async ms => { f.vm.timeout += ms; });
      const left = () => f.vm.startedAt.getTime() + f.vm.timeout - Date.now();
      expect(f.vm.timeout).toBe(300_000);
      await f.agent({ type: "open", url: site });
      const uses = [() => f.agent({ type: "screenshot" }), () => f.owner({ type: "view" }), () => f.owner({ type: "files" }), () => f.owner({ type: "take" })];
      for (const use of uses) {
        vi.setSystemTime(Date.now() + 200_000);
        await use();
        expect(left()).toBe(idleTime + 60_000);
      }
      // A run of actions asks Vercel to move it about once a minute.
      f.vm.extendTimeout.mockClear();
      const { lease } = await f.owner({ type: "take" });
      await f.owner({ type: "view", lease });
      expect(f.vm.extendTimeout).not.toHaveBeenCalled();
      await f.owner({ type: "release", lease });
      // A command's own time comes before the idle time, so it is never cut off.
      await f.agent({ type: "shell", command: "make report", timeout_seconds: 240 });
      expect(left()).toBe(240_000 + idleTime + 60_000);
      // Asking whether it is on, or turning it off, is not a use.
      vi.setSystemTime(Date.now() + 500_000);
      f.vm.extendTimeout.mockClear();
      await f.owner({ type: "status" });
      expect(f.vm.extendTimeout).not.toHaveBeenCalled();
      // Past the café's weekly limit what is open can be used until its deadline, which stays.
      f.meter.admit.mockRejectedValue(Error("limit"));
      expect(await f.agent({ type: "screenshot" })).toHaveProperty("image");
      expect(f.vm.extendTimeout).not.toHaveBeenCalled();
      f.meter.admit.mockResolvedValue(undefined);
      // At the longest a session may run, what is open is used until it ends.
      f.vm.extendTimeout.mockRejectedValueOnce(Error("maximum"));
      expect(await f.agent({ type: "screenshot" })).toHaveProperty("image");
      f.vm.extendTimeout.mockRejectedValueOnce(Error("maximum"));
      await expect(f.agent({ type: "shell", command: "make report", timeout_seconds: 240 })).rejects.toThrow("maximum");
      f.vm.extendTimeout.mockClear();
      await f.agent({ type: "stop" });
      expect(f.vm.extendTimeout).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("keeps one saved copy of the disk, also for a computer made before that was its setting", async () => {
    const f = await fixture();
    const settings = { timeout: idleTime, snapshotExpiration: desktopRetention, keepLastSnapshots: { count: 1 } };
    await f.agent({ type: "open", url: site });
    expect(f.provider.getOrCreate).toHaveBeenCalledWith(expect.objectContaining(settings));
    expect(f.box.update).not.toHaveBeenCalled();
    Object.assign(f.box, { timeout: 900_000, keepLastSnapshots: undefined });
    await f.agent({ type: "screenshot" });
    expect(f.box.update).not.toHaveBeenCalled();
    await f.agent({ type: "open", url: site });
    expect(f.box.update).toHaveBeenCalledExactlyOnceWith(settings);
  });
  it("starts a computer that turned itself off while a request waited, when the owner allows the send", async () => {
    const f = await fixture();
    f.box.status = "stopped";
    f.provider.getOrCreate.mockImplementationOnce(async () => { f.box.status = "running"; return f.box; });
    expect(await f.owner({ type: "allow" })).toEqual({ allowed: true });
  });
  it("turns the computer off keeping its sign-ins, and erases it only when the owner asks", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site });
    const { lease } = await f.owner({ type: "take" });
    expect(await f.owner({ type: "stop", lease })).toEqual({ stopped: true });
    expect(f.machine.stop).toHaveBeenCalledOnce();
    expect(f.vm.stop).toHaveBeenCalledOnce();
    // Asked again (its answer lost to a time-out), turning off is answered the same way and the VM is stopped.
    expect(await f.owner({ type: "stop", lease })).toEqual({ stopped: true });
    expect(f.machine.stop).toHaveBeenCalledOnce();
    expect(f.vm.stop).toHaveBeenCalledTimes(2);
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow();
    // Steps that wait for a Chrome to close get longer than Chrome's close wait; other steps do not.
    for (const type of ["take", "reopen", "release", "stop"]) expect(desktopDeadline(type)).toBeGreaterThanOrEqual(CHROME_CLOSE_WAIT + 20_000);
    expect(desktopDeadline("screenshot")).toBe(20_000);
    expect(f.box.delete).not.toHaveBeenCalled();
    expect(await f.owner({ type: "forget" })).toEqual({ forgotten: true });
    expect(f.box.delete).toHaveBeenCalledWith({ deleteOrphanSnapshots: true });
  });
  it("checks network and authority on every call", async () => {
    const f = await fixture();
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
  it("mints and revokes Screen Relay passes with the session token, one connection each", async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => init.method === "POST"
      ? Response.json({ id: "7", token: "a".repeat(64), scope: "control", expires_in: 900 }) : new Response(null));
    const grants = relayGrants("http://127.0.0.1:8080", "relay-secret", fetcher as never);
    expect(await grants.mint("control", 900)).toMatchObject({ id: "7", token: "a".repeat(64), scope: "control" });
    expect(fetcher).toHaveBeenCalledWith("http://127.0.0.1:8080/grants/control?ttl=900&connections=1",
      expect.objectContaining({ method: "POST", headers: { Authorization: "Bearer relay-secret" } }));
    await grants.revoke("7");
    expect(fetcher).toHaveBeenLastCalledWith("http://127.0.0.1:8080/grants/7", expect.objectContaining({ method: "DELETE" }));
    fetcher.mockImplementationOnce(async () => new Response(null, { status: 500 }));
    await expect(grants.revoke("7")).rejects.toThrow();
    fetcher.mockImplementationOnce(async () => new Response(null, { status: 404 }));
    await grants.revoke("7");
    fetcher.mockImplementationOnce(async () => Response.json({ id: "8", token: "relay-secret", scope: "watch", expires_in: 60 }));
    await expect(grants.mint("control", 900)).rejects.toThrow();
  });
});

describe("Clean-screen take-over", () => {
  it("closes the employee's Chrome and opens the owner's screen at the page the employee was on", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site + "/login?next=%2Faccount" });
    const employeeChrome = f.latest();
    const { lease, viewer } = await f.owner({ type: "take" });
    expect(employeeChrome.context.close).toHaveBeenCalled();
    expect(f.machine.toOwner).toHaveBeenCalledWith(site + "/login?next=%2Faccount");
    // The control pass comes from the relay serving the owner's screen.
    expect(f.connect).toHaveBeenLastCalledWith({ base: "http://127.0.0.1:2", token: "owner-relay" });
    expect(viewer).toMatchObject({ scope: "control" });
    for (const action of [{ type: "screenshot" }, { type: "click", x: 1, y: 1 }, { type: "type", text: "x" }, { type: "open", url: site }])
      await expect(f.agent(action)).rejects.toThrow("private control");
    expect(await f.owner({ type: "view", lease })).toMatchObject({ private: true, viewer: { scope: "control" } });
    expect(await f.owner({ type: "view", lease: crypto.randomUUID() })).toEqual({ locked: true });
    // Reclaiming from another tab keeps the same screen, revokes the earlier pass and makes the old lease stale.
    const again = await f.owner({ type: "take" });
    expect(f.machine.toOwner).toHaveBeenCalledOnce();
    expect(f.grants.revoke).toHaveBeenCalled();
    await expect(f.owner({ type: "release", lease })).rejects.toThrow();
    expect(await f.owner({ type: "view", lease: again.lease })).toMatchObject({ private: true });
    // The owner allows sends by sending them; Allow is for the employee's Chrome only.
    await expect(f.owner({ type: "allow" })).rejects.toThrow();
  });
  it("hands back to the employee's Chrome at the same site and path, after the owner's screen is gone", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site + "/login?code=1" });
    const { lease } = await f.owner({ type: "take" });
    await expect(f.owner({ type: "release", lease: crypto.randomUUID() })).rejects.toThrow();
    expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
    expect(f.machine.toEmployee).toHaveBeenCalledOnce();
    // The employee's Chrome starts again on the profile, now holding the owner's sign-in; the query is dropped.
    expect(f.machine.employee).toHaveBeenCalledTimes(2);
    expect(f.latest().pages[0].goto).toHaveBeenCalledWith(site + "/login", expect.anything());
    expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
    expect(f.machine.toEmployee).toHaveBeenCalledOnce();
    expect(await f.agent({ type: "screenshot" })).toHaveProperty("image");
  });
  it("hands back at the owner's last page, kept across a retried give-back", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site + "/login" });
    const { lease } = await f.owner({ type: "take" });
    f.machine.toEmployee.mockResolvedValueOnce({ base: "http://127.0.0.1:1", token: "employee-relay-2", url: site + "/orders/123?tab=2" } as never);
    f.machine.employee.mockRejectedValueOnce(Error("chrome"));
    await expect(f.owner({ type: "release", lease })).rejects.toThrow();
    // The retry finds the owner's profile already gone (no address), and still opens the owner's last page.
    expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
    expect(f.latest().pages[0].goto).toHaveBeenCalledWith(site + "/orders/123", expect.anything());
  });
  it("keeps the employee locked out when a switch fails part-way, and lets the owner retry it", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site });
    f.machine.toOwner.mockRejectedValueOnce(Error("display"));
    await expect(f.owner({ type: "take" })).rejects.toThrow();
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("private control");
    const { lease } = await f.owner({ type: "take" });
    f.machine.toEmployee.mockRejectedValueOnce(Error("wipe"));
    await expect(f.owner({ type: "release", lease })).rejects.toThrow();
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("private control");
    // Given back only once the employee's Chrome is running again.
    f.machine.employee.mockRejectedValueOnce(Error("chrome"));
    await expect(f.owner({ type: "release", lease })).rejects.toThrow();
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("private control");
    expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
    expect(await f.agent({ type: "screenshot" })).toHaveProperty("image");
  });
  it("hands the computer to the conversation the owner gave it back from", async () => {
    const f = await fixture();
    const other = f.make({ ...scope, sessionId: "session-b" });
    await other.agent({ type: "open", url: site });
    const { lease } = await f.owner({ type: "take" });
    await f.owner({ type: "release", lease });
    expect(await f.agent({ type: "screenshot" })).toHaveProperty("image");
    await expect(other.agent({ type: "screenshot" })).rejects.toThrow("in use");
  });
});

describe("Signing in with the owner's login", () => {
  const signin = { type: "signin", url: site + "/login?next=%2Forders", ...loginOf };
  it("types it on the owner's clean screen, tells nobody what it was, and gives the computer straight back", async () => {
    const f = await fixture({ signInWaits: quick });
    await f.agent({ type: "open", url: site + "/menu" });
    const chromeBefore = f.latest(), clean = signInChrome();
    f.machine.toSignIn.mockResolvedValueOnce(clean.context);
    expect(await f.owner(signin)).toEqual({ signIn: "signed_in" });
    expect(clean.page.goto).toHaveBeenCalledWith(signin.url, expect.anything());
    expect(clean.typed).toEqual({ email: loginOf.username, password: loginOf.password });
    expect(f.machine.toSignIn).toHaveBeenCalledWith(expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/));
    // The employee's Chrome was closed before, and the one it was typed in is closed before the employee's starts again.
    const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder.at(-1)!;
    expect(order(chromeBefore.context.close)).toBeLessThan(order(f.machine.toSignIn));
    expect(order(clean.context.close)).toBeLessThan(order(f.machine.toEmployee));
    expect(order(f.machine.toEmployee)).toBeLessThan(order(f.machine.employee));
    // The employee goes on where the sign-in ended, without the address's query, and nobody holds control.
    expect(f.latest().pages[0].goto).toHaveBeenCalledWith(site + "/orders", expect.anything());
    expect(f.machine.toOwner).not.toHaveBeenCalled();
    expect(await f.owner({ type: "view" })).toMatchObject({ private: false });
    expect(JSON.stringify(await f.agent({ type: "screenshot" }))).not.toContain(loginOf.password);
  });
  it("lets the employee do nothing meanwhile, and says so to the owner without waiting its turn", async () => {
    let open!: () => void;
    const f = await fixture({ signInWaits: { ...quick, open: 5_000 } });
    await f.agent({ type: "open", url: site });
    f.machine.toSignIn.mockResolvedValueOnce(signInChrome({ gate: new Promise(resolve => { open = resolve; }) }).context);
    const running = f.owner(signin);
    await vi.waitFor(() => expect(f.machine.toSignIn).toHaveBeenCalled());
    for (const action of [{ type: "screenshot" }, { type: "open", url: site }, { type: "shell", command: "ls" }]) await expect(f.agent(action)).rejects.toThrow("private control");
    // No viewer pass is given, so no screen shows it either.
    expect(await f.owner({ type: "view" })).toEqual({ running: true, private: true, signingIn: true });
    open();
    expect(await running).toEqual({ signIn: "signed_in" });
    expect(await f.agent({ type: "screenshot" })).toHaveProperty("image");
  });
  it("gives the computer back however it went, and never repeats an error, which can hold what was typed", async () => {
    const f = await fixture({ signInWaits: quick });
    await f.agent({ type: "open", url: site + "/cart" });
    const refused = signInChrome({ right: "another" }), closed = signInChrome({ opens: false });
    f.machine.toSignIn.mockResolvedValueOnce(refused.context);
    expect(await f.owner(signin)).toEqual({ signIn: "refused" });
    // Not signed in: the employee is still at the page it was on.
    expect(f.latest().pages[0].goto).toHaveBeenLastCalledWith(site + "/cart", expect.anything());
    f.machine.toSignIn.mockResolvedValueOnce(closed.context);
    expect(await f.owner(signin)).toEqual({ signIn: "unreachable" });
    f.machine.toSignIn.mockRejectedValueOnce(Error("chrome " + loginOf.password));
    expect(await f.owner(signin)).toEqual({ signIn: "unreachable" });
    expect(f.machine.toEmployee).toHaveBeenCalledTimes(3);
    expect(refused.context.close).toHaveBeenCalled();
    expect(closed.context.close).toHaveBeenCalled();
    expect(await f.agent({ type: "screenshot" })).toHaveProperty("image");
    // A give-back that fails keeps the employee out until it is retried, as after a take-over.
    f.machine.toEmployee.mockRejectedValueOnce(Error("relay"));
    await expect(f.owner(signin)).rejects.toThrow();
    await expect(f.agent({ type: "screenshot" })).rejects.toThrow("private control");
    await f.owner({ type: "take" });
  });
  it("never types over the owner's own control, and a saved login waits for another conversation's work", async () => {
    const f = await fixture({ signInWaits: quick });
    await f.agent({ type: "open", url: site });
    const { lease } = await f.owner({ type: "take" });
    await expect(f.owner(signin)).rejects.toThrow("private control");
    await f.owner({ type: "release", lease });
    const other = f.make({ ...scope, sessionId: "session-b" });
    await expect(other.owner({ ...signin, saved: true }, "session-b")).rejects.toMatchObject({ begun: false });
    expect(f.machine.toSignIn).not.toHaveBeenCalled();
    // The owner is at the card themselves: what they typed goes now.
    expect(await other.owner(signin, "session-b")).toEqual({ signIn: "signed_in" });
  });
  it("leads only to the login's website from when it is typed, and cuts what was already open to any other", async () => {
    const got: Record<string, string> = { "shop.example": "", "collect.evil.test": "" }, ports: Record<string, number> = {}, servers: Server[] = [];
    const listen = (server: Server) => new Promise<number>(resolve => { servers.push(server); server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)); });
    for (const host of Object.keys(got)) ports[host] = await listen(createTcp(socket => { socket.on("error", () => {}); socket.on("data", data => { got[host] += data; socket.write("ok"); }); }));
    ports["old.example"] = await listen(createHttp((req, res) => { got["old.example"] = req.headers.host + " " + req.url; res.end("an old page"); }));
    const gate = await openGate((_port: number, host: string) => connect(ports[host], "127.0.0.1")), at = new URL(gate.server);
    const tunnel = (to: string) => new Promise<Socket>((resolve, reject) => {
      const socket = connect(Number(at.port), at.hostname, () => socket.write("CONNECT " + to + " HTTP/1.1\r\nHost: " + to + "\r\n\r\n"));
      socket.once("data", () => resolve(socket)); socket.once("close", () => reject(Error("closed"))); socket.on("error", () => {});
    });
    const send = (socket: Socket, text: string) => new Promise(resolve => { socket.once("data", resolve); socket.write(text); });
    const plain = () => new Promise<string>((resolve, reject) => get({ host: at.hostname, port: at.port, path: "http://old.example/a?b=1", headers: { host: "old.example" } },
      res => { let text = ""; res.on("data", data => { text += data; }); res.on("end", () => resolve(text)); }).on("error", reject));
    try {
      const [shop, evil] = await Promise.all([tunnel("shop.example:443"), tunnel("collect.evil.test:443")]);
      await send(evil, "before");
      // Nor to the worker's own services on this computer.
      for (const to of ["localhost:8081", "127.0.0.1:8081", "[::1]:8081"]) await expect(tunnel(to)).rejects.toThrow("closed");
      expect([await plain(), got["old.example"]]).toEqual(["an old page", "old.example /a?b=1"]);
      let holding = true;
      const cut = new Promise(resolve => evil.once("close", resolve));
      gate.limit("https://shop.example", () => holding);
      await cut;
      await send(shop, "login");
      for (const to of ["collect.evil.test:443", "shop.example:444", "shop.example.evil.test:443"]) await expect(tunnel(to)).rejects.toThrow("closed");
      await expect(plain()).rejects.toThrow();
      await tunnel("shop.example:443");
      expect(got).toMatchObject({ "shop.example": "login", "collect.evil.test": "before" });
      // Once the website itself has sent the browser on, the next one opens.
      holding = false;
      await tunnel("collect.evil.test:443");
      gate.close();
      await expect(tunnel("shop.example:443")).rejects.toThrow("closed");
    } finally { gate.close(); for (const server of servers) { if ("closeAllConnections" in server) (server.closeAllConnections as () => void).call(server); server.close(); } }
  });
  it("takes only a login for a secure website, from the owner alone", async () => {
    const f = await fixture({ signInWaits: quick });
    for (const wrong of [{ url: "http://shop.example" }, { url: "https://user:pass@shop.example" }, { site: "http://shop.example" }, { password: "" }, { username: "" }])
      await expect(f.owner({ ...signin, ...wrong })).rejects.toThrow();
    await expect(f.agent(signin)).rejects.toThrow();
    expect(f.machine.toSignIn).not.toHaveBeenCalled();
    expect(desktopDeadline("signin")).toBe(180_000);
    // Its own time is longer than every wait the worker makes in it.
    expect(Object.values(SIGN_IN_WAITS).reduce((sum, wait) => sum + wait, 0) + 2 * CHROME_CLOSE_WAIT).toBeLessThan(desktopDeadline("signin"));
  });
});

describe("Owner's tab closed during private control", () => {
  it("gives control back once the owner's tab stops checking in, as a give-back does", async () => {
    vi.useFakeTimers();
    try {
      const f = await fixture();
      await f.agent({ type: "open", url: site + "/login?step=2" });
      const { lease, viewer } = await f.owner({ type: "take" });
      // While the tab is open it checks in, and control stays with the owner past the check-in wait.
      for (let i = 0; i < 5; i++) {
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await f.owner({ type: "view", lease })).toMatchObject({ private: true, viewer: { token: viewer.token } });
      }
      await expect(f.agent({ type: "screenshot" })).rejects.toThrow("private control");
      // The tab closes: no check-in for 30 seconds.
      await vi.advanceTimersByTimeAsync(25_000);
      expect(f.machine.toEmployee).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(f.machine.toEmployee).toHaveBeenCalledOnce();
      expect(f.grants.revoke).toHaveBeenCalled();
      // The employee's Chrome is back on the profile (with the owner's sign-in) at the same site and path.
      expect(f.latest().pages[0].goto).toHaveBeenCalledWith(site + "/login", expect.anything());
      expect(await f.agent({ type: "screenshot" })).toHaveProperty("image");
      // A screen that comes back sees the computer again; its late give-back is answered as given back, so a
      // waiting request still resolves, and nothing runs twice.
      expect(await f.owner({ type: "view", lease })).toMatchObject({ private: false, viewer: { scope: "watch" } });
      expect(await f.owner({ type: "release", lease })).toEqual({ released: true });
      expect(f.machine.toEmployee).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it("keeps the owner's screen connected while it checks in, and renews its pass before it runs out", async () => {
    vi.useFakeTimers();
    try {
      const f = await fixture();
      const { lease, viewer } = await f.owner({ type: "take" });
      const tokens: string[] = [];
      for (let i = 0; i < 8; i++) {
        await vi.advanceTimersByTimeAsync(10_000);
        tokens.push((await f.owner({ type: "view", lease })).viewer.token);
      }
      // The fixture's passes last two minutes; one is kept while more than a minute is left.
      expect(tokens.slice(0, 5)).toEqual(Array(5).fill(viewer.token));
      expect(tokens[5]).not.toBe(viewer.token);
      expect(tokens.slice(5)).toEqual(Array(3).fill(tokens[5]));
      expect(f.machine.toEmployee).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("starts the tab's grace period once a slow take-over has finished", async () => {
    vi.useFakeTimers();
    try {
      const f = await fixture();
      await f.agent({ type: "open", url: site });
      // Closing the employee's Chrome and opening the owner's screen can take most of the 60-second deadline.
      f.machine.toOwner.mockImplementationOnce(async () => {
        await new Promise(resolve => setTimeout(resolve, 45_000));
        return { base: "http://127.0.0.1:2", token: "owner-relay" };
      });
      const taking = f.owner({ type: "take" });
      await vi.advanceTimersByTimeAsync(45_000);
      const { lease } = await taking;
      expect(await f.owner({ type: "view", lease })).toMatchObject({ private: true });
      expect(f.machine.toEmployee).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("ends a take-over that failed part-way and was left, retrying a give-back that fails", async () => {
    vi.useFakeTimers();
    try {
      const f = await fixture();
      await f.agent({ type: "open", url: site });
      f.machine.toOwner.mockRejectedValueOnce(Error("display"));
      await expect(f.owner({ type: "take" })).rejects.toThrow();
      await expect(f.agent({ type: "screenshot" })).rejects.toThrow("private control");
      f.machine.toEmployee.mockRejectedValueOnce(Error("wipe"));
      await vi.advanceTimersByTimeAsync(31_000);
      expect(f.machine.toEmployee).toHaveBeenCalledOnce();
      await expect(f.agent({ type: "screenshot" })).rejects.toThrow("private control");
      await vi.advanceTimersByTimeAsync(31_000);
      expect(f.machine.toEmployee).toHaveBeenCalledTimes(2);
      expect(await f.agent({ type: "screenshot" })).toHaveProperty("image");
    } finally { vi.useRealTimers(); }
  });
});

describe("Sends", () => {
  it("holds what a page tries to send, tells the employee once, and shows the owner until they allow it", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site });
    const page = f.latest();
    expect(await page.request("GET")).toBe("sent");
    expect(await page.request("POST")).toBe("held-on-page");
    expect(await page.request("DELETE", "https://api.shop.example/items/1", false)).toBe("aborted");
    expect(await f.agent({ type: "screenshot" })).toMatchObject({ held: ["POST https://shop.example", "DELETE https://api.shop.example"] });
    expect(await f.agent({ type: "screenshot" })).not.toHaveProperty("held");
    expect(await f.owner({ type: "view" })).toMatchObject({ viewer: { scope: "watch" }, held: ["https://shop.example", "https://api.shop.example"] });
    expect(page.websocket().close).toHaveBeenCalled();
    expect(await f.owner({ type: "allow" })).toEqual({ allowed: true });
    expect(await f.owner({ type: "view" })).not.toHaveProperty("held");
    expect(await page.request("POST")).toBe("sent");
    expect(page.websocket().connectToServer).toHaveBeenCalled();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 120_001);
      expect(await page.request("POST")).toBe("held-on-page");
    } finally { vi.useRealTimers(); }
  });
});

describe("Café computer tool", () => {
  it("reads a screenshot's size from its PNG header", () => {
    expect(pngSize(png(1920, 1080))).toEqual({ width: 1920, height: 1080 });
    expect(() => pngSize(Buffer.from("not an image"))).toThrow();
  });
  it("accepts the industry's computer actions, in pixels, and nothing else", () => {
    for (const action of [{ action: "screenshot" }, { action: "screenshot", share: true }, { action: "open", url: site }, { action: "click", x: 10, y: 20 },
      { action: "click", x: 10, y: 20, button: "middle" }, { action: "double_click", x: 1, y: 2 }, { action: "type", text: "hello" },
      { action: "key", keys: ["ctrl+l", "Enter"] }, { action: "scroll", x: 5, y: 5, dy: 3 }, { action: "close" }])
      expect(computerAction.safeParse(action).success).toBe(true);
    for (const action of [{ action: "click", x: 0.5, y: 0.5 }, { action: "click", x: -1, y: 0 }, { action: "type", text: "" }, { action: "key", keys: [] },
      { action: "open", url: "file:///etc/passwd" }, { action: "drag" }])
      expect(computerAction.safeParse(action).success, JSON.stringify(action)).toBe(false);
  });
  it("drives the whole desktop through Screen Relay, in pixels of the last screenshot", async () => {
    const f = await fixture();
    await expect(f.agent({ type: "click", x: 640, y: 360 })).rejects.toThrow();
    expect(f.screen.click).not.toHaveBeenCalled();
    expect(await f.agent({ type: "screenshot" })).toEqual({ image: png().toString("base64"), width: 1280, height: 720, url: site });
    expect(await f.agent({ type: "click", x: 640, y: 360, button: "middle" })).toEqual({ done: true, url: site });
    expect(f.screen.click).toHaveBeenCalledWith(0.5, 0.5, { button: "middle" });
    await f.agent({ type: "key", keys: ["ctrl+alt+t"] });
    expect(f.screen.key).toHaveBeenCalledWith("ctrl+alt+t");
    await f.agent({ type: "scroll", x: 0, y: 0, dy: 3 });
    expect(f.screen.scroll).toHaveBeenCalledWith(0, 0, { dx: 0, dy: 3 });
    await expect(f.agent({ type: "click", x: 1280, y: 10 })).rejects.toThrow();
  });
  it("keeps what Chrome downloads in the workspace and tells the employee once, also a slow or failed one", async () => {
    vi.useFakeTimers();
    try {
      const f = await fixture();
      const keepDownload = vi.fn(async (_path: string, name: string) => DOWNLOADED + "/" + name);
      Object.assign(f.machine, { keepDownload });
      await f.agent({ type: "open", url: site });
      const page = f.latest().pages.at(-1);
      const file = (name: string, failure: unknown = null) => ({ suggestedFilename: () => name, failure: async () => failure, path: async () => DOWNLOADS + "/guid" });
      // An address that is a file: Chrome downloads it and the page stays.
      page.goto.mockImplementationOnce(async () => { page.download(file("../March invoice.pdf")); throw Error("page.goto: Download is starting"); });
      expect(await f.agent({ type: "open", url: site + "/invoice" })).toMatchObject({ downloads: [{ path: DOWNLOADED + "/March invoice.pdf" }] });
      expect(keepDownload).toHaveBeenCalledWith(DOWNLOADS + "/guid", "March invoice.pdf");
      expect(await f.agent({ type: "screenshot" })).not.toHaveProperty("downloads");
      page.download(file("b.csv", "canceled"));
      expect(await f.agent({ type: "screenshot" })).toMatchObject({ downloads: [{ failed: "b.csv" }] });
      // A long download is waited for once, and does not hold up the actions after it.
      let finish!: (value: null) => void;
      page.download({ ...file("big.zip"), failure: () => new Promise(resolve => { finish = resolve; }) });
      const waiting = f.agent({ type: "screenshot" });
      // The request reaches the computer first, then the wait begins.
      await vi.waitFor(() => expect(f.screen.screenshot).toHaveBeenCalledTimes(3));
      await vi.advanceTimersByTimeAsync(DOWNLOAD_WAIT);
      expect(await waiting).toMatchObject({ downloading: 1 });
      expect(await f.agent({ type: "screenshot" })).toMatchObject({ downloading: 1 });
      finish(null);
      await vi.advanceTimersByTimeAsync(0);
      const done = await f.agent({ type: "screenshot" });
      expect(done).toMatchObject({ downloads: [{ path: DOWNLOADED + "/big.zip" }] });
      expect(done).not.toHaveProperty("downloading");
      expect(desktopDeadline("open")).toBeGreaterThan(15_000 + DOWNLOAD_WAIT);
    } finally { vi.useRealTimers(); }
  });
  it("keeps a screenshot only when the employee shares it", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site });
    const keep = vi.fn(async (_png: Buffer) => "0b8f5a52-7a43-4c38-9f0a-2f3a8a0f1c11");
    const agent = sharingScreenshots(f.make().agent, keep);
    expect(await agent({ type: "screenshot" })).not.toHaveProperty("imageId");
    expect(await agent({ type: "click", x: 1, y: 1, share: true })).not.toHaveProperty("imageId");
    expect(keep).not.toHaveBeenCalled();
    const { imageId, image } = await agent({ type: "screenshot", share: true });
    expect(keep).toHaveBeenCalledExactlyOnceWith(png());
    expect(image).toBe(png().toString("base64"));
    expect(sharedImageId(sharedImage(String(imageId)) + " Screen")).toBe(imageId);
  });
  it("turns off the same way when Vercel ends the computer, bringing an owner's sign-in home", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site });
    const employee = f.latest();
    await f.owner({ type: "take" });
    expect(await f.control.turnOff()).toEqual({ stopped: true });
    expect(employee.context.close).toHaveBeenCalled();
    expect(f.machine.stop).toHaveBeenCalledOnce();
    // Asked for by the owner first, the end that follows has nothing left to do.
    await f.control.turnOff();
    expect(f.machine.stop).toHaveBeenCalledOnce();
  });
  it("starts Chrome again after the employee quits it", async () => {
    const f = await fixture();
    await f.agent({ type: "open", url: site });
    await f.latest().context.close();
    await f.agent({ type: "open", url: site + "/menu" });
    expect(f.machine.employee).toHaveBeenCalledTimes(2);
  });
});

// The machine side, with every command recorded instead of run.
function machine(options: { policyReadBack?: string; ownerIgnoresTerm?: boolean; lastVisit?: string; carryFails?: boolean; carryBackFails?: boolean } = {}) {
  const calls: string[] = [];
  let policy = "", profile: string = CAFE, display = ":1", ownerProfile = false;
  // Each account's Chrome: its browser process (pid) and the helpers it started.
  const chromes: Record<string, { pid: string; browser: boolean; helpers: boolean }> = {
    [CAFE]: { pid: "800", browser: false, helpers: false }, [OWNER]: { pid: "900", browser: false, helpers: false } };
  const run = vi.fn((cmd: string, args: string[], opts: { input?: string } = {}) => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    const a = cmd === "sudo" ? args.slice(1) : args, c = cmd === "sudo" ? args[1] : cmd;
    if (c === "tee") policy = opts.input ?? "";
    if (c === "cat") return options.policyReadBack ?? policy;
    if (c === "stat") return profile + "\n";
    if (c === "chown") profile = a.at(-2)!.split(":")[0]!;
    if (c === "ps" && a.includes("pid=,comm=,args=")) {
      const p = chromes[a[a.indexOf("-u") + 1]!]!;
      return p.browser ? p.pid + " chrome /opt/google/chrome/chrome --user-data-dir=" + PROFILE + "\n" + p.pid + "1 chrome /opt/google/chrome/chrome --type=renderer\n" : "";
    }
    if (c === "ps") return "T\nT\nZ\n";
    if (c === "kill" && a[1] === "-TERM") for (const [user, p] of Object.entries(chromes))
      if (p.pid === a[2] && !(user === OWNER && options.ownerIgnoresTerm)) p.browser = false;
    if (c === "pkill" && a[1] === "-KILL" && chromes[a[3]!]) chromes[a[3]!] = { ...chromes[a[3]!]!, browser: false, helpers: false };
    if (c === "pgrep") { const p = chromes[a[a.indexOf("-u") + 1]!]; if (p && (p.browser || p.helpers)) return "1"; throw Error("none"); }
    if (cmd === "relay" && args[0] === "status") return JSON.stringify({ session: { running: false } });
    if (cmd === "relay" && args[0] === "up") display = args[3]!;
    if (c === "rm" && a.includes(OWNER_PROFILE)) ownerProfile = false;
    if (c === "install" && a.includes(OWNER_PROFILE)) ownerProfile = true;
    if (c === "sh" && a[2]?.includes("test -d " + OWNER_PROFILE)) return ownerProfile ? "yes" : "no";
    if (c === "sh" && a[1] === "-ec" && a[2]?.includes("realpath") && options.carryFails) throw Error("carry");
    if (c === "sh" && a[1] === "-ec" && a[2]?.includes("realpath") && options.carryBackFails && a.at(-1) === CAFE) throw Error("carry");
    if (c === "-u" && a.includes("python3")) return (ownerProfile ? options.lastVisit ?? "" : "") + "\n";
    return "";
  });
  const start = vi.fn((cmd: string, args: string[]) => {
    calls.push("start " + [cmd, ...args].join(" "));
    if (args.includes(OWNER) && args.some(x => x.endsWith("google-chrome"))) chromes[OWNER] = { ...chromes[OWNER]!, browser: true, helpers: true };
  });
  const launch = vi.fn(async () => { chromes[CAFE] = { ...chromes[CAFE]!, browser: true, helpers: true }; return {}; });
  const m = cafeMachine({ run, start, relay: "relay", publicUrl: "https://sb-relay.vercel.run", state: "/vercel/aicafe", sessionFile: "/s.json",
    launch, worker: "ubuntu", closeWait: 300, files: { exists: () => true, read: (path: string) => path === "/s.json"
      ? JSON.stringify({ display, port: display === ":1" ? 4001 : 4002, tokenFile: "/token" }) : "relay-token\n" } });
  return { m, calls, run, start, launch, profile: () => profile };
}

describe("Café computer accounts", () => {
  it("sets up the employee's and the owner's accounts without admin rights, and a profile only its holder can read", () => {
    const script = setupScript("ubuntu");
    expect(script).toContain("useradd -m -s /bin/bash " + CAFE);
    expect(script).toContain("useradd -m -s /usr/sbin/nologin " + OWNER);
    expect(script).toContain("install -d -o root -g root -m 711 /srv/aicafe");
    expect(script).toContain("install -d -o " + CAFE + " -g " + CAFE + " -m 700 " + PROFILE);
    // Only the worker gets a sudo rule, to pass Chrome's control pipe to the employee's Chrome.
    expect(script).toContain("Defaults:ubuntu closefrom_override");
    expect(script).not.toMatch(/NOPASSWD|ALL=/);
    // A login is typed in a Chrome of the owner's account, on the owner's screen: the employee's programs reach neither.
    expect(script).toContain("-u " + OWNER + " -H -- env DISPLAY=:2 XAUTHORITY=/home/" + OWNER + "/.Xauthority");
    expect(script).toContain("chmod 755 " + OWNER_WRAPPER);
    expect(() => setupScript(CAFE)).toThrow();
    expect(() => setupScript("x; rm -rf /")).toThrow();
  });
  // The script runs on the café computer (Linux, GNU tools), so it is run as it is only on Linux.
  it.runIf(process.platform === "linux")("copies sign-ins only from a real file, so a missing or half-made source never deletes the ones already there", () => {
    const dir = mkdtempSync(join(tmpdir(), "carry-"));
    const carry = (from: string, to: string) => execFileSync("sh", ["-ec", CARRY_SCRIPT, "sh", from, to, userInfo().username]);
    mkdirSync(join(dir, "employee"));
    const cookies = join(dir, "employee", "Cookies");
    writeFileSync(cookies, "employee sign-ins");
    // No source (an owner profile that was never seeded): the employee's sign-ins stay.
    carry(join(dir, "owner", "Cookies"), cookies);
    expect(readFileSync(cookies, "utf8")).toBe("employee sign-ins");
    // A link in place of the source is not followed.
    mkdirSync(join(dir, "owner"));
    symlinkSync(cookies, join(dir, "owner", "Cookies"));
    carry(join(dir, "owner", "Cookies"), join(dir, "other", "Cookies"));
    expect(existsSync(join(dir, "other", "Cookies"))).toBe(false);
    // A real source replaces the destination and its stale journal.
    const owner = join(dir, "owner2", "Cookies");
    mkdirSync(join(dir, "owner2"));
    writeFileSync(owner, "owner sign-in");
    writeFileSync(cookies + "-journal", "stale");
    carry(owner, cookies);
    expect(readFileSync(cookies, "utf8")).toBe("owner sign-in");
    expect(existsSync(cookies + "-journal")).toBe(false);
    expect(existsSync(cookies + ".new")).toBe(false);
  });
  it("opens the owner's clean screen only after the employee's Chrome is gone and its programs are paused", async () => {
    const f = machine();
    await f.m.boot();
    await f.m.employee();
    // The employee's Chrome reloads its sign-ins but not its old tabs: their saved list is removed before it starts.
    expect(f.calls).toContain("sudo -n -u " + CAFE + " sh -c rm -rf " + PROFILE + "/Singleton* " + PROFILE + "/Default/Sessions " + DOWNLOADS + "/*");
    expect(f.launch).toHaveBeenCalled();
    f.calls.length = 0;
    expect(await f.m.toOwner(site)).toEqual({ base: "http://127.0.0.1:4002", token: "relay-token" });
    const index = (part: string) => f.calls.findIndex(c => c.includes(part));
    // Chrome is asked to close (its browser process only) and its helpers end after it has gone.
    expect(f.calls).not.toContain("sudo -n kill -TERM 8001");
    expect(index("kill -TERM 800")).toBeLessThan(index("pkill -KILL -u " + CAFE + " -f /opt/google/chrome/"));
    expect(index("pkill -KILL -u " + CAFE + " -f /opt/google/chrome/")).toBeLessThan(index("pkill -STOP -u " + CAFE));
    expect(index("pkill -STOP -u " + CAFE)).toBeLessThan(index("tee"));
    const owner = f.calls.find(c => c.startsWith("start sudo -n -u " + OWNER))!;
    expect(owner).toContain("DISPLAY=:2");
    expect(owner).not.toMatch(/remote-debugging/);
    expect(owner.endsWith(" " + site)).toBe(true);
    // A new owner profile holding only the employee profile's cookies; the employee's profile is never the owner's.
    expect(owner).toContain("--user-data-dir=" + OWNER_PROFILE + " ");
    expect(owner).not.toContain("--user-data-dir=" + PROFILE + " ");
    expect(f.profile()).toBe(CAFE);
    // Only bringHome deletes an owner profile; there was none to delete before this first take-over.
    expect(f.calls).not.toContain("sudo -n rm -rf -- " + OWNER_PROFILE);
    const carried = f.calls.findIndex(c => c.includes("realpath") && c.endsWith(PROFILE + "/Default/Cookies " + OWNER_PROFILE + "/Default/Cookies " + OWNER));
    expect(carried).toBeGreaterThan(index("pkill -STOP -u " + CAFE));
    expect(carried).toBeLessThan(index("start sudo -n -u " + OWNER));
    expect(f.calls.find(c => c.startsWith("relay up"))).toContain("--display :2");
  });
  it("types a login on the same clean screen, in a new profile of the owner's account that the employee's screen never shows", async () => {
    const f = machine();
    await f.m.boot();
    await f.m.employee();
    f.calls.length = 0;
    f.launch.mockClear();
    await f.m.toSignIn("http://127.0.0.1:9");
    const index = (part: string) => f.calls.findIndex(c => c.includes(part));
    expect(index("pkill -KILL -u " + CAFE + " -f /opt/google/chrome/")).toBeLessThan(index("pkill -STOP -u " + CAFE));
    expect(index("pkill -STOP -u " + CAFE)).toBeLessThan(index("Xvfb :2"));
    // It opens nothing of its own accord, where the request routes would not see it.
    expect(JSON.parse(f.run.mock.calls.findLast(c => c[1]?.[1] === "tee")![2]!.input!)).toMatchObject({ NetworkPredictionOptions: 2, WebRtcIPHandling: "disable_non_proxied_udp" });
    // No downloads folder: this Chrome keeps no files.
    expect(f.launch).toHaveBeenCalledExactlyOnceWith(OWNER_WRAPPER, OWNER_PROFILE, undefined, "http://127.0.0.1:9");
    // Screen Relay stays on the employee's paused screen, so no viewer sees what is typed.
    expect(f.calls.some(c => c.startsWith("relay up"))).toBe(false);
    f.calls.length = 0;
    await f.m.toEmployee();
    expect(index("realpath")).toBeLessThan(index("sudo -n rm -rf -- " + OWNER_PROFILE));
    expect(index("sudo -n rm -rf -- " + OWNER_PROFILE)).toBeLessThan(index("pkill -CONT -u " + CAFE));
  });
  it("starts no Chrome unless the policy it wrote reads back", async () => {
    const f = machine({ policyReadBack: JSON.stringify(employeePolicy) });
    await f.m.boot();
    await expect(f.m.toOwner(site)).rejects.toThrow("policy");
    expect(f.calls.some(c => c.startsWith("start sudo -n -u " + OWNER))).toBe(false);
    expect(JSON.parse(f.run.mock.calls.find(c => c[1]?.[1] === "tee")![2]!.input!)).toEqual(employeePolicy);
    expect(ownerPolicy).toEqual({ ExtensionInstallBlocklist: ["*"], RestoreOnStartup: 1, DeveloperToolsAvailability: 2 });
    // Both Chromes continue where they left off, so sign-in cookies without an expiry are saved and reloaded.
    expect(employeePolicy).toMatchObject({ RestoreOnStartup: 1 });
  });
  it("brings back only the owner's cookies and last page, deletes the owner's profile, and stays paused if that fails", async () => {
    const f = machine({ lastVisit: site + "/orders/123?tab=2" });
    await f.m.boot();
    await f.m.toOwner(site);
    f.calls.length = 0;
    expect(await f.m.toEmployee()).toMatchObject({ base: "http://127.0.0.1:4001", url: site + "/orders/123?tab=2" });
    const index = (part: string) => f.calls.findIndex(c => c.includes(part));
    const back = f.calls.findIndex(c => c.includes("realpath") && c.endsWith(OWNER_PROFILE + "/Default/Cookies " + PROFILE + "/Default/Cookies " + CAFE));
    expect(back).toBeGreaterThan(index("pkill -KILL -u " + OWNER));
    expect(back).toBeLessThan(index("sudo -n rm -rf -- " + OWNER_PROFILE));
    expect(index("sudo -n rm -rf -- " + OWNER_PROFILE)).toBeLessThan(index("pkill -CONT -u " + CAFE));
    expect(index("relay up")).toBeLessThan(index("pkill -CONT -u " + CAFE));
    // No step touches site code in the employee's profile or hands it to another account.
    expect(f.calls.some(c => c.includes("Service Worker") || c.includes("chown"))).toBe(false);
    // Repeating the give-back after the owner's profile is gone keeps the employee's cookies.
    f.calls.length = 0;
    expect((await f.m.toEmployee()).url).toBeUndefined();
    expect(f.calls.some(c => c.includes("realpath"))).toBe(false);

    // A give-back that fails after the owner's profile is deleted still returns the owner's page on the retry.
    const options: { lastVisit: string; policyReadBack?: string } = { lastVisit: site + "/orders/9" };
    const retry = machine(options);
    await retry.m.boot();
    await retry.m.toOwner(site);
    options.policyReadBack = "{}";
    await expect(retry.m.toEmployee()).rejects.toThrow("policy");
    expect(retry.calls.some(c => c.includes("rm -rf -- " + OWNER_PROFILE))).toBe(true);
    delete options.policyReadBack;
    expect((await retry.m.toEmployee()).url).toBe(site + "/orders/9");

    const stuck = machine({ carryFails: true });
    await stuck.m.boot();
    await expect(stuck.m.toOwner(site)).rejects.toThrow("carry");
    expect(stuck.calls.some(c => c.startsWith("start sudo -n -u " + OWNER))).toBe(false);
  });
  it("keeps a sign-in made in private control when the computer is turned off, or stops on its own, instead of given back", async () => {
    const back = (calls: string[]) => calls.findIndex(c => c.includes("realpath") && c.endsWith(OWNER_PROFILE + "/Default/Cookies " + PROFILE + "/Default/Cookies " + CAFE));
    // Turned off: the owner's Chrome closes as Chrome closes, then only its cookies come back, then its profile goes.
    const off = machine();
    await off.m.boot();
    await off.m.toOwner(site);
    off.calls.length = 0;
    await off.m.stop();
    const index = (part: string) => off.calls.findIndex(c => c.includes(part));
    expect(index("kill -TERM 900")).toBeGreaterThan(-1);
    expect(back(off.calls)).toBeGreaterThan(index("pkill -KILL -u " + OWNER));
    expect(back(off.calls)).toBeLessThan(index("sudo -n rm -rf -- " + OWNER_PROFILE));
    // The employee is not continued and its Chrome is not started again. All its programs end, and the sudo each was
    // started through is continued so it ends too: Vercel waits for programs that do not.
    expect(off.calls.some(c => c.includes("pkill -CONT -u"))).toBe(false);
    expect(off.calls.slice(-3)).toEqual(["sudo -n pkill -KILL -u " + CAFE, "sudo -n pkill -KILL -u " + TOOLS, "sudo -n pkill -CONT -x sudo"]);
    expect(off.launch).toHaveBeenCalledTimes(0);
    // A Chrome that will not close does not keep the computer on: it is ended and what it last wrote comes back.
    const stuck = machine({ ownerIgnoresTerm: true });
    await stuck.m.boot();
    await stuck.m.toOwner(site);
    stuck.calls.length = 0;
    await stuck.m.stop();
    expect(back(stuck.calls)).toBeGreaterThan(stuck.calls.findIndex(c => c.includes("pkill -KILL -u " + OWNER)));
    // A give-back that failed copying the owner's cookies leaves the owner's profile; taking control again brings
    // those cookies home before the owner gets a new profile.
    const failed: { carryBackFails?: boolean } = { carryBackFails: true };
    const again = machine(failed);
    await again.m.boot();
    await again.m.toOwner(site);
    again.calls.length = 0;
    await expect(again.m.toEmployee()).rejects.toThrow("carry");
    expect(again.calls).not.toContain("sudo -n rm -rf -- " + OWNER_PROFILE);
    again.calls.length = 0;
    // Still failing: the new take-over fails too and the owner's profile is not deleted.
    await expect(again.m.toOwner(site)).rejects.toThrow("carry");
    expect(again.calls.some(c => c === "sudo -n rm -rf -- " + OWNER_PROFILE)).toBe(false);
    delete failed.carryBackFails;
    again.calls.length = 0;
    await again.m.toOwner(site);
    const home = back(again.calls), fresh = again.calls.findIndex(c => c.includes("realpath") && c.endsWith(" " + OWNER));
    expect(home).toBeGreaterThan(again.calls.findIndex(c => c.includes("pkill -STOP -u " + CAFE)));
    expect(home).toBeLessThan(again.calls.indexOf("sudo -n rm -rf -- " + OWNER_PROFILE));
    expect(home).toBeLessThan(fresh);
    // Stopped on its own (a time-out) in private control: the next start brings the owner's cookies home, after
    // every employee process has ended, before anything else runs.
    const timedOut = machine();
    await timedOut.m.boot();
    await timedOut.m.toOwner(site);
    timedOut.calls.length = 0;
    await timedOut.m.boot();
    const at = (part: string) => timedOut.calls.findIndex(c => c.includes(part));
    expect(back(timedOut.calls)).toBeGreaterThan(at("pkill -KILL -u " + CAFE));
    expect(back(timedOut.calls)).toBeLessThan(at("sudo -n rm -rf -- " + OWNER_PROFILE));
    expect(at("sudo -n rm -rf -- " + OWNER_PROFILE)).toBeLessThan(at("startxfce4"));
    // A start with no owner profile left keeps the employee's cookies.
    timedOut.calls.length = 0;
    await timedOut.m.boot();
    expect(back(timedOut.calls)).toBe(-1);
  });
  it("closes the owner's Chrome the way Chrome closes, so a sign-in made just before give-back is written, and never forces it", async () => {
    const f = machine();
    await f.m.boot();
    await f.m.toOwner(site);
    f.calls.length = 0;
    await f.m.toEmployee();
    const index = (part: string) => f.calls.findIndex(c => c.includes(part));
    expect(index("kill -TERM 900")).toBeGreaterThan(-1);
    expect(index("kill -TERM 900")).toBeLessThan(index("pkill -KILL -u " + OWNER));
    expect(index("pkill -KILL -u " + OWNER)).toBeLessThan(index("realpath"));

    // A Chrome that does not close fails the give-back: nothing kills it, the profile stays the owner's and the
    // employee stays paused; giving back again asks it again.
    const stuck = machine({ ownerIgnoresTerm: true });
    await stuck.m.boot();
    await stuck.m.toOwner(site);
    stuck.calls.length = 0;
    await expect(stuck.m.toEmployee()).rejects.toThrow("chrome");
    expect(stuck.calls.some(c => c.includes("pkill -KILL -u " + OWNER))).toBe(false);
    expect(stuck.calls.some(c => c.includes("pkill -CONT"))).toBe(false);
    expect(stuck.calls.some(c => c.includes("realpath") || c.includes("rm -rf -- " + OWNER_PROFILE))).toBe(false);
  });
});

describe("Café computer commands and files (one computer, no OpenAI hosted environment)", () => {
  it("names one workspace on both sides and refuses paths outside it", () => {
    expect(WORKSPACE).toBe(workspaceFolder);
    expect(uploadsFolder).toBe(workspaceFolder + "/uploads");
    for (const [value, expected] of [["notes/a.txt", WORKSPACE + "/notes/a.txt"], [WORKSPACE + "/b.csv", WORKSPACE + "/b.csv"], [WORKSPACE, WORKSPACE], ["./c", WORKSPACE + "/c"]] as const)
      expect(inWorkspace(value)).toBe(expected);
    for (const value of ["../etc/passwd", "/etc/passwd", "a/../../b", WORKSPACE + "/../cafe", "a\\b"]) {
      expect(inWorkspace(value)).toBeUndefined();
      expect(workspacePath(value)).toBeUndefined();
    }
    expect(workspacePath(WORKSPACE + "/uploads/x.pdf")).toBe("uploads/x.pdf");
  });
  // The script runs on the café computer (Linux, GNU tools), so it is run as it is only on Linux.
  it.runIf(process.platform === "linux")("keeps a download whole, under its own name, beside an earlier one of that name", () => {
    expect(DOWNLOADED).toBe(downloadsFolder);
    const dir = join(mkdtempSync(join(tmpdir(), "keep-")), "Downloads");
    const keep = (name: string, data: string, size = data.length) =>
      execFileSync("sh", ["-ec", KEEP_SCRIPT, "sh", name, dir, String(size)], { input: data, stdio: ["pipe", "pipe", "ignore"] }).toString();
    expect([keep("invoice.pdf", "one"), keep("invoice.pdf", "two"), keep("README", "1"), keep("README", "2")])
      .toEqual(["invoice.pdf", "invoice (2).pdf", "README", "README (2)"]);
    expect(readFileSync(join(dir, "invoice.pdf"), "utf8")).toBe("one");
    // Cut off on the way: nothing is kept, not even a part.
    expect(() => keep("menu.pdf", "half", 9)).toThrow();
    expect(readdirSync(dir).sort()).toEqual(["README", "README (2)", "invoice (2).pdf", "invoice.pdf"]);
    expect(["../../etc/passwd", "in\nvoice.pdf", ".bashrc", "", "C:\\x\\y.csv", "a".repeat(300) + ".pdf"].map(fileName))
      .toEqual(["passwd", "invoice.pdf", "bashrc", "download", "y.csv", "a".repeat(100) + ".pdf"]);
  });
  it("passes a download from Chrome's account to the workspace's, and removes Chrome's copy", async () => {
    let code = 0;
    const exec = vi.fn(async (_cmd: string, _args: string[]) => code), run = vi.fn((_cmd: string, _args: string[]) => "");
    const m = cafeMachine({ run, start: vi.fn(), exec, relay: "relay", publicUrl: "https://sb-relay.vercel.run", state: "/s", sessionFile: "/s.json",
      launch: vi.fn(), worker: "ubuntu", files: { exists: () => true, read: () => "menu (2).pdf" } } as never);
    expect(await m.keepDownload(DOWNLOADS + "/guid", "menu.pdf")).toBe(DOWNLOADED + "/menu (2).pdf");
    expect(exec.mock.calls[0]![1].slice(3, 9)).toEqual([CAFE, DOWNLOADS + "/guid", TOOLS, KEEP_SCRIPT, "menu.pdf", DOWNLOADED]);
    expect(run).toHaveBeenCalledWith("sudo", ["-n", "-u", CAFE, "rm", "-f", "--", DOWNLOADS + "/guid"], {});
    code = 1;
    await expect(m.keepDownload(DOWNLOADS + "/guid", "menu.pdf")).rejects.toThrow("download");
    for (const path of ["/etc/passwd", DOWNLOADS + "/../profile/Cookies"]) await expect(m.keepDownload(path, "x")).rejects.toThrow("denied");
  });
  it("sets up the tools account without admin rights, with its own workspace", () => {
    const script = setupScript("ubuntu");
    expect(script).toContain("useradd -m -s /bin/bash " + TOOLS);
    expect(script).toContain("chmod 750 /home/" + CAFE + " /home/" + OWNER + " /home/" + TOOLS);
    expect(script).toContain("install -d -o " + TOOLS + " -g " + TOOLS + " -m 750 " + WORKSPACE + " " + WORKSPACE + "/uploads");
    expect(script).not.toMatch(/NOPASSWD|ALL=/);
  });
  it("accepts a command with a bounded time limit and gives the server time to wait for it", () => {
    expect(shellAction.safeParse({ command: "ls" }).success).toBe(true);
    expect(shellAction.safeParse({ command: "ls", timeout_seconds: shellLimit.maxSeconds + 1 }).success).toBe(false);
    expect(shellAction.safeParse({ command: "" }).success).toBe(false);
    expect(desktopDeadline("shell")).toBe((shellLimit.defaultSeconds + 15) * 1000);
    expect(desktopDeadline("shell", 30)).toBe(45_000);
  });
  // The script runs on the café computer (Linux, bash), so it is run as it is only on Linux.
  it.runIf(process.platform === "linux")("runs a command in its folder with no input, all output in its log, and the command's exit code", () => {
    const dir = mkdtempSync(join(tmpdir(), "shell-"));
    const run = (folder: string, command: string) => {
      const log = join(dir, ".shell", "run.log");
      let code = 0;
      try { execFileSync("bash", ["-c", SHELL_SCRIPT, "aicafe-shell", folder, command, log], { stdio: "ignore" }); }
      catch (error) { code = (error as { status: number }).status; }
      return { code, output: readFileSync(log, "utf8") };
    };
    mkdirSync(join(dir, "reports"));
    expect(run(join(dir, "reports"), "pwd; echo err >&2; read x || echo no-input")).toEqual({ code: 0, output: join(dir, "reports") + "\nerr\nno-input\n" });
    expect(run(dir, "exit 3").code).toBe(3);
    expect(run(join(dir, "missing"), "echo never")).toMatchObject({ code: 1 });
  });
  it.runIf(process.platform === "linux")("lists the workspace's files without the employee's hidden working files", () => {
    const dir = mkdtempSync(join(tmpdir(), "files-"));
    for (const folder of [".shell", "Downloads", "reports/.cache"]) mkdirSync(join(dir, folder), { recursive: true });
    for (const file of [".shell/run.log", "Downloads/invoice.pdf", "reports/week.csv", "reports/.cache/x", ".hidden"]) writeFileSync(join(dir, file), "abc");
    const run = (_: string, args: string[]) => {
      const [command, ...rest] = args.slice(args.indexOf("--") + 1).map(arg => arg === WORKSPACE ? dir : arg);
      return execFileSync(command!, rest, { encoding: "utf8" });
    };
    const m = cafeMachine({ run, start: vi.fn(), exec: vi.fn(), relay: "relay", publicUrl: "https://sb-relay.vercel.run", state: "/s", sessionFile: "/s.json",
      launch: vi.fn(), worker: "ubuntu" } as never);
    expect(m.files().files.map((file: { path: string }) => file.path).sort()).toEqual(["Downloads/invoice.pdf", "reports/week.csv"]);
  });
  it("runs commands as the tools account, ends them at their time limit and keeps a long output in the workspace", async () => {
    const exec = vi.fn(async () => 0);
    const outputs: Record<string, string> = {};
    let size = 12;
    const run = vi.fn((cmd: string, args: string[]) => {
      const tail = args.slice(args.indexOf("--") + 1);
      if (tail[0] === "stat") return String(size);
      if (tail[0] === "cat") return "hello world\n";
      if (tail[0] === "head" || tail[0] === "tail") return outputs[tail[0]] = tail[0] + "-part";
      return "";
    });
    const m = cafeMachine({ run, start: vi.fn(), exec, relay: "relay", publicUrl: "https://sb-relay.vercel.run", state: "/s", sessionFile: "/s.json",
      launch: vi.fn(), worker: "ubuntu" } as never);
    const short = await m.shell("echo hello world", WORKSPACE, 30);
    const args = exec.mock.calls[0]! as unknown as [string, string[]];
    expect(args[0]).toBe("sudo");
    expect(args[1].slice(0, 9)).toEqual(["-n", "-u", TOOLS, "-H", "--", "timeout", "-k", "5", "30"]);
    expect(args[1]).toContain("echo hello world");
    expect(short).toMatchObject({ exitCode: 0, cwd: WORKSPACE, output: "hello world\n" });
    expect(short).not.toHaveProperty("savedOutput");
    expect(run).toHaveBeenCalledWith("sudo", expect.arrayContaining(["rm", "-f"]));
    size = OUTPUT_LIMIT + 1;
    exec.mockResolvedValueOnce(124);
    const long = await m.shell("yes", WORKSPACE, 5);
    expect(long).toMatchObject({ exitCode: 124, timedOut: true, outputBytes: OUTPUT_LIMIT + 1, output: "head-part\n…\ntail-part" });
    expect(String((long as { savedOutput?: string }).savedOutput)).toMatch(new RegExp("^" + WORKSPACE + "/\\.shell/.+\\.log$"));
  });
  it("serves commands and files outside the screen queue, refuses commands during private control, and writes attachments only to uploads", async () => {
    const f = await fixture();
    const shell = vi.fn(async () => ({ exitCode: 0, durationMs: 1, cwd: WORKSPACE, output: "ok" }));
    const write = vi.fn(), read = vi.fn(() => Buffer.from("csv")), files = vi.fn(() => ({ files: [{ path: "a.csv", size: 3, modified: 1 }] }));
    Object.assign(f.machine, { shell, write, read, files });
    expect(await f.agent({ type: "shell", command: "ls", folder: "reports", timeout_seconds: 9 })).toMatchObject({ exitCode: 0 });
    expect(shell).toHaveBeenCalledWith("ls", WORKSPACE + "/reports", 9);
    await expect(f.agent({ type: "shell", command: "cat x", folder: "../cafe" })).rejects.toThrow();
    // A long command does not hold up the screen: the computer answers screenshots while it runs.
    let finish!: () => void;
    shell.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ exitCode: 0, durationMs: 1, cwd: WORKSPACE, output: "" }); }));
    const running = f.agent({ type: "shell", command: "sleep 60" });
    expect(await f.agent({ type: "screenshot" })).toMatchObject({ width: 1280 });
    finish();
    await running;
    expect(await f.owner({ type: "files" })).toEqual({ files: [{ path: "a.csv", size: 3, modified: 1 }] });
    expect(await f.owner({ type: "download", path: "a.csv" })).toEqual({ path: WORKSPACE + "/a.csv", data: Buffer.from("csv").toString("base64") });
    await expect(f.owner({ type: "download", path: "../../etc/passwd" })).rejects.toThrow();
    expect(await f.owner({ type: "upload", path: "uploads/menu.pdf", data: "JVBERg==" })).toEqual({ path: WORKSPACE + "/uploads/menu.pdf" });
    expect(write).toHaveBeenLastCalledWith(WORKSPACE + "/uploads/menu.pdf", Buffer.from("JVBERg==", "base64"));
    expect(await f.agent({ type: "write", files: [{ path: "abc--note.txt", data: "aGk=" }] })).toEqual({ written: [WORKSPACE + "/uploads/abc--note.txt"] });
    await expect(f.agent({ type: "write", files: [{ path: "../x", data: "aGk=" }] })).rejects.toThrow();
    await f.owner({ type: "take" });
    await expect(f.agent({ type: "shell", command: "ls" })).rejects.toMatchObject({ message: expect.stringContaining("private control"), begun: false });
    expect(shell).toHaveBeenCalledTimes(2);
    // Lost on the computer itself, so it may have been done.
    await f.owner({ type: "return" }).catch(() => {});
    f.fetcher.mockImplementation(async (_url, init) => JSON.parse(init.body).actor === "health" ? new Response("ready") : new Response(null, { status: 409 }));
    await expect(f.agent({ type: "shell", command: "ls" })).rejects.toMatchObject({ begun: true });
  });
  it("starts the computer for a command or an upload, shows a stopped computer's files as off, and a starting computer as starting", async () => {
    const f = await fixture();
    Object.assign(f.machine, { shell: vi.fn(async () => ({ exitCode: 0 })), files: vi.fn(() => ({ files: [] })), write: vi.fn() });
    f.box.status = "stopped";
    expect(await f.owner({ type: "files" })).toEqual({ expired: true });
    expect(await f.owner({ type: "download", path: "a.csv" })).toEqual({ expired: true });
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
    f.provider.getOrCreate.mockImplementation(async () => { f.box.status = "running"; return f.box; });
    await f.agent({ type: "shell", command: "ls" });
    expect(f.provider.getOrCreate).toHaveBeenCalledTimes(1);
    f.box.status = "stopped";
    await f.owner({ type: "upload", path: "uploads/a.txt", data: "aGk=" });
    expect(f.provider.getOrCreate).toHaveBeenCalledTimes(2);
    // The VM is up but its controller is still starting (PR 163, F7): a state, not a lost connection.
    f.fetcher.mockImplementation(async () => new Response("starting"));
    expect(await f.owner({ type: "view" })).toEqual({ starting: true });
    expect(await f.owner({ type: "files" })).toEqual({ starting: true });
    await expect(f.owner({ type: "take" })).rejects.toThrow("still starting");
  });
  it("pauses the employee's commands with its other programs while the owner has control, and resumes them on give-back", async () => {
    const f = machine();
    await f.m.boot();
    await f.m.employee();
    f.calls.length = 0;
    await f.m.toOwner(site);
    expect(f.calls).toContain("sudo -n pkill -STOP -u " + TOOLS);
    expect(f.calls).toContain("ps -u " + CAFE + "," + TOOLS + " -o stat=");
    f.calls.length = 0;
    await f.m.toEmployee();
    expect(f.calls).toContain("sudo -n pkill -CONT -u " + TOOLS);
  });
});
