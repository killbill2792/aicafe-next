import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, vi } from "vitest";
import { readPresentationReference } from "../application/conversation-contract";
import { serveBusinessMcp, ToolFailure, type EmployeeTools } from "./business-mcp";

describe("business MCP over the official HTTP transport", () => {
  it("discovers native SQL and returns sourced results or tool errors", async () => {
    let revokeAfterQuery = false;
    let revoked = false;
    const query = vi.fn(async (sql: string) => {
      if (sql === "select unavailable") throw new ToolFailure("PostgreSQL could not find that column.");
      if (revokeAfterQuery) revoked = true;
      return { columns: [{ name: "total" }], rows: [["237"]] };
    });
    const tools: EmployeeTools = {
      releaseResponse: async (response) => {
        if (revoked) throw new ToolFailure("Grant revoked.");
        return response;
      },
      query, profile: async () => ({ name: "Luna" }), lessons: async () => [],
      learn: async (_id, lesson) => lesson, revise: async (_id, revision) => ({ revision }),
      coworkers: async () => [], askCoworker: async () => ({ status: "idle" }),
      coworkerResult: async () => ({ status: "completed" }),
    };
    const client = new Client({ name: "workforce-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL("https://fixture.test/mcp"), {
      fetch: async (url, options) => {
        const request = new Request(url, options);
        return request.method === "POST" ? serveBusinessMcp(request, tools) : new Response(null, { status: 405 });
      },
    });
    try {
      await client.connect(transport);
      const { tools: listed } = await client.listTools();
      expect(listed.map(({ name }) => name)).toEqual(expect.arrayContaining([
        "query_business", "employee_lessons", "ask_coworker", "present",
      ]));
      const sql = "with current as (select sum(net_sales_cents) total from orders) select * from current";
      const result = await client.callTool({ name: "query_business", arguments: { sql } });
      expect(query).toHaveBeenCalledWith(sql, expect.any(AbortSignal));
      expect(result).toMatchObject({ content: [{ type: "text", text: expect.stringContaining("237") }] });
      expect(await client.callTool({ name: "query_business", arguments: { sql: "select unavailable" } })).toMatchObject({ isError: true });
      // Every presentation gets its own server-assigned reference, readable back from the tool output.
      const choice = { component: "choice", props: { question: "Approve?", options: [{ label: "Yes" }] }, fallback: "Approve?" };
      const first = readPresentationReference((await client.callTool({ name: "present", arguments: choice })).content);
      const second = readPresentationReference((await client.callTool({ name: "present", arguments: choice })).content);
      expect(first).toMatch(/^[0-9a-f-]{36}$/);
      expect(second).toMatch(/^[0-9a-f-]{36}$/);
      expect(second).not.toBe(first);
      revokeAfterQuery = true;
      const blocked = await serveBusinessMcp(new Request("https://fixture.test/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 42, method: "tools/call", params: { name: "query_business", arguments: { sql } } }),
      }), tools);
      expect(blocked.status).toBe(401);
      expect(await blocked.text()).toBe("");
    } finally {
      await client.close();
    }
  });
});
