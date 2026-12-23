import { z } from "zod";
import { ownerQuestions, promptUserName } from "./conversation-contract";
import { toJSONSchema } from "assistant-stream";
import { defaultGenerativeUILibrary, type GenerativeUILibrary } from "@assistant-ui/generative-ui/react";

/**
 * The component vocabulary employees present to the owner: Assistant UI's default generative UI library, plus a
 * `Document` the owner can open beside the conversation. This module holds what the model sees (each component's
 * description and props schema); the presentation block supplies the renders for the same names.
 */
export const documentComponent = {
  description: "A longer report the owner can open beside the conversation, such as a summary, plan or analysis.",
  properties: z.object({
    title: z.string().describe("The document's title."),
    byline: z.string().optional().describe("A short line under the title, such as who prepared it and when."),
    markdown: z.string().describe("The document body in GitHub-flavored Markdown."),
  }),
};

// Owner-defined outcome, not a replacement for upstream format rules or tool guidance.
export const ownerPresentationObjective = "The owner wants every result they ask for, even a single figure such as yesterday’s sales, shown as a native generative card, not a sentence: the figure with its label, scope and any uncertainty readable at a glance. This takes precedence over the default of answering short results in text.";

export const employeeComponentSchemas = {
  ...defaultGenerativeUILibrary,
  Document: { ...documentComponent, render: () => null },
} satisfies GenerativeUILibrary;

/** Employees compose cards with Generative Frame spec mode (`render_spec`) over this vocabulary. The earlier
 * `present` tool drew the same components a second way and is retired; saved `present` calls still render. */
export const retiredPresentTool = "present";

/** The `prompt_user` tool, a native async function tool: ask the owner in the conversation and keep working. Its
 * questions use Assistant UI's question shape (`ownerQuestions`), and the owner's answer returns as the call's
 * native tool result (docs/owner-requests.md). */
export const promptUserTool = {
  name: promptUserName,
  description: "Ask the owner one or more questions in your conversation with them, such as missing information, where something is kept, "
    + "a choice between options, or a connection they need to set up. The owner sees one card: your title, the facts you list as details, "
    + "then each question with the choices you give. They can answer in their own words or dismiss it. You keep working meanwhile; their answer arrives later as this tool's result: "
    + "`answers` keyed by question id, each with the question, the chosen option labels and any typed text, or `dismissed: true`.",
  parameters: z.toJSONSchema(ownerQuestions),
};

// Provider-neutral tools from upstream. Each authorized conversation restores
// its native registry from provider-owned items; no parallel widget store.
import { toSpecCatalog } from "@assistant-ui/generative-ui/spec";
import { buildWidgetInstructions, createWidgetTools } from "generative-frame/tools";
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import type { AgentSessionItem } from "../ai/managed-agents";
import { createSpecTools, specGuidanceModule, SPEC_TOOL_RESULTS_RULE } from "generative-frame/spec/tools";
import { chartTool, diagrammaticGuidance } from "./diagrammatic";
export { checkedChart, chartTool } from "./diagrammatic";
// The upstream catalog owns its lazy schema cache. Reuse that immutable
// vocabulary across requests; each toolkit still gets its own native state.
const { catalog } = toSpecCatalog(employeeComponentSchemas);
const specOptions = { customRules: [SPEC_TOOL_RESULTS_RULE] };
const specModule = specGuidanceModule(catalog, specOptions);
// Accept native spec state, including its version; never seed a widget registry from a lossy code-only list.
// Saved native calls remain the source of truth until an authoritative spec snapshot exists.
export function createPresentationTools(specs: NonNullable<NonNullable<Parameters<typeof createSpecTools>[1]>["specs"]> = new Map()) {
  return createWidgetTools({
    guidance: { cdnOrigins: [], connectOrigins: [], fontOrigins: [], fontStyleOrigins: [], allowEval: false },
    modules: [specModule, diagrammaticGuidance],
    extraTools: { ...createSpecTools(catalog, { ...specOptions, specs }), render_chart: chartTool },
  });
}

// Same native preview schema; execution belongs to the owner browser.
export const previewWidgetTool = (() => {
  const tool = createPresentationTools().preview_widget;
  return { type: "function" as const, name: tool.name, description: tool.description,
    parameters: tool.inputSchema, async: true, defer_loading: true };
})();

// Reuse the existing Document vocabulary; Assistant UI owns the editable
// instance, update schema, state merge and version history.
export const documentDraftTool = {
  type: "function" as const, name: "document_draft",
  description: documentComponent.description + " An editable draft for the owner and employee to revise together.",
  parameters: {...toJSONSchema(documentComponent.properties)},
  async: true, defer_loading: true,
};

