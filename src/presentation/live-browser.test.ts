import { describe, expect, it } from "vitest";
import { checkInEvery, computerSurface, nextCheck, site } from "./live-browser";

const call = (id: string, turn: string, args: Record<string, unknown>) =>
  ({ id, type: "mcp_call", server_label: "aicafe", name: "computer", turn_id: turn, status: "completed", arguments: args }) as never;

describe("café computer controls in the chat", () => {
  it("keep the controls on the latest turn with a computer step when a later turn only shares a screenshot", () => {
    const items = [call("a", "t1", { action: "open", url: "https://shop.example" }), call("b", "t2", { action: "screenshot", share: true })];
    expect(computerSurface(items, "t2")).toEqual({ latestTurn: "t1", fallback: false });
  });

  it("move the controls after the messages when only shared screenshots or no steps are loaded", () => {
    expect(computerSurface([call("b", "t2", { action: "screenshot", share: true })], "t2")).toEqual({ latestTurn: undefined, fallback: true });
    expect(computerSurface([], "t1")).toEqual({ latestTurn: undefined, fallback: true });
    expect(computerSurface([], undefined)).toEqual({ latestTurn: undefined, fallback: false });
  });

  it("show the controls on the newest computer turn, once", () => {
    const items = [call("a", "t1", { action: "click", x: 1, y: 1 }), call("c", "t3", { action: "screenshot" })];
    expect(computerSurface(items, "t3")).toEqual({ latestTurn: "t3", fallback: false });
  });
  it("show the whole site address, keeping periods inside the host name", () => {
    expect(site("Done. Chrome shows shop.example/account.")).toBe("shop.example/account");
    expect(site("Screen 1280×800 pixels. Chrome shows www.google.com.")).toBe("www.google.com");
    expect(site({ content: [{ type: "text", text: "Done. Chrome shows accounts.google.com/signin." }] })).toBe("accounts.google.com/signin");
    expect(site("The computer is off.")).toBeUndefined();
  });
  it("check in every 10 seconds while this screen holds control, keep checking while another screen holds it, and otherwise renew the pass before it ends", () => {
    const now = 1_000_000;
    const pass = (scope: "watch" | "control", left: number) => ({ url: "https://sb-relay.vercel.run", token: "t", scope, expiresAt: now + left });
    expect(checkInEvery).toBe(10_000);
    expect(nextCheck({ private: true, viewer: pass("control", 300_000) }, true, now)).toBe(10_000);
    // A give-back that failed part-way has no pass, and the screen still checks in.
    expect(nextCheck({ private: true }, true, now)).toBe(10_000);
    expect(nextCheck({ private: true, viewer: pass("control", 20_000) }, true, now)).toBe(5_000);
    expect(nextCheck({ locked: true }, false, now)).toBe(10_000);
    expect(nextCheck({ private: false, viewer: pass("watch", 120_000) }, false, now)).toBe(90_000);
    expect(nextCheck({ expired: true }, true, now)).toBeUndefined();
    expect(nextCheck({}, false, now)).toBeUndefined();
  });
});
