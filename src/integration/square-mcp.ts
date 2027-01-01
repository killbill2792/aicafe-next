import { discoverOAuthServerInfo, exchangeAuthorization, registerClient, startAuthorization, type AuthorizationServerMetadata } from "@modelcontextprotocol/client";
import type { AgentToolParam } from "openai/resources/beta/agents";
import type { CredentialCreateParams } from "openai/resources/beta/agents/vaults/credentials";
import { z } from "zod";

/** Square's hosted MCP server. Square documents that it serves production sellers only
 * (https://developer.squareup.com/docs/mcp, checked 2026-12-26). */
export const squareHostedEndpoint = "https://mcp.squareup.com/mcp";
/** The app's route that runs Square's own open-source MCP server against Square Sandbox, for testing. */
export const squareSandboxPath = "/api/square-sandbox-mcp";
export const squareLabel = "square";
/** Square's MCP tool surface, the same in the hosted and the open-source server: describe a service, describe a
 * method's request type, call the method. Square, not AI Cafe, owns their schemas and execution. */
export const squareTools = ["get_service_info", "get_type_info", "make_api_request"] as const;
/** Every Square call an employee makes only reads: the grant carries read permissions alone, so Square itself refuses
 * a write (and the Sandbox server also runs with Square's own DISALLOW_WRITES). */
export const squareReads: readonly string[] = squareTools;
/** The two that only describe how Square works. They bring nothing about the café. */
export const squareGuides: ReadonlySet<string> = new Set(squareTools.slice(0, 2));
/** Square's read-only OAuth permissions for what a café's employees look at. */
export const squareScopes = ["MERCHANT_PROFILE_READ", "ITEMS_READ", "ORDERS_READ", "PAYMENTS_READ", "INVENTORY_READ",
  "CUSTOMERS_READ", "EMPLOYEES_READ", "TIMECARDS_READ"] as const;
const sandboxOrigin = "https://connect.squareupsandbox.com";

export type SquareConfig =
  | { environment: "production"; redirectUri: string }
  /** Sandbox signs in with the owner's own Square Sandbox application (Developer Console), because Square's
   * hosted MCP and its client registration do not serve Sandbox. */
  | { environment: "sandbox"; redirectUri: string; clientId: string; clientSecret: string;
      /** Vercel's automation bypass for a protected preview, which OpenAI must present to reach the Sandbox route. */
      protectionBypass?: string };

/** The configured environment from the deployment's variables, or nothing when Square is not set up. */
export function squareConfig(env: Record<string, string | undefined>): SquareConfig | undefined {
  const redirectUri = env.SQUARE_OAUTH_REDIRECT_URI;
  if (!redirectUri) return undefined;
  if ((env.SQUARE_ENVIRONMENT ?? "production") === "production") return { environment: "production", redirectUri };
  if (env.SQUARE_ENVIRONMENT === "sandbox" && env.SQUARE_SANDBOX_APPLICATION_ID && env.SQUARE_SANDBOX_APPLICATION_SECRET)
    return { environment: "sandbox", redirectUri, clientId: env.SQUARE_SANDBOX_APPLICATION_ID, clientSecret: env.SQUARE_SANDBOX_APPLICATION_SECRET,
      ...(env.VERCEL_AUTOMATION_BYPASS_SECRET ? { protectionBypass: env.VERCEL_AUTOMATION_BYPASS_SECRET } : {}) };
  return undefined;
}

export function squareEndpoint(config: SquareConfig) {
  return config.environment === "production" ? squareHostedEndpoint : new URL(squareSandboxPath, validRedirect(config).origin).toString();
}

function validRedirect(config: SquareConfig) {
  const redirect = new URL(config.redirectUri);
  if (redirect.protocol !== "https:" || redirect.username || redirect.password || redirect.hash || redirect.search ||
      redirect.pathname !== "/api/workspace/square/callback") throw new Error("Square sign-in is not configured.");
  return redirect;
}

// Fixed diagnostic categories only. Never log provider messages, codes, tokens or secrets.
export class SquareConsentFailure extends Error {
  constructor(readonly stage: "discovery" | "registration" | "exchange" | "permissions" | "offline" | "identity") {
    super({
      discovery: "Square sign-in is temporarily unavailable. Try again.",
      registration: "Square has not approved AI Cafe's sign-in address yet.",
      exchange: "Square did not accept the sign-in. Try connecting again.",
      permissions: "Square did not confirm read-only access. Connect again and allow only the read permissions.",
      offline: "Square did not confirm a renewable sign-in. Try connecting again.",
      identity: "Square could not confirm the seller account. Try connecting again.",
    }[stage]);
  }
}