export const presentationScopeHeader = "x-aicafe-presentation-scope";

/** Use the unmodified native format-selection guidance, loading the large
 * catalog only on demand. Expose it only with a conversation-scoped toolkit. */
export async function presentationInstructions() {
  return [await buildWidgetInstructions(createPresentationTools(), { preload: { modules: [] } }), ownerPresentationObjective].join("\n\n");
}

/** Reconstruct the upstream registry by running only its pure presentation
 * executors on saved, completed calls. No JS runs here and no model is called.
 * A render_spec validation error can still have advanced its native spec, so
 * replay its actual arguments even when the executor's result has ok:false. */
/** Read a saved MCP tool result from a native session item. The Agents API
 * stores absent optional fields of the result as null (`_meta: null`); the MCP
 * schema reads those fields as absent, never as invalid. */
export function nativeToolResult(raw: unknown) {
  const envelope = raw && typeof raw === "object" && !Array.isArray(raw)
    ? Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== null)) : raw;
  return CallToolResultSchema.safeParse(envelope);
}

/** What a card says, without the layout it is drawn with; nothing for an item that shows the owner no card. A card is
 * how an employee answers, so whoever reads its work reads this as its reply. */
export function cardWords(item: AgentSessionItem) {
  const draft = item.type === "function_call" && item.name === documentDraftTool.name;
  if (!draft && !(item.type === "mcp_call" && item.server_label === "aicafe")) return "";
  let args: unknown = item.arguments;
  try { if (typeof args === "string") args = JSON.parse(args); } catch { return ""; }
  if (!args || typeof args !== "object") return "";
  const given = args as { spec?: { elements?: Record<string, unknown>; state?: unknown }; patches?: unknown; widget_code?: unknown; edits?: { new_string?: unknown }[] };
  const line = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
  const code = (html: unknown) => String(html ?? "").replace(/<(style|script)\b[\s\S]*?(?:<\/\1>|$)/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  // An element is its props; anything else in a spec is data the elements show.
  const part = (value: unknown) => value && typeof value === "object" && "type" in value && ("props" in value || "children" in value)
    ? ("props" in value ? value.props : undefined) : value;
  const words = (parts: unknown[]) => parts.filter(value => value != null && value !== "" && line(value) !== "{}").map(line).join("\n");
  if (draft || item.name === "render_chart" || item.name === retiredPresentTool) return line(args);
  if (item.name === "show_widget") return code(given.widget_code);
  if (item.name === "edit_widget") return words((given.edits ?? []).map(edit => code(edit.new_string)));
  if (item.name !== "render_spec") return "";
  if (typeof given.patches !== "string") return words([...Object.values(given.spec?.elements ?? {}).map(part), given.spec?.state]);
  return words(given.patches.split("\n").map(patch => {
    try { const { path, value } = JSON.parse(patch) as { path?: string; value?: unknown }; return path === "/root" || path?.endsWith("/children") ? undefined : part(value); } catch { return undefined; }
  }));
}

export async function restorePresentationTools(items: AsyncIterable<AgentSessionItem>) {
  const tools = createPresentationTools();
  for await (const item of items) {
    if (item.type !== "mcp_call" || item.server_label !== "aicafe" ||
        item.status !== "completed" || item.error != null || item.output == null) continue;
    if (item.name !== "show_widget" && item.name !== "edit_widget" && item.name !== "render_spec") continue;
    const raw = typeof item.output === "string" ? JSON.parse(item.output) : item.output;
    const envelope = nativeToolResult(raw);
    if (envelope.success && envelope.data.isError) continue;
    const saved = envelope.success
      ? envelope.data.structuredContent ?? JSON.parse(envelope.data.content.filter(part => part.type === "text").map(part => part.text).join(""))
      : raw;
    if (!saved || typeof saved !== "object" || !("ok" in saved) || typeof saved.ok !== "boolean") throw new Error("Unrecognized native presentation result");
    const tool = tools[item.name];
    const input = typeof item.arguments === "string" ? JSON.parse(item.arguments) : item.arguments;
    // Restore only native state. Shared measurements have their own committed
    // revisions and must never be dispatched again from session history.
    const native = item.name === "render_spec" && input && typeof input === "object" && !Array.isArray(input)
      ? Object.fromEntries(Object.entries(input).filter(([key]) => key !== "cafeMeasurements")) : input;
    const args = z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]).parse(native);
    const replayed = await tool.execute(args as never);
    if (replayed.ok !== saved.ok || ("version" in saved && (!("version" in replayed) || replayed.version !== saved.version)))
      throw new Error("Native presentation history does not reconcile");
  }
  return tools;
}
