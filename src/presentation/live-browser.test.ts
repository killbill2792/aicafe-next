import { describe, expect, it } from "vitest";
import { checkInEvery, nextCheck, site, startingCheck, takeoverAction } from "./live-browser";

describe("café computer controls in the Computer panel", () => {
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
    // A computer that is still starting is checked again shortly, never shown as a lost connection (PR 163, F7).
    expect(nextCheck({ starting: true }, false, now)).toBe(startingCheck);
    expect(startingCheck).toBeLessThan(checkInEvery);
    // So is one that is being signed in with the owner's login.
    expect(nextCheck({ private: true, signingIn: true }, false, now)).toBe(startingCheck);
  });
});

describe("Take control pressed on a request in chat", () => {
  it("waits while the café computer starts and takes control once it runs, so the request is never dropped", () => {
    expect(takeoverAction({ starting: true })).toBeUndefined();
    expect(takeoverAction({ starting: true, expired: true }, "https://fixture.test")).toBeUndefined();
    expect(takeoverAction({ private: true, signingIn: true })).toBeUndefined();
    expect(takeoverAction({ private: false })).toEqual({ type: "take" });
    expect(takeoverAction({ expired: true }, "https://fixture.test")).toEqual({ type: "reopen", url: "https://fixture.test" });
    expect(takeoverAction({ expired: true, restart: "https://site.test/page" }, "https://fixture.test")).toEqual({ type: "reopen", url: "https://site.test/page" });
    expect(takeoverAction({ expired: true })).toBeUndefined();
  });
});
