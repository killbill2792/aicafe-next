import { describe, expect, it, vi } from "vitest";
import { desktopName, desktopOrigin, desktopPilotImage, vercelDesktop } from "./vercel-desktop";
import { RelayError } from "screen-relay";

const scope = { businessId: "cafe-a", ownerId: "owner-a", employeeId: "employee-a", sessionId: "session-a" };
const image = "vercel-labs/screen-relay/sandbox-desktop@sha256:" + "c".repeat(64);
const origin = "https://sb-test.vercel.run";
const token = "a".repeat(64);
const grant = "b".repeat(64);

function fixture() {
  let active = false, revoked = false, relayRunning = false;
  const commands: string[][] = [];
  const box = {
    get status() { return active ? "running" : "stopped"; },
    networkPolicy: "deny-all",
    domain: () => origin,
    runCommand: vi.fn(async (_cmd: string, args: string[]) => {
      commands.push(args);
      if (args[0] === "up") relayRunning = true;
      return { exitCode: relayRunning ? 0 : 1, stdout: async () => JSON.stringify({ session: { running: relayRunning, url: origin, token } }) };
    }),
    stop: vi.fn(async () => { active = relayRunning = false; return { status: "stopped" }; }),
  };
  const handle = Object.assign(box, { currentSession: () => box });
  const provider = {
    getOrCreate: vi.fn(async () => { active = true; return handle; }),
    get: vi.fn(async () => handle),
  };
  const send = vi.fn(async () => ({ events: 1 }));
  const screenshot = vi.fn(async () => new Uint8Array([1, 2, 3]));
  const relay = vi.fn(() => ({ screenshot, click: send, key: send, type: send }));
  const request = vi.fn(async () => Response.json({ token: grant, scope: "control", expires_in: 300 }));
  const auth = vi.fn(async () => { if (revoked) throw Error("Revoked"); });
  const desktop = vercelDesktop(scope, "secret", image, auth, provider as never, relay as never, request as never);
  return { desktop, provider, box, send, screenshot, relay, request, commands, revoke: () => { revoked = true; } };
}
describe("Vercel desktop pilot boundary", () => {
  it("only enables a pinned image for the explicit nonproduction owner account", () => {
    const env = { AICAFE_DESKTOP_PILOT_ACCOUNT: "cafe-a:owner-a", AICAFE_DESKTOP_PILOT_IMAGE: image, VERCEL_ENV: "preview" };
    expect(desktopPilotImage(scope, env)).toBe(image);
    expect(desktopPilotImage({ ...scope, businessId: "cafe-b" }, env)).toBeUndefined();
    expect(desktopPilotImage({ ...scope, ownerId: "owner-b" }, env)).toBeUndefined();
    expect(desktopPilotImage(scope, { ...env, VERCEL_ENV: "production" })).toBeUndefined();
    expect(desktopPilotImage(scope, { ...env, AICAFE_DESKTOP_PILOT_IMAGE: "latest" })).toBeUndefined();
  });
  it("uses stable names and isolates every tenant, owner, employee and session", () => {
    const name = desktopName(scope, "secret");
    expect(desktopName(scope, "secret")).toBe(name);
    for (const key of ["businessId", "ownerId", "employeeId", "sessionId"] as const)
      expect(desktopName({ ...scope, [key]: "other" }, "secret")).not.toBe(name);
    expect(name).not.toContain(scope.businessId);
    for (const bad of ["http://sb-test.vercel.run", "https://example.com", origin + "/?secret=x", origin + ".evil.com"])
      expect(() => desktopOrigin(bad)).toThrow();
  });
  it("does not allocate from viewing or observing; opens on demand and stops without deleting", async () => {
    const f = fixture();
    await expect(f.desktop.viewer()).rejects.toThrow("stopped");
    expect(f.provider.getOrCreate).not.toHaveBeenCalled();
    const opened = await f.desktop.open();
    expect(JSON.stringify(opened)).not.toContain(token);
    expect(f.provider.getOrCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: desktopName(scope, "secret"), persistent: true, networkPolicy: "deny-all", timeout: 900000,
    }));
    expect(f.commands.filter(c => c[0] === "up")).toHaveLength(1);
    await f.desktop.open();
    expect(f.commands.filter(c => c[0] === "up")).toHaveLength(1);
    expect(await f.desktop.screenshot()).toEqual(new Uint8Array([1, 2, 3]));
    await f.desktop.click(0.5, 0.5);
    expect(f.send).toHaveBeenCalledWith(0.5, 0.5, { button: undefined });
    await f.desktop.stop();
    await expect(f.desktop.screenshot()).rejects.toThrow("stopped");
    expect(f.provider.get).toHaveBeenCalledWith({ name: desktopName(scope, "secret"), resume: false });
    await f.desktop.open();
    expect(f.commands.filter(c => c[0] === "up")).toHaveLength(2);
  });
  it("issues only an expiring control grant in the owner viewer, not a relay owner token", async () => {
    const f = fixture();
    await f.desktop.open();
    const viewer = await f.desktop.viewer();
    expect(viewer.origin).toBe(origin);
    expect(viewer.html).toContain(grant);
    expect(viewer.html).not.toContain(token);
    expect(viewer.html).toContain("ui/initialize");
    expect(viewer.html).toContain("ui/notifications/size-changed");
    expect(f.request).toHaveBeenCalledWith(new URL("/grants/control?ttl=300", origin), expect.objectContaining({ redirect: "error", headers: { Authorization: "Bearer " + token } }));
    f.revoke();
    await expect(f.desktop.screenshot()).rejects.toThrow("Revoked");
    await expect(f.desktop.viewer()).rejects.toThrow("Revoked");
  });
  it("refuses a sandbox whose provider policy is not offline", async () => {
    const f = fixture();
    f.box.networkPolicy = "allow-all";
    await expect(f.desktop.open()).rejects.toThrow("no outbound network");
    expect(f.box.runCommand).not.toHaveBeenCalled();
  });
  it("preserves native input takeover and never retries input behind the owner", async () => {
    const f = fixture();
    await f.desktop.open();
    f.send.mockRejectedValueOnce(new RelayError("control_taken", "control taken"));
    await expect(f.desktop.type("fixture")).rejects.toThrow("control taken");
    expect(f.send).toHaveBeenCalledTimes(1);
  });
});
