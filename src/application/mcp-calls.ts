import type { AgentSessionItem } from "../ai/managed-agents";
import { connectionStep } from "./conversation-contract";
import { nativeToolResult } from "./generative-ui";

function decoded(value:unknown) {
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
    // A service that did not connect interrupted no work, and no later call could show it recovered.
    if (item.name === connectionStep) return;
    const result = nativeToolResult(decoded(item.output));
    const failed = mcpCallFailed(item, result);
    const args=decoded(item.arguments);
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