/** What the consent needs to finish: never a token. The verifier and client stay in the owner's sealed cookie. */
export const squarePendingConsent = z.object({
  environment: z.enum(["production", "sandbox"]),
  verifier: z.string(),
  clientId: z.string().min(1),
  clientSecret: z.string().optional(),
  tokenEndpoint: z.url(),
  authorizationServer: z.url(),
});
export type SquarePendingConsent = z.infer<typeof squarePendingConsent>;

export type SquareGrant = {
  merchantId?: string;
  scopes: string[];
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  consent: SquarePendingConsent;
};

const readOnly = (scopes: readonly string[]) => scopes.length > 0 && scopes.every(scope => /^[A-Z_]+_READ$/.test(scope));

async function hostedServer(fetchFn: typeof fetch) {
  const info = await discoverOAuthServerInfo(squareHostedEndpoint, { fetchFn }).catch(() => { throw new SquareConsentFailure("discovery"); });
  const metadata = info.authorizationServerMetadata;
  const issuer = new URL(info.authorizationServerUrl);
  // Square's own authorization server only: an HTTPS host under squareup.com, with standard endpoints.
  if (!metadata || issuer.protocol !== "https:" || !(issuer.hostname === "squareup.com" || issuer.hostname.endsWith(".squareup.com")) ||
      !metadata.token_endpoint || !metadata.authorization_endpoint || !metadata.registration_endpoint) throw new SquareConsentFailure("discovery");
  for (const endpoint of [metadata.token_endpoint, metadata.authorization_endpoint, metadata.registration_endpoint]) {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || !(url.hostname === "squareup.com" || url.hostname.endsWith(".squareup.com"))) throw new SquareConsentFailure("discovery");
  }
  return { url: info.authorizationServerUrl, metadata };
}

const sandboxMetadata: AuthorizationServerMetadata = {
  issuer: sandboxOrigin, authorization_endpoint: sandboxOrigin + "/oauth2/authorize", token_endpoint: sandboxOrigin + "/oauth2/token",
  response_types_supported: ["code"],
};

/** Production uses the MCP authorization the hosted server publishes (discovery, client registration, PKCE), through the
 * installed MCP SDK. Square allowlists the registration's redirect host. Sandbox uses Square's documented code flow. */
export async function startSquareConsent(config: SquareConfig, state: string, fetchFn: typeof fetch = fetch) {
  const redirectUrl = validRedirect(config);
  if (!state) throw new Error("Missing owner authorization state.");
  const scope = squareScopes.join(" ");
  if (config.environment === "sandbox") {
    const url = new URL(sandboxMetadata.authorization_endpoint);
    url.search = new URLSearchParams({ client_id: config.clientId, scope, session: "false", state, redirect_uri: redirectUrl.toString() }).toString();
    const consent: SquarePendingConsent = { environment: "sandbox", verifier: "", clientId: config.clientId,
      tokenEndpoint: sandboxMetadata.token_endpoint, authorizationServer: sandboxOrigin };
    return { authorizationUrl: url, consent };
  }
  const server = await hostedServer(fetchFn);
  const client = await registerClient(server.url, { metadata: server.metadata, fetchFn, scope, clientMetadata: {
    client_name: "AI Cafe", redirect_uris: [redirectUrl.toString()], grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"], token_endpoint_auth_method: "none", scope,
  } }).catch(() => { throw new SquareConsentFailure("registration"); });
  const started = await startAuthorization(server.url, { metadata: server.metadata, clientInformation: client, redirectUrl, scope, state,
    resource: new URL(squareHostedEndpoint) });
  const authorizationUrl = new URL(started.authorizationUrl);
  if (authorizationUrl.origin !== new URL(server.metadata.authorization_endpoint).origin) throw new SquareConsentFailure("discovery");
  const consent: SquarePendingConsent = { environment: "production", verifier: started.codeVerifier, clientId: client.client_id,
    ...(client.client_secret ? { clientSecret: client.client_secret } : {}), tokenEndpoint: server.metadata.token_endpoint, authorizationServer: server.url };
  return { authorizationUrl, consent };
}

const sandboxToken = z.object({ access_token: z.string().min(1), token_type: z.string(), expires_at: z.iso.datetime({ offset: true }),
  merchant_id: z.string().min(1), refresh_token: z.string().min(1) });
const tokenStatus = z.object({ scopes: z.array(z.string()), client_id: z.string(), merchant_id: z.string() });

