import { z } from "zod";
import { colleagueReads, ownerQuestions, promptUserName } from "./conversation-contract";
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
export const ownerPresentationObjective = "The owner is busy and scans rather than reads. In the chat, show each answer about their café as a visual in everyday words: the answer first, then the key numbers, the problem and what to do. Show only what needs their attention and say nothing twice. Whatever they will reuse or come back to goes in a document that opens from the chat, with only its first steps shown beside it.";

/** The employee's answer in its own voice: the owner's page draws the employee beside it (`rich.tsx`). */
export const verdictComponent = {
  description: "Your answer to the owner, said by you: the app shows your face beside it. One per answer, first.",
  properties: z.object({
    status: z.enum(["good", "unsure", "problem"]).describe("good: nothing is wrong or missing. unsure: the answer holds, but something is missing or not certain. problem: something is wrong."),
    says: z.string().describe("The answer itself in everyday spoken words, eight at most."),
    about: z.string().optional().describe("What it covers or compares with, in a few words."),
    figure: z.string().optional().describe("The one figure that answers the question, as the owner reads it, such as $1,200."),
    figureNote: z.string().optional().describe("Two words at most when the figure is not final, such as so far or at most."),
    catch: z.object({
      title: z.string().describe("What is wrong or missing, in a few words."),
      detail: z.string().describe("One short sentence on what it changes."),
    }).optional().describe("Only with unsure or problem."),
  }),
};
export type VerdictProps = z.infer<typeof verdictComponent.properties>;

/** The library's source card is not offered: it showed whatever link an employee typed, also one from its own guides, in a box
 * of its own. The app names what was really read under the answer instead (`answerSource`). A saved card still draws it. */
