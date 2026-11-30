import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { presentationCatalog, presentationReference } from "../application/conversation-contract";

type Learning = { topic: string; lesson: string; source: string };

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
    const text = error instanceof ToolFailure
      ? error.message
      : "The business service could not complete this operation. Try again or report the missing evidence.";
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
  server.registerTool("present", {
    description: "Share optional structured content with the owner. Include readable fallback text for clients that do not render the component. "
      + "The result is a reference for what you presented; keep it if you may later need to say a choice or draft is settled. The owner's client renders these components: "
      + Object.entries(presentationCatalog).map(([name, use]) => `${name}: ${use}`).join(" "),
    inputSchema: {
      component: z.string().min(1),
      props: z.record(z.string(), z.json()),
      fallback: z.string().min(1),
    },
    annotations: { readOnlyHint: true },
  // The server assigns every presentation its identity, so any decision can be settled later without
  // relying on the employee to invent one. The owner's client reads it back from the native tool output.
  }, () => ({ content: [{ type: "text", text: JSON.stringify({ reference: presentationReference() }) }] }));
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
