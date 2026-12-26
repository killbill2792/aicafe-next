import { describe, expect, it, vi } from "vitest";
import { exchangeSquareConsent, squareConfig, squareCredentialParams, squareEndpoint, squareScopes, squareSessionTool, squareTools, startSquareConsent, type SquarePendingConsent } from "./square-mcp";

const redirectUri = "https://cafe.test/api/workspace/square/callback";
const sandbox = { environment: "sandbox" as const, redirectUri, clientId: "sandbox-sq0idb-app", clientSecret: "sandbox-secret" };
const production = { environment: "production" as const, redirectUri };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const owner = { businessId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };

describe("Square configuration", () => {
  it("reads production by default and sandbox only with its own application", () => {
    expect(squareConfig({})).toBeUndefined();
    expect(squareConfig({ SQUARE_OAUTH_REDIRECT_URI: redirectUri })).toEqual(production);
    expect(squareConfig({ SQUARE_OAUTH_REDIRECT_URI: redirectUri, SQUARE_ENVIRONMENT: "sandbox" })).toBeUndefined();
    expect(squareConfig({ SQUARE_OAUTH_REDIRECT_URI: redirectUri, SQUARE_ENVIRONMENT: "sandbox",
      SQUARE_SANDBOX_APPLICATION_ID: sandbox.clientId, SQUARE_SANDBOX_APPLICATION_SECRET: sandbox.clientSecret })).toEqual(sandbox);
    expect(squareConfig({ SQUARE_OAUTH_REDIRECT_URI: redirectUri, SQUARE_ENVIRONMENT: "staging" })).toBeUndefined();
  });

  it("uses Square's hosted MCP in production and the app's Sandbox route for testing", () => {
    expect(squareEndpoint(production)).toBe("https://mcp.squareup.com/mcp");
    expect(squareEndpoint(sandbox)).toBe("https://cafe.test/api/square-sandbox-mcp");
    expect(() => squareEndpoint({ ...sandbox, redirectUri: "http://cafe.test/api/workspace/square/callback" })).toThrow();
  });
});

describe("Square Sandbox sign-in", () => {
  it("asks Square for read permissions only", async () => {
    const { authorizationUrl, consent } = await startSquareConsent(sandbox, "state-1");
    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe("https://connect.squareupsandbox.com/oauth2/authorize");
    expect(authorizationUrl.searchParams.get("client_id")).toBe(sandbox.clientId);
    expect(authorizationUrl.searchParams.get("state")).toBe("state-1");
    expect(authorizationUrl.searchParams.get("scope")!.split(" ")).toEqual([...squareScopes]);
    expect(squareScopes.every(scope => scope.endsWith("_READ"))).toBe(true);
    expect(consent).toMatchObject({ environment: "sandbox", clientId: sandbox.clientId, tokenEndpoint: "https://connect.squareupsandbox.com/oauth2/token" });
    expect(JSON.stringify(consent)).not.toContain(sandbox.clientSecret);
  });

  const consent: SquarePendingConsent = { environment: "sandbox", verifier: "", clientId: sandbox.clientId,
    tokenEndpoint: "https://connect.squareupsandbox.com/oauth2/token", authorizationServer: "https://connect.squareupsandbox.com" };
  const token = { access_token: "EAAA-sandbox", token_type: "bearer", expires_at: "2027-01-25T00:00:00Z", merchant_id: "ML-SANDBOX", refresh_token: "EQAA-refresh" };
  const exchange = (scopes: string[], clientId = sandbox.clientId) => vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/oauth2/token")) {
      expect(init?.headers).toMatchObject({ "Content-Type": "application/json" });
      expect(JSON.parse(String(init?.body))).toMatchObject({ client_id: sandbox.clientId, code: "code-1", grant_type: "authorization_code" });
      return json(token);
    }
    expect(String(url)).toBe("https://connect.squareupsandbox.com/oauth2/token/status");
    return json({ scopes, client_id: clientId, merchant_id: "ML-SANDBOX", expires_at: token.expires_at });
  });

  it("keeps a read-only grant for OpenAI's Vault to renew", async () => {
    const grant = await exchangeSquareConsent(sandbox, consent, "code-1", exchange(["ORDERS_READ", "ITEMS_READ"]) as unknown as typeof fetch);
    expect(grant).toMatchObject({ merchantId: "ML-SANDBOX", scopes: ["ITEMS_READ", "ORDERS_READ"], accessToken: token.access_token });
    const params = squareCredentialParams(sandbox, grant, owner);
    expect(params.auth).toMatchObject({ type: "mcp_oauth", mcp_server_url: "https://cafe.test/api/square-sandbox-mcp",
      refresh: { token_endpoint: consent.tokenEndpoint, client_id: sandbox.clientId, refresh_token: token.refresh_token,
        token_endpoint_auth: { type: "client_secret_post", client_secret: sandbox.clientSecret } } });
    expect(params.metadata).toEqual({ ...owner && { business_id: owner.businessId, owner_id: owner.userId }, provider: "square", environment: "sandbox", merchant_id: "ML-SANDBOX" });
  });

  it("refuses a grant that could change anything in Square", async () => {
    await expect(exchangeSquareConsent(sandbox, consent, "code-1", exchange(["ORDERS_READ", "ORDERS_WRITE"]) as unknown as typeof fetch))
      .rejects.toMatchObject({ stage: "permissions" });
  });

  it("refuses a token issued to another application", async () => {
    await expect(exchangeSquareConsent(sandbox, consent, "code-1", exchange(["ORDERS_READ"], "someone-else") as unknown as typeof fetch))
      .rejects.toMatchObject({ stage: "identity" });
  });
});

