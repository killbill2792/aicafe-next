import { randomBytes } from "node:crypto";
import OpenAI from "openai";
import type { AppCredentialAuth, ManagedAgents } from "../ai/managed-agents";
import type { Owner, WorkforceStore } from "../business/workforce-store";
import { beginAuthorization, completeAuthorization, type PreregisteredClient } from "../integration/app-oauth";
import { appCatalog, type AppCategory, type AppDefinition } from "../integration/apps-catalog";
import { AccessError } from "./workforce";
import type { AppSummary } from "./workspace-contract";

type AppsStore = Pick<WorkforceStore,
  "appConnections" | "beginAppAttempt" | "takeAppAttempt" | "saveAppConnection" | "removeAppConnection" | "withConnection" | "ownerAuthorized">;
type AppsAgents = Pick<ManagedAgents, "createAppVault" | "createAppCredential" | "deleteAppVault">;

const attemptSeconds = 600;
const unavailable = () => new AccessError(404, "App unavailable.");

/**
 * Connect an owner's account at an official provider-hosted MCP server. The sign-in itself is the MCP SDK's; the
 * resulting OAuth token goes straight into a native OpenAI Vault credential and is never stored here. Employees of
 * that owner then receive the app as an ordinary MCP tool (see apps-session.ts).
 */
export class Apps {
  constructor(
    private readonly store: AppsStore,
    private readonly agents: AppsAgents,
    private readonly env: Readonly<Record<string, string | undefined>> = process.env,
    private readonly fetchFn?: typeof fetch,
    private readonly catalog: readonly AppDefinition[] = appCatalog,
    private readonly oauth: { begin: typeof beginAuthorization; complete: typeof completeAuthorization } = { begin: beginAuthorization, complete: completeAuthorization },
  ) {}

  private app(id: string) {
    return this.catalog.find((app) => app.id === id);
  }

  /** The client this deployment owns for a vendor with no automatic registration, or undefined when the app is
   * registered automatically. Null means the deployment has not been given one yet. */
  private client(app: AppDefinition): PreregisteredClient | undefined | null {
    if (app.registration.mode === "dynamic") return undefined;
    const { clientIdEnv, clientSecretEnv } = app.registration;
    const clientId = this.env[clientIdEnv];
    const clientSecret = clientSecretEnv ? this.env[clientSecretEnv] : undefined;
    // A vendor that names no secret uses a public client: the ID alone is complete.
    return clientId && (!clientSecretEnv || clientSecret) ? { clientId, ...(clientSecret ? { clientSecret } : {}) } : null;
  }

  async list(owner: Owner): Promise<AppSummary[]> {
    const connected = new Map((await this.store.appConnections(owner)).map((connection) => [connection.app_id, connection]));
    return this.catalog.map((app) => {
      const connection = connected.get(app.id);
      return {
        id: app.id, name: app.name, category: app.category as AppCategory, summary: app.summary,
        status: connection ? "connected" : this.client(app) === null ? "needs_setup" : "available",
        ...(connection ? { connectedAt: connection.connected_at.toISOString() } : {}),
      };
    });
  }

  private authorize(owner: Owner) {
    return this.store.withConnection(async (connection) => {
      if (!await this.store.ownerAuthorized(connection, owner)) {
        throw new AccessError(403, "This account cannot connect apps for this business.");
      }
    });
  }

  /** Start a sign-in: returns the provider address to send the owner to. */
  async connect(owner: Owner, appId: string, redirectUrl: string) {
    const app = this.app(appId);
    if (!app) throw unavailable();
    const client = this.client(app);
    if (client === null) throw new AccessError(409, `${app.name} needs setup by whoever deploys AI Cafe before it can be connected.`);
    await this.authorize(owner);
    const state = randomBytes(32).toString("base64url");
    let start;
    try {
      start = await this.oauth.begin(app, { redirectUrl, state, client, fetchFn: this.fetchFn });
    } catch {
      console.error("App sign-in could not start", { app: app.id });
      throw new AccessError(502, `${app.name} could not be reached to start the sign-in. Try again.`);
    }
    await this.store.beginAppAttempt(owner, {
      state, appId: app.id, redirectUrl, codeVerifier: start.pending.codeVerifier,
      clientInformation: start.pending.clientInformation, ttlSeconds: attemptSeconds,
    });
    return { authorizationUrl: start.authorizationUrl };
  }

