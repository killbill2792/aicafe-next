import { z } from "zod";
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
export const ownerPresentationObjective = "Make your work understandable and directly actionable in the owner’s conversation. Take full advantage of its available native presentation and interaction capabilities.";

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

// Provider-neutral tools from upstream. Registries live only within an
// authorized MCP request; never share widget titles across owners.
import { toSpecCatalog } from "@assistant-ui/generative-ui/spec";
import { createWidgetTools } from "generative-frame/tools";
import { createSpecTools, specGuidanceModule, SPEC_TOOL_RESULTS_RULE } from "generative-frame/spec/tools";
import { chartTool, diagrammaticGuidance } from "./diagrammatic";
export { checkedChart, chartTool } from "./diagrammatic";
export function createPresentationTools() {
  const { catalog } = toSpecCatalog(employeeComponentSchemas);
  // Use the upstream binding rule rather than copying authorized tool results into specs.
  const specOptions = { customRules: [SPEC_TOOL_RESULTS_RULE] };
  return createWidgetTools({
    guidance: { cdnOrigins: [], connectOrigins: [], fontOrigins: [], fontStyleOrigins: [], allowEval: false },
    modules: [specGuidanceModule(catalog, specOptions), diagrammaticGuidance],
    extraTools: { ...createSpecTools(catalog, specOptions), render_chart: chartTool },
  });
}

// No catalog is preloaded into agent instructions. The native read_me,
// show_widget and render_spec declarations already describe on-demand
// guidance. The pinned buildWidgetInstructions helper unconditionally
// advertises edit_widget, which our request-local MCP registry cannot serve
// across calls. Do not rewrite its prose or advertise an unavailable tool.
