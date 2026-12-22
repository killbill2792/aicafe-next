import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { inspectGoogleEmail, reconcileGoogleEmail, canSendEmail, googleRawEmail, googleScopes, googleTools, googleCredentialParams, googleSessionTool, revokeGoogleGrant, sendGoogleEmail, startGoogleConsent, exchangeGoogleConsent } from "./google-workspace";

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
      // No employee tool writes to Google: sending is the owner's Send press (sendGoogleEmail).
      expect(tool.allowed_tools?.every(name => !/create|update|send|delete|trash|write|edit|share|label|filter|spam|draft/.test(name))).toBe(true);
      expect(tool.allowed_tools?.some(name => name.includes("send"))).toBe(false);
    }
  });
  it("exposes only what Google actually granted, including independent Calendar permissions", async () => {
    const partial = googleScopes.filter(x => !x.startsWith("https://www.googleapis.com/auth/gmail.") && !x.endsWith("calendar.events.readonly"));
    const grant = await exchangeGoogleConsent(config, "single-use-code", "native-verifier", metadata.issuer, provider({ ...token, scope: partial.join(" ") }));
    expect(googleTools(grant.scopes).map(x => x.service)).toEqual(["drive", "calendar", "sheets", "docs"]);
    expect(googleTools(grant.scopes).find(x => x.service === "calendar")?.names).toEqual(["list_calendars"]);
    // Reading mail and sending mail are separate Google permissions; sending gives no employee tool.
    expect(googleTools(googleScopes).find(x => x.service === "gmail")?.names).toEqual(["search_threads", "get_thread", "get_message"]);
    expect(canSendEmail(googleScopes)).toBe(true);
    expect(canSendEmail(googleScopes.filter(x => !x.endsWith("gmail.send")))).toBe(false);
    // A connection made when drafting was offered may still report gmail.compose; it is not kept or used.
    const legacy = await exchangeGoogleConsent(config, "single-use-code", "native-verifier", metadata.issuer,
      provider({ ...token, scope: token.scope + " https://www.googleapis.com/auth/gmail.compose" }));
    expect(legacy.scopes.some(x => x.endsWith("gmail.compose"))).toBe(false);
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

describe("Gmail email the owner sends", () => {
  const email = { to: ["a@example.test", "b@example.test"], cc: ["c@example.test"], subject: "Menü for Friday", body: "Hi,\n\nSee you at 8.\n\nThanks" };
  it("builds one plain-text message with every header and the body intact", () => {
    const raw = Buffer.from(googleRawEmail(email), "base64url").toString();
    expect(raw).toContain("To: a@example.test, b@example.test\r\n");
    expect(raw).toContain("Cc: c@example.test\r\n");
    expect(raw).toContain("Subject: =?UTF-8?B?" + Buffer.from("Menü for Friday").toString("base64") + "?=\r\n");
    expect(Buffer.from(raw.split("\r\n\r\n")[1]!.replace(/\r\n/g, ""), "base64").toString()).toBe(email.body);
    // A header value cannot add headers.
    const injected = Buffer.from(googleRawEmail({ ...email, cc: [], subject: "Hi\r\nBcc: x@example.test" }), "base64url").toString();
    expect(injected).not.toMatch(/^Bcc:/m);
    expect(injected).not.toContain("Cc:");
  });
  it("holds a malformed success until a unique Sent header matches",async()=>{
    const access=()=>Response.json({access_token:"test",scope:googleScopes.join(" ")});
    const incomplete=vi.fn().mockResolvedValueOnce(access()).mockResolvedValueOnce(Response.json({}));
    await expect(sendGoogleEmail(config,"refresh",email,incomplete)).rejects.toMatchObject({uncertain:true});
    for(const header of ["unrelated","<"+"a".repeat(64)+"@aicafe.invalid>"]){
      const check=vi.fn().mockResolvedValueOnce(access()).mockResolvedValueOnce(Response.json({messages:[{id:"found"}]}))
        .mockResolvedValueOnce(Response.json({id:"found",labelIds:header==="unrelated"?["SENT"]:["INBOX"],
          payload:{headers:[{name:"Message-ID",value:header}]}}));
      expect(await reconcileGoogleEmail(config,"refresh","a".repeat(64),check)).toBeUndefined();
    }
    const noHeader=vi.fn().mockResolvedValueOnce(access()).mockResolvedValueOnce(Response.json({messages:[{id:"found"}]}))
      .mockResolvedValueOnce(Response.json({id:"found",labelIds:["SENT"]}));
    expect(await reconcileGoogleEmail(config,"refresh","a".repeat(64),noHeader)).toBeUndefined();
  });
  it("counts exact incoming Gmail replies once without exposing mail content",async()=>{
    const key="a".repeat(64),value="<"+key+"@aicafe.invalid>";
    const sent={id:"original",threadId:"thread",labelIds:["SENT"],payload:{headers:[{name:"Message-ID",value}]}};
    const incoming={id:"reply",threadId:"thread",labelIds:["INBOX"],payload:{headers:[{name:"In-Reply-To",value}]}};
    const check=vi.fn().mockResolvedValueOnce(Response.json({access_token:"test",scope:googleScopes.join(" ")}))
      .mockResolvedValueOnce(Response.json(sent)).mockResolvedValueOnce(Response.json({id:"thread",messages:[
        {id:sent.id,threadId:sent.threadId,labelIds:sent.labelIds},
        incoming,incoming,{...incoming,id:"own",labelIds:["SENT"]},{...incoming,id:"draft",labelIds:["DRAFT"]},
        {...incoming,id:"different",payload:{headers:[{name:"In-Reply-To",value:"<other>"}]}}]}));
    expect(await inspectGoogleEmail(config,"refresh",key,"original",true,check)).toEqual({id:"original",replies:1});
    expect(check.mock.calls[2][0]).toContain("threads/thread?format=metadata&metadataHeaders=In-Reply-To");
  });
  it("sends with a fresh access token and Gmail's messages.send, and never leaks provider replies", async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => String(url).startsWith("https://oauth2")
      ? Response.json({ access_token: "fresh-access", scope: googleScopes.join(" ") })
      : (expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer fresh-access"), Response.json({ id: "m-1" })));
    await expect(sendGoogleEmail(config, "kept-refresh", email, fetchFn)).resolves.toEqual({ id: "m-1" });
    expect(String(fetchFn.mock.calls[1]![0])).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    expect(JSON.parse(String(fetchFn.mock.calls[1]![1]!.body))).toEqual({ raw: googleRawEmail(email) });
    // A revoked grant: nothing sent, the owner is asked to reconnect.
    const revoked = vi.fn(async () => Response.json({ error: "invalid_grant", error_description: "private-detail" }, { status: 400 }));
    await expect(sendGoogleEmail(config, "kept-refresh", email, revoked)).rejects.toMatchObject({ stage: "refresh", revoked: true, uncertain: false });
    // A grant without sending is refused before anything reaches Gmail.
    const narrow = vi.fn(async () => Response.json({ access_token: "a", scope: "openid" }));
    await expect(sendGoogleEmail(config, "kept-refresh", email, narrow)).rejects.toMatchObject({ revoked: true });
    expect(narrow).toHaveBeenCalledTimes(1);
    // Gmail's own refusal is definite; a lost connection may have sent.
    const refused = vi.fn().mockResolvedValueOnce(Response.json({ access_token: "a" })).mockResolvedValueOnce(Response.json({ error: { message: "private" } }, { status: 400 }));
    await expect(sendGoogleEmail(config, "kept-refresh", email, refused)).rejects.toMatchObject({ stage: "send", uncertain: false, message: expect.not.stringContaining("private") });
    // Gmail's quota and rate limits are not a lost authorization: no reconnect, nothing sent.
    for (const limit of [Response.json({ error: { code: 403, errors: [{ reason: "dailyLimitExceeded" }] } }, { status: 403 }),
      Response.json({ error: { code: 403, details: [{ reason: "RATE_LIMIT_EXCEEDED" }], errors: [{ reason: "userRateLimitExceeded" }] } }, { status: 403 }),
      new Response(null, { status: 429 })]) {
      const limited = vi.fn().mockResolvedValueOnce(Response.json({ access_token: "a" })).mockResolvedValueOnce(limit);
      await expect(sendGoogleEmail(config, "kept-refresh", email, limited)).rejects.toMatchObject({ stage: "send", revoked: false, uncertain: false, limited: true,
        message: expect.stringContaining("limiting") });
    }
    // A 403 for insufficient permission is a lost authorization.
    const forbidden = vi.fn().mockResolvedValueOnce(Response.json({ access_token: "a" }))
      .mockResolvedValueOnce(Response.json({ error: { code: 403, errors: [{ reason: "insufficientPermissions" }] } }, { status: 403 }));
    await expect(sendGoogleEmail(config, "kept-refresh", email, forbidden)).rejects.toMatchObject({ revoked: true, limited: false });
    const lost = vi.fn().mockResolvedValueOnce(Response.json({ access_token: "a" })).mockRejectedValueOnce(new Error("reset"));
    await expect(sendGoogleEmail(config, "kept-refresh", email, lost)).rejects.toMatchObject({ stage: "send", uncertain: true });
    for (const status of [408, 500, 502, 503, 504]) {
      const ambiguous = vi.fn().mockResolvedValueOnce(Response.json({ access_token: "a" }))
        .mockResolvedValueOnce(new Response(null, { status }));
      await expect(sendGoogleEmail(config, "kept-refresh", email, ambiguous)).rejects.toMatchObject({
        stage: "send", uncertain: true, revoked: false, limited: false, message: expect.stringContaining("did not confirm"),
      });
      expect(ambiguous).toHaveBeenCalledTimes(2);
      // A server error during refresh, before the effect, is safe to retry.
      const refreshFailure = vi.fn().mockResolvedValueOnce(new Response(null, { status }));
      await expect(sendGoogleEmail(config, "kept-refresh", email, refreshFailure)).rejects.toMatchObject({
        stage: "refresh", uncertain: false,
      });
      expect(refreshFailure).toHaveBeenCalledTimes(1);
    }
  });
  it("revokes the grant at Google", async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 200 }));
    await expect(revokeGoogleGrant("kept-refresh", fetchFn)).resolves.toBe(true);
    expect(String((fetchFn.mock.calls[0] as unknown[])[0])).toBe("https://oauth2.googleapis.com/revoke");
  });
});
