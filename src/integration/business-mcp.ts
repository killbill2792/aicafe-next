import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { getToolUiResourceUri, McpUiToolMetaSchema } from "@modelcontextprotocol/ext-apps/app-bridge";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { presentTool, createPresentationTools, restorePresentationTools } from "../application/generative-ui";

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

export async function connectLiveToast(businessId: string): Promise<ToastLiveTools> {
  const { configuredToastLiveRead } = await import("./pos/toast/live-read.server");
  return configuredToastLiveRead(businessId);
}

// Direct provider note operations, not a second memory/search implementation.
const privateNoteRequest = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("list"), after: z.string().min(1).optional(), limit: z.number().int().positive().optional() }),
  z.object({ operation: z.literal("read"), note_id: z.string().min(1) }),
  z.object({ operation: z.literal("create"), path: z.string().min(1), content: z.string() }),
  z.object({ operation: z.literal("update"), note_id: z.string().min(1), expected_revision: z.number().int().nonnegative(), content: z.string() }),
  z.object({ operation: z.literal("delete"), note_id: z.string().min(1), expected_revision: z.number().int().nonnegative() }),
]);

export type EmployeeTools = {
  /** Only present for a verified native session binding. */
  presentationHistory?: () => Promise<Parameters<typeof restorePresentationTools>[0]>;
  nativeLearning?: boolean;
  privateNotes?: (request: z.infer<typeof privateNoteRequest>) => Promise<unknown>;
  toast?: ToastLiveTools;
  knowledge?: CafeKnowledgeTools;
  releaseResponse: (response: Response) => Promise<Response>;
  profile: () => Promise<unknown>;
  lessons: (search?: string) => Promise<unknown>;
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
/** A stable source identity, not a provider payload or authorization. */
const knowledgeReference = z.object({
  system: z.string().min(1).describe("Authoritative source system or published vocabulary"),
  scope: z.string().min(1).describe("Source account/location, café-local scope, or vocabulary release"),
  kind: z.string().min(1).describe("Source entity/resource type"),
  id: z.string().min(1).describe("Stable identifier from that source"),
});
const knowledgeLink = z.object({
  from: knowledgeReference,
  relation: z.string().min(1).describe("Evidence-supported relationship; not an inferred recipe or action grant"),
  to: knowledgeReference,
});
/** Application-owned knowledge envelope; provider evidence remains with its source. */
export const cafeKnowledgeInput = z.object({
  ...learning,
  subject: z.string().min(1).describe("Stable café-specific subject or relationship reference"),
  conceptIds: z.array(z.string().min(1)).optional().describe("Source-backed universal concept IDs, if supported"),
  links: z.array(knowledgeLink).optional().describe("Durable source-backed relationships using original scoped identifiers, not copied vendor records. Omit unknown links; use source and lesson to retain uncertainty."),
  effectiveFrom: z.iso.datetime({ offset: true }),
  effectiveUntil: z.iso.datetime({ offset: true }).optional(),
});
export const cafeKnowledgeQuery = z.object({
  subject: z.string().min(1).optional(),
  search: z.string().min(1).optional(),
  reference: knowledgeReference.optional().describe("Exact source identity at either end of a recorded relationship; includes competing evidence for matched subjects."),
  asOf: z.iso.datetime({ offset: true }).optional(),
  pageSize: z.number().int().positive().optional().describe("Explicit page size; returns knowledge and nextOffset. Omit for the complete array."),
  offset: z.number().int().nonnegative().optional().describe("Continue with the previous nextOffset and identical filters."),
});
export type CafeKnowledgeTools = {
  discover: (query: z.infer<typeof cafeKnowledgeQuery>) => Promise<unknown>;
  remember: (id: string, value: z.infer<typeof cafeKnowledgeInput>) => Promise<unknown>;
  revise: (id: string, revision: number, value?: z.infer<typeof cafeKnowledgeInput>) => Promise<unknown>;
};


function reply(value: unknown, structured = false) {
  const content = [{ type: "text" as const, text: JSON.stringify(value) }];
  return structured && value !== null && typeof value === "object" && !Array.isArray(value)
    ? { content, structuredContent: value as Record<string, unknown> }
    : { content };
}

export class ToolFailure extends Error {}

async function result(work: () => Promise<unknown>, structured = false) {
  try {
    return reply(await work(), structured);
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

function businessMcpServer(tools: EmployeeTools): McpServer {
  const server = new McpServer({ name: "ai-cafe-business", version: "1.0.0" });
  server.registerTool("employee_profile", {
    description: "Read your current name, responsibilities and operating objectives.",
    annotations: { readOnlyHint: true },
  }, () => result(tools.profile));
  if (tools.toast) {
    const toast = tools.toast;
    server.registerTool("toast_operations", {
      description: "Discover verified Toast restaurant locations and official read-only Toast API operations. These are live provider capabilities, not stored POS records.",
      annotations: { readOnlyHint: true },
    }, () => result(toast.operations));
    server.registerTool("toast_read", {
      description: "Retrieve one live, read-only Toast API response for a verified restaurant. The result preserves the original provider payload and exposes its native continuation: nextPageQuery for ordersBulk Link rel=next, or nextPageToken for page-token endpoints (pass the token unchanged as pageToken). No continuation means this provider response is terminal; page fullness alone does not determine completion. Payment/authentication secrets are removed.",
      inputSchema: {
        restaurantId: z.uuid(),
        operation: z.string().min(1),
        entityId: z.uuid().optional(),
        query: z.record(z.string(), z.string()).optional(),
      },
      annotations: { readOnlyHint: true },
    }, input => result(() => toast.read(input), true));
  }
  if (tools.privateNotes) {
    const privateNotes = tools.privateNotes;
    server.registerTool("private_notes", {
      description: "Access your individual OpenAI memory notes, separate from shared café memory. Decide when personal working experience is useful to retain or recall. List returns native note paths, IDs and revisions without contents; use the last returned ID as after to continue a page. Read only the relevant note. Create a note with a meaningful path; use the current revision for update or deletion. If a create result is uncertain, check the existing notes rather than blindly retrying. Keep private content out of shared notes.",
      inputSchema: { request: privateNoteRequest },
    }, ({ request }) => result(() => privateNotes(request)));
  }
  if (!tools.nativeLearning) {
  server.registerTool("employee_lessons", {
    description: "Read your private retained lessons and owner corrections from previous work. Optionally search relevant terms or quoted phrases.",
    inputSchema: { search: z.string().min(1).optional() },
    annotations: { readOnlyHint: true },
  }, ({ search }) => result(() => tools.lessons(search)));
  server.registerTool("remember_lesson", {
    description: "Store an employee lesson. The id identifies an idempotent write.",
    inputSchema: { id: z.uuid(), ...learning },
    annotations: { destructiveHint: false, idempotentHint: true },
  }, ({ id, ...value }) => result(() => tools.learn(id, value)));
  server.registerTool("revise_lesson", {
    description: "Correct or retire a lesson you recorded. Omit replacement to retire it.",
    inputSchema: { id: z.uuid(), revision: z.number().int().positive(), replacement: z.object(learning).optional() },
  }, ({ id, revision, replacement }) => result(() => tools.revise(id, revision, replacement)));

  }

  if (tools.knowledge) {
    const knowledge = tools.knowledge;
    server.registerTool("cafe_knowledge", {
      description: "Discover relevant café-owned knowledge directly, including owner corrections and competing evidence. Optional subject, ranked lexical search, exact linked source reference and effective time. For an explicit page, supply pageSize and continue with nextOffset until null; otherwise returns the complete array. Each page is independently authorized; concurrent corrections can change results. No colleague execution. Not current vendor records or action authority.",
      inputSchema: cafeKnowledgeQuery.shape,
      annotations: { readOnlyHint: true },
    }, query => result(() => knowledge.discover(query)));
    // Authoritative café evidence stays readable; experience writes use native memory only at cutover.
    if (!tools.nativeLearning) {
    server.registerTool("remember_cafe_knowledge", {
      description: "Contribute durable café-owned facts, verified reusable experience or source-backed mappings. Retain concise evidence references and applicable time; do not copy vendor records, private context or credentials. Stable ID permits exact retry.",
      inputSchema: { id: z.uuid(), ...cafeKnowledgeInput.shape },
      annotations: { destructiveHint: false, idempotentHint: true },
    }, ({ id, ...value }) => result(() => knowledge.remember(id, value)));
    server.registerTool("revise_cafe_knowledge", {
      description: "Correct or retire your café contribution using its current revision. Corrections preserve prior evidence; owner corrections cannot be overwritten. Omit replacement to retire.",
      inputSchema: { id: z.uuid(), revision: z.number().int().positive(), replacement: cafeKnowledgeInput.optional() },
    }, ({ id, revision, replacement }) => result(() => knowledge.revise(id, revision, replacement)));
    }
  }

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
  for (const tool of [presentations.read_me, presentations.show_widget, presentations.render_spec, presentations.render_chart,
    ...(tools.presentationHistory ? [presentations.edit_widget] : [])]) {
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]),
      annotations: { readOnlyHint: true },
    }, async args => {
      // The MCP SDK validates the schema specific to this upstream executor.
      if (tools.presentationHistory && (tool.name === "show_widget" || tool.name === "edit_widget" || tool.name === "render_spec")) {
        return result(async () => {
          const restored = await restorePresentationTools(await tools.presentationHistory!());
          return restored[tool.name as "show_widget" | "edit_widget" | "render_spec"].execute(args as never);
        });
      }
      const output = await tool.execute(args as never);
      return { content: [{ type: "text" as const, text: typeof output === "string" ? output : JSON.stringify(output) }] };
    });
  }
  return server;
}

