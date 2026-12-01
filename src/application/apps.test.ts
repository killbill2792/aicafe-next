import { describe, expect, it } from "vitest";
import type { AppConnection, AppAttempt, AppAttemptInput, Owner } from "../business/workforce-store";
import type { AppDefinition } from "../integration/apps-catalog";
import type { AuthorizationResult, AuthorizationStart, PreregisteredClient } from "../integration/app-oauth";
import { Apps } from "./apps";
import { appSessionTools } from "./apps-session";
import { AccessError } from "./workforce";

const owner: Owner = { businessId: "11111111-1111-4111-8111-111111111111", userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
const redirect = "https://app.example.test/api/apps/callback";

/** The pieces of the store the service uses, held in memory. Anything it persists is visible here. */
function fakeStore(options: { authorized?: boolean } = {}) {
  const attempts = new Map<string, AppAttempt>();
  const connections = new Map<string, AppConnection>();
  let authorized = options.authorized ?? true;
  return {
    attempts, connections,
    setAuthorized: (value: boolean) => { authorized = value; },
    withConnection: async <T>(run: (connection: never) => Promise<T>) => run({} as never),
    ownerAuthorized: async () => authorized,
    beginAppAttempt: async (_owner: Owner, input: AppAttemptInput) => {
      attempts.set(input.state, { owner, appId: input.appId, redirectUrl: input.redirectUrl, codeVerifier: input.codeVerifier, clientInformation: input.clientInformation });
    },
    takeAppAttempt: async (state: string) => { const found = attempts.get(state); attempts.delete(state); return found; },
    appConnections: async () => [...connections.values()],
    saveAppConnection: async (_owner: Owner, appId: string, value: { vaultId: string; credentialId: string; scope?: string }) => {
      const previous = connections.get(appId);
      connections.set(appId, { app_id: appId, vault_id: value.vaultId, credential_id: value.credentialId, scope: value.scope ?? null, connected_at: new Date() });
      return previous;
    },
    removeAppConnection: async (_owner: Owner, appId: string) => { const found = connections.get(appId); connections.delete(appId); return found; },
  };
}

function fakeAgents(options: { failCredential?: boolean; failDelete?: boolean } = {}) {
  const calls = { vaults: [] as Array<Record<string, string>>, credentials: [] as Array<{ vaultId: string; auth: unknown }>, deleted: [] as string[] };
  return {
    calls,
    createAppVault: async (metadata: Record<string, string>) => { calls.vaults.push(metadata); return { id: `vault_${calls.vaults.length}` }; },
    createAppCredential: async (vaultId: string, _metadata: Record<string, string>, auth: unknown) => {
      if (options.failCredential) throw new Error("provider down");
      calls.credentials.push({ vaultId, auth });
      return { id: `cred_${calls.credentials.length}` };
    },
    deleteAppVault: async (vaultId: string) => { if (options.failDelete) throw new Error("provider down"); calls.deleted.push(vaultId); },
  };
}

/** The OAuth functions, replaced by a deterministic provider. The MCP SDK's real discovery, registration, PKCE and token
 * exchange are exercised against a live OAuth server in src/integration/app-oauth.test.ts. What is checked here is what
 * the service does with the outcome: what it stores, where, and what it refuses. */
const serverUrl = "https://provider.test/mcp";
const fakeOAuth = () => {
  const calls = { begin: [] as Array<{ client?: PreregisteredClient }>, complete: [] as Array<{ client?: PreregisteredClient }> };
  return {
    calls,
    begin: async (_app: AppDefinition, options: { redirectUrl: string; state: string; client?: PreregisteredClient }): Promise<AuthorizationStart> => {
      calls.begin.push({ client: options.client });
      return {
        authorizationUrl: `https://provider.test/authorize?state=${options.state}&redirect_uri=${encodeURIComponent(options.redirectUrl)}`,
        pending: { codeVerifier: `verifier-${options.state}`, clientInformation: { client_id: options.client?.clientId ?? "dynamic-1" } },
      };
    },
    complete: async (app: AppDefinition, options: { state: string; code: string; client?: PreregisteredClient; pending: { codeVerifier: string } }): Promise<AuthorizationResult> => {
      calls.complete.push({ client: options.client });
      if (options.code !== "code-1" || options.pending.codeVerifier !== `verifier-${options.state}`) throw new Error("rejected");
      return {
        tokens: { access_token: "access-1", token_type: "Bearer", expires_in: 3600, refresh_token: "refresh-1", scope: "default" },
        clientInformation: { client_id: options.client?.clientId ?? "dynamic-1", ...(options.client?.clientSecret ? { client_secret: options.client.clientSecret } : {}) },
        tokenEndpoint: "https://provider.test/token", resource: app.serverUrl,
      };
    },
  };
};

const fixtureApp = (): AppDefinition => ({
  id: "fixture", name: "Fixture", category: "pos", summary: "A fixture.", serverUrl, registration: { mode: "dynamic" }, verified: "2026-12-01",
});
const googleLike = (): AppDefinition => ({
  id: "google-like", name: "Google-like", category: "email", summary: "Needs an owned client.", serverUrl,
  registration: { mode: "preregistered", clientIdEnv: "TEST_CLIENT_ID", clientSecretEnv: "TEST_CLIENT_SECRET" }, verified: "2026-12-01",
});
const publicClient = (): AppDefinition => ({
  id: "public-client", name: "Public client", category: "ads", summary: "Needs an owned app ID only.", serverUrl,
  registration: { mode: "preregistered", clientIdEnv: "TEST_APP_ID" }, verified: "2026-12-01",
});
const service = (store = fakeStore(), agents = fakeAgents(), env: Record<string, string | undefined> = {}) => {
  const oauth = fakeOAuth();
  return { store, agents, oauth, apps: new Apps(store as never, agents as never, env, undefined, [fixtureApp(), googleLike(), publicClient()], oauth) };
};

/** Start a sign-in as the owner would. */
async function signIn(apps: Apps, store: ReturnType<typeof fakeStore>, appId = "fixture") {
  const { authorizationUrl } = await apps.connect(owner, appId, redirect);
  const url = new URL(authorizationUrl);
  const state = url.searchParams.get("state")!;
  return { state, url, attempt: store.attempts.get(state) };
}

describe("Apps", () => {
  it("lists every app, marking those the deployment cannot connect yet", async () => {
    const { apps, store } = service();
    store.connections.set("fixture", { app_id: "fixture", vault_id: "v", credential_id: "c", scope: null, connected_at: new Date("2026-12-01T00:00:00Z") });
    const list = await apps.list(owner);
    expect(list.map((app) => [app.id, app.status])).toEqual([["fixture", "connected"], ["google-like", "needs_setup"], ["public-client", "needs_setup"]]);
    expect(list[0].connectedAt).toBe("2026-12-01T00:00:00.000Z");
    const configured = await service(store, fakeAgents(), { TEST_CLIENT_ID: "id", TEST_CLIENT_SECRET: "secret" }).apps.list(owner);
    expect(configured[1].status).toBe("available");
  });

  it("starts a sign-in for an owner, keeping the verifier on the server only", async () => {
    const { apps, store } = service();
    const { url, attempt, state } = await signIn(apps, store);
    expect(url.origin + url.pathname).toBe("https://provider.test/authorize");
    expect(state.length).toBeGreaterThanOrEqual(43);
    expect(attempt?.owner).toEqual(owner);
    expect(attempt?.codeVerifier).toBeTruthy();
    expect(url.toString()).not.toContain(attempt!.codeVerifier);
  });

  it("refuses unknown apps, apps that need setup, and owners who are no longer authorized", async () => {
    const { apps, store } = service();
    await expect(apps.connect(owner, "nope", redirect)).rejects.toMatchObject({ status: 404 });
    await expect(apps.connect(owner, "google-like", redirect)).rejects.toMatchObject({ status: 409 });
    store.setAuthorized(false);
    await expect(apps.connect(owner, "fixture", redirect)).rejects.toMatchObject({ status: 403 });
    expect(store.attempts.size).toBe(0);
  });

  it("stores the token only in the native credential, with refresh details, and records references", async () => {
    const { apps, store, agents } = service();
    const { state } = await signIn(apps, store);
    expect(await apps.complete(state, "code-1")).toEqual({ appId: "fixture" });
    expect(agents.calls.vaults[0]).toEqual({ business_id: owner.businessId, owner_id: owner.userId, app_id: "fixture" });
    const auth = agents.calls.credentials[0].auth as Record<string, unknown>;
    expect(auth).toMatchObject({
      type: "mcp_oauth", mcp_server_url: serverUrl, access_token: "access-1",
      refresh: {
        client_id: "dynamic-1", refresh_token: "refresh-1", token_endpoint: "https://provider.test/token",
        token_endpoint_auth: { type: "none" }, resource: serverUrl, scope: "default",
      },
    });
    expect(Date.parse(auth.expires_at as string) - Date.now()).toBeGreaterThan(3_500_000);
    expect(store.connections.get("fixture")).toMatchObject({ vault_id: "vault_1", credential_id: "cred_1", scope: "default" });
    const persisted = JSON.stringify([...store.connections.values(), [...store.attempts.values()]]);
    expect(persisted).not.toMatch(/access-1|refresh-1/);
  });

  it("signs in with the deployment's own client where the vendor offers no registration, and refreshes with its secret", async () => {
    const { apps, store, agents, oauth } = service(fakeStore(), fakeAgents(), { TEST_CLIENT_ID: "owned-client", TEST_CLIENT_SECRET: "owned-secret" });
    const { state } = await signIn(apps, store, "google-like");
    await apps.complete(state, "code-1");
    expect(oauth.calls.begin[0].client).toEqual({ clientId: "owned-client", clientSecret: "owned-secret" });
    expect(agents.calls.credentials[0].auth).toMatchObject({
      type: "mcp_oauth", refresh: { client_id: "owned-client", token_endpoint_auth: { type: "client_secret_post", client_secret: "owned-secret" } },
    });
    // The secret lives only in the deployment's environment and the native credential, never in a stored attempt or connection.
    expect(JSON.stringify([...store.attempts.values(), ...store.connections.values()])).not.toContain("owned-secret");
  });

  it("signs in with an app ID alone for a vendor that uses public clients, and refreshes without a secret", async () => {
    const { apps, store, agents, oauth } = service(fakeStore(), fakeAgents(), { TEST_APP_ID: "meta-app-id" });
    expect((await apps.list(owner)).find((app) => app.id === "public-client")?.status).toBe("available");
    const { state } = await signIn(apps, store, "public-client");
    await apps.complete(state, "code-1");
    expect(oauth.calls.begin[0].client).toEqual({ clientId: "meta-app-id" });
    expect(agents.calls.credentials[0].auth).toMatchObject({
      type: "mcp_oauth", refresh: { client_id: "meta-app-id", token_endpoint_auth: { type: "none" } },
    });
  });

  it("uses a state once, and rejects a state it never issued", async () => {
    const { apps, store } = service();
    const { state } = await signIn(apps, store);
    await apps.complete(state, "code-1");
    await expect(apps.complete(state, "code-1")).rejects.toMatchObject({ status: 400 });
    await expect(apps.complete("x".repeat(43), "code-1")).rejects.toMatchObject({ status: 400 });
  });

  it("creates nothing natively when the owner lost authorization before the callback", async () => {
    const { apps, store, agents } = service();
    const { state } = await signIn(apps, store);
    store.setAuthorized(false);
    await expect(apps.complete(state, "code-1")).rejects.toMatchObject({ status: 403 });
    expect(agents.calls.vaults).toEqual([]);
    expect(store.connections.size).toBe(0);
  });

  it("leaves no Vault behind when the credential cannot be stored", async () => {
    const { apps, store, agents } = service(fakeStore(), fakeAgents({ failCredential: true }));
    const { state } = await signIn(apps, store);
    await expect(apps.complete(state, "code-1")).rejects.toMatchObject({ status: 502 });
    expect(agents.calls.deleted).toEqual(["vault_1"]);
    expect(store.connections.size).toBe(0);
  });

  it("replaces an existing connection and removes the superseded Vault", async () => {
    const { apps, store, agents } = service();
    store.connections.set("fixture", { app_id: "fixture", vault_id: "old_vault", credential_id: "old", scope: null, connected_at: new Date() });
    const { state } = await signIn(apps, store);
    await apps.complete(state, "code-1");
    expect(agents.calls.deleted).toEqual(["old_vault"]);
    expect(store.connections.get("fixture")?.vault_id).toBe("vault_1");
  });

  it("fails the sign-in cleanly when the code is wrong", async () => {
    const { apps, store, agents } = service();
    const { state } = await signIn(apps, store);
    await expect(apps.complete(state, "not-issued")).rejects.toBeInstanceOf(AccessError);
    expect(agents.calls.vaults).toEqual([]);
  });

  it("disconnects by removing the native credential first, so a failure can be retried", async () => {
    const { apps, store, agents } = service();
    store.connections.set("fixture", { app_id: "fixture", vault_id: "vault_9", credential_id: "c", scope: null, connected_at: new Date() });
    await apps.disconnect(owner, "fixture");
    expect(agents.calls.deleted).toEqual(["vault_9"]);
    expect(store.connections.size).toBe(0);

    store.connections.set("fixture", { app_id: "fixture", vault_id: "vault_9", credential_id: "c", scope: null, connected_at: new Date() });
    const failing = service(store, fakeAgents({ failDelete: true }));
    await expect(failing.apps.disconnect(owner, "fixture")).rejects.toThrow();
    expect(store.connections.has("fixture")).toBe(true);
    await expect(apps.disconnect(owner, "nope")).rejects.toMatchObject({ status: 404 });
  });
});

describe("appSessionTools", () => {
  const connection = (app_id: string): AppConnection => ({ app_id, vault_id: `vault_${app_id}`, credential_id: `cred_${app_id}`, scope: null, connected_at: new Date() });

  it("gives each connected official app its own credential and Vault, and never blocks a session start", () => {
    const { tools, vaultIds } = appSessionTools([connection("meta-ads"), connection("square"), connection("retired-app")]);
    expect(tools).toEqual([
      { type: "mcp", server_label: "meta_ads", transport: { type: "http", server_url: "https://mcp.facebook.com/ads" }, credential_id: "cred_meta-ads", connection_origin: "service", required: false },
      { type: "mcp", server_label: "square", transport: { type: "http", server_url: "https://mcp.squareup.com/mcp" }, credential_id: "cred_square", connection_origin: "service", required: false },
    ]);
    expect(vaultIds).toEqual(["vault_meta-ads", "vault_square"]);
  });

  it("adds nothing when no app is connected", () => {
    expect(appSessionTools([])).toEqual({ tools: [], vaultIds: [] });
  });
});
