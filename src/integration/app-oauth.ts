import { auth, discoverOAuthServerInfo, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { AppDefinition } from "./apps-catalog";

/**
 * Sign-in to an official MCP server, using the MCP SDK's own OAuth client: discovery (RFC 9728, RFC 8414), dynamic
 * client registration (RFC 7591), PKCE (S256), the resource indicator (RFC 8707), and the code exchange. This module
 * only carries the pieces a web server must keep between the redirect out and the callback back.
 *
 * It stores nothing. The caller persists `PendingAuthorization` between the two calls and hands the resulting tokens
 * to the native Vault credential, which OpenAI refreshes.
 */
export type PreregisteredClient = { clientId: string; clientSecret?: string };

/** What must survive between starting a sign-in and its callback. */
export type PendingAuthorization = { codeVerifier: string; clientInformation?: OAuthClientInformationMixed };

export type AuthorizationStart = { authorizationUrl: string; pending: PendingAuthorization };

export type AuthorizationResult = {
  tokens: OAuthTokens;
  clientInformation: OAuthClientInformationMixed;
  tokenEndpoint: string;
  /** The RFC 8707 resource the token was issued for, when the server publishes one. */
  resource?: string;
};

type Options = { redirectUrl: string; state: string; client?: PreregisteredClient; fetchFn?: typeof fetch };

/** Whether to register for the refresh grant. A server that advertises its grants and omits refresh (Meta's Instagram
 * server does) may refuse a registration that claims it; a server that advertises nothing is assumed to allow it. */
type Registration = { refresh: boolean };

class AttemptProvider implements OAuthClientProvider {
  authorizationUrl: URL | undefined;
  saved: OAuthTokens | undefined;
  verifier: string | undefined;
  information: OAuthClientInformationMixed | undefined;

  constructor(private readonly options: Options & Registration, pending?: PendingAuthorization) {
    this.verifier = pending?.codeVerifier;
    this.information = options.client
      ? { client_id: options.client.clientId, ...(options.client.clientSecret ? { client_secret: options.client.clientSecret } : {}) }
      : pending?.clientInformation;
  }

  get redirectUrl() { return this.options.redirectUrl; }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "AI Cafe",
      redirect_uris: [this.options.redirectUrl],
      grant_types: this.options.refresh ? ["authorization_code", "refresh_token"] : ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: this.options.client?.clientSecret ? "client_secret_post" : "none",
    };
  }

  state() { return this.options.state; }
  clientInformation() { return this.information; }
  saveClientInformation(information: OAuthClientInformationMixed) { this.information = information; }
  tokens() { return undefined; }
  saveTokens(tokens: OAuthTokens) { this.saved = tokens; }
  redirectToAuthorization(url: URL) { this.authorizationUrl = url; }
  saveCodeVerifier(verifier: string) { this.verifier = verifier; }
  codeVerifier() {
    if (!this.verifier) throw new Error("This sign-in has no stored verifier.");
    return this.verifier;
  }
}

const scopeOf = (app: AppDefinition) => app.scopes?.join(" ");

/** Discover the server, register this client if the server allows it, and return the sign-in address. */
export async function beginAuthorization(app: AppDefinition, options: Options): Promise<AuthorizationStart> {
  const info = await discoverOAuthServerInfo(app.serverUrl, { fetchFn: options.fetchFn });
  const grants = info.authorizationServerMetadata?.grant_types_supported;
  const provider = new AttemptProvider({ ...options, refresh: !grants || grants.includes("refresh_token") });
  const result = await auth(provider, { serverUrl: app.serverUrl, scope: scopeOf(app), fetchFn: options.fetchFn });
  if (result !== "REDIRECT" || !provider.authorizationUrl || !provider.verifier) {
    throw new Error(`${app.name} did not ask for a sign-in.`);
  }
  return {
    authorizationUrl: provider.authorizationUrl.toString(),
    pending: { codeVerifier: provider.verifier, ...(provider.information ? { clientInformation: provider.information } : {}) },
  };
}

/** Exchange the authorization code for tokens. */
export async function completeAuthorization(
  app: AppDefinition, options: Options & { pending: PendingAuthorization; code: string },
): Promise<AuthorizationResult> {
  // The client was registered when the sign-in began; the grants matter only then.
  const provider = new AttemptProvider({ ...options, refresh: true }, options.pending);
  const result = await auth(provider, {
    serverUrl: app.serverUrl, authorizationCode: options.code, scope: scopeOf(app), fetchFn: options.fetchFn,
  });
  if (result !== "AUTHORIZED" || !provider.saved || !provider.information) {
    throw new Error(`${app.name} did not complete the sign-in.`);
  }
  const info = await discoverOAuthServerInfo(app.serverUrl, { fetchFn: options.fetchFn });
  const tokenEndpoint = info.authorizationServerMetadata?.token_endpoint;
  if (!tokenEndpoint) throw new Error(`${app.name} publishes no token endpoint.`);
  return {
    tokens: provider.saved,
    clientInformation: provider.information,
    tokenEndpoint,
    ...(info.resourceMetadata?.resource ? { resource: String(info.resourceMetadata.resource) } : {}),
  };
}