  /** Finish a sign-in from the provider's callback, which carries no bearer: the single-use state identifies the
   * owner who started it. */
  async complete(state: string, code: string) {
    const attempt = await this.store.takeAppAttempt(state);
    if (!attempt) throw new AccessError(400, "This sign-in expired. Start again.");
    const app = this.app(attempt.appId);
    if (!app) throw unavailable();
    const owner = attempt.owner;
    await this.authorize(owner);
    const client = this.client(app);
    if (client === null) throw new AccessError(409, `${app.name} needs setup by whoever deploys AI Cafe.`);

    let result;
    try {
      result = await this.oauth.complete(app, {
        redirectUrl: attempt.redirectUrl, state, code, client, fetchFn: this.fetchFn,
        pending: { codeVerifier: attempt.codeVerifier, clientInformation: attempt.clientInformation as never },
      });
    } catch {
      console.error("App sign-in was not completed", { app: app.id });
      throw new AccessError(502, `${app.name} did not complete the sign-in.`);
    }

    const { tokens } = result;
    const secret = client?.clientSecret;
    const auth: AppCredentialAuth = {
      type: "mcp_oauth",
      mcp_server_url: app.serverUrl,
      access_token: tokens.access_token,
      ...(tokens.expires_in ? { expires_at: new Date(Date.now() + tokens.expires_in * 1000).toISOString() } : {}),
      ...(tokens.refresh_token ? {
        refresh: {
          client_id: result.clientInformation.client_id,
          refresh_token: tokens.refresh_token,
          token_endpoint: result.tokenEndpoint,
          token_endpoint_auth: secret ? { type: "client_secret_post", client_secret: secret } : { type: "none" },
          ...(result.resource ? { resource: result.resource } : {}),
          ...(tokens.scope ? { scope: tokens.scope } : {}),
        },
      } : {}),
    };

    const metadata = { business_id: owner.businessId, owner_id: owner.userId, app_id: app.id };
    let vaultId: string | undefined;
    try {
      const vault = await this.agents.createAppVault(metadata);
      vaultId = vault.id;
      const credential = await this.agents.createAppCredential(vault.id, metadata, auth);
      const previous = await this.store.saveAppConnection(owner, app.id, {
        vaultId: vault.id, credentialId: credential.id, ...(tokens.scope ? { scope: tokens.scope } : {}),
      });
      vaultId = undefined;
      // The replaced connection's token is removed natively; a failure leaves an orphan but never a broken connection.
      if (previous) await this.agents.deleteAppVault(previous.vault_id).catch(() => console.error("Replaced app vault was not removed", { app: app.id }));
    } catch (error) {
      // Nothing recorded means nothing references this Vault: remove it so no token is left behind.
      if (vaultId) await this.agents.deleteAppVault(vaultId).catch(() => {});
      if (error instanceof OpenAI.APIError) console.error("App credential was not stored", { app: app.id, status: error.status, requestId: error.requestID });
      throw new AccessError(502, `${app.name} signed in, but the connection could not be saved. Try again.`);
    }
    return { appId: app.id };
  }

  /** Drop a sign-in that was declined, so its state cannot be replayed. */
  async discard(state: string) {
    await this.store.takeAppAttempt(state);
  }

  /** Remove the native credential first, so a failure leaves a connection the owner can retry removing. */
  async disconnect(owner: Owner, appId: string) {
    if (!this.app(appId)) throw unavailable();
    const connection = (await this.store.appConnections(owner)).find((entry) => entry.app_id === appId);
    if (!connection) return;
    await this.agents.deleteAppVault(connection.vault_id);
    await this.store.removeAppConnection(owner, appId);
  }
}
