import { Client } from "@modelcontextprotocol/client";
import { McpServer, InMemoryTransport, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import type { Tool } from "@modelcontextprotocol/server";
import { getToolUiResourceUri, McpUiToolMetaSchema } from "@modelcontextprotocol/ext-apps/app-bridge";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { computerTool, computerAction, desktopFailed, sharedImage, shellAction, shellLimit, shellTool, uploadsFolder, downloadsFolder, workspaceFolder, type DesktopTools } from "./vercel-desktop";
import { z } from "zod";
import { createPresentationTools, ownerPresentationObjective, restorePresentationTools } from "../application/generative-ui";
import { colleagueReads } from "../application/conversation-contract";
import { cafeTimes, inCafeTime } from "../application/cafe-clock";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/server/validators/ajv";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import { toSdkTool } from "mcp-from-openapi";
import type { ToastAccount } from "./pos/toast/account.server";
import { TOAST_GENERATED_TOOLS, TOAST_KITCHEN_SPEC_GAPS, TOAST_LIVE_READ_OPERATIONS, toastReadToolName, type ToastReadOperation } from "./pos/toast/readOperations";

export { toastReadToolName };
export type { ToastAccount };
/** What an employee can read from Toast, by tool name. */
export const toastReads = ["toast_locations", ...TOAST_LIVE_READ_OPERATIONS.map(operation => toastReadToolName(operation.endpoint))];

export type ToastLiveInput = {
  restaurantId: string;
  entityId?: string;
  query?: Record<string, unknown>;
};
/** Every live Toast read: the provider body unchanged under payload, with the continuation the model needs to
 * read further pages. It reaches the model once, as the tool's text content (no structuredContent copy). */
export const toastReadResult = z.object({
  source: z.literal("Live Toast API"),
  operation: z.string().describe("The Toast endpoint that was read"),
  restaurantId: z.string(),
  retrievedAt: z.string().describe("When this page was retrieved (ISO 8601)"),
  status: z.number().int().optional().describe("Provider HTTP status"),
  nextPageToken: z.string().nullable().describe("Pass unchanged as pageToken to read the next page; null on the last page"),
  nextPageQuery: z.record(z.string(), z.string()).nullable().describe("Query for the next page, from the provider Link rel=next; null on the last page"),
  hasMore: z.boolean().describe("Whether another page follows"),
  paginationMode: z.enum(["fixed-page-link", "page-token"]).nullable(),
  payload: z.unknown().describe("The official Toast response body for this operation, unchanged"),
});
export type ToastReadResult = z.infer<typeof toastReadResult>;

export type ToastLiveTools = {
  locations: () => Promise<unknown>;
  sourceAccess?: (operation: string, restaurantId: string) => Promise<string>;
  read: (operation: string, input: ToastLiveInput, onAccess?: (version: string) => void) => Promise<ToastReadResult>;
};

export async function connectLiveToast(businessId: string): Promise<ToastLiveTools> {
  const { configuredToastLiveRead } = await import("./pos/toast/live-read.server");
  return configuredToastLiveRead(businessId);
}

/** The café's Toast connection for its owner: what it is now, and to connect or disconnect it. */
export async function connectToastAccount(businessId: string): Promise<ToastAccount> {
  const { configuredToastAccount } = await import("./pos/toast/live-read.server");
  return configuredToastAccount(businessId);
}

/** Toast connections are saved for 30 minutes in the shared Runtime Cache. Returns the cafés
 * whose saved connection no longer matched Supabase and was expired on every instance. */
export async function reconcileLiveToast(): Promise<string[]> {
  const { reconcileToastConnections } = await import("./pos/toast/live-read.server");
  return reconcileToastConnections();
}

export type EmployeeTools = {
  /** Only present for a verified native session binding. */
  presentationHistory?: () => Promise<Parameters<typeof restorePresentationTools>[0]>;
  /** A colleague, not the owner, reads what this turn says. */
  answersColleague?: () => Promise<boolean>;
  /** The café's time zone, for the times in what the tools answer. */
  timeZone?: () => Promise<string>;
  toast?: ToastLiveTools;
  desktop?: DesktopTools;
  knowledge?: CafeKnowledgeTools;
  reference?: (query: z.infer<typeof universalReferenceQuery>) => Promise<unknown>;
  releaseResponse: (response: Response) => Promise<Response>;
  profile: (refreshContext?: boolean) => Promise<unknown>;
  coworkers: () => Promise<unknown>;
  /** Only present for a verified native session binding: photos come from that conversation. */
  createImage?: (input: z.infer<typeof cafeImageInput>) => Promise<unknown>;
  /** The photos themselves, from that conversation, kept as café pictures without a change. */
  ownerPhotos?: () => Promise<unknown>;
  messageCoworker: (employeeId: string, requestId: string, message: string, replyTo: string | undefined, delivery: "now" | "when_idle", newInformation?: boolean) => Promise<unknown>;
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
  quantity: z.number().optional().describe("The amount the source gives for this relationship, with its unit"),
  unit: z.string().min(1).optional(),
  variant: z.string().min(1).optional().describe("The size, style or version it is for, such as: iced, small. One link for each that differs"),
}).refine(link => (link.quantity === undefined) === (link.unit === undefined), "An amount needs its unit, and a unit its amount.");
export const cafeImageInput = z.strictObject({
  description: z.string().min(1).max(4000).describe("What the picture shows, in the café's own look: its drinks, food, space and style as you know them. No text or logos unless the owner asks or it is a sign, which carries its own words."),
  size: z.enum(["1024x1024", "1024x1536", "1536x1024"]).default("1024x1024").describe("1024x1024 square post, 1024x1536 portrait (story), 1536x1024 landscape"),
  usePhotos: z.boolean().default(false).describe("Build on the photos the owner attached in this conversation"),
  revises: z.uuid().optional().describe("imageId of an earlier image to change, for an owner's edit request"),
  piece: z.string().trim().min(1).max(300).optional().describe("Only for something the café keeps and uses again, such as a sign or poster: what it is, its words and all that was asked for in it, without your own design choices, such as: counter sign, Try our mocha, with the price $5.50. One the café already has is returned instead of a new one. When changing one, what it is after the change"),
});
/** Application-owned knowledge envelope; provider evidence remains with its source. */
// The forms employees fill in refuse a field they do not have, by name. Dropped silently, its words would be lost while
// the rest is saved as if it were everything.
export const cafeKnowledgeInput = z.strictObject({
  ...learning,
  subject: z.string().min(1).describe("Stable café-specific subject or relationship reference"),
  conceptIds: z.array(z.string().min(1)).optional().describe("Source-backed universal concept IDs, if supported"),
  links: z.array(knowledgeLink).optional().describe("Durable source-backed relationships using original scoped identifiers, not copied vendor records. Omit unknown links; use source and lesson to retain uncertainty."),
  effectiveFrom: z.union([z.iso.datetime({ offset: true }), z.iso.date()]).describe("When this became true: a date or a date-time with offset"),
  effectiveUntil: z.union([z.iso.datetime({ offset: true }), z.iso.date()]).optional(),
  kind: z.enum(["fact", "decision", "playbook", "source"]).optional().describe("fact (default): something true about the café. decision: something decided or done. playbook: a proven way to do a recurring task. source: where this café keeps a kind of business information (a system, file, site or person), with links to the exact location"),
  status: z.enum(["proposed", "confirmed", "contradicted"]).optional().describe("Default proposed. Use confirmed or contradicted only when live data or an observed outcome, cited in source, supports it"),
  role: z.string().min(1).optional().describe("For a playbook: the role it belongs to. Omit when it applies to everyone"),
});
const versionRef = z.object({ id: z.uuid().toLowerCase(), revision: z.number().int().positive() });
const label = z.string().trim().min(1);
/** What an employee is asked for: the two ends of the goal, never the whole sentence. The app writes it (`goalOf`). */
export const goalPieces = { aim: "The goal's words before at least or at most, such as: Sell, or: Keep the wait to",
  unit: "The goal's words after the number, such as: samosas before noon, minutes, % of reviews, or: $ on milk. The app adds the date or the time of the check" };
