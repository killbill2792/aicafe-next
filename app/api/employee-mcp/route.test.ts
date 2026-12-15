import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { POST } from "./route";

afterEach(() => vi.restoreAllMocks());

describe("employee MCP route", () => {
  it("records a request refused for a missing credential, with the MCP method and no secret", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await POST(new Request("https://fixture.test/api/employee-mcp", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    }));
    expect(response.status).toBe(401);
    expect(warn).toHaveBeenCalledWith("Employee MCP request rejected",
      { status: 401, reason: "no credential sent", method: "initialize" });
  });
});
