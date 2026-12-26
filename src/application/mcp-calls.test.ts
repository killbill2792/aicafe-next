import { describe, expect, it } from "vitest";
import { squareTools } from "../integration/square-mcp";
import { interrupts } from "./mcp-calls";

describe("Square calls", () => {
  it("a failed Square call leaves nothing half done, because the Square grant only reads", () => {
    expect(squareTools.map(interrupts)).toEqual([false, false, false]);
    expect(interrupts("a_tool_the_app_does_not_know")).toBe(true);
  });
});