/** The seller and permissions behind a Sandbox token, from Square's RetrieveTokenStatus. */
export async function squareSandboxTokenStatus(accessToken: string, fetchFn: typeof fetch = fetch) {
  const response = await fetchFn(sandboxOrigin + "/oauth2/token/status", { method: "POST", cache: "no-store", redirect: "error",
    headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" } });
  if (!response.ok) return undefined;
  const status = tokenStatus.safeParse(await response.json().catch(() => null));
  return status.success ? status.data : undefined;
}

/** Called only after the owner boundary has validated and consumed the matching state. */
export async function exchangeSquareConsent(config: SquareConfig, consent: SquarePendingConsent, code: string, fetchFn: typeof fetch = fetch): Promise<SquareGrant> {
  const redirectUri = validRedirect(config);
  if (!code || consent.environment !== config.environment) throw new SquareConsentFailure("exchange");
  if (config.environment === "sandbox") {
    if (consent.clientId !== config.clientId) throw new SquareConsentFailure("exchange");
    // Square's ObtainToken takes JSON (https://developer.squareup.com/docs/oauth-api/receive-and-manage-tokens).
    const response = await fetchFn(sandboxMetadata.token_endpoint, { method: "POST", cache: "no-store", redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret, code, grant_type: "authorization_code", redirect_uri: redirectUri.toString() }),
    }).catch(() => { throw new SquareConsentFailure("exchange"); });
    if (!response.ok) throw new SquareConsentFailure("exchange");
    const token = sandboxToken.safeParse(await response.json().catch(() => null));
    if (!token.success || token.data.token_type.toLowerCase() !== "bearer") throw new SquareConsentFailure("offline");
    const status = await squareSandboxTokenStatus(token.data.access_token, fetchFn);
    if (!status || status.client_id !== config.clientId || status.merchant_id !== token.data.merchant_id) throw new SquareConsentFailure("identity");
    if (!readOnly(status.scopes)) throw new SquareConsentFailure("permissions");
    return { merchantId: token.data.merchant_id, scopes: [...status.scopes].sort(), accessToken: token.data.access_token,
      refreshToken: token.data.refresh_token, expiresAt: new Date(token.data.expires_at).toISOString(), consent: { ...consent, clientSecret: config.clientSecret } };
  }
  const server = await hostedServer(fetchFn);
  if (server.url !== consent.authorizationServer || server.metadata.token_endpoint !== consent.tokenEndpoint) throw new SquareConsentFailure("discovery");
  const tokens = await exchangeAuthorization(server.url, { metadata: server.metadata,
    clientInformation: { client_id: consent.clientId, ...(consent.clientSecret ? { client_secret: consent.clientSecret } : {}) },
    authorizationCode: code, codeVerifier: consent.verifier, redirectUri, resource: new URL(squareHostedEndpoint), fetchFn,
  }).catch(() => { throw new SquareConsentFailure("exchange"); });
  const scopes = [...new Set((tokens.scope ?? "").split(/\s+/).filter(Boolean))].sort();
  if (!readOnly(scopes)) throw new SquareConsentFailure("permissions");
  if (tokens.token_type.toLowerCase() !== "bearer" || !tokens.access_token || !tokens.refresh_token ||
      !tokens.expires_in || !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0) throw new SquareConsentFailure("offline");
  return { scopes, accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
    expiresAt: new Date(Date.now() + tokens.expires_in * 1000).toISOString(), consent };
}

/** Native Vault credential parameters: OpenAI keeps and renews the grant. AI Cafe keeps no copy. */
export function squareCredentialParams(config: SquareConfig, grant: SquareGrant, owner: { businessId: string; userId: string }): CredentialCreateParams {
  const { consent } = grant;
  return {
    name: "Square",
    metadata: { business_id: owner.businessId, owner_id: owner.userId, provider: "square", environment: config.environment,
      ...(grant.merchantId ? { merchant_id: grant.merchantId } : {}) },
    auth: { type: "mcp_oauth", mcp_server_url: squareEndpoint(config), access_token: grant.accessToken, expires_at: grant.expiresAt,
      refresh: { token_endpoint: consent.tokenEndpoint, client_id: consent.clientId, refresh_token: grant.refreshToken,
        token_endpoint_auth: consent.clientSecret ? { type: "client_secret_post", client_secret: consent.clientSecret } : { type: "none" },
        ...(config.environment === "production" ? { resource: squareHostedEndpoint } : {}) } },
  };
}

/** The credential ID must be verified against its native Vault and owner first. */
export function squareSessionTool(config: SquareConfig, credentialId: string): Extract<AgentToolParam, { type: "mcp" }> {
  if (!credentialId) throw new Error("Square credential has not been confirmed.");
  return { type: "mcp", server_label: squareLabel, connection_origin: "service", required: false,
    transport: { type: "http", server_url: squareEndpoint(config),
      // The same native machine authentication the preview's employee MCP uses (configuredWorkforce stagingMcp).
      ...(config.environment === "sandbox" && config.protectionBypass ? { headers: { "x-vercel-protection-bypass": config.protectionBypass } } : {}) },
    credential_id: credentialId, allowed_tools: [...squareTools] };
}
