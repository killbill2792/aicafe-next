import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { googleDraftTools, googleDraftView, googleScopes, googleTools, googleCredentialParams, googleSessionTool, startGoogleConsent, exchangeGoogleConsent } from "./google-workspace";

const config = { clientId: "test-client", clientSecret: "test-secret", redirectUri: "https://cafe.test/google" };
const metadata = {
  authorization_response_iss_parameter_supported: true,
  issuer: "https://accounts.google.com",
  authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
  token_endpoint: "https://oauth2.googleapis.com/token",
  jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
  response_types_supported: ["code"], subject_types_supported: ["public"],
  id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["client_secret_post"],
};
const token = { access_token: "test-access", refresh_token: "test-refresh", token_type: "Bearer",
  expires_in: 3600, scope: googleScopes.join(" ") };
const account = { sub: "test-account", email: "owner@example.test", email_verified: true };
function provider(response: Record<string, unknown> = token, user: Record<string, unknown> = account) {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url.includes("/.well-known/")) return Response.json(metadata);
    if (url === metadata.token_endpoint) {
      expect(init?.method).toBe("POST");
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("code")).toBe("single-use-code");
      expect(body.get("code_verifier")).toBe("native-verifier");
      expect(body.get("client_id")).toBe(config.clientId);
      expect(body.get("client_secret")).toBe(config.clientSecret);
      return Response.json(response);
    }
    if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test-access");
      return Response.json(user);
    }
    throw new Error("Unexpected provider URL");
  });
}

