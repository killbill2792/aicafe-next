import { z } from "zod";
import { toJSONSchema } from "assistant-stream";
import {
  JSONGenerativeUI, buildPresentParameters, defaultGenerativeUILibrary, type GenerativeUILibrary,
} from "@assistant-ui/generative-ui/react";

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
export const ownerPresentationObjective = "Answer simple questions directly and let completed turns go idle. Decide whether to act, offer help, or remain idle; do not manufacture follow-ups. For a material new recurring commitment outside existing authorization, use present Add/Dismiss: Add emits _action {type:'routine_add',routine:{type:'periodic',name,expression,timezone,instructions}} (or once with run_at); Dismiss emits _action {type:'routine_dismiss',routineName}. Never use blocking prompt_user for optional offers. Ask “Want me to follow through?” only when a concrete immediate next step is available; do not ask before every answer. Follow through on already-authorized work, verify it, and report one concise result.";

export const employeeComponentSchemas = {
  ...defaultGenerativeUILibrary,
  Document: { ...documentComponent, render: () => null },
} satisfies GenerativeUILibrary;

const tools = new JSONGenerativeUI({ library: employeeComponentSchemas });
const present = tools.present();
const promptUser = tools.promptUser();

/** The `present` tool's contract, served by the business MCP server: show a composed UI and continue. */
export const presentTool = { name: "present", description: present.description ?? "", parameters: buildPresentParameters(employeeComponentSchemas) };

/** The `prompt_user` tool's contract, a native function tool: ask the owner through composed UI. The employee keeps
 * working, and the owner's answer returns as the call's native tool result. */
export const promptUserTool = { name: "prompt_user", description: promptUser.description ?? "", parameters: buildPresentParameters(employeeComponentSchemas) };

// Provider-neutral tools from upstream. Each authorized conversation restores
// its native registry from provider-owned items; no parallel widget store.
import { toSpecCatalog } from "@assistant-ui/generative-ui/spec";
import { buildWidgetInstructions, createWidgetTools } from "generative-frame/tools";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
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
  return [ownerPresentationObjective, await buildWidgetInstructions(createPresentationTools(), { preload: { modules: [] } })].join("\n\n");
}

/** Reconstruct the upstream registry by running only its pure presentation
 * executors on saved, completed calls. No JS runs here and no model is called.
 * A render_spec validation error can still have advanced its native spec, so
 * replay its actual arguments even when the executor's result has ok:false. */
export async function restorePresentationTools(items: AsyncIterable<AgentSessionItem>) {
  const tools = createPresentationTools();
  for await (const item of items) {
    if (item.type !== "mcp_call" || item.server_label !== "aicafe" ||
        item.status !== "completed" || item.error != null || item.output == null) continue;
    if (item.name !== "show_widget" && item.name !== "edit_widget" && item.name !== "render_spec") continue;
    const raw = typeof item.output === "string" ? JSON.parse(item.output) : item.output;
    const envelope = CallToolResultSchema.safeParse(raw);
    if (envelope.success && envelope.data.isError) continue;
    const saved = envelope.success
      ? envelope.data.structuredContent ?? JSON.parse(envelope.data.content.filter(part => part.type === "text").map(part => part.text).join(""))
      : raw;
    if (!saved || typeof saved !== "object" || !("ok" in saved) || typeof saved.ok !== "boolean") throw new Error("Unrecognized native presentation result");
    const tool = tools[item.name];
    const args = z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]).parse(typeof item.arguments === "string" ? JSON.parse(item.arguments) : item.arguments);
    const replayed = await tool.execute(args as never);
    if (replayed.ok !== saved.ok || ("version" in saved && (!("version" in replayed) || replayed.version !== saved.version)))
      throw new Error("Native presentation history does not reconcile");
  }
  return tools;
}
