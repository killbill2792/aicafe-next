import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, vi } from "vitest";
import { serveBusinessMcp, ToolFailure, type EmployeeTools } from "./business-mcp";

describe("business MCP over the official HTTP transport", () => {
  it("discovers native SQL and returns sourced results or tool errors", async () => {
    let revokeAfterQuery = false;
    let revoked = false;
    const query = vi.fn(async (sql: string) => {
      if (sql === "select capacity") throw Object.assign(new Error("too many connections for role secret-role"), { code: "53300" });
      if (sql === "select timeout") throw Object.assign(new Error("connection timed out at private-host"), { code: "ETIMEDOUT" });
      if (sql === "select canceled") throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
      if (sql === "select unavailable") throw new ToolFailure("PostgreSQL could not find that column.");
      if (revokeAfterQuery) revoked = true;
      return { columns: [{ name: "total" }], rows: [["237"]] };
    });
    const tools: EmployeeTools = {
      releaseResponse: async (response) => {
        if (revoked) throw new ToolFailure("Grant revoked.");
        return response;
      },
      toast: {
        operations: async () => ({ locations: ["fixture"], operations: ["orders/v2/ordersBulk"] }),
        read: async (input) => ({ source: "Live Toast API", input, payload: [{ guid: "fixture-order" }] }),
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
      expect(listed.map(({name}) => name)).toEqual(expect.arrayContaining(["toast_operations","toast_read"]));
      expect(await client.callTool({name:"toast_read",arguments:{restaurantId:"00000000-0000-4000-8000-000000000001",operation:"orders/v2/ordersBulk"}}))
        .toMatchObject({content:[{type:"text",text:expect.stringContaining("fixture-order")}]});
      expect(query).not.toHaveBeenCalled();
      const sql = "with current as (select sum(net_sales_cents) total from orders) select * from current";
      const result = await client.callTool({ name: "query_business", arguments: { sql } });
      expect(query).toHaveBeenCalledWith(sql, expect.any(AbortSignal));
      expect(result).toMatchObject({ content: [{ type: "text", text: expect.stringContaining("237") }] });
      expect(await client.callTool({ name: "query_business", arguments: { sql: "select unavailable" } })).toMatchObject({ isError: true });
      for (const [sql, expected, code] of [["select capacity", "capacity is temporarily exhausted", "53300"], ["select timeout", "service timed out", "ETIMEDOUT"], ["select canceled", "statement was canceled", "57014"]]) {
        const failure = await client.callTool({ name: "query_business", arguments: { sql } });
        expect(failure).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringContaining(expected) }] });
        expect(JSON.stringify(failure)).toContain(code);
        expect(JSON.stringify(failure)).toContain("Retryability:");
        expect(JSON.stringify(failure)).not.toMatch(/secret-role|private-host|continue independent work|Do not repeat|before retrying/i);
      }
      // `present` publishes Assistant UI's generative UI vocabulary, with its recursive children intact.
      const present = listed.find(({ name }) => name === "present")!;
      const schema = JSON.stringify(present.inputSchema);
      for (const component of ["Card", "Chart", "Table", "Form", "Button", "Document"]) expect(schema).toContain(`"${component}"`);
      expect(schema).toContain("$ref");
      const tree = { _type: "Card", title: "This week", children: [
        { _type: "Fact", label: "Net sales", value: "$2,370" },
        { _type: "Chart", variant: "bar", data: [{ label: "Mon", value: 4 }, { label: "Tue", value: 6 }] },
      ] };
      expect(await client.callTool({ name: "present", arguments: tree })).toMatchObject({ content: [{ type: "text", text: "Shown to the owner." }] });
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