describe("single Google account native MCP grant", () => {
  it("uses SDK-generated PKCE and one OAuth request for all five products", async () => {
    const { authorizationUrl, codeVerifier } = await startGoogleConsent(config, "owner-state", provider());
    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe(metadata.authorization_endpoint);
    expect(authorizationUrl.searchParams.get("state")).toBe("owner-state");
    expect(authorizationUrl.searchParams.get("code_challenge")).toBe(createHash("sha256").update(codeVerifier).digest("base64url"));
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizationUrl.searchParams.get("scope")?.split(" ")).toEqual([...googleScopes]);
    expect(authorizationUrl.searchParams.get("access_type")).toBe("offline");
    expect(authorizationUrl.searchParams.has("client_secret")).toBe(false);
    expect(googleTools(googleScopes).map(x => x.service)).toEqual(["gmail", "drive", "calendar", "sheets", "docs"]);
  });
  it("passes the one verified provider grant into native endpoint-specific Vault credentials", async () => {
    const grant = await exchangeGoogleConsent(config, "single-use-code", "native-verifier", metadata.issuer, provider());
    expect(grant.account).toEqual({ sub: account.sub, email: account.email });
    const credentials = googleCredentialParams(config, grant, { businessId: "business-a", userId: "owner-a" });
    expect(credentials).toHaveLength(5);
    for (const [i, product] of credentials.entries()) {
      expect(product.params.auth).toMatchObject({ type: "mcp_oauth", mcp_server_url: product.endpoint,
        access_token: token.access_token, refresh: { refresh_token: token.refresh_token,
          token_endpoint: metadata.token_endpoint, token_endpoint_auth: { type: "client_secret_post", client_secret: config.clientSecret } } });
      expect(product.params.metadata).toMatchObject({ business_id: "business-a", owner_id: "owner-a", google_sub: account.sub });
      expect(JSON.stringify(product.params.metadata)).not.toContain("test-refresh");
      const tool = googleSessionTool(product, "credential-" + i);
      expect(tool).toMatchObject({ type: "mcp", connection_origin: "service", credential_id: "credential-" + i,
        allowed_tools: product.names, transport: { type: "http", server_url: product.endpoint } });
      expect(JSON.stringify(tool)).not.toContain("test-secret");
      expect(JSON.stringify(tool)).not.toContain("test-access");
      expect(JSON.stringify(tool)).not.toContain("test-refresh");
      // The only write is a Gmail draft; nothing sends, deletes, edits files or shares.
      expect(tool.allowed_tools?.every(name => googleDraftTools.includes(name) || !/create|update|send|delete|trash|write|edit|share|label|filter|spam/.test(name))).toBe(true);
      expect(tool.allowed_tools?.some(name => name.includes("send"))).toBe(false);
    }
  });
  it("exposes only what Google actually granted, including independent Calendar permissions", async () => {
    const partial = googleScopes.filter(x => !x.startsWith("https://www.googleapis.com/auth/gmail.") && !x.endsWith("calendar.events.readonly"));
    const grant = await exchangeGoogleConsent(config, "single-use-code", "native-verifier", metadata.issuer, provider({ ...token, scope: partial.join(" ") }));
    expect(googleTools(grant.scopes).map(x => x.service)).toEqual(["drive", "calendar", "sheets", "docs"]);
    expect(googleTools(grant.scopes).find(x => x.service === "calendar")?.names).toEqual(["list_calendars"]);
    // Reading mail and drafting mail are separate Google permissions; an owner may grant either.
    const readOnly = googleScopes.filter(x => !x.endsWith("gmail.compose"));
    expect(googleTools(readOnly).find(x => x.service === "gmail")?.names).toEqual(["search_threads", "get_thread", "get_message"]);
    const draftOnly = googleScopes.filter(x => !x.endsWith("gmail.readonly"));
    expect(googleTools(draftOnly).find(x => x.service === "gmail")?.names).toEqual(["create_draft", "update_draft", "list_drafts", "get_draft"]);
  });
  it.each([
    { ...token, scope: "" },
    { ...token, scope: token.scope + " https://www.googleapis.com/auth/gmail.modify" },
    { ...token, refresh_token: undefined },
    { ...token, scope: "openid https://www.googleapis.com/auth/userinfo.email" },
  ])("rejects missing, broader, identity-only or non-offline grants", async response => {
    await expect(exchangeGoogleConsent(config, "single-use-code", "native-verifier", metadata.issuer, provider(response))).rejects.toMatchObject({ stage: expect.stringMatching(/^(permissions|offline)$/) });
  });
  it.each([undefined, "https://wrong-issuer.test"])("rejects a missing or foreign authorization issuer before exchanging a code", async responseIssuer => {
    const fetchFn = provider();
    await expect(exchangeGoogleConsent(config, "single-use-code", "native-verifier", responseIssuer, fetchFn)).rejects.toMatchObject({ stage: "issuer" });
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it("does not expose provider errors containing secrets", async () => {
    const fetchFn = provider();
    fetchFn.mockImplementationOnce(async () => Response.json(metadata))
      .mockImplementation(async () => Response.json({error:"invalid_client",error_description:"private-secret-and-code"}, {status:400}));
    await expect(exchangeGoogleConsent(config, "single-use-code", "native-verifier", metadata.issuer, fetchFn))
      .rejects.toMatchObject({stage:"exchange",message:"Google rejected the authorization exchange. Try connecting again."});
  });
  it("rejects unverified account identity and an insecure redirect", async () => {
    await expect(exchangeGoogleConsent(config, "single-use-code", "native-verifier", metadata.issuer, provider(token, { ...account, email_verified: false }))).rejects.toThrow("account identity");
    await expect(startGoogleConsent({ ...config, redirectUri: "http://cafe.test/google" }, "owner-state", provider())).rejects.toThrow("not configured");
    expect(() => googleSessionTool(googleTools(googleScopes)[0], "")).toThrow("not been confirmed");
  });
});

describe("Gmail drafts the owner sends", () => {
  it("shows attachment names, never their encoded content", () => {
    expect(googleDraftView({ to: ["a@example.test"], attachments: [{ filename: "invoice.pdf", content: "JVBERi0x" }] }))
      .toEqual({ to: ["a@example.test"], attachments: [{ filename: "invoice.pdf" }] });
    expect(googleDraftView(undefined)).toBeUndefined();
  });
});
