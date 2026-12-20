import { describe, expect, it } from "vitest";
import { computerSurface } from "./live-browser";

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
});
