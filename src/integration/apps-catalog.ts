/**
 * Official provider-hosted MCP servers an owner can connect from the Apps screen.
 *
 * Every entry was probed against the live server on the `verified` date: an unauthenticated request answered with
 * an OAuth challenge, RFC 9728 protected-resource metadata, and RFC 8414 authorization-server metadata. `registration`
 * records what the authorization server actually advertised, not what we hoped for:
 * - `dynamic`: the server advertises RFC 7591 dynamic client registration. Whether it accepts AI Cafe as a client is
 *   confirmed only by the first real Connect: some servers recognize only a fixed set of clients (Meta says so).
 * - `preregistered`: an OAuth client that this deployment owns, supplied through the named environment variables.
 *   The secret is optional because some vendors, Meta's among them, use public clients with PKCE and no secret.
 *
 * Not listed because it could not be verified: TikTok. Its documented endpoint answered 404 on every path tried.
 * Add an app by appending an entry after probing it; no other code changes.
 */
export type AppCategory = "pos" | "social" | "ads" | "email" | "files" | "knowledge";

export type AppRegistration =
  | { mode: "dynamic" }
  | { mode: "preregistered"; clientIdEnv: string; clientSecretEnv?: string };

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
    // Experimental: the server answers with an OAuth challenge, but Meta's documentation lists no Instagram MCP server
    // (only Ads, Social Technologies and WhatsApp Business Tools), so its support for AI Cafe is not confirmed.
    id: "instagram", name: "Instagram", category: "social",
    summary: "Your Instagram account's content and publishing.",
    serverUrl: "https://mcp.facebook.com/instagram", registration: { mode: "dynamic" }, verified: "2026-12-01",
  },
  {
    // Documented by Meta: a client Meta does not recognize must use a developer-provided Meta app ID.
    id: "meta-ads", name: "Meta Ads", category: "ads",
    summary: "Facebook and Instagram ad accounts, campaigns, catalogs and performance.",
    serverUrl: "https://mcp.facebook.com/ads", registration: { mode: "preregistered", clientIdEnv: "META_APP_ID" }, verified: "2026-12-01",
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
