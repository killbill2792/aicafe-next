import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { presentTool, createPresentationTools } from "../application/generative-ui";

type Learning = { topic: string; lesson: string; source: string };


/** The vocabulary schema as the MCP SDK takes it; the SDK publishes it back as JSON Schema with its recursion intact. */
const presentSchema = z.fromJSONSchema(presentTool.parameters as Parameters<typeof z.fromJSONSchema>[0]);

export type ToastLiveInput = {
  restaurantId: string;
  operation: string;
  entityId?: string;
  query?: Record<string, string>;
};
export type ToastLiveTools = {
  operations: () => Promise<unknown>;
  read: (input: ToastLiveInput) => Promise<unknown>;
};

export type EmployeeTools = {
  toast?: ToastLiveTools;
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
    const rawCode = error instanceof Error && "code" in error ? error.code : undefined;
    const code = typeof rawCode === "string" && /^[A-Z0-9_]{1,32}$/.test(rawCode) ? rawCode : undefined;
    const message = error instanceof Error ? error.message : "";
    // MCP reports failures; the managed agent decides its next operation.
    // Keep raw connection/role details private and report native identifiers.
    if (error instanceof ToolFailure)
      return { isError: true, content: [{ type: "text" as const, text: error.message }] };
    const capacity = code === "53300" || /too many connections|connection limit|too many clients|max client/i.test(message);
    const canceled = code === "57014" || /statement timeout|canceling statement/i.test(message);
    const timeout = code === "ETIMEDOUT" || /timeout|timed out/i.test(message);
    const authorization = code === "42501" || /not scoped to this workspace/i.test(message);
    const category = capacity ? "database connection limit"
      : canceled ? "database statement canceled"
      : timeout ? "service timeout"
      : authorization ? "reader authorization failed" : "business tool failure";
    console.error("Business MCP operation failed", { code, category });
    const detail = capacity
      ? "Database capacity is temporarily exhausted. Retryability: transient, capacity dependent. Operation outcome: unconfirmed."
      : canceled
        ? "The database statement was canceled." + (/statement timeout/i.test(message) ? " Reason: statement timeout." : "") + " Retryability: conditional."
        : timeout
          ? "The service timed out. Retryability: conditional. Operation outcome: unconfirmed."
          : authorization
            ? "The business reader is not authorized for this workspace. Retryability: requires authorization change."
            : "The business service could not complete this operation. Retryability and operation outcome: unconfirmed.";
    const text = code ? `${detail} Error code: ${code}.` : detail;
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
    description: "Execute read-only PostgreSQL against the authorized business database.",
    inputSchema: { sql: z.string().min(1) },
    annotations: { readOnlyHint: true },
  }, ({ sql }, { signal }) => result(() => tools.query(sql, AbortSignal.any([request.signal, signal]))));
  if (tools.toast) {
    const toast = tools.toast;
    server.registerTool("toast_operations", {
      description: "Discover verified Toast restaurant locations and official read-only Toast API operations. These are live provider capabilities, not stored POS records.",
      annotations: { readOnlyHint: true },
    }, () => result(toast.operations));
    server.registerTool("toast_read", {
      description: "Retrieve one live, read-only Toast API response for a verified restaurant. Use the official operation metadata and pagination. The provider payload is returned without business calculations; payment/authentication secrets are removed.",
      inputSchema: {
        restaurantId: z.uuid(),
        operation: z.string().min(1),
        entityId: z.uuid().optional(),
        query: z.record(z.string(), z.string()).optional(),
      },
      annotations: { readOnlyHint: true },
    }, input => result(() => toast.read(input)));
  }
  server.registerTool("employee_lessons", {
    description: "Read your retained lessons and owner corrections from previous work.",
    annotations: { readOnlyHint: true },
  }, () => result(tools.lessons));
  server.registerTool("remember_lesson", {
    description: "Store an employee lesson. The id identifies an idempotent write.",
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
    description: "Assign work to a colleague in a managed session. The requestId identifies an idempotent handoff; the receipt contains its session ID.",
    inputSchema: { employeeId: z.uuid(), requestId: z.uuid(), objective: z.string().min(1) },
    annotations: { destructiveHint: false },
  }, ({ employeeId, requestId, objective }) => result(() => tools.askCoworker(employeeId, requestId, objective)));
  server.registerTool("coworker_result", {
    description: "Retrieve the status and result of a colleague’s managed session.",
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
