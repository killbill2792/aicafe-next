import { z } from "zod";
import type { AgentSessionItem } from "../ai/managed-agents";
import { toastReads } from "../integration/business-mcp";
import { instagramReads } from "../integration/composio-instagram";
import { googleReads } from "../integration/google-workspace";
import { squareGuides, squareReads } from "../integration/square-mcp";
import { computerTool, shellTool } from "../integration/vercel-desktop";
import { connectionStep, drawingTools, ownTools } from "./conversation-contract";
import { nativeToolResult } from "./generative-ui";

/** What the connected services let an employee read. Nothing is left unfinished when one of these fails. */
const reads: ReadonlySet<string> = new Set([...toastReads, ...googleReads, ...instagramReads, ...squareReads]);

/** The connected service a call reads the café's own information from, by the name its tools are connected under. The app's
 * own server reads Toast. */
export const serviceRead = (tool: string, server: string) => !reads.has(tool) || squareGuides.has(tool) ? undefined : server === "aicafe" ? "toast" : server;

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

/** MCP can complete the transport successfully while the tool returns an error, for every connector alike. */
export function mcpCallFailed(item: Extract<AgentSessionItem, { type: "mcp_call" }>, result = nativeToolResult(decoded(item.output))) {
  return item.error != null || item.status === "failed" || !!(result.success && result.data.isError);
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
    // Looking around changes nothing, and the computer turns itself off when it is not used.
    if (computer && args && typeof args==="object" && "action" in args && ["screenshot","scroll","close"].includes(String(args.action))) return;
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