describe("Square hosted MCP sign-in", () => {
  const issuer = "https://connect.squareup.com";
  const metadata = { issuer, authorization_endpoint: issuer + "/oauth2/authorize", token_endpoint: issuer + "/oauth2/token",
    registration_endpoint: issuer + "/oauth2/register", response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] };
  const provider = (authorizationServer = issuer, registered: Record<string, unknown> = {}) => vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    if (href.startsWith("https://mcp.squareup.com/.well-known/oauth-protected-resource"))
      return json({ resource: "https://mcp.squareup.com/mcp", authorization_servers: [authorizationServer] });
    if (href.includes("/.well-known/oauth-authorization-server") || href.includes("/.well-known/openid-configuration")) {
      const origin = new URL(href).origin;
      return origin === new URL(authorizationServer).origin ? json({ ...metadata, issuer: authorizationServer,
        ...(authorizationServer === issuer ? {} : { authorization_endpoint: authorizationServer + "/authorize", token_endpoint: authorizationServer + "/token", registration_endpoint: authorizationServer + "/register" }) }) : json({}, 404);
    }
    if (href.endsWith("/register")) {
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ redirect_uris: [redirectUri], token_endpoint_auth_method: "none" });
      return json({ ...body, client_id: "dcr-client", ...registered }, 201);
    }
    return json({}, 404);
  });

  it("registers AI Cafe with Square and starts PKCE sign-in for read permissions", async () => {
    const { authorizationUrl, consent } = await startSquareConsent(production, "state-2", provider() as unknown as typeof fetch);
    expect(authorizationUrl.origin).toBe(issuer);
    expect(authorizationUrl.searchParams.get("client_id")).toBe("dcr-client");
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizationUrl.searchParams.get("resource")).toBe("https://mcp.squareup.com/mcp");
    expect(authorizationUrl.searchParams.get("scope")!.split(" ")).toEqual([...squareScopes]);
    expect(consent).toMatchObject({ environment: "production", clientId: "dcr-client", tokenEndpoint: metadata.token_endpoint });
    expect(consent.verifier.length).toBeGreaterThan(40);
  });

  it("signs in only with Square's own authorization server", async () => {
    await expect(startSquareConsent(production, "state-3", provider("https://login.example.com") as unknown as typeof fetch))
      .rejects.toMatchObject({ stage: "discovery" });
  });

  it("gives employees Square's three MCP tools through the confirmed credential only", () => {
    expect(squareSessionTool(production, "cred-1")).toEqual({ type: "mcp", server_label: "square", connection_origin: "service", required: false,
      transport: { type: "http", server_url: "https://mcp.squareup.com/mcp" }, credential_id: "cred-1", allowed_tools: [...squareTools] });
    expect(() => squareSessionTool(production, "")).toThrow();
  });

  it("presents the preview's own protection bypass to the Sandbox route, and nothing extra to Square", () => {
    const preview = squareConfig({ SQUARE_OAUTH_REDIRECT_URI: redirectUri, SQUARE_ENVIRONMENT: "sandbox", SQUARE_SANDBOX_APPLICATION_ID: sandbox.clientId,
      SQUARE_SANDBOX_APPLICATION_SECRET: sandbox.clientSecret, VERCEL_AUTOMATION_BYPASS_SECRET: "bypass-secret" })!;
    expect(squareSessionTool(preview, "cred-1").transport).toEqual({ type: "http", server_url: "https://cafe.test/api/square-sandbox-mcp",
      headers: { "x-vercel-protection-bypass": "bypass-secret" } });
    const live = squareConfig({ SQUARE_OAUTH_REDIRECT_URI: redirectUri, VERCEL_AUTOMATION_BYPASS_SECRET: "bypass-secret" })!;
    expect(squareSessionTool(live, "cred-1").transport).toEqual({ type: "http", server_url: "https://mcp.squareup.com/mcp" });
  });
});
