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