export async function serveBusinessMcp(request: Request, tools: EmployeeTools): Promise<Response> {
  const server = businessMcpServer(tools);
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

/** The native host uses the same SDK registry and grant as the employee MCP.
 * No resource or tool is accepted from model-produced arguments or URLs. */
async function withMcpClient<T>(server: McpServer, run: (client: Client) => Promise<T>): Promise<T> {
  const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:"ai-cafe-owner-mcp-apps",version:"1.0.0"});
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return await run(client);
  } finally { await client.close(); await server.close(); }
}

function appUri(tool: Tool): string | undefined {
  // The native MCP Apps SDK validates both current and legacy metadata.
  // Malformed declarations remain ordinary tool results, not loadable apps.
  try { return getToolUiResourceUri(tool); } catch { return undefined; }
}
async function listedTools(client:Client) {
  const tools:Tool[]=[];
  let cursor:string|undefined;
  do { const page=await client.listTools(cursor?{cursor}:undefined); tools.push(...page.tools); cursor=page.nextCursor; } while(cursor);
  return tools;
}

/** Native tool discovery, not a duplicate app manifest. */
export function discoverMcpApps(server:McpServer) {
  return withMcpClient(server,async client=>{
    if(!client.getServerCapabilities()?.resources) return {};
    return Object.fromEntries((await listedTools(client)).flatMap(tool=>{
      const uri=appUri(tool); return uri?[[tool.name,uri]]:[];
    })) as Record<string,string>;
  });
}

