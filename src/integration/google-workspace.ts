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
const send = scope("gmail.send");
/** Granted by connections made before Gmail sending replaced drafts. Google can still report it; it is never used. */
const retiredCompose = scope("gmail.compose");
const drive = scope("drive.readonly");
const events = scope("calendar.events.readonly");
const calendars = scope("calendar.calendarlist.readonly");
const identity = scope("userinfo.email");

/** Docs and Sheets accept drive.readonly: no duplicate consent for these reads.
 * gmail.send is the only write, and only the owner's Send press uses it (sendGoogleEmail):
 * Google's Gmail MCP server has no send tool, so no employee tool carries it. */
export const googleScopes = ["openid", identity, gmail, send, drive, events, calendars] as const;
export const canSendEmail = (scopes: readonly string[]) => scopes.includes(send);

const googleProducts = {
  gmail: [{ scope: gmail, tools: ["search_threads", "get_thread", "get_message"] }],
  drive: [{ scope: drive, tools: ["search_files", "get_file_metadata", "read_file_content", "list_recent_files", "list_file_revisions"] }],
  calendar: [{ scope: events, tools: ["list_events", "search_events"] }, { scope: calendars, tools: ["list_calendars"] }],
  sheets: [{ scope: drive, tools: ["get_values", "get_spreadsheet"] }],
  docs: [{ scope: drive, tools: ["read_doc"] }],
} as const;

/** Every Google tool an employee has. They all only read. */
export const googleReads: readonly string[] = Object.values(googleProducts).flatMap(grants => grants.flatMap(grant => [...grant.tools]));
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
  // Do not merge an earlier potentially broader project grant into this request.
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
  const scopes = [...new Set((tokens.scope ?? "").split(/\s+/).filter(Boolean))].filter(value => value !== retiredCompose);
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

/** Native Vault credential parameters for the employees' Google tools. The only other copy of the grant is the
 * encrypted refresh token for the owner's Send press, kept when gmail.send was granted (google_send_grants). */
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

// Fixed diagnostic categories only, as for consent: never log provider messages, tokens or message content.
export class GoogleSendFailure extends Error {
  /** `uncertain`: Gmail may have received the message before the connection failed. `limited`: Gmail's sending quota or rate limit. */
  constructor(readonly stage: "refresh" | "send", readonly revoked = false, readonly uncertain = false, readonly limited = false) {
    super(revoked ? "Google no longer allows AI Cafe to send from this account. Reconnect Google in Connections."
      : uncertain ? "Gmail did not confirm the email. Check your Gmail Sent folder before trying again."
      : limited ? "Gmail is limiting how much this account can send right now. Nothing was sent. Try again later."
      : "Gmail did not accept the email. Nothing was sent. Try again.");
  }
}

// Gmail's documented quota and rate-limit reasons (https://developers.google.com/workspace/gmail/api/guides/handle-errors).
const gmailLimitReasons = new Set(["rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded", "quotaExceeded"]);
const googleErrorReasons = (body: unknown) => {
  const error = z.object({ error: z.object({ errors: z.array(z.object({ reason: z.string() })).optional(),
    details: z.array(z.object({ reason: z.string() }).partial()).optional() }) }).safeParse(body);
  if (!error.success) return [];
  return [...(error.data.error.errors ?? []).map(item => item.reason), ...(error.data.error.details ?? []).flatMap(item => item.reason ? [item.reason] : [])];
};

