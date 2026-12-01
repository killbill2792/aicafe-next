import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { presentTool, createPresentationTools } from "../application/generative-ui";

type Learning = { topic: string; lesson: string; source: string };


/** The vocabulary schema as the MCP SDK takes it; the SDK publishes it back as JSON Schema with its recursion intact. */
const presentSchema = z.fromJSONSchema(presentTool.parameters as Parameters<typeof z.fromJSONSchema>[0]);

export type EmployeeTools = {
  releaseResponse: (response: Response) => Promise<Response>;
  profile: () => Promise<unknown>;
  query: (sql: string, signal?: AbortSignal) => Promise<unknown>;
  lessons: () => Promise<unknown>;
  learn: (id: string, learning: Learning) => Promise<unknown>;
  revise: (id: string, revision: number, learning?: Learning) => Promise<unknown>;
  coworkers: () => Promise<unknown>;
  askCoworker: (employeeId: string, requestId: string, objective: string) => Promise<unknown>;
  coworkerResult: (sessionId: string) => Promise<unknown>;
};

const learning = {
  topic: z.string().min(1),
  lesson: z.string().min(1),
  source: z.string().min(1).describe("Evidence or correction that supports this lesson"),
};

function reply(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

export class ToolFailure extends Error {}

async function result(work: () => Promise<unknown>) {
  try {
    return reply(await work());
  } catch (error) {
    if (!(error instanceof ToolFailure)) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      console.error("Business MCP operation failed", {
        code: typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : undefined,
        category: code === "53300" || /too many connections|connection limit|too many clients|max client/i.test(error instanceof Error ? error.message : "")
          ? "database connection limit" : /statement timeout|canceling statement/i.test(error instanceof Error ? error.message : "") || code === "57014"
          ? "database statement canceled" : /timeout|timed out/i.test(error instanceof Error ? error.message : "")
          ? "connection timeout" : /not scoped to this workspace/i.test(error instanceof Error ? error.message : "")
          ? "reader authorization failed" : "business tool failure",
      });
    }
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    const message = error instanceof Error ? error.message : "";
    const text = error instanceof ToolFailure ? error.message
      : code === "53300" || /too many connections|connection limit|too many clients|max client/i.test(message)
        ? "Database capacity is temporarily exhausted. Do not repeat this request immediately; continue independent work or defer until recovery."
        : code === "57014" || /statement timeout|canceling statement/i.test(message)
          ? "The database statement was canceled. Check the operation state before retrying."
          : /timeout|timed out/i.test(message) || code === "ETIMEDOUT"
            ? "The service timed out. Do not immediately repeat; verify whether any operation with effects was accepted before retrying."
            : /not scoped to this workspace/i.test(message)
              ? "The business reader is not authorized for this workspace. Do not retry without corrected access."
              : "The business service could not complete this operation. Verify the outcome before retrying any operation with effects.";
    return { isError: true, content: [{ type: "text" as const, text }] };
  }
}

export async function serveBusinessMcp(request: Request, tools: EmployeeTools): Promise<Response> {
  const server = new McpServer({ name: "ai-cafe-business", version: "1.0.0" });
  server.registerTool("employee_profile", {
    description: "Read your current name, responsibilities and operating objectives.",
    annotations: { readOnlyHint: true },
  }, () => result(tools.profile));
  server.registerTool("query_business", {
    description: "Run native read-only PostgreSQL against the authorized business. Discover relations, columns and reusable functions in aicafe_records with PostgreSQL catalog queries. Join business records, provider evidence and history as needed. Source and coverage fields describe what was actually observed.",
    inputSchema: { sql: z.string().min(1) },
    annotations: { readOnlyHint: true },
  }, ({ sql }, { signal }) => result(() => tools.query(sql, AbortSignal.any([request.signal, signal]))));
  server.registerTool("employee_lessons", {
    description: "Read your retained lessons and owner corrections from previous work.",
    annotations: { readOnlyHint: true },
  }, () => result(tools.lessons));
  server.registerTool("remember_lesson", {
    description: "Retain a useful sourced business lesson for your future sessions. Reuse the same id if retrying the same write.",
    inputSchema: { id: z.uuid(), ...learning },
    annotations: { destructiveHint: false, idempotentHint: true },
  }, ({ id, ...value }) => result(() => tools.learn(id, value)));
  server.registerTool("revise_lesson", {
    description: "Correct or retire a lesson you recorded. Omit replacement to retire it.",
    inputSchema: { id: z.uuid(), revision: z.number().int().positive(), replacement: z.object(learning).optional() },
  }, ({ id, revision, replacement }) => result(() => tools.revise(id, revision, replacement)));
  server.registerTool("list_coworkers", {
    description: "Find the names, responsibilities and identities of available colleagues in this business.",
    annotations: { readOnlyHint: true },
  }, () => result(tools.coworkers));
  server.registerTool("ask_coworker", {
    description: "Send a colleague work in a separate managed session. Reuse requestId when retrying the same handoff. A receipt means accepted, and coworker_result retrieves its progress and result.",
    inputSchema: { employeeId: z.uuid(), requestId: z.uuid(), objective: z.string().min(1) },
    annotations: { destructiveHint: false },
  }, ({ employeeId, requestId, objective }) => result(() => tools.askCoworker(employeeId, requestId, objective)));
  server.registerTool("coworker_result", {
    description: "Check progress or get the answer for work you handed to a colleague. Use the session ID from the handoff receipt.",
    inputSchema: { sessionId: z.string().min(1) },
    annotations: { readOnlyHint: true },
  }, ({ sessionId }) => result(() => tools.coworkerResult(sessionId)));
  // Assistant UI's generative UI `present` tool: the schema comes from the owner client's component vocabulary,
  // so whatever the employee composes, the owner's client can render.
  server.registerTool(presentTool.name, {
    description: presentTool.description,
    inputSchema: presentSchema,
    annotations: { readOnlyHint: true },
  }, () => ({ content: [{ type: "text", text: "Shown to the owner." }] }));
  // Managed Sessions retain the native tool arguments and results. The MCP
  // server never executes widget JavaScript or requests another AI model.
  const presentations = createPresentationTools();
  for (const tool of [presentations.read_me, presentations.show_widget, presentations.render_spec, presentations.render_chart]) {
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]),
      annotations: { readOnlyHint: true },
    }, async args => {
      // The MCP SDK validates the schema specific to this upstream executor.
      const result = await tool.execute(args as never);
      return { content: [{ type: "text" as const, text: typeof result === "string" ? result : JSON.stringify(result) }] };
    });
  }
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  try {
    const response = await transport.handleRequest(request);
    try {
      // The official transport has materialized its JSON response. Recheck before releasing it.
      return await tools.releaseResponse(response);
    } catch (error) {
      await response.body?.cancel().catch(() => {});
      if (!(error instanceof ToolFailure)) throw error;
      return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer", "Cache-Control": "no-store" } });
    }
  } finally {
    await server.close();
  }
}
