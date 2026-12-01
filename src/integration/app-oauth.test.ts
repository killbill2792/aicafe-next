import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { beginAuthorization, completeAuthorization } from "./app-oauth";
import type { AppDefinition } from "./apps-catalog";
import { startMockMcpOAuth, type MockMcpOAuth } from "./test/mock-mcp-oauth";

let mock: MockMcpOAuth;
let base = "";

beforeAll(async () => { mock = await startMockMcpOAuth(); base = mock.base; });
afterAll(() => mock.close());
beforeEach(() => mock.reset());

const app = (): AppDefinition => ({
  id: "fixture", name: "Fixture", category: "pos", summary: "A fixture server.", serverUrl: `${base}/mcp`,
  registration: { mode: "dynamic" }, verified: "2026-12-01",
});
const redirectUrl = "https://app.example.test/api/apps/callback";
const state = "s".repeat(43);

describe("official MCP sign-in through the MCP SDK", () => {
  it("registers dynamically, asks for PKCE and the resource, and returns what the callback needs", async () => {
    const start = await beginAuthorization(app(), { redirectUrl, state });
    const url = new URL(start.authorizationUrl);
    expect(url.origin + url.pathname).toBe(`${base}/authorize`);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("dynamic-1");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(redirectUrl);
    expect(url.searchParams.get("state")).toBe(state);
    expect(url.searchParams.get("resource")).toBe(`${base}/mcp`);
    expect(url.searchParams.get("scope")).toBe("default");
    expect(mock.registrations()).toBe(1);
    expect(start.pending.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(start.pending.clientInformation).toMatchObject({ client_id: "dynamic-1" });
  });

  it("exchanges the code with the stored verifier and reports the token endpoint and resource", async () => {
    const start = await beginAuthorization(app(), { redirectUrl, state });
    mock.challenges.set("code-1", new URL(start.authorizationUrl).searchParams.get("code_challenge")!);
    const result = await completeAuthorization(app(), { redirectUrl, state, pending: start.pending, code: "code-1" });
    expect(result.tokens).toMatchObject({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 });
    expect(result.clientInformation).toMatchObject({ client_id: "dynamic-1" });
    expect(result.tokenEndpoint).toBe(`${base}/token`);
    expect(result.resource).toBe(`${base}/mcp`);
    expect(mock.tokenRequests[0].get("client_id")).toBe("dynamic-1");
    expect(mock.tokenRequests[0].get("resource")).toBe(`${base}/mcp`);
  });

  it("fails when the verifier does not match, and never returns tokens", async () => {
    const start = await beginAuthorization(app(), { redirectUrl, state });
    mock.challenges.set("code-2", new URL(start.authorizationUrl).searchParams.get("code_challenge")!);
    await expect(completeAuthorization(app(), {
      redirectUrl, state, pending: { ...start.pending, codeVerifier: "x".repeat(60) }, code: "code-2",
    })).rejects.toThrow();
  });

  it("uses a client the deployment owns, without registering, when the vendor offers no registration", async () => {
    const preregistered: AppDefinition = {
      ...app(), registration: { mode: "preregistered", clientIdEnv: "X_ID", clientSecretEnv: "X_SECRET" },
    };
    const client = { clientId: "owned-client", clientSecret: "owned-secret" };
    const start = await beginAuthorization(preregistered, { redirectUrl, state, client });
    expect(mock.registrations()).toBe(0);
    expect(new URL(start.authorizationUrl).searchParams.get("client_id")).toBe("owned-client");
    mock.challenges.set("code-3", new URL(start.authorizationUrl).searchParams.get("code_challenge")!);
    const result = await completeAuthorization(preregistered, { redirectUrl, state, client, pending: start.pending, code: "code-3" });
    expect(result.clientInformation).toMatchObject({ client_id: "owned-client", client_secret: "owned-secret" });
    expect(mock.tokenRequests[0].get("client_secret")).toBe("owned-secret");
  });
});
