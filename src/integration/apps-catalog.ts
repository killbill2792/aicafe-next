/**
 * Official provider-hosted MCP servers an owner can connect from the Apps screen.
 *
 * Every entry was probed against the live server on the `verified` date: an unauthenticated request answered with
 * an OAuth challenge, RFC 9728 protected-resource metadata, and RFC 8414 authorization-server metadata. `registration`
 * records what the authorization server actually advertised, not what we hoped for:
 * - `dynamic`: RFC 7591 dynamic client registration, so the owner clicks Connect and nothing else is needed.
 * - `preregistered`: the vendor offers no automatic registration, so it needs an OAuth client that this deployment
 *   owns, supplied through the named environment variables.
 *
 * Not listed because it could not be verified: TikTok. Its documented endpoint answered 404 on every path tried.
 * Add an app by appending an entry after probing it; no other code changes.
 */
export type AppCategory = "pos" | "social" | "ads" | "email" | "files" | "knowledge";

export type AppRegistration =
  | { mode: "dynamic" }
  | { mode: "preregistered"; clientIdEnv: string; clientSecretEnv: string };

export type AppDefinition = {
  id: string;
  name: string;
  category: AppCategory;
  summary: string;
  serverUrl: string;
  registration: AppRegistration;
  /** Scopes to request. When omitted, the server's own advertised scopes are requested. */
  scopes?: readonly string[];
  /** The date the endpoint and registration mode were last confirmed against the live server. */
  verified: string;
};

const google = { mode: "preregistered", clientIdEnv: "GOOGLE_OAUTH_CLIENT_ID", clientSecretEnv: "GOOGLE_OAUTH_CLIENT_SECRET" } as const;

export const appCatalog: readonly AppDefinition[] = [
  {
    id: "square", name: "Square", category: "pos",
    summary: "Sales, orders, items and customers from your Square point of sale.",
    serverUrl: "https://mcp.squareup.com/mcp", registration: { mode: "dynamic" }, verified: "2026-12-01",
  },
  {
    id: "instagram", name: "Instagram", category: "social",
    summary: "Your Instagram account's content and publishing.",
    serverUrl: "https://mcp.facebook.com/instagram", registration: { mode: "dynamic" }, verified: "2026-12-01",
  },
  {
    id: "meta-ads", name: "Meta Ads", category: "ads",
    summary: "Facebook and Instagram ad accounts, campaigns, catalogs and performance.",
    serverUrl: "https://mcp.facebook.com/ads", registration: { mode: "dynamic" }, verified: "2026-12-01",
  },
  {
    id: "notion", name: "Notion", category: "knowledge",
    summary: "Pages and databases in your Notion workspace.",
    serverUrl: "https://mcp.notion.com/mcp", registration: { mode: "dynamic" }, verified: "2026-12-01",
  },
  {
    id: "gmail", name: "Gmail", category: "email",
    summary: "Read your mail and create or send messages.",
    serverUrl: "https://gmailmcp.googleapis.com/mcp/v1", registration: google, verified: "2026-12-01",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"],
  },
  {
    id: "drive", name: "Google Drive", category: "files",
    summary: "Read your files, and manage the files this app creates.",
    serverUrl: "https://drivemcp.googleapis.com/mcp/v1", registration: google, verified: "2026-12-01",
    scopes: ["https://www.googleapis.com/auth/drive.readonly", "https://www.googleapis.com/auth/drive.file"],
  },
];

export function appById(id: string): AppDefinition | undefined {
  return appCatalog.find((app) => app.id === id);
}