const { Citation: _savedOnly, ...offeredComponents } = defaultGenerativeUILibrary;
export const employeeComponentSchemas = {
  ...offeredComponents,
  Document: { ...documentComponent, render: () => null },
  Verdict: { ...verdictComponent, render: () => null },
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
import { createSpecTools, specGuidanceModule } from "generative-frame/spec/tools";
import { formatSpecIssues, resolveSpec, type ResolvedElement, type Spec, type SpecIssue } from "generative-frame/spec";
import { chartTool, diagrammaticGuidance } from "./diagrammatic";
export { checkedChart, chartTool } from "./diagrammatic";
// The upstream catalog owns its lazy schema cache. Reuse that immutable
// vocabulary across requests; each toolkit still gets its own native state.
const { catalog } = toSpecCatalog(employeeComponentSchemas);
/** How an answer is built from the library's own parts. The library's rule that a card can point at earlier tool results
 * is left out: the owner's page never receives what other providers returned, so such a figure would show blank or bare. */
export const answerCardRule = "Send a new card whole, in `spec`; `patches` only change one already shown. Open with a `Verdict`; it replaces a `Header`, and nothing below repeats what it says. Put the other key figures in a `Row` under it, outside cards. Show how numbers move over time, compare or add up to a whole as a `Chart` whose `data` is written out as `label` and `value` (or `render_chart` for shares of a whole). Keep a `Table` of the exact amounts closed behind an outline `Button`: give the table `\"visible\": { \"$state\": \"/open\" }` and the button `\"on\": { \"press\": { \"action\": \"setState\", \"params\": { \"path\": \"/open\", \"value\": { \"$calc\": \"!${/open}\" } } } }`. End with an `info` `Alert` titled Next step, whose description says what the owner does and then what you will do. Write money with its currency sign, and set `trend` and `upIsGood` so a change that hurts the business reads as bad. The message after it is one short line that repeats none of this.";
const specOptions = { customRules: [answerCardRule] };
const specModule = specGuidanceModule(catalog, specOptions);

/** What the library cannot see in a card it accepts: it checks what is written, not what a formula or a reference fills in.
 * A value that fails the library's own schema once filled in is its error. Anything else is its warning: the card is shown
 * as it is, and the employee is told what the owner cannot read from it. */
function shownIssues(spec: Spec): SpecIssue[] {
  const issues = new Map<string, SpecIssue>();
  const say = (id: string, path: string, message: string, severity: SpecIssue["severity"] = "warning") => issues.set(id + path, {
    code: "invalid-props", severity, elementId: id, path: "/elements/" + id.replaceAll("~", "~0").replaceAll("/", "~1") + "/props" + path, message });
  // Closed parts are checked too: the owner can open them.
  const open = { ...spec, elements: Object.fromEntries(Object.entries(spec.elements).map(([id, { visible: _hidden, ...element }]) => [id, element])) };
  const look = (element: ResolvedElement | null) => {
    if (!element) return;
    const { id, type, props } = element, component = Object.hasOwn(employeeComponentSchemas, type)
      ? employeeComponentSchemas[type as keyof typeof employeeComponentSchemas] : undefined;
    const read = component?.properties.safeParse(props);
    for (const { path, message } of read && !read.success ? read.error.issues : [])
      say(id, "/" + path.join("/"), `${type} "${id}" shows nothing or the wrong thing at ${path.join("/") || "its props"} once its values are filled in: ${message}. Write the value itself.`, "error");
    const { data, series, trend, upIsGood } = props as { data?: unknown[]; series?: { data?: unknown[] }[]; trend?: string; upIsGood?: boolean };
    if (type === "Chart" && !(series?.length ? series.every(line => line?.data?.length) : data?.length))
      say(id, "/data", `Chart "${id}" has no points. Write them out in \`data\` as \`label\` and \`value\`.`);
    if (type === "Fact" && (trend === "up" || trend === "down") && upIsGood === undefined)
      say(id, "/upIsGood", `Fact "${id}" says it went ${trend}, and is shown without good or bad. Say whether up is good for the café with \`upIsGood\`.`);
    [...element.children, ...Object.values(element.slots).flat()].forEach(look);
  };
  look(resolveSpec(open));
  return [...issues.values()];
}
function answerSpecTools(specs: SpecStates) {
  const { render_spec } = createSpecTools(catalog, { ...specOptions, specs });
  return { render_spec: { ...render_spec, async execute(input: Parameters<typeof render_spec.execute>[0]) {
    const shown = await render_spec.execute(input), spec = specs.get(input.title)?.spec;
    const wrong = shown.ok && spec ? shownIssues(spec) : [];
    if (!wrong.length) return shown;
    const issues = [...shown.issues, ...wrong];
    return { ...shown, ok: !issues.some(issue => issue.severity === "error"), issues, feedback: formatSpecIssues(issues) };
  } } };
}
type SpecStates = NonNullable<NonNullable<Parameters<typeof createSpecTools>[1]>["specs"]>;
// Accept native spec state, including its version; never seed a widget registry from a lossy code-only list.
// Saved native calls remain the source of truth until an authoritative spec snapshot exists.
export function createPresentationTools(specs: SpecStates = new Map()) {
  return createWidgetTools({
    guidance: { cdnOrigins: [], connectOrigins: [], fontOrigins: [], fontStyleOrigins: [], allowEval: false },
    modules: [specModule, diagrammaticGuidance],
    extraTools: { ...answerSpecTools(specs), render_chart: chartTool },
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
    if ("error" in saved && saved.error === colleagueReads.error) continue; // never reached the card tools
    const tool = tools[item.name];
    const input = typeof item.arguments === "string" ? JSON.parse(item.arguments) : item.arguments;
    // Restore only native state. Shared measurements have their own committed
    // revisions and must never be dispatched again from session history.
    const native = item.name === "render_spec" && input && typeof input === "object" && !Array.isArray(input)
      ? Object.fromEntries(Object.entries(input).filter(([key]) => key !== "cafeMeasurements")) : input;
    const args = z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]).parse(native);
    const replayed = await tool.execute(args as never);
    // A card is kept in its next version whether or not it passed, and what passes can change with the vocabulary.
    if ((item.name !== "render_spec" && replayed.ok !== saved.ok) || ("version" in saved && (!("version" in replayed) || replayed.version !== saved.version)))
      throw new Error("Native presentation history does not reconcile");
  }
  return tools;
}