export type GoogleEmail = { to: string[]; cc?: string[]; subject: string; body: string };
const header = (value: string) => /^[\x20-\x7e]*$/.test(value) ? value : "=?UTF-8?B?" + Buffer.from(value, "utf8").toString("base64") + "?=";
const addresses = (list: string[]) => list.map(address => address.replace(/[\r\n,<>"]/g, "")).join(", ");

/** One RFC 5322 plain-text message, base64url as Gmail's messages.send expects. */
export function googleRawEmail(email: GoogleEmail, correlation?:string) {
  if (correlation && !/^[a-f0-9]{64}$/.test(correlation)) throw new Error("Invalid message identity");
  const lines = [...(correlation ? ["Message-ID: <"+correlation+"@aicafe.invalid>"] : []),"To: " + addresses(email.to), ...(email.cc?.length ? ["Cc: " + addresses(email.cc)] : []),
    "Subject: " + header(email.subject.replace(/[\r\n]+/g, " ")), "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "",
    Buffer.from(email.body, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n")];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

async function mailAccess(config:GoogleOAuthConfig, refreshToken:string, fetchFn:typeof fetch) {
  validateConfig(config);
  const token = await fetchFn(tokenEndpoint, { method: "POST", cache: "no-store", redirect: "error",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: config.clientId, client_secret: config.clientSecret }),
  }).catch(() => { throw new GoogleSendFailure("refresh"); });
  const tokens = z.object({ access_token: z.string().min(1), scope: z.string().optional() }).safeParse(await token.json().catch(() => null));
  if (!token.ok || !tokens.success) throw new GoogleSendFailure("refresh", token.status === 400 || token.status === 401);
  if (tokens.data.scope && !canSendEmail(tokens.data.scope.split(/\s+/))) throw new GoogleSendFailure("refresh", true);
  return tokens.data.access_token;
}

// Only a Sent message with the app's exact opaque Message-ID can settle an
// uncertain effect. An empty search can be indexing delay. Never resend here.
export async function reconcileGoogleEmail(config:GoogleOAuthConfig, refreshToken:string, correlation:string, fetchFn:typeof fetch=fetch) {
  return (await inspectGoogleEmail(config,refreshToken,correlation,undefined,false,fetchFn))?.id;
}

// Match only the exact outbound header. A reply is an incoming message
// directly referencing that header. No address, body or subject is fetched.
export async function inspectGoogleEmail(config:GoogleOAuthConfig,refreshToken:string,correlation:string,
  knownId?:string,includeReplies=true,fetchFn:typeof fetch=fetch):Promise<{id:string;replies?:number}|undefined>{
  if(!/^[0-9a-f]{64}$/.test(correlation))return;
  const token=await mailAccess(config,refreshToken,fetchFn);
  const read=async (path:string)=>{
    const response=await fetchFn("https://gmail.googleapis.com/gmail/v1/users/me/"+path,{
      headers:{Authorization:"Bearer "+token},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
    if(response.ok)return response.json();
  };
  const marker=correlation+"@aicafe.invalid";
  let id=knownId;
  if(!id){
    const matches=await read("messages?"+new URLSearchParams({labelIds:"SENT",q:"rfc822msgid:"+marker}));
    if(matches?.nextPageToken || matches?.messages?.length!==1)return;
    id=matches.messages[0]?.id;
  }
  if(typeof id!=="string" || !/^[a-zA-Z0-9_-]+$/.test(id))return;
  const metadata=z.object({id:z.string(),threadId:z.string().optional(),labelIds:z.array(z.string()),
    payload:z.object({headers:z.array(z.object({name:z.string(),value:z.string()})).optional()}).optional()});
  const exact=(m:z.infer<typeof metadata>,name:string)=>{
    const values=m.payload?.headers?.filter(h=>h.name.toLowerCase()===name);
    return values?.length===1 && values[0].value.trim()==="<"+marker+">";
  };
  const message=metadata.safeParse(await read("messages/"+id+"?format=metadata&metadataHeaders=Message-ID"));
  if(!message.success || message.data.id!==id || !message.data.labelIds.includes("SENT") || !exact(message.data,"message-id"))return;
  const threadId=message.data.threadId;
  if(!includeReplies || !threadId || !/^[a-zA-Z0-9_-]+$/.test(threadId))return {id};
  const thread=z.object({id:z.literal(threadId),messages:z.array(metadata)}).safeParse(await read(
    "threads/"+threadId+"?format=metadata&metadataHeaders=In-Reply-To&fields=id,messages(id,threadId,labelIds,payload/headers)"));
  if(!thread.success || thread.data.messages.some(m=>m.threadId!==threadId) ||
      !thread.data.messages.some(m=>m.id===id && m.labelIds.includes("SENT")))return {id};
  const replies=new Set(thread.data.messages.filter(m=>m.id!==id &&
    !m.labelIds.some(label=>["SENT","DRAFT","SPAM","TRASH"].includes(label)) && exact(m,"in-reply-to")).map(m=>m.id));
  return {id,replies:replies.size};
}

/** Gmail's native users.messages.send from the owner's account, with a fresh access token from the kept refresh token. */
export async function sendGoogleEmail(config: GoogleOAuthConfig, refreshToken: string, email: GoogleEmail, fetchFn: typeof fetch = fetch, correlation?:string) {
  const access=await mailAccess(config,refreshToken,fetchFn);
  const sent = await fetchFn("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", cache: "no-store", redirect: "error",
    headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" },
    body: JSON.stringify({ raw: googleRawEmail(email,correlation) }),
  }).catch(() => { throw new GoogleSendFailure("send", false, true); });
  if (!sent.ok) {
    // A server/gateway error after dispatch is not proof that Gmail did not accept the message.
    // Keep the existing receipt; do not retry an effect with an unknown outcome.
    if (sent.status >= 500 || sent.status === 408) throw new GoogleSendFailure("send", false, true);
    // Gmail reports quota and rate limits as 403 or 429 with a reason; only an authorization failure needs a reconnect.
    const reasons = sent.status === 403 ? googleErrorReasons(await sent.json().catch(() => null)) : [];
    const limited = sent.status === 429 || reasons.some(reason => gmailLimitReasons.has(reason));
    throw new GoogleSendFailure("send", !limited && (sent.status === 401 || sent.status === 403), false, limited);
  }
  const message = z.object({ id: z.string().min(1) }).safeParse(await sent.json().catch(() => null));
  if(!message.success)throw new GoogleSendFailure("send",false,true);
  return {id:message.data.id};
}

/** Google's revocation endpoint ends the whole grant, including the employees' Vault copy. */
export async function revokeGoogleGrant(refreshToken: string, fetchFn: typeof fetch = fetch) {
  const response = await fetchFn("https://oauth2.googleapis.com/revoke", { method: "POST", cache: "no-store", redirect: "error",
    headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: refreshToken }) });
  return response.ok || response.status === 400;
}
