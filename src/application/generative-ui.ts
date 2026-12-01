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
import { createWidgetTools, buildWidgetInstructions } from "generative-frame/tools";
import { createSpecTools, specGuidanceModule } from "generative-frame/spec/tools";
import { chartTool, diagrammaticGuidance } from "./diagrammatic";
export function createPresentationTools() {
  const { catalog } = toSpecCatalog(employeeComponentSchemas);
  const rules = ["Use ordinary Markdown or the existing present tool for simple answers. For dynamic UI use a complete standalone spec or patches from an empty spec. To revise a previous widget or spec, reuse its title and submit a complete replacement; the native renderer keeps versions in conversation history. Do not use incremental edits against a missing server registry. Local controls do not require another model turn."];
  return createWidgetTools({
    guidance: { cdnOrigins: [], connectOrigins: [], fontOrigins: [], fontStyleOrigins: [], allowEval: false },
    modules: [specGuidanceModule(catalog, { customRules: rules }), diagrammaticGuidance],
    extraTools: { ...createSpecTools(catalog, { customRules: rules }), render_chart: chartTool },
  });
}

/** Short upstream guidance; never preload the full catalog on every turn. */
export async function presentationInstructions() {
  const instructions = await buildWidgetInstructions(createPresentationTools(), { preload: { modules: [] } });
  // The helper assumes an edit_widget registry. Our MCP is stateless;
  // native history supports complete replacement by title.
  return instructions.replace("- Change an existing widget with `edit_widget` (exact string replacements) instead of re-sending it.", "- To revise a widget, reuse its title in show_widget or render_spec and provide a complete replacement. For advanced charts, load the diagrammatic module only when needed.");
}
