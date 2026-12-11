import { discoverAuthorizationServerMetadata, startAuthorization, exchangeAuthorization } from "@modelcontextprotocol/client";
import type { AgentToolParam } from "openai/resources/beta/agents";
import type { CredentialCreateParams } from "openai/resources/beta/agents/vaults/credentials";
import { z } from "zod";

const issuer = "https://accounts.google.com";
const authorizationEndpoint = issuer + "/o/oauth2/v2/auth";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const userInfoEndpoint = "https://openidconnect.googleapis.com/v1/userinfo";
const scope = (name: string) => "https://www.googleapis.com/auth/" + name;
const gmail = scope("gmail.readonly");
const compose = scope("gmail.compose");
const drive = scope("drive.readonly");
const events = scope("calendar.events.readonly");
const calendars = scope("calendar.calendarlist.readonly");
const identity = scope("userinfo.email");

/** Docs and Sheets accept drive.readonly: no duplicate consent for these reads.
 * gmail.compose is the only write: Google's Gmail server drafts but never sends, so the owner sends from Gmail. */
export const googleScopes = ["openid", identity, gmail, compose, drive, events, calendars] as const;

/** Gmail drafts, the one write any employee can make in Google. Their content is shown to the owner. */
export const googleDraftTools: readonly string[] = ["create_draft", "update_draft"];
export const isGoogleDraft = (serverLabel: string | null | undefined, name: string | null | undefined) =>
  serverLabel === "google_gmail" && !!name && googleDraftTools.includes(name);
/** A draft as the owner reads it: attachment names, not their encoded bytes. */
export function googleDraftView<T extends Record<string, unknown> | undefined>(args: T): T {
  if (!args || !Array.isArray(args.attachments)) return args;
  return { ...args, attachments: args.attachments.map(file => ({ filename: (file as { filename?: unknown })?.filename ?? null })) };
}

const googleProducts = {
  gmail: [{ scope: gmail, tools: ["search_threads", "get_thread", "get_message"] },
    { scope: compose, tools: [...googleDraftTools, "list_drafts", "get_draft"] }],
  drive: [{ scope: drive, tools: ["search_files", "get_file_metadata", "read_file_content", "list_recent_files", "list_file_revisions"] }],
  calendar: [{ scope: events, tools: ["list_events", "search_events"] }, { scope: calendars, tools: ["list_calendars"] }],
  sheets: [{ scope: drive, tools: ["get_values", "get_spreadsheet"] }],
  docs: [{ scope: drive, tools: ["read_doc"] }],
} as const;

export type GoogleService = keyof typeof googleProducts;
export const googleEndpoints = Object.fromEntries(Object.keys(googleProducts).map(service => ["google_" + service, "https://" + service + "mcp.googleapis.com/mcp/v1self"])) as Readonly<Record<string, string>>;
export type GoogleOAuthConfig = { clientId: string; clientSecret: string; redirectUri: string };
export type GoogleGrant = {
  account: { sub: string; email: string };
  scopes: string[];
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
};

/** Google, not AI Cafe, owns MCP schemas and execution. Only the permission boundary is selected here. */
export function googleTools(scopes: readonly string[]) {
  const granted = new Set(scopes);
  return (Object.keys(googleProducts) as GoogleService[]).flatMap(service => {
    const names: string[] = googleProducts[service].flatMap(grant => granted.has(grant.scope) ? [...grant.tools] : []);
    return names.length ? [{
      service, serverLabel: "google_" + service,
      endpoint: googleEndpoints["google_" + service], names,
    }] : [];
  });
}

function validateConfig(config: GoogleOAuthConfig) {
  const redirect = new URL(config.redirectUri);
  if (!config.clientId || !config.clientSecret || redirect.protocol !== "https:" ||
      redirect.username || redirect.password || redirect.hash || redirect.search) {
    throw new Error("Google OAuth is not configured.");
  }
  return redirect;
}

async function googleMetadata(fetchFn: typeof fetch) {
  const metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn });
  if (!metadata || metadata.issuer !== issuer || metadata.authorization_endpoint !== authorizationEndpoint ||
      metadata.token_endpoint !== tokenEndpoint) throw new Error("Google authorization endpoints could not be verified.");
  return metadata;
}

/** Use the installed MCP SDK's authorization URL and PKCE helper. Google requires its offline-access parameter. */
export async function startGoogleConsent(config: GoogleOAuthConfig, state: string, fetchFn: typeof fetch = fetch) {
  const redirectUrl = validateConfig(config);
  if (!state) throw new Error("Missing owner authorization state.");
  const metadata = await googleMetadata(fetchFn);
  const result = await startAuthorization(issuer, {
    metadata, clientInformation: { client_id: config.clientId }, redirectUrl,
    scope: googleScopes.join(" "), state,
  });
  result.authorizationUrl.searchParams.set("access_type", "offline");
  result.authorizationUrl.searchParams.set("prompt", "consent select_account");
  // Do not merge an earlier potentially broader project grant into this read-only request.
  result.authorizationUrl.searchParams.set("include_granted_scopes", "false");
  return result;
}