/** A plan the owner is asked about. It has a form of its own: a tool whose inputs are too long reaches the employee
 * without any of their descriptions (see the size test in business-mcp.test.ts). */
const planReview = z.object({
  method: label.describe("How you will get the figure: its source, dates and cutoffs. For your own check; the owner does not see it"),
  problem: label.describe("The problem this plan answers, in one short everyday sentence with the figure behind it, such as: 14 samosas were left over yesterday"),
  doing: label.describe("What the café does, in one short sentence in the owner's everyday words, such as: Put a sign for the new drink on the counter"),
  who: label.describe("Name of the one person here who does that: a staff member, the owner or an employee, who may be you. For someone who is not here: outside"),
  material: label.optional().describe("A sign or other printed piece this plan needs that is not made yet, in two or three words, such as: counter sign. The owner is offered one you design with create_image"),
  image: z.uuid().toLowerCase().optional().describe("imageId of that piece once create_image has made it. The owner and whoever does this are shown the picture"),
  aim: label.describe(goalPieces.aim), direction: z.enum(["at_least","at_most"]), target: z.number(),
  unit: label.describe(goalPieces.unit),
  period: z.object({from:z.iso.date(),through:z.iso.date()}).strict().optional().describe("The days that count. They are checked the morning after the last one"),
  due: z.number().int().positive().optional().describe("Unix seconds of the check, only when there is no period"),
});
const metric = { metric: label, unit: label };
const contribution = cafeKnowledgeInput.extend({
  basis: z.array(versionRef).optional().describe("Exact shared input revisions"),
  measurement: z.strictObject({
    ...metric, amount: z.number(), method: label, period: label, grain: label, variant: label.optional(),
    assumptions: label.optional(), limitations: label.optional(), coverage: z.enum(["complete","partial"]),
  }).optional(),
  outcome: z.strictObject({ decision: versionRef, adoption: z.enum(["observed","unknown","unimplemented"]),
    comparison: label, result: z.enum(["met","missed","inconclusive","unimplemented","unknown"]) }).optional(),
});
const plan = cafeKnowledgeInput.omit({ lesson: true, effectiveFrom: true, kind: true, status: true, role: true }).extend({ basis: contribution.shape.basis, ...planReview.shape,
  ownWork: z.boolean().describe("True when only AI employees act and nothing changes for guests, staff, prices, money or anyone outside, such as a check, a count or a follow-up. The owner is not asked about that") });
