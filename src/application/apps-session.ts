import type { AgentToolParam } from "openai/resources/beta/agents";
import type { AppConnection } from "../business/workforce-store";
import { appById } from "../integration/apps-catalog";

/**
 * The MCP tools and Vaults a new session receives for the apps its owner connected. Each app is an ordinary native
 * `mcp` tool with its own Vault credential; OpenAI discovers its tools and refreshes its token. Kept apart from the
 * connect flow so session creation does not depend on it.
 *
 * `required` is false so an expired or revoked connection cannot stop a session from starting. An app that has left
 * the catalog is ignored.
 */
export function appSessionTools(connections: readonly AppConnection[]): { tools: AgentToolParam[]; vaultIds: string[] } {
  const tools: AgentToolParam[] = [];
  const vaultIds: string[] = [];
  for (const connection of connections) {
    const app = appById(connection.app_id);
    if (!app) continue;
    tools.push({
      type: "mcp",
      server_label: app.id.replaceAll("-", "_"),
      transport: { type: "http", server_url: app.serverUrl },
      credential_id: connection.credential_id,
      connection_origin: "service",
      required: false,
    });
    vaultIds.push(connection.vault_id);
  }
  return { tools, vaultIds };
}
