import { z } from "zod";
import type { AgentSessionItem } from "../ai/managed-agents";
import { toastReads } from "../integration/business-mcp";
import { toolkitLabel } from "../integration/composio";
import { socialReads, socialToolkits } from "../integration/social";
import { googleReads, googleScopes, googleTools } from "../integration/google-workspace";
import { squareGuides, squareLabel, squareReads } from "../integration/square-mcp";
import { computerTool, shellTool } from "../integration/vercel-desktop";
import { connectionStep, drawingTools, ownTools } from "./conversation-contract";
import { nativeToolResult } from "./generative-ui";
import { actionOutcome, actionTools } from "./owner-actions";
import { doneSteps, routineToolName } from "./routines";

/** What the connected services let an employee read. Nothing is left unfinished when one of these fails. */
const reads: ReadonlySet<string> = new Set([...toastReads, ...googleReads, ...socialReads, ...squareReads]);

/** The connected service a call reads the café's own information from, by the name its tools are connected under. The app's
 * own server reads Toast. */
export const serviceRead = (tool: string, server: string) => !reads.has(tool) || squareGuides.has(tool) ? undefined : server === "aicafe" ? "toast" : server;

/** The reads each connected service states where it is set up, by the name its tools are connected under. */
const statedReads = new Map<string, ReadonlySet<string>>([["aicafe", new Set(toastReads)], [squareLabel, new Set(squareReads.filter(tool => !squareGuides.has(tool)))],
  ...Object.values(socialToolkits).map(toolkit => [toolkitLabel(toolkit), new Set(toolkit.reads)] as const), ...googleTools(googleScopes).map(({ serverLabel, names }) => [serverLabel, new Set(names)] as const)]);
/** Whether this call read a service's own records, as stated where that service is set up. What anything else answers, a page, a
 * program, another assistant or a service that states nothing, is what it reported, and nobody can tell from here what it rests on. */
export const readsTheSource = (tool: string, server: string) => !!statedReads.get(server)?.has(tool);

/** Whether a failed call can leave something half done for the owner to check. Reading and drawing change nothing, the app's
 * own tools refuse before anything is saved or sent, and a service that did not connect started nothing. A tool the app
 * does not know may have changed something. */
export const interrupts = (tool: string) => tool !== connectionStep && !ownTools.has(tool) && !drawingTools.has(tool) && !reads.has(tool);

/** The interrupted calls a saved source check is still about. */
export const interruptedCalls = (handoff: { source: string; calls?: [string, string][] }) =>
  [...new Set(handoff.calls ? handoff.calls.map(([, name]) => name) : handoff.source.split(", "))].filter(interrupts);

export function decoded(value:unknown) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value) as unknown; } catch { return undefined; }
}

/** What a function call gave: the owner's answer as submitted, or the app's own. OpenAI saves it as a list of text parts. */
export const functionOutput = (output: unknown) => { const said = Array.isArray(output) ? output.map(part => (part as { text?: string }).text ?? "").join("") : output; return decoded(said) ?? said; };

/** MCP can complete the transport successfully while the tool returns an error, for every connector alike. */
export function mcpCallFailed(item: Extract<AgentSessionItem, { type: "mcp_call" }>, result = nativeToolResult(decoded(item.output))) {
  return item.error != null || item.status === "failed" || !!(result.success && result.data.isError);
}

/** Looking around on the café computer changes nothing, and it turns itself off when it is not used. */
const looksOnly = (item: Extract<AgentSessionItem, { type: "mcp_call" }>, args = decoded(item.arguments)) => item.server_label === "aicafe" && (item.name === computerTool || item.name === shellTool)
  && !!args && typeof args === "object" && "action" in args && ["screenshot", "scroll", "close"].includes(String(args.action));