/** What an employee saves: an entry with its own text and time, or a plan's pieces: the app writes its text and notes when it was saved. */
export type Contribution = z.infer<typeof contribution> & { review?: undefined; ownWork?: undefined } | Omit<z.infer<typeof contribution>, "lesson" | "effectiveFrom"> & { review: z.infer<typeof planReview>; ownWork: boolean };
const planned = (input: z.infer<typeof plan>): Contribution => {
  const review = planReview.parse(Object.fromEntries(Object.entries(input).filter(([key]) => key in planReview.shape)));
  const { subject, topic, source, conceptIds, links, effectiveUntil, basis, ownWork } = input;
  return { subject, topic, source, conceptIds, links, effectiveUntil, basis, kind: "decision", review, ownWork };
};
const otherNames = z.array(z.string().min(1)).optional().describe("Other names the same thing may be saved under, used with search. For example cover, can't come in, sick call for a shift swap.");
export const cafeKnowledgeQuery = z.strictObject({
  version: versionRef.optional().describe("Exact historical revision, including expired decisions"),
  relatedTo: z.uuid().optional().describe("A café knowledge ID. Returns current related records by direct source citation, pinned input revision or specific scoped object. Discovery alone does not verify a claim. Use separately from search, subject or reference."),
  subject: z.string().min(1).optional().describe("The exact subject an entry was saved under. No partial match."),
  search: z.string().min(1).optional().describe("Entries matching every word, then the closest in meaning up to 8 subjects, each of those marked match: related whether or not it answers the search; pageSize and offset reach the rest. A quote, -word, ID or date is matched exactly."),
  otherNames,
  reference: knowledgeReference.optional().describe("Exact source identity at either end of a recorded relationship; includes competing evidence for matched subjects."),
  asOf: z.iso.datetime({ offset: true }).optional(),
  pageSize: z.number().int().positive().optional().describe("Explicit page size; returns knowledge and nextOffset. Omit for the complete array."),
  offset: z.number().int().nonnegative().optional().describe("Continue with the previous nextOffset and identical filters."),
}).refine(q => !q.relatedTo || !(q.search || q.subject || q.reference),
  "Use relatedTo separately from search, subject or reference.").refine(q => !q.otherNames || !!q.search, "Use otherNames with search.").refine(q => !q.version || Object.values(q).filter(v=>v!==undefined).length === 1,
    "Use version separately from other queries.");