// Fixed diagnostic categories only. Never log provider error messages, raw responses,
// authorization codes, tokens, PKCE verifiers, scopes supplied by untrusted clients or secrets.
export class GoogleConsentFailure extends Error {
  constructor(readonly stage: "issuer" | "discovery" | "exchange" | "permissions" | "offline" | "identity") {
    super({
      issuer: "Google authorization could not be verified. Start connecting again.",
      discovery: "Google authorization service is temporarily unavailable.",
      exchange: "Google rejected the authorization exchange. Try connecting again.",
      permissions: "No supported Google permissions were granted, or the grant included unexpected permissions. Select the permissions you want and try again.",
      offline: "Google did not confirm renewable offline access. Try connecting again.",
      identity: "Google account identity could not be verified. Try connecting again.",
    }[stage]);
  }
}

const accountIdentity = z.object({ sub: z.string().min(1), email: z.email(), email_verified: z.literal(true) });

/** Called only after the existing owner boundary has validated and consumed the matching state. */
export async function exchangeGoogleConsent(config: GoogleOAuthConfig, code: string, codeVerifier: string, responseIssuer: string | undefined, fetchFn: typeof fetch = fetch): Promise<GoogleGrant> {
  const redirectUri = validateConfig(config);
  if (!code || !codeVerifier) throw new Error("Missing Google consent response.");
  // Google documents that the authorization response always contains its RFC 9207 issuer.
  if (responseIssuer !== issuer) throw new GoogleConsentFailure("issuer");
  const metadata = await googleMetadata(fetchFn).catch(() => { throw new GoogleConsentFailure("discovery"); });
  const tokens = await exchangeAuthorization(issuer, {
    metadata, clientInformation: { client_id: config.clientId, client_secret: config.clientSecret },
    authorizationCode: code, iss: responseIssuer, codeVerifier, redirectUri, fetchFn,
    // Google's web client authenticates in the token request body.
    addClientAuthentication: (_headers, params) => {
      params.set("client_id", config.clientId);
      params.set("client_secret", config.clientSecret);
    },
  }).catch(() => { throw new GoogleConsentFailure("exchange"); });
  // Google returns the actual granted scopes, not necessarily every requested permission.
  const scopes = [...new Set((tokens.scope ?? "").split(/\s+/).filter(Boolean))];
  const allowed = new Set<string>([...googleScopes, "email"]);
  if (!scopes.includes("openid") || (!scopes.includes(identity) && !scopes.includes("email")) ||
      scopes.some(value => !allowed.has(value)) || !googleTools(scopes).length) {
    throw new GoogleConsentFailure("permissions");
  }
  if (tokens.token_type.toLowerCase() !== "bearer" || !tokens.access_token || !tokens.refresh_token ||
      !tokens.expires_in || !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0) {
    throw new GoogleConsentFailure("offline");
  }
  const response = await fetchFn(userInfoEndpoint, {
    headers: { Authorization: "Bearer " + tokens.access_token }, cache: "no-store", redirect: "error",
  }).catch(() => { throw new GoogleConsentFailure("identity"); });
  if (!response.ok) throw new GoogleConsentFailure("identity");
  const account = accountIdentity.safeParse(await response.json().catch(() => null));
  if (!account.success) throw new GoogleConsentFailure("identity");
  return { account: { sub: account.data.sub, email: account.data.email }, scopes,
    accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
    expiresAt: new Date(Date.now() + tokens.expires_in * 1000).toISOString() };
}

/** Native Vault credential parameters; caller must transfer these directly to Vault, never persist the grant. */
export function googleCredentialParams(config: GoogleOAuthConfig, grant: GoogleGrant, owner: { businessId: string; userId: string }) {
  return googleTools(grant.scopes).map(product => {
    const params: CredentialCreateParams = {
      name: "Google " + product.service,
      metadata: { business_id: owner.businessId, owner_id: owner.userId, google_sub: grant.account.sub,
        provider: "google", product: product.service },
      auth: { type: "mcp_oauth", mcp_server_url: product.endpoint,
        access_token: grant.accessToken, expires_at: grant.expiresAt,
        refresh: { token_endpoint: tokenEndpoint, client_id: config.clientId, refresh_token: grant.refreshToken,
          token_endpoint_auth: { type: "client_secret_post", client_secret: config.clientSecret } } },
    };
    return { ...product, params };
  });
}

/** The credential ID must be verified against the corresponding native Vault endpoint and owner first. */
export function googleSessionTool(product: ReturnType<typeof googleTools>[number], credentialId: string): Extract<AgentToolParam, { type: "mcp" }> {
  if (!credentialId) throw new Error("Google credential has not been confirmed.");
  return { type: "mcp", server_label: product.serverLabel, connection_origin: "service", required: false,
    transport: { type: "http", server_url: product.endpoint }, credential_id: credentialId,
    allowed_tools: product.names };
}
