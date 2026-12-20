import { describe, expect, it } from "vitest";
import { computerSurface, site } from "./live-browser";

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
});
