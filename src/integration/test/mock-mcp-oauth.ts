import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A real OAuth-protected MCP server on loopback for tests: protected-resource metadata, authorization-server metadata,
 * dynamic client registration and a PKCE-checking token endpoint. The MCP SDK's own client runs against it unmodified.
 */
export type MockMcpOAuth = {
  base: string;
  /** Authorization codes the token endpoint will accept, with the PKCE challenge each was issued against. */
  challenges: Map<string, string>;
  tokenRequests: URLSearchParams[];
  registrations: () => number;
  /** The metadata each client sent when it registered. */
  registered: Array<Record<string, unknown>>;
  reset: () => void;
  close: () => Promise<void>;
};

const body = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
};

export async function startMockMcpOAuth(options: { grantTypes?: string[] } = {}): Promise<MockMcpOAuth> {
  const grantTypes = options.grantTypes ?? ["authorization_code", "refresh_token"];
  let base = "";
  let registrations = 0;
  const state = { challenges: new Map<string, string>(), tokenRequests: [] as URLSearchParams[], registered: [] as Array<Record<string, unknown>> };
  const server: Server = createServer(async (request, response) => {
    const path = new URL(request.url!, base).pathname;
    const send = (status: number, value: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(JSON.stringify(value));
    };
    if (request.method === "POST" && path === "/mcp") {
      return send(401, {}, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
    }
    if (path.startsWith("/.well-known/oauth-protected-resource")) {
      return send(200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["default"] });
    }
    if (path.startsWith("/.well-known/oauth-authorization-server")) {
      return send(200, {
        issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`, response_types_supported: ["code"],
        grant_types_supported: grantTypes, code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      });
    }
    if (request.method === "POST" && path === "/register") {
      registrations += 1;
      const metadata = JSON.parse((await body(request)) || "{}");
      state.registered.push(metadata);
      // A server that does not offer a grant refuses a client that claims it.
      if (Array.isArray(metadata.grant_types) && metadata.grant_types.some((grant: string) => !grantTypes.includes(grant))) {
        return send(400, { error: "invalid_client_metadata", error_description: "unsupported grant_types" });
      }
      return send(201, { ...metadata, client_id: `dynamic-${registrations}` });
    }
    if (request.method === "POST" && path === "/token") {
      const params = new URLSearchParams(await body(request));
      state.tokenRequests.push(params);
      const expected = state.challenges.get(params.get("code") ?? "");
      const actual = createHash("sha256").update(params.get("code_verifier") ?? "").digest("base64url");
      if (params.get("grant_type") !== "authorization_code" || expected !== actual) return send(400, { error: "invalid_grant" });
      return send(200, { access_token: "access-1", token_type: "Bearer", expires_in: 3600, scope: "default", ...(grantTypes.includes("refresh_token") ? { refresh_token: "refresh-1" } : {}) });
    }
    return send(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    challenges: state.challenges,
    tokenRequests: state.tokenRequests,
    registrations: () => registrations,
    registered: state.registered,
    reset: () => { registrations = 0; state.challenges.clear(); state.tokenRequests.length = 0; state.registered.length = 0; },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