/** The app's own tools that save something or send it to someone. Everything else of its own only reads or draws. */
const ownWrites: ReadonlySet<string> = new Set(["message_coworker", "remember_cafe_knowledge", "revise_cafe_knowledge", "propose_plan"]);
/** Whether this call did something: sent, ordered, made or changed it, and not only looked. A tool the app does not know may have. A
 * request the owner has to approve did nothing until its answer says so: `answer` is that answer, or a follow-up's. */
export function changedSomething(item: AgentSessionItem, answer?: unknown): boolean {
  if (item.type === "mcp_call") {
    if (!item.name || item.status !== "completed" || mcpCallFailed(item)) return false;
    if (!ownWrites.has(item.name)) return interrupts(item.name) && !looksOnly(item);
    const result = nativeToolResult(decoded(item.output)), said = result.success ? result.data.structuredContent : undefined;
    return !(said && typeof said === "object" && "status" in said && said.status === "held");
  }
  if (item.type !== "function_call") return false;
  const said = functionOutput(answer), status = said && typeof said === "object" && "status" in said ? said.status : undefined;
  return item.name === routineToolName ? doneSteps.has(String(status)) : actionTools.includes(item.name) && actionOutcome(status) === "done";
}

/** Whether this call looked at something outside the app: a connected service, the café computer or the web. */
export const lookedAt = (item: AgentSessionItem) => item.type === "web_search_call" ? item.status === "completed"
  : item.type === "mcp_call" && !!item.name && item.status === "completed" && (reads.has(item.name) || interrupts(item.name)) && !mcpCallFailed(item);
/** The places an owner's request did not reach, when its answer says that it reached the others: nothing for any other answer. */
export function partDone(item: AgentSessionItem, answer: unknown): string | undefined {
  if (item.type !== "function_call" || !actionTools.includes(item.name)) return;
  const said = functionOutput(answer), { status, places } = said && typeof said === "object" ? said as { status?: unknown; places?: Record<string, { status?: unknown } | null> } : {};
  if (actionOutcome(status) !== "partly") return;
  return Object.entries(places ?? {}).flatMap(([place, state]) => actionOutcome(state?.status) === "done" ? [] : [place]).join(", ") || "part of it";
}

/** Which MCP calls in a session's history failed and which later succeeded with the same arguments, for every MCP
 * server alike. It reads no provider data: the result envelope is only checked for an error. */
export class McpCalls {
  readonly failures=new Map<string,{name:string;turnId:string}>();
  readonly completedCalls=new Set<string>();
  constructor(private readonly signOperation:(identity:string)=>string) {}

  accept(item: AgentSessionItem) {
    if (item.type !== "mcp_call" || !item.turn_id || !item.name) return;
    if (!interrupts(item.name)) return;
    const args=decoded(item.arguments), computer=item.server_label==="aicafe" && (item.name===computerTool || item.name===shellTool);
    if (looksOnly(item, args)) return;
    const result = nativeToolResult(decoded(item.output));
    // The computer says when it refused a step before doing anything (desktopFailed).
    if (computer && result.success && z.object({begun:z.literal(false)}).safeParse(result.data.structuredContent).success) return;
    const failed = mcpCallFailed(item, result);
    // The SDK delivers arguments as unknown. Compare complete JSON objects
    // regardless of encoding or property order. Missing arguments cannot
    // identify a recovery, but the native item still identifies a failure.
    const operation=args && typeof args==="object" && !Array.isArray(args) && item.server_label
      ? this.signOperation(JSON.stringify([item.server_label,item.name,args],(_key,value)=>
        value && typeof value==="object" && !Array.isArray(value)
          ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])) : value))
      : undefined;
    if(failed){
      const key=operation ?? this.signOperation(JSON.stringify(["unidentified",item.id]));
      this.failures.set(key,{name:item.name,turnId:item.turn_id});
      this.completedCalls.delete(key);
    }else if(operation && item.status==="completed" && (item.server_label!=="aicafe" || result.success)){
      this.failures.delete(operation);
      this.completedCalls.add(operation);
    }
  }
}