/** Upstream McpAppsRemoteHost HTTP envelope. The caller has already proved
 * this source tool was called in the authorized native conversation.
 * App-visible reads are allowed; business effects remain native agent actions
 * with their existing approval and authorization boundary. */
export function nativeMcpAppResponse(server:McpServer,sourceName:string,method:string,params:Record<string,unknown>) {
  return withMcpClient(server,async client=>{
    const tools=await listedTools(client);
    const uri=tools.find(tool=>tool.name===sourceName);
    const resourceUri=uri&&appUri(uri);
    if(!resourceUri) return Response.json({error:"No native UI resource for this call."},{status:404});
    if(method==="tools/call"){
      const target=tools.find(tool=>tool.name===params.name);
      const meta=McpUiToolMetaSchema.safeParse(target?._meta?.ui);
      if(!target||target.annotations?.readOnlyHint!==true||!meta.success||!meta.data.visibility?.includes("app"))
        return Response.json({error:"This tool is not an authorized app read."},{status:403});
      // SDK validates the actual registered input schema; never execute a browser-defined tool.
      const args=params.arguments;
      if(args!==undefined&&(!args||typeof args!=="object"||Array.isArray(args)))return Response.json({error:"Invalid arguments."},{status:400});
      return Response.json(await client.callTool({name:target.name,arguments:args as Record<string,unknown>|undefined}));
    }
    if(method==="resources/list"){
      const resources=[];
      let cursor:string|undefined;
      do {const page=await client.listResources(cursor?{cursor}:undefined);resources.push(...page.resources.filter(resource=>resource.uri===resourceUri));cursor=page.nextCursor;}while(cursor);
      return Response.json({resources});
    }
    if(method!=="mcp-apps/read-resource"&&method!=="resources/read")return Response.json({error:"Unsupported MCP App method."},{status:400});
    if(params.uri!==resourceUri)return Response.json({error:"Resource outside this native app."},{status:403});
    const resource=await client.readResource({uri:resourceUri});
    const match=resource.contents.find(content=>content.uri===resourceUri&&content.mimeType===RESOURCE_MIME_TYPE&&"text" in content);
    if(!match||!("text" in match))return Response.json({error:"Native UI resource unavailable."},{status:404});
    if(method==="resources/read")return Response.json({contents:[match]});
    // Native Assistant UI owns the iframe and protocol. Do not grant ambient
    // network/storage access to app HTML; preserve the existing product CSP.
    return Response.json({uri:resourceUri,mimeType:RESOURCE_MIME_TYPE,html:match.text});
  });
}

export async function businessMcpAppCatalog(tools:EmployeeTools) {
  const catalog=await discoverMcpApps(businessMcpServer(tools));
  await tools.releaseResponse(new Response(null,{status:204}));
  return catalog;
}

export async function businessMcpAppResponse(tools:EmployeeTools,sourceName:string,method:string,params:Record<string,unknown>) {
  const response=await nativeMcpAppResponse(businessMcpServer(tools),sourceName,method,params);
  return tools.releaseResponse(response);
}
