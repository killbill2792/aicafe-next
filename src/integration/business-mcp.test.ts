import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, vi } from "vitest";
import { serveBusinessMcp, ToolFailure, type EmployeeTools } from "./business-mcp";

describe("business MCP over the official HTTP transport", () => {
  it("discovers native SQL and returns sourced results or tool errors", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql === "select unavailable") throw new ToolFailure("PostgreSQL could not find that column.");
      return { columns: [{ name: "total" }], rows: [["237"]] };
    });
    const tools: EmployeeTools = {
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
      expect(query).toHaveBeenCalledWith(sql);
      expect(result).toMatchObject({ content: [{ type: "text", text: expect.stringContaining("237") }] });
      expect(await client.callTool({ name: "query_business", arguments: { sql: "select unavailable" } })).toMatchObject({ isError: true });
    } finally {
      await client.close();
    }
  });
});