const discovery = cafeKnowledgeQuery;
export const universalReferenceQuery = z.strictObject({
  search: z.string().min(1).optional().describe("A product, ingredient, process or activity. Records containing every word; when none does, the 8 closest sharing some of the words or otherNames, each marked match: related; pageSize and offset reach the rest."),
  otherNames,
  pageSize: z.number().int().positive().optional().describe("How many related records to return."),
  offset: z.number().int().nonnegative().optional().describe("How many related records to skip."),
  id: z.string().min(1).optional().describe("Exact Markdown reference path from your guidance or a concept ID such as FOODON:00001244 including linked records"),
});
export type CafeKnowledgeTools = {
  discover: (query: z.infer<typeof discovery>) => Promise<unknown>;
  remember: (id: string, value: Contribution, collect?: boolean) => Promise<unknown>;
  revise: (id: string, revision: number, value?: Contribution) => Promise<unknown>;
};


function reply(value: unknown, zone?: string) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, zone ? cafeTimes(zone) : undefined) }] };
}

export class ToolFailure extends Error {}

/** `zone`: the café's records are read with their times on its own clock, each still the exact moment that was saved. */
async function result(work: () => Promise<unknown>, zone?: () => Promise<string>) {
  try {
    return reply(await work(), await zone?.());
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

function toastResponseDescription(operation: ToastReadOperation) {
  const pagination = operation.page
    ? operation.endpoint === "orders/v2/ordersBulk"
      ? " Follow nextPageQuery from the provider Link rel=next response exactly; absence means terminal."
      : " Follow nextPageToken unchanged as pageToken (query.pageToken for Kitchen); absence means terminal. Toast-Next-Page-Token is the provider header."
    : "";
  return " Original provider fields are returned under payload with native continuation metadata."+pagination+" Official Toast reference: "+operation.doc+".";
}

// App discovery needs the exact provider schemas, but never executes a
// Toast operation. Let the SDK compile only on the first actual validation.
const toastValidator = new AjvJsonSchemaValidator();
const lazyToastValidator = {
  getValidator<T>(schema: Parameters<typeof fromJsonSchema>[0]) {
    let validate: ReturnType<typeof toastValidator.getValidator<T>> | undefined;
    return (input: unknown) => (validate ??= toastValidator.getValidator<T>(schema))(input);
  },
};

function nativeToastInput(operation:ToastReadOperation,args:Record<string,unknown>):ToastLiveInput {
  const tool=TOAST_GENERATED_TOOLS[operation.endpoint];
  const location=tool.mapper.find(m=>m.type==="header"&&m.key.toLowerCase()==="toast-restaurant-external-id");
  const restaurantId=location&&args[location.inputKey];
  if(typeof restaurantId!=="string"||!z.uuid().safeParse(restaurantId).success)throw new ToolFailure("The Toast restaurant is unavailable.");
  const pathParameter=tool.mapper.find(m=>m.type==="path");
  const entity=pathParameter&&args[pathParameter.inputKey];
  if(operation.scope==="restaurant"&&entity!==restaurantId)throw new ToolFailure("The Toast restaurant path must match the authorized location.");
  if(operation.scope==="id"&&(typeof entity!=="string"||!z.uuid().safeParse(entity).success))throw new ToolFailure("This Toast operation requires a provider entity GUID.");
  const query=Object.fromEntries(tool.mapper.filter(m=>m.type==="query"&&args[m.inputKey]!=null).map(m=>[m.key,args[m.inputKey]]));
  return {restaurantId,...(operation.scope==="id"?{entityId:entity as string}:{}),...(Object.keys(query).length?{query}:{})};
}

/** Every failed employee tool call is recorded with its tool name and duration: a handler that returns an error result
 * (expected refusal or unexpected failure) and one that throws. The result text is already written for the model to read,
 * so it carries no credentials, inputs or raw database detail. */
function recordToolFailures(server: McpServer) {
  type Register = (name: string, config: unknown, handler: (...args: unknown[]) => unknown) => unknown;
  const register = server.registerTool.bind(server) as unknown as Register;
  (server as unknown as { registerTool: Register }).registerTool = (name, config, handler) => register(name, config, async (...args) => {
    const started = Date.now();
    try {
      const outcome = await handler(...args) as { isError?: boolean; content?: { type: string; text?: string }[] } | undefined;
      if (outcome?.isError) {
        const detail = outcome.content?.find(part => part.type === "text")?.text?.slice(0, 200);
        console.warn("Employee MCP tool failed", { tool: name, ms: Date.now() - started, detail });
      }
      return outcome;
    } catch (error) {
      const label = error instanceof Error ? error.name : "UnknownError";
      console.error("Employee MCP tool threw", { tool: name, ms: Date.now() - started, name: /^[a-zA-Z0-9_]{1,64}$/.test(label) ? label : "UnknownError" });
      throw error;
    }
  });
}

function businessMcpServer(tools: EmployeeTools, conversation = true): McpServer {
  // Existing sessions retain their creation instructions. Advertise the same
  // current owner objective when the native MCP client initializes the tools.
  const server = new McpServer({ name: "ai-cafe-business", version: "1.0.0" }, {
    instructions: ownerPresentationObjective,
  });
  recordToolFailures(server);
  server.registerTool("employee_profile", {
    description: "The café's profile and yours: the café's own name, time zone and currency, your name, responsibilities and operating objectives, and the café's connected integrations and their state. Read it whenever a task depends on who or where the café is, such as forms, emails, outreach, price comparisons or schedules, instead of guessing. The café's street address and published opening hours come from its connected point-of-sale restaurant record and ordering schedule. Confirm holiday or special opening days with the owner once and record the answer as café knowledge. Optional refreshContext reads current working context for this session without waking another employee.",
    inputSchema: z.strictObject({ refreshContext: z.boolean().optional() }),
    annotations: { readOnlyHint: true },
  }, ({refreshContext}) => result(() => tools.profile(refreshContext), tools.timeZone));
  if (tools.desktop) {
    const desktop = tools.desktop;
    // Plain sentences, not raw fields: employees repeat what tools say.
    const page = (url: unknown) => typeof url === "string" ? " Chrome shows " + url.replace(/^https?:\/\//, "").replace(/\/$/, "") + "." : "";
    const heldText = (held: unknown) => Array.isArray(held) && held.length
      ? " The page tried to send data to " + [...new Set(held.map(h => String(h).split(" ").at(-1)?.replace(/^https?:\/\//, "")))].join(", ") + ". It was not sent."
      : "";
    // What Chrome downloaded since the last answer, and what is still coming.
    const downloadText = ({ downloads, downloading }: Record<string, unknown>) =>
      (Array.isArray(downloads) ? downloads as { path?: string; failed?: string }[] : [])
        .map(file => file.path ? " Downloaded to " + file.path + "." : " The download of " + file.failed + " failed.").join("")
      + (downloading ? " A download is still under way." : "");
    server.registerTool(computerTool, {
      description: "The café's computer: a Linux desktop with Google Chrome, shared by the café's employees. "
        + "Sign-ins made on it stay between uses and conversations. "
        + "A website that wants a username and password: request_desktop_handoff with signIn signs in with the login the owner saved, or asks them for it. "
        + "Actions: screenshot returns the screen and its size in pixels (share: true also shows it to the owner in chat); "
        + "open loads a web address in Chrome; files Chrome downloads are kept in " + downloadsFolder + "; click and double_click take x and y in pixels of the last screenshot; "
        + "type enters text into the focused field; key presses key combinations in order, such as ctrl+l, Enter or alt+Left; "
        + "scroll takes x, y and dx, dy steps; close turns the computer off. "
        + "Data a page tries to send (form submissions, posts, purchases, deletes) is held and reported. "
        + "The owner can watch live and allow a send from a request_desktop_handoff card for two minutes, or send it during private control.",
      inputSchema: computerAction,
    }, async (args) => {
      const action = computerAction.parse(args);
      const { action: kind, ...rest } = action;
      try {
        const result = await desktop.agent({ ...rest, type: kind === "close" ? "stop" : kind });
        if (kind === "screenshot") {
          if (typeof result.image !== "string") throw Error();
          return { content: [{ type: "text" as const, text: (typeof result.imageId === "string" ? sharedImage(result.imageId) + " " : "") + "Screen " + result.width + "×" + result.height + " pixels." + page(result.url) + heldText(result.held) + downloadText(result) },
            { type: "image" as const, data: result.image, mimeType: "image/png" }] };
        }
        return { content: [{ type: "text" as const, text: (kind === "close" ? "The computer is off." : "Done." + page(result.url)) + heldText(result.held) + downloadText(result) }] };
      } catch (error) {
        return desktopFailed(error);
      }
    });
    server.registerTool(shellTool, {
      description: "Runs a bash command on the café's computer, in its workspace folder " + workspaceFolder + " (folder: a folder inside it). "
        + "Files there stay between commands and conversations; files attached in chat are in " + uploadsFolder + ". "
        + "The command has no input and no administrator rights, and can reach the internet. "
        + "It ends after timeout_seconds (default " + shellLimit.defaultSeconds + ", at most " + shellLimit.maxSeconds + "). "
        + "The result has the exit code, duration and output; output over 20,000 bytes is shortened to its start and end, and the whole output is saved in a file named in the result. "
        + "The owner sees each command and its output, and their files in the Computer panel. While the owner has private control of the computer, new commands are refused and running ones are paused.",
      inputSchema: shellAction,
    }, async (args) => {
      const action = shellAction.parse(args);
      try {
        const result = await desktop.agent({ type: "shell", ...action });
        const exit = typeof result.exitCode === "number" ? result.exitCode : undefined;
        const lines = [
          result.timedOut === true ? "Stopped after the time limit." : "Exit code " + (exit ?? "unknown") + ".",
          typeof result.savedOutput === "string" ? "Output shortened; the whole output (" + result.outputBytes + " bytes) is in " + result.savedOutput + "." : "",
          typeof result.output === "string" && result.output ? result.output : "(no output)",
        ].filter(Boolean);
        // A non-zero exit code is the command's result, not a failure of the tool.
        return { content: [{ type: "text" as const, text: lines.join("\n") }],
          structuredContent: { exitCode: exit ?? null, durationMs: result.durationMs, cwd: result.cwd,
            ...(result.timedOut === true ? { timedOut: true } : {}),
            ...(typeof result.savedOutput === "string" ? { savedOutput: result.savedOutput, outputBytes: result.outputBytes } : {}) } };
      } catch (error) {
        return desktopFailed(error);
      }
    });
  }
  if (tools.toast) {
    const toast = tools.toast;
    // Only the app's own field. What Toast sent stays exactly as it is.
    const onCafeClock = async (read: Promise<ToastReadResult>) => {
      const page = await read;
      return tools.timeZone ? { ...page, retrievedAt: inCafeTime(page.retrievedAt, await tools.timeZone()) } : page;
    };
    server.registerTool("toast_locations", {
      description: "List verified Toast restaurant GUIDs and location metadata available to this employee, including the current businessDate at local closeout when known. Individual read-only Toast operations are discovered natively on demand.",
      annotations: { readOnlyHint: true },
    }, () => result(toast.locations, tools.timeZone));
    for (const operation of TOAST_LIVE_READ_OPERATIONS) {
      const generated=TOAST_GENERATED_TOOLS[operation.endpoint];
      if(generated){
        const [,config]=toSdkTool(generated,{fromJsonSchema: schema=>fromJsonSchema<Record<string,unknown>>(schema as Parameters<typeof fromJsonSchema>[0], lazyToastValidator)});
        const {outputSchema: _providerBodySchema,...nativeConfig}=config;
        server.registerTool(toastReadToolName(operation.endpoint), {
          ...nativeConfig, description:generated.description+toastResponseDescription(operation), annotations:{readOnlyHint:true},
        },args=>result(async()=>{
          const page = await onCafeClock(toast.read(operation.endpoint,nativeToastInput(operation,args as Record<string,unknown>)));
          if (!page.nextPageQuery) return page;
          // Link parameters are strings. Return the generated tool's input keys
          // and types so callers can pass the continuation back unchanged.
          const nextPageQuery = Object.fromEntries(Object.entries(page.nextPageQuery).map(([key,value])=>{
            const parameter = generated.mapper.find(m=>m.type==="query" && m.key===key);
            const name = parameter?.inputKey ?? key;
            const schema = generated.inputSchema.properties?.[name];
            const integer = typeof schema === "object" && schema?.type === "integer";
            return [name, integer && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : value];
          }));
          return {...page,nextPageQuery};
        }));
      }else{
        if(!TOAST_KITCHEN_SPEC_GAPS.has(operation.endpoint))throw new Error("Missing official Toast definition: "+operation.endpoint);
        const entity=operation.scope==="id";
        server.registerTool(toastReadToolName(operation.endpoint), {
          description:"Read live, read-only Toast "+operation.endpoint+" for a verified restaurant."+toastResponseDescription(operation),
          inputSchema:z.strictObject({restaurantId:z.uuid(),...(entity?{entityId:z.uuid()}:{}),query:z.record(z.string(),z.string()).optional()}),
          annotations:{readOnlyHint:true},
        },input=>result(()=>onCafeClock(toast.read(operation.endpoint,input as ToastLiveInput))));
      }
    }
  }
  if (tools.knowledge) {
    const knowledge = tools.knowledge;
    server.registerTool("cafe_knowledge", {
      description: "Discover relevant café-owned knowledge directly, including owner corrections and competing evidence. A subject, search or reference lookup also returns matching retired entries, marked retired: true (withdrawn by their contributor or the owner). An entry whose effective_from is later than the effective time is an announced change that is not yet in effect. Optional subject, ranked search including dated candidates, exact linked source reference and effective time. asOf selects the revision in effect, independently of a reporting date in search. For an explicit page, supply pageSize and continue with nextOffset until null; otherwise returns the complete array. Each page is independently authorized; concurrent corrections can change results. No colleague execution. A search may end with universal_lesson items: ideas that reached their target when other cafés checked them. Not current vendor records or action authority.",
      inputSchema: discovery,
      annotations: { readOnlyHint: true },
    }, query => result(() => knowledge.discover(query), tools.timeZone));
    server.registerTool("remember_cafe_knowledge", {
      description: "Contribute durable café-owned facts, verified reusable experience or source-backed mappings. Retain concise evidence references and applicable time; do not copy vendor records, private context or credentials. Stable ID permits exact retry.",
      inputSchema: z.strictObject({ id: z.uuid(), ...contribution.shape,
        collect: z.boolean().optional().describe("True reserves a single human observation, never a provider lookup. The current observation window requires an expiry. Subject, topic, concept IDs and scoped links identify the observation. A reservation sends no message."),
      }),
      annotations: { destructiveHint: false, idempotentHint: true },
    }, ({ id, collect, ...value }) => result(() => knowledge.remember(id, value, collect), tools.timeZone));
    server.registerTool("propose_plan", {
      description: "Save a plan the owner is asked to approve, with a goal that is checked when its time comes. The owner reads these words on a card. Ask with prompt_user and its id and revision. Include revision to change your own plan; every field is then its complete new version.",
      inputSchema: z.strictObject({ id: z.uuid(), revision: z.number().int().positive().optional().describe("Current revision of the plan you are changing"), ...plan.shape }),
      annotations: { destructiveHint: false, idempotentHint: true },
    }, ({ id, revision, ...value }) => result(() => revision ? knowledge.revise(id, revision, planned(value)) : knowledge.remember(id, planned(value)), tools.timeZone));
    server.registerTool("revise_cafe_knowledge", {
      description: "Correct or retire your café contribution using its current revision. Corrections preserve prior evidence; owner corrections cannot be overwritten. A replacement is the complete new version; omitted optional fields take the same defaults as a new contribution, except that links and conceptIds left out stay as they are (send an empty list to remove them). Omit replacement to retire. A plan is changed with propose_plan.",
      inputSchema: z.strictObject({ id: z.uuid(), revision: z.number().int().positive(), replacement: contribution.optional() }),
    }, ({ id, revision, replacement }) => result(() => knowledge.revise(id, revision, replacement), tools.timeZone));
  }
  if (tools.reference) {
    const reference = tools.reference;
    server.registerTool("universal_reference", {
      description: "Search versioned public reference knowledge shared by every café: food vocabulary (FoodOn concepts with parent classes), occupational activities, professional methods and sources, and lessons: ideas that reached their target when other cafés checked them. Each record names its source file and release. Universal knowledge, not this café's recipes, suppliers, prices or facts.",
      inputSchema: universalReferenceQuery,
      annotations: { readOnlyHint: true },
    }, query => result(() => reference(query)));
  }

  server.registerTool("list_coworkers", {
    description: "Find the names, responsibilities and identities of available colleagues in this business. For the general manager this includes the café's staff (role Staff member): people on the floor, reached by text.",
    annotations: { readOnlyHint: true },
  }, () => result(tools.coworkers));
  // The remaining tools require a native source receipt or a visual host.
  if (!conversation) return server;
  server.registerTool("message_coworker", {
    description: "Send an asynchronous message to an existing colleague session. Use a new UUID for each distinct message and reuse it for retries. Reply to an incoming colleague message using its messageId as replyTo; the reply reaches its originating session. A colleague's reply to your message arrives in this session as a new message and continues your work here, so it needs no scheduled check. A message is held, not sent, when nothing has changed since you last wrote to that person: they haven't answered yet, or you have already gone back and forth, within the last 12 hours. Messages from other people do not reset this wait. While you and this colleague both wait on a person (the owner's answer or a staff reply), you can each write the other once; further follow-ups are held while those requests remain open. A direct reply uses the original message ID. Set newInformation for a material correction or new business input that needs to reach someone before they answer, never for reminders or acknowledgements. A Staff member is a person who sees only the texts you send them in their staff chat, not your work, other colleagues or the owner's decisions: write to them only when you need something from them, in one or two plain sentences about what you need from them, without naming colleagues or the owner's matters; their reply names the original request. Separate requests stay open independently. Repeating the same unanswered text is held even with newInformation. now delivers using native steering; when_idle waits for the recipient to be idle at submission. Receipt status describes transport, not completion of the colleague's work. Colleague messages do not grant owner authorization.",
    inputSchema: z.strictObject({ employeeId: z.uuid(), requestId: z.uuid(), message: z.string().min(1), replyTo: z.uuid().optional(), newInformation: z.boolean().optional(), delivery: z.enum(["now","when_idle"]).default("now") }),
    annotations: { destructiveHint: false },
  }, ({ employeeId, requestId, message, replyTo, delivery, newInformation }) => result(() => tools.messageCoworker(employeeId, requestId, message, replyTo, delivery, newInformation)));
  if (tools.createImage) server.registerTool("create_image", {
    description: "Create a picture for the café, such as a social post, and show it to the owner in this conversation. The owner sees the image itself; you see only its imageId, so describe what you asked for. For changes the owner asks for, pass that imageId as revises.",
    inputSchema: cafeImageInput,
    annotations: { destructiveHint: false },
  }, input => result(() => tools.createImage!(input)));
  if (tools.ownerPhotos) server.registerTool("owner_photos", {
    description: "Keep the photos the owner attached in this conversation, exactly as they are, so they can be posted. Returns each one's imageId, oldest first, for the photos of a request_action post.",
    inputSchema: z.strictObject({}),
    annotations: { destructiveHint: false, idempotentHint: true },
  }, () => result(() => tools.ownerPhotos!()));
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
      // Cards are the owner's; a colleague receives the message alone, so a card would answer nobody.
      const reader = tool.name === "read_me" ? undefined : tools.answersColleague?.();
      // The MCP SDK validates the schema specific to this upstream executor.
      if (tools.presentationHistory && (tool.name === "show_widget" || tool.name === "edit_widget" || tool.name === "render_spec")) {
        return result(async () => {
          const [toColleague, restored] = await Promise.all([reader, tools.presentationHistory!().then(restorePresentationTools)]);
          if (toColleague) return colleagueReads;
          return restored[tool.name as "show_widget" | "edit_widget" | "render_spec"].execute(args as never);
        });
      }
      if (await reader) return result(async () => colleagueReads);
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
      console.warn("Employee MCP response withheld", { status: 401, reason: "authorization changed during the call" });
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

/** A meeting has no remote grant or managed source receipt. Bind the real
 * MCP server to this employee and retain its SDK validation and error results. */
export function withMeetingTools<T>(tools: EmployeeTools, run: (catalog: (Tool & { deferred?: string })[],
  invoke: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<string>) => Promise<T>) {
  return withMcpClient(businessMcpServer(tools, false), async client => {
    const operations = new Map(TOAST_LIVE_READ_OPERATIONS.map(op =>
      [toastReadToolName(op.endpoint), TOAST_GENERATED_TOOLS[op.endpoint]?.description || op.endpoint]));
    const catalog = (await listedTools(client)).map(t => ({ ...t, deferred: operations.get(t.name) }));
    return run(catalog, async (name, args, signal) => {
      const result = await client.callTool({ name, arguments: args }, { signal });
      const [part] = result.content;
      return !result.isError && result.content.length === 1 && part.type === "text" ? part.text : JSON.stringify(result);
    });
  });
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
