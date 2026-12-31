import OpenAI, { toFile } from "openai";
import { imageSpend, sessionSpend } from "./spend";
import type { MemoryNote, MemoryNoteMetadata, NoteCreateParams } from "openai/resources/beta/agents/memory-stores/notes";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  AgentSession,
  AgentSessionEvent,
  AgentSessionInputMessageParam,
  AgentSessionItem,
  AgentToolParam,
  PersistedAgentToolParam,
} from "openai/resources/beta/agents";
import type { CredentialCreateParams } from "openai/resources/beta/agents/vaults/credentials";
import type {
  Automation,
  AutomationCreateParams,
  AutomationUpdateParams,
} from "openai/resources/beta/agents/automations/automations";
import type { Turn } from "openai/resources/beta/agents/sessions/turns/turns";

export type { AgentSession, AgentSessionEvent, AgentSessionItem, Turn, Automation };

/** Why a turn did not run although nothing was wrong with it: the same input can succeed later. */
const refusals = new Set<NonNullable<Turn["error"]>["code"] | undefined>(["session_budget_exceeded", "usage_limit_exceeded", "project_spend_limit_exceeded",
  "organization_spend_limit_exceeded", "organization_usage_limit_exceeded", "billing_not_active", "credit_balance_exhausted", "rate_limit_exceeded",
  "flex_unavailable", "server_overloaded", "connection_failed", "server_error", "request_timeout", "internal_error"]);
/** How long after a delivery its input can still be what started a run. */
const arrivalSeconds = 300;
export type AgentInput = AgentSessionInputMessageParam["content"];
export type Routine = Omit<
  Extract<AutomationCreateParams, { type: "periodic" }>,
  "target"
> | Omit<Extract<AutomationCreateParams, { type: "once" }>, "target">;

/** `vaultIds`: the external Vaults whose credentials `tools` use, attached to the session. `managedVaultIds`: every external
 * Vault this binding governs, including one being detached; the session keeps any other Vault it has. */
export type ExternalMcpBinding = { vaultIds?: string[]; managedVaultIds?: string[]; credentialVaults?: Record<string, string>; tools: Extract<AgentToolParam, { type: "mcp" }>[] };

/** Whether the Vault holding this installed credential is on the session. Each credential is checked against its own Vault
 * (`credentialVaults`), so a session waiting for a newly granted provider keeps the access it already has. */
export function credentialVaultAttached(session: { vault_ids?: string[] }, binding: Pick<ExternalMcpBinding, "vaultIds" | "credentialVaults"> | undefined, credentialId: string) {
  const vault = binding?.credentialVaults?.[credentialId] ?? (binding?.vaultIds?.length === 1 ? binding.vaultIds[0] : undefined);
  return !!vault && !!session.vault_ids?.includes(vault);
}
export type SessionMcpScope = { header: string; value: string; external?: ExternalMcpBinding };

type ConversationInput = {
  agentId: string;
  /** Native additional session instructions; do not replace saved agent instructions. */
  instructions?: string;
  tools: AgentToolParam[];
  businessVault?: { vaultId: string; credentialId: string };
  /** Additional already-authorized native MCP vaults; no application token storage. */
  externalVaultIds?: string[];
  mcpScope?: SessionMcpScope;
  metadata: Record<string, string>;
  /** Required: a session without a provider environment starts with its input. */
  input: string | AgentInput;
  /** The café's date and time now, in words, and its IANA time zone. */
  clock?: { now: string; zone: string };
  /** What this session may cost before OpenAI stops it: what is left of its café's week. */
  spendLimitCents?: number;
};

/** Optional provider-native limits; unset fields retain OpenAI defaults. */
export type NativeSessionOptions = {
  promptCacheTtl?: "30m" | "12h";
  /** Functions the configured ones took the place of. A session loses them when it next gets its functions; a call it already made is still answered. */
  replacedFunctions?: readonly string[];
  sessionFunctions?: (metadata: Record<string, string>) => Extract<PersistedAgentToolParam, { type: "function" }>[];
};

/** Provider resource identities. "private" memory and "cafe" history are each one
 * store per employee; "cafe" memory is the retired business-wide store, kept
 * readable only for owner review of legacy notes. */
export type LearningScope = "private" | "cafe";
export type LearningStoreKind = "memory" | "history";
/** The employee's own native memory and history, attached to every session. */
export type LearningStores = { memory: string; history: string };

/** What an employee reads beside everything it is sent: the café's date and time at that moment. OpenAI tells its models only the
 * UTC date, which is already tomorrow in a Pacific evening. It is the last part of a message, or the last field of an answer.
 * It is added in this file and taken out again wherever saved items are read here, so nobody else ever meets it. */
const message = (input: AgentInput, now?: string): AgentSessionInputMessageParam => ({
  role: "user",
  content: now ? [...input, { type: "input_text", text: `<cafe_time>${now}</cafe_time>` }] : input,
});
const timed = (output: string, now?: string) => now && /^\{.+\}$/s.test(output) ? output.slice(0, -1) + `,"cafeTime":${JSON.stringify(now)}}` : output;
const untimed = (output: string) => output.replace(/,"cafeTime":"[^"]*"\}$/, "}");
export function asSent<T extends AgentSessionItem>(item: T): T {
  if (item.type === "message" && item.role === "user") {
    const last = item.content.at(-1);
    return item.content.length > 1 && last?.type === "input_text" && /^<cafe_time>[^<]*<\/cafe_time>$/.test(last.text)
      ? { ...item, content: item.content.slice(0, -1) } : item;
  }
  if (item.type !== "function_call_output") return item;
  const output: unknown = item.output;
  return typeof output === "string" ? { ...item, output: untimed(output) }
    : Array.isArray(output) ? { ...item, output: output.map((part: { text?: string }) => part.text === undefined ? part : { ...part, text: untimed(part.text) }) } : item;
}
/** Saved items as they were sent, one by one or as OpenAI's first page. */
function sentItems<T extends AgentSessionItem>(list: PromiseLike<{ data: T[] }> & AsyncIterable<T>) {
  const each = (items: AsyncIterable<T>) => ({ async *[Symbol.asyncIterator]() { for await (const item of items) yield asSent(item); } });
  const page = async () => { const first = await list; return { ...each(list), data: first.data.map(item => asSent(item)) }; };
  type Page = Awaited<ReturnType<typeof page>>;
  return { ...each(list), then: <A = Page, B = never>(done?: ((value: Page) => A | PromiseLike<A>) | null, failed?: ((reason: unknown) => B | PromiseLike<B>) | null) => page().then(done, failed) };
}

/** Turns a text into numbers that are close together when two texts mean the same thing. Saved vectors are only
 * comparable within one model: changing it means clearing aicafe_workforce.cafe_knowledge_meaning. */
const meaningModel = "text-embedding-3-small";

/** The image model enabled on the café's OpenAI project. */
const imageModel = "gpt-image-2.6-flare";

/** OpenAI's hosted computer is retired (PR 163): a session is current only without a provider environment. */
function currentEnvironment(session: AgentSession) {
  return session.environment?.type === "none" && !session.agent.tools?.some(tool => tool.type === "computer_use");
}
/** The hosted-task delegate that environment-free chats carried before the café computer ran code and files. */
const retiredFunction = (tool: { type: string; name?: string }) => tool.type === "function" && tool.name === "run_hosted_task";

/** A session on OpenAI's retired hosted computer stays readable but never runs again. */
export class RetiredSessionError extends Error {
  constructor() {
    super("This conversation used OpenAI's retired computer, so it's read-only now. Start a new conversation to continue on the café computer.");
  }
}

const particular = { differs: "What the two name differently, in a few words, or nothing",
  another: "Whether that is another product, amount, price, day, person, event or other particular thing, and not just other words for the same one" };
const repeatRules = {
  // The owner acts once however many reasons there are for it, so questions are compared by what the owner has to do.
  question: { compare: "The new question and the open questions come from different people in one café's team, each in their own words and for their own reason. For each, work out what the owner has to do or decide to settle it. Compare each open question with the new one on that alone. Why they ask, what it holds up, what they found and which choices they offer are not part of it.",
    differs: "What the owner would have to do or decide differently for the two, in a few words, or nothing",
    another: "Whether that is another action, or the same one for another product, amount, price, day, person, event or other particular thing, and not just another reason or other words for the same one",
    same: "Whether the owner, doing or deciding one thing once, would settle both" },
  check: { ...particular, compare: "The new check and the existing checks were set by different people in one café's team, each in their own words, for about the same time. Compare each existing check with the new one.",
    same: "Whether doing both would do the same work twice" },
  piece: { ...particular, compare: "Compare each printed piece the café has with the new piece someone in its team wants to make.",
    same: "Whether the café can use the one it has as it is instead of the new one" },
};

export class ManagedAgents {
  private readonly api;
  /** Routines created in or moved to a session, until the provider lists them there. */
  private readonly placed = new Map<string, string>();

  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
    private readonly mcpUrl: string,
    /** Native function tools the owner's client answers, such as Assistant UI's `prompt_user`. */
    private readonly functionTools: Extract<PersistedAgentToolParam, { type: "function" }>[] = [],
    private readonly stagingMcp?: { url: string; protectionSecret: string },
    /** Current application-owned professional responsibility, passed through native session configuration. */
    private readonly employeeInstructions?: string,
    private readonly sessionOptions: NativeSessionOptions = {},
  ) {
    this.api = client.beta.agents;
  }

  /** Advertise the configured durable functions for a handoff. Only the
   * managed conversation may execute them or accept an owner's approval. */
  conversationFunctions() {
    return this.sessionOptions.sessionFunctions?.({ kind: "conversation" }) ?? [];
  }

  private tools(): PersistedAgentToolParam[] {
    const tools: PersistedAgentToolParam[] = [{
      type: "mcp",
      server_label: "aicafe",
      required: false,
      connection_origin: "service",
      transport: { type: "http", server_url: this.mcpUrl },
    }, { type: "web_search" }];
    if (this.functionTools.some(tool => tool.defer_loading)) tools.push({ type: "tool_search" });
    return [...tools, ...this.functionTools];
  }

  /** Stable declarations only. Credential bindings and per-employee store IDs
   * are reconciled independently and must never enter session metadata. */
  private readonly delegation = { enabled: false } as const;

  standingConfiguration() {
    return [this.model, this.learningTools(this.tools(), { memory: "", history: "" }), this.delegation, this.sessionOptions.sessionFunctions?.({ kind: "work" }) ?? [],
      this.sessionOptions.promptCacheTtl];
  }

  saveEmployee(profile: { name: string; instructions: string; id: string; businessId: string; autonomous: boolean }) {
    // Native creates have no documented idempotency key. Let receipts reconcile
    // an uncertain acknowledgement instead of letting the transport repeat it.
    return this.api.create({
      name: profile.name,
      instructions: profile.instructions,
      model: this.model,
      metadata: { employee_id: profile.id, business_id: profile.businessId },
      tools: this.tools(),
      multi_agent: { enabled: false },
    }, { maxRetries: 0 });
  }

  editEmployee(id: string, name: string, instructions?: string) {
    return this.api.update(id, { name, model: this.model, ...(instructions === undefined ? {} : { instructions }) }, { maxRetries: 0 });
  }

  async agentForEmployee(businessId: string, employeeId: string) {
    for await (const agent of this.api.list()) {
      if (agent.metadata?.business_id === businessId && agent.metadata?.employee_id === employeeId) return agent;
    }
  }

  get businessMcpUrl() { return this.stagingMcp?.url ?? this.mcpUrl; }

  createNativeVault(name: string, metadata: Record<string, string>) {
    return this.api.vaults.create({ name, metadata }, { maxRetries: 0 });
  }

  createEmployeeVault(metadata: Record<string, string>) {
    return this.createNativeVault("AI Cafe employee MCP", metadata);
  }

  async findEmployeeVault(metadata: Record<string, string>) {
    // Metadata search can lag; the application receipt forbids another create after an uncertain response.
    const matches = [];
    for await (const vault of this.api.vaults.list({ metadata })) {
      if (Object.entries(metadata).every(([key, value]) => vault.metadata[key] === value)) matches.push(vault);
    }
    if (matches.length > 1) throw new Error("Native Vault identity is ambiguous.");
    return matches[0];
  }

  async nativeVault(id: string) {
    try { return await this.api.vaults.retrieve(id); }
    catch (error) { if (!(error instanceof OpenAI.NotFoundError)) throw error; }
  }

  updateNativeVault(id: string, metadata: Record<string, string>) {
    return this.api.vaults.update(id, { metadata }, { maxRetries: 0 });
  }

  createNativeMcpCredential(vaultId: string, params: CredentialCreateParams) {
    return this.api.vaults.credentials.create(vaultId, params, { maxRetries: 0 });
  }

  createBusinessCredential(vaultId: string, metadata: Record<string, string>, token: string) {
    return this.createNativeMcpCredential(vaultId, {
      name: "AI Cafe scoped business MCP",
      metadata,
      auth: { type: "static_bearer", mcp_server_url: this.businessMcpUrl, token },
    });
  }

  nativeMcpCredential(vaultId: string, id: string) {
    return this.api.vaults.credentials.retrieve(id, { vault_id: vaultId });
  }

  /** Saves an expired OAuth credential's own expiry again, so the provider renews it on its next use. The provider
   * renews tokens itself, but after a renewal fails it can stop trying and report nothing. No token is read or sent.
   * A credential being renewed right now answers with a conflict and needs nothing. */
  async renewNativeMcpCredential(vaultId: string, id: string, expiresAt: string) {
    try {
      await this.api.vaults.credentials.update(id, { vault_id: vaultId, auth: { type: "mcp_oauth", expires_at: expiresAt } }, { maxRetries: 0 });
    } catch (error) { if (!(error instanceof OpenAI.ConflictError)) throw error; }
  }

  async findNativeMcpCredential(vaultId: string, metadata: Record<string, string>, endpoint: string, type: "static_bearer" | "mcp_oauth") {
    const matches = [];
    for await (const credential of this.api.vaults.credentials.list(vaultId, { metadata })) {
      if (credential.auth.type === type && credential.auth.mcp_server_url === endpoint &&
          Object.entries(metadata).every(([key, value]) => credential.metadata[key] === value)) matches.push(credential);
    }
    if (matches.length > 1) throw new Error("Native MCP credential identity is ambiguous.");
    return matches[0];
  }

  findBusinessCredential(vaultId: string, metadata: Record<string, string>) {
    return this.findNativeMcpCredential(vaultId, metadata, this.businessMcpUrl, "static_bearer");
  }

  async deleteEmployeeVault(vaultId: string) {
    try { await this.api.vaults.delete(vaultId, { maxRetries: 0 }); }
    catch (error) { if (!(error instanceof OpenAI.NotFoundError)) throw error; }
  }

  async sessionTools(agentId: string, instructions?: string): Promise<AgentToolParam[]> {
    const saved = await this.api.retrieve(agentId);
    // Session tool overrides replace the whole native list. Only the verified
    // AI Cafe service origin receives this employee's business credential.
    let connected = false;
    const tools = saved.tools.map((tool) => {
      if (tool.type !== "mcp" || tool.server_label !== "aicafe") return tool;
      if (tool.transport.type !== "http" || tool.transport.server_url !== this.mcpUrl || tool.credential_id) {
        throw new Error("The saved employee does not have the configured business MCP origin.");
      }
      connected = true;
      return { ...tool, required: false, connection_origin: "service" as const,
        transport: { type: "http" as const, server_url: this.businessMcpUrl,
          ...(this.stagingMcp ? { headers: { "x-vercel-protection-bypass": this.stagingMcp.protectionSecret } } : {}) } };
    });
    if (!connected) throw new Error("The saved employee does not have a business MCP tool.");
    // Saved instructions and model may predate the current employee contract.
    // Only mutate provider-owned fields that are actually stale; keep its other
    // native configuration and credential policy intact.
    const instructionChanged = instructions !== undefined && saved.instructions !== undefined && saved.instructions !== instructions;
    const delegationChanged = saved.multi_agent?.enabled === true;
    const unrestricted = saved.tools.some(tool => tool.type === "automations");
    if (saved.model !== this.model || instructionChanged || delegationChanged || unrestricted) {
      const updated = await this.api.update(agentId, {
        ...(saved.model !== this.model ? { model: this.model } : {}),
        ...(instructionChanged ? { instructions } : {}),
        ...(delegationChanged ? { multi_agent: { enabled: false } } : {}),
        ...(unrestricted ? { tools: saved.tools.filter(tool => tool.type !== "automations") } : {}),
      }, { maxRetries: 0 });
      if (updated.model !== this.model || (instructionChanged && updated.instructions !== instructions) ||
          (delegationChanged && updated.multi_agent?.enabled !== false) ||
          (unrestricted && (!updated.tools || updated.tools.some(tool => tool.type === "automations"))))
        throw new Error("OpenAI has not confirmed the current employee configuration.");
    }
    return this.withFunctionTools(tools);
  }

  // Only the configured frontend function contract is owned by this app.
  // Native/provider tools, MCP origins, credentials and approvals are preserved.
  private withFunctionTools(tools: AgentToolParam[], functions = this.functionTools): AgentToolParam[] {
    const configured = new Set([...functions.map(tool => tool.name), ...this.sessionOptions.replacedFunctions ?? []]);
    return this.withNativeDiscovery([...tools.filter(tool => tool.type !== "function" || !configured.has(tool.name)), ...functions]);
  }

  // Native configuration accepts tool_search but session readback omits it.
  // Restore that declaration whenever replacing the complete native tool list.
  private withNativeDiscovery(tools: AgentToolParam[]): AgentToolParam[] {
    // The native all-or-nothing automation grant bypasses required owner decisions.
    tools = tools.filter(tool => tool.type !== "automations");
    return tools.some(tool => tool.type === "function" && tool.defer_loading)
      && !tools.some(tool => tool.type === "tool_search") ? [...tools, { type: "tool_search" }] : tools;
  }

  // Session GET returns MCP transport origin, not write-only HTTP headers.
  // Every replacement of the native tool list must reconstruct our known
  // header from the authorized receipt, never round-trip a redacted secret.
  // The provider's request_metadata is a non-secret configuration fingerprint,
  // NOT authorization or proof of delivery. The MCP receipt guard is unchanged.
  private scopeFingerprint(scope: SessionMcpScope) {
    return createHash("sha256").update(JSON.stringify([scope.header, scope.value])).digest("hex");
  }

  /** Only the application-confirmed native endpoint/credential may be round-tripped.
   * The provider omits write-only transport fields from its readback. Never infer
   * authorization from a returned server label or from service origin alone. */
  private confirmedExternalMcp(tool: Extract<AgentToolParam, { type: "mcp" }>, scope?: SessionMcpScope) {
    return scope?.external?.tools.find(allowed => {
      if(tool.server_label!==allowed.server_label||tool.transport.type!=="http"||allowed.transport.type!=="http"||
         tool.transport.server_url!==allowed.transport.server_url||(tool.connection_origin??"service")!=="service"||
         tool.transport.authorization||!Array.isArray(tool.allowed_tools)||!Array.isArray(allowed.allowed_tools)||
         !isDeepStrictEqual([...tool.allowed_tools].sort(),[...allowed.allowed_tools].sort()))return false;
      // A credentialed tool may also carry application-confirmed headers (a protected preview's machine authentication):
      // the provider's readback omits them, and anything sent must equal what the application confirmed.
      if(allowed.credential_id)return tool.credential_id===allowed.credential_id&&
        (!tool.transport.headers||isDeepStrictEqual(tool.transport.headers,allowed.transport.headers));
      // An application-confirmed inline MCP grant is the native encrypted
      // session header configuration. Readback omits the secret; the exact
      // provider reference and endpoint must match the confirmed scope.
      return !tool.credential_id && !!allowed.transport.headers &&
        typeof allowed.request_metadata?.aicafe_external_ref==="string" &&
        tool.request_metadata?.aicafe_external_ref===allowed.request_metadata.aicafe_external_ref &&
        (!tool.transport.headers||isDeepStrictEqual(tool.transport.headers,allowed.transport.headers));
    });
  }

  private externalScopeMatches(session:AgentSession,scope:SessionMcpScope) {
    const tools=session.agent.tools.filter(tool=>tool.type==="mcp"&&tool.server_label!=="aicafe");
    return tools.every(tool=>tool.type==="mcp"&&this.confirmedExternalMcp(tool,scope)&&
      (!tool.credential_id||credentialVaultAttached(session,scope.external,tool.credential_id)));
  }

  private hasSessionMcpScope(session: AgentSession, scope: SessionMcpScope) {
    if(!this.externalScopeMatches(session,scope))return false;
    const mcp = session.agent.tools.filter(tool => tool.type === "mcp" && tool.server_label === "aicafe");
    return mcp.length === 1 && mcp.some(tool => tool.type === "mcp" && tool.transport.type === "http" &&
      tool.transport.server_url === this.businessMcpUrl && !!tool.credential_id &&
      tool.request_metadata?.aicafe_scope_fingerprint === this.scopeFingerprint(scope));
  }

  private withSessionMcpScope(tools: AgentToolParam[], scope?: SessionMcpScope): AgentToolParam[] {
    let found = false;
    const result = tools.map(tool => {
      if (tool.type !== "mcp") return tool;
      if (tool.server_label !== "aicafe") {
        if (!scope) return tool; // legacy unscoped configuration; callers with external grants require confirmed scope
        const confirmed = this.confirmedExternalMcp(tool, scope);
        if (!confirmed) throw new Error("Cannot safely preserve the session's MCP tool configuration.");
        return confirmed;
      }
      // A full replacement without a scope must not retain a false readback marker.
      const { aicafe_scope_fingerprint: previous, ...request_metadata } = tool.request_metadata ?? {};
      if (!scope) return previous === undefined ? tool : { ...tool, request_metadata };
      if (found || tool.transport.type !== "http" || tool.transport.server_url !== this.businessMcpUrl || !tool.credential_id)
        throw new Error("Cannot safely preserve the session's MCP tool configuration.");
      found = true;
      return { ...tool, request_metadata: { ...request_metadata, aicafe_scope_fingerprint: this.scopeFingerprint(scope) },
        transport: { ...tool.transport, headers: {
          ...(this.stagingMcp ? { "x-vercel-protection-bypass": this.stagingMcp.protectionSecret } : {}),
          [scope.header]: scope.value,
        } } };
    });
    if (scope && !found) throw new Error("Cannot safely preserve the session's MCP tool configuration.");
    return result;
  }

  // The provider stores notes/history; application receipts retain IDs only.
  createLearningStore(kind: LearningStoreKind, metadata: Record<string, string>) {
    const stores = kind === "memory" ? this.api.memoryStores : this.api.historyStores;
    return stores.create({ name: "AI Cafe " + metadata.scope + " " + kind, metadata }, { maxRetries: 0 });
  }

  async findLearningStore(kind: LearningStoreKind, metadata: Record<string, string>) {
    const matches: { id: string }[] = [];
    if (kind === "memory") {
      for await (const store of this.api.memoryStores.list())
        if (Object.entries(metadata).every(([key, value]) => store.metadata?.[key] === value)) matches.push(store);
    } else {
      for await (const store of this.api.historyStores.list())
        if (Object.entries(metadata).every(([key, value]) => store.metadata?.[key] === value)) matches.push(store);
    }
    if (matches.length > 1) throw new Error("Native learning store identity is ambiguous.");
    return matches[0];
  }

  async verifyLearningStore(kind: LearningStoreKind, id: string, metadata: Record<string, string>) {
    const stores = kind === "memory" ? this.api.memoryStores : this.api.historyStores;
    const store = await stores.retrieve(id);
    if (store.id !== id || !Object.entries(metadata).every(([key, value]) => store.metadata?.[key] === value))
      throw new Error("Native learning store does not belong to this scope.");
    return store.id;
  }

  learningTools(tools: AgentToolParam[], stores: LearningStores): AgentToolParam[] {
    // The provider accepts one memory and one history tool per session. Both are
    // the employee's own stores; OpenAI's default guidance owns note-taking and recall.
    // Cross-employee knowledge is the business-owned cafe_knowledge MCP capability.
    return this.withNativeDiscovery([
      ...tools.filter(tool => tool.type !== "memory" && tool.type !== "history"),
      { type: "memory", store_id: stores.memory },
      { type: "history", store_id: stores.history },
    ]);
  }

  createNativeNote(storeId: string, note: NoteCreateParams, signal: AbortSignal) {
    return this.api.memoryStores.notes.create(storeId, note, { signal, maxRetries: 0 });
  }

  readNativeNote(storeId: string, noteId: string, signal?: AbortSignal) {
    return this.api.memoryStores.notes.retrieve(noteId, { store_id: storeId }, { signal });
  }

  // One short-lived read per store, never an authority. Other instances simply
  // miss. A real session always lists current metadata and rechecks each revision.
  private readonly preparing = new Map<string, Map<string, MemoryNote>>();

  async prepareNativeNotes(storeId: string, signal: AbortSignal) {
    if (signal.aborted || this.preparing.has(storeId)) return;
    const controller = new AbortController();
    const read = new Map<string, MemoryNote>();
    this.preparing.set(storeId, read);
    const forget = () => {
      if (this.preparing.get(storeId) === read) this.preparing.delete(storeId);
      clearTimeout(expiry);
      controller.abort();
    };
    const expiry = setTimeout(forget, 15_000);
    expiry.unref?.();
    signal.addEventListener("abort", forget, { once: true });
    try { await this.readNotes(storeId, controller.signal); } catch { forget(); }
    finally { signal.removeEventListener("abort", forget); }
  }

  nativeNotes(storeId: string) {
    return this.readNotes(storeId);
  }

  private async readNotes(storeId: string, speculative?: AbortSignal) {
    const warm = this.preparing.get(storeId);
    if (warm && !speculative) this.preparing.delete(storeId);
    const notes = [];
    const batch: MemoryNoteMetadata[] = [];
    const readBatch = () => Promise.all(batch.splice(0).map(async item => {
      const prior = warm?.get(item.id);
      if (prior && prior.id === item.id && Number.isInteger(item.revision) &&
          prior.revision === item.revision && prior.path === item.path) return prior;
      const note = await this.readNativeNote(storeId, item.id, speculative);
      if (speculative && !speculative.aborted && warm === this.preparing.get(storeId)) warm?.set(item.id, note);
      return note;
    }));
    for await (const item of this.api.memoryStores.notes.list(storeId, { signal: speculative })) {
      batch.push(item);
      if (batch.length === 4) notes.push(...await readBatch());
    }
    notes.push(...await readBatch());
    return notes;
  }

  reviseNativeNote(storeId: string, noteId: string, revision: number, content?: string) {
    return content === undefined
      ? this.api.memoryStores.notes.delete(noteId, { store_id: storeId, expected_revision: revision }, { maxRetries: 0 })
      : this.api.memoryStores.notes.update(noteId, { store_id: storeId, expected_revision: revision, content }, { maxRetries: 0 });
  }

  async detachLearning(session: AgentSession) {
    if (!session.agent.tools?.some(tool => tool.type === "memory" || tool.type === "history" || tool.type === "automations")) return true;
    const updated = await this.api.sessions.update(session.id, {
      agent: { tools: this.withSessionMcpScope(this.withNativeDiscovery(session.agent.tools.filter(tool => tool.type !== "memory" && tool.type !== "history"))) },
    }, { maxRetries: 0 });
    return !updated.agent.tools.some(tool => tool.type === "memory" || tool.type === "history" || tool.type === "automations");
  }

  async restoreLearning(session: AgentSession, stores: LearningStores, scope?: SessionMcpScope) {
    const tools = this.learningTools(session.agent.tools, stores);
    const expected = tools.filter(tool => tool.type === "memory" || tool.type === "history");
    const attached = session.agent.tools.filter(tool => tool.type === "memory" || tool.type === "history");
    if (attached.length === 2 && expected.every(tool => attached.some(current => current.type === tool.type &&
      current.store_id === tool.store_id &&
      (tool.type !== "memory" || (current.type === "memory" && (current.instructions ?? undefined) === (tool.instructions ?? undefined))))) && (!scope || this.hasSessionMcpScope(session, scope))) return true;
    const updated = await this.api.sessions.update(session.id, { agent: { tools: this.withSessionMcpScope(tools, scope) } }, { maxRetries: 0 });
    return (!scope || this.hasSessionMcpScope(updated, scope)) && updated.agent.tools.some(tool => tool.type === "memory" && tool.store_id === stores.memory)
      && updated.agent.tools.some(tool => tool.type === "history" && tool.store_id === stores.history);
  }

  private sessionVaultIds(input: Pick<ConversationInput, "businessVault" | "externalVaultIds">) {
    return [...new Set([...(input.businessVault ? [input.businessVault.vaultId] : []), ...(input.externalVaultIds ?? [])])];
  }

  async createSession(input: ConversationInput) {
    if (input.metadata.kind === "peer") throw new Error("Peer session creation is retired; send a colleague message instead.");
    const nativeFunctions = this.sessionOptions.sessionFunctions?.(input.metadata) ?? [];
    // The café computer (the business MCP's computer and shell tools) is the only computer: browser,
    // commands and files. Sessions have no provider environment.
    // The café's time zone goes with web search too: OpenAI localizes its results by it.
    const tools = this.withFunctionTools(input.tools.filter(tool => tool.type !== "computer_use")
      .map(tool => tool.type === "web_search" && input.clock ? { ...tool, location: { ...tool.location, timezone: input.clock.zone } } : tool), nativeFunctions);
    return this.api.sessions.create({
      agent_id: input.agentId,
      agent: { model: this.model, multi_agent: this.delegation, ...((input.instructions ?? this.employeeInstructions) === undefined ? {} : { instructions: input.instructions ?? this.employeeInstructions }), tools: this.withSessionMcpScope(tools.map((tool) => tool.type === "mcp" && tool.server_label === "aicafe" && input.businessVault
        ? { ...tool, credential_id: input.businessVault.credentialId } : tool), input.mcpScope) },
      ...(this.sessionVaultIds(input).length ? { vault_ids: this.sessionVaultIds(input) } : {}),
      environment: { type: "none" },
      ...(this.sessionOptions.promptCacheTtl ? { prompt_cache_options: { ttl: this.sessionOptions.promptCacheTtl } } : {}),
      ...(input.spendLimitCents === undefined ? {} : { spend_control: { limit: input.spendLimitCents } }),
      metadata: input.metadata,
      input: typeof input.input === "string" && !input.clock ? input.input
        : [message(typeof input.input === "string" ? [{ type: "input_text", text: input.input }] : input.input, input.clock?.now)],
    }, { maxRetries: 0 });
  }

  /** A short run of the same employee that only answers a form: no tools, and an answer that matches the schema. */
  createForm(input: { agentId: string; instructions: string; input: string; now: string; schema: Record<string, unknown>; metadata: Record<string, string>; spendLimitCents: number }) {
    return this.api.sessions.create({
      agent_id: input.agentId,
      agent: { model: this.model, multi_agent: this.delegation, instructions: input.instructions, tools: [],
        text: { format: { type: "json_schema", schema: input.schema } } },
      environment: { type: "none" },
      spend_control: { limit: input.spendLimitCents },
      metadata: input.metadata,
      input: [message([{ type: "input_text", text: input.input }], input.now)],
    }, { maxRetries: 0 });
  }

  /** What an OpenAI session has cost so far (src/ai/spend.ts); null while it runs. */
  sessionSpend(session: AgentSession) {
    return sessionSpend(session, this.sessionOptions.promptCacheTtl);
  }

  /** OpenAI stops the session at this total and lets it run again once the total is raised. */
  async setSpendLimit(id: string, limit: number) {
    await this.api.sessions.update(id, { spend_control: { limit } }, { maxRetries: 0 });
  }

  /** One vector per text, in order. A search waits for this, so it is given up quickly. The model refuses a whole
   * request when one text is over 8,192 tokens. No token is shorter than a byte, so a long text is cut by bytes. */
  async meanings(texts: string[]) {
    const input = texts.map(text => Buffer.byteLength(text) <= 8000 ? text
      : Buffer.from(text).subarray(0, 8000).toString().replace(/\uFFFD+$/, ""));
    const result = await this.client.embeddings.create({ model: meaningModel, input }, { timeout: 10_000, maxRetries: 1 });
    return result.data.sort((a, b) => a.index - b.index).map(item => item.embedding);
  }

  /** Which of the existing texts the new one only repeats, by position. How close two texts read cannot tell "oat milk" from
   * "almond milk", so the model reads them. Other words for one thing and the same words about two things are opposite
   * mistakes, so it answers both, and anything it is unsure of stays apart. */
  async repeats(kind: keyof typeof repeatRules, text: string, existing: readonly string[]) {
    const ids = existing.map((_, i) => String(i + 1)), { compare, differs, another, same } = repeatRules[kind];
    const pair = { type: "object", additionalProperties: false, required: ["differs", "another", "same"], properties: {
      differs: { type: "string", description: differs },
      another: { type: "boolean", description: another },
      same: { type: "boolean", description: same } } };
    const response = await this.client.responses.create({ model: this.model, store: false, reasoning: { effort: "medium" }, instructions: compare,
      input: JSON.stringify({ new: text, existing: existing.map((other, i) => ({ id: ids[i], text: other })) }),
      text: { format: { type: "json_schema", name: "same", strict: true, schema: { type: "object", additionalProperties: false, required: ids,
        properties: Object.fromEntries(ids.map(id => [id, pair])) } } },
    }, { timeout: 40_000, maxRetries: 1 });
    const read = JSON.parse(response.output_text) as Record<string, { another: boolean; same: boolean }>;
    return { at: ids.flatMap((id, at) => read[id]?.same && !read[id].another ? [at] : []), usage: response.usage };
  }

  /** OpenAI's image API (Agents have no hosted image tool). References are photos or a prior image to build on. */
  async createImage(prompt: string, size: "1024x1024" | "1024x1536" | "1536x1024", references: { data: Buffer; type: string }[]) {
    const common = { model: imageModel, prompt, size, output_format: "jpeg" as const, output_compression: 85, n: 1 };
    const result = references.length
      ? await this.client.images.edit({ ...common, image: await Promise.all(references.map((reference, index) =>
          toFile(reference.data, "reference-" + index + "." + (reference.type.split("/")[1] ?? "png"), { type: reference.type }))) })
      : await this.client.images.generate(common);
    const encoded = result.data?.[0]?.b64_json;
    if (!encoded) throw new Error("The image service returned no image.");
    return { data: Buffer.from(encoded, "base64"), type: "image/jpeg", spend: imageSpend(result.usage) };
  }

  session(id: string, signal?: AbortSignal) {
    return this.api.sessions.retrieve(id, { signal });
  }

  /** A session's environment cannot be changed by the native session update API. Only a session without a
   * provider environment is current: the café computer replaced OpenAI's hosted environment. */
  hasCurrentEnvironment(session: AgentSession) {
    return currentEnvironment(session);
  }

  /** The one gate for every input that would make a session run: a session on OpenAI's retired hosted computer
   * is read-only (its history stays readable), so nothing executes there beside the café computer. */
  private async currentSession(sessionId: string) {
    const session = await this.session(sessionId);
    if (!currentEnvironment(session)) throw new RetiredSessionError();
    return session;
  }

  /** Saved-agent changes do not propagate to existing native sessions.
   * Reconcile only the provider's mutable configuration, never replace history.
   */
  async ensureSessionModel(sessionId: string, scope?: SessionMcpScope, revalidate?: () => Promise<void>) {
    const session = await this.currentSession(sessionId);
    const modelChanged = session.agent.model !== this.model;
    // Do not replace an outstanding function contract mid-turn. A later idle
    // session will take the current upstream frontend function definitions.
    const idle = session.status === "idle" || session.status === "failed" || session.status === "budget_reached";
    // A native model update applies to subsequent turns, not the active turn.
    // Never steer an already-running turn under a different model.
    if (modelChanged && (session.status === "in_progress" || session.status === "requires_action"))
      throw new Error("Stop the previous model's active turn before continuing with the required workforce model.");
    const currentTools = session.agent.tools;
    if (currentTools?.some(tool => tool.type === "mcp" && tool.server_label !== "aicafe" &&
        (tool.credential_id||tool.request_metadata?.aicafe_external_ref)) &&
        (!scope || !this.externalScopeMatches(session,scope)))
      throw new Error("Cannot safely preserve the session's MCP tool configuration.");
    const unrestricted = Array.isArray(currentTools) && currentTools.some(tool => tool.type === "automations");
    if (unrestricted && !idle) throw new Error("Pause and reconcile the older unrestricted automation grant before continuing.");
    // An environment-free session made before the café computer took over code and files can still carry the
    // retired hosted-task delegate. It is removed before the session runs again, never left callable.
    const retiredDelegate = Array.isArray(currentTools) && currentTools.some(retiredFunction);
    if (retiredDelegate && !idle) throw new Error("Stop the earlier turn before continuing on the café computer.");
    const functions = [...this.functionTools, ...(this.sessionOptions.sessionFunctions?.(session.metadata ?? {}) ?? [])];
    const needsFunctions = idle && Array.isArray(currentTools) && functions.some(configured => {
      const current = currentTools.find(tool => tool.type === "function" && tool.name === configured.name);
      return current?.type !== "function" || current.description !== configured.description
        || !!current.async !== !!configured.async || !!current.defer_loading !== !!configured.defer_loading
        || !isDeepStrictEqual(current.parameters, configured.parameters);
    });
    // tool_search is a native configuration discriminator, not a returned
    // AgentTool resource. Reapply it with the deferred function when that
    // contract changes; validate the returned function rather than assuming
    // the provider serializes its internal discovery mechanism.
    const needsScope = !!scope && !this.hasSessionMcpScope(session, scope);
    if (!modelChanged && !needsFunctions && !unrestricted && !needsScope && !retiredDelegate) return session;
    const kept = retiredDelegate ? currentTools.filter(tool => !retiredFunction(tool)) : currentTools;
    const tools = needsFunctions || unrestricted || needsScope || retiredDelegate
      ? this.withSessionMcpScope(needsFunctions || unrestricted || retiredDelegate ? this.withFunctionTools(kept, functions) : this.withNativeDiscovery(kept), scope) : undefined;
    await revalidate?.();
    const updated = await this.api.sessions.update(sessionId, {
      agent: { ...(modelChanged ? { model: this.model } : {}), ...(tools ? { tools } : {}) },
    }, { maxRetries: 0 });
    if (updated.agent.model !== this.model || (scope && !this.hasSessionMcpScope(updated, scope)) || (tools && (updated.agent.tools.some(tool => tool.type === "automations" || retiredFunction(tool)) || ((needsFunctions || unrestricted || retiredDelegate) && !functions.every(configured => updated.agent.tools.some(tool =>
      tool.type === "function" && tool.name === configured.name && tool.description === configured.description
      && !!tool.defer_loading === !!configured.defer_loading && !!tool.async === !!configured.async
      && isDeepStrictEqual(tool.parameters, configured.parameters)))))))
      throw new Error("OpenAI has not confirmed the current session configuration.");
    return updated;
  }

  sessions(agentId: string, metadata: Record<string, string>, signal?: AbortSignal) {
    return this.api.sessions.list({ agent_id: agentId, metadata, limit: 100 }, { signal });
  }

  sessionPage(metadata: Record<string, string>, pagination: { after?: string; limit?: number }, signal?: AbortSignal) {
    return this.api.sessions.list({ metadata, ...pagination }, { signal });
  }

  /** Native tool-list replacement must restore the existing signed AI Cafe transport.
   * External definitions are passed only after their exact native Vault credentials are verified. */
  /** Add/remove a confirmed external MCP grant in the existing native session.
   * This is only the provider's full-list update; no session or execution is recreated. */
  async updateExternalMcp(session: AgentSession, vaults: Pick<ExternalMcpBinding, "vaultIds" | "managedVaultIds" | "credentialVaults">, external: Extract<AgentToolParam, { type: "mcp" }>[],
    endpoints: Readonly<Record<string, string>>, binding: string, header: string, verified?: (session: AgentSession) => void) {
    const isExternal = (tool: AgentToolParam) => tool.type === "mcp" && Object.hasOwn(endpoints, tool.server_label);
    const prior = session.agent.tools.filter(isExternal);
    const managed = new Set([...(vaults.managedVaultIds ?? []), ...(vaults.vaultIds ?? [])]);
    if (prior.some(tool => tool.type !== "mcp" || tool.transport.type !== "http" ||
        tool.transport.server_url !== endpoints[tool.server_label]) ||
        (prior.some(tool=>tool.type==="mcp"&&tool.credential_id) && !session.vault_ids.some(id => managed.has(id)))) throw new Error("External MCP scope could not be verified.");
    const active = external.some(tool=>tool.credential_id) ? vaults.vaultIds ?? [] : [];
    const vaultIds = [...new Set([...session.vault_ids.filter(id => !managed.has(id)), ...active])];
    const scope = { header, value: binding, external: { vaultIds: active, credentialVaults: vaults.credentialVaults, tools: external } };
    const same = prior.length === external.length && external.every(tool => prior.some(current => current.type === "mcp" &&
      current.server_label === tool.server_label && this.confirmedExternalMcp(current,scope))) &&
      session.vault_ids.length === vaultIds.length && vaultIds.every(id => session.vault_ids.includes(id));
    if (same && this.hasSessionMcpScope(session, scope)) { verified?.(session); return true; }
    if (session.status !== "idle" && session.status !== "failed" && session.status !== "budget_reached") return false;
    const preserved = session.agent.tools.filter(tool => !isExternal(tool));
    const tools = this.withSessionMcpScope(this.withNativeDiscovery([...preserved, ...external]), scope);
    const updated = await this.api.sessions.update(session.id, { agent: { tools }, vault_ids: vaultIds }, { maxRetries: 0 });
    const actual = updated.agent.tools.filter(isExternal);
    const confirmed = updated.id === session.id && updated.vault_ids.length === vaultIds.length &&
      vaultIds.every(id => updated.vault_ids.includes(id)) && actual.length === external.length &&
      external.every(tool => actual.some(current => current.type === "mcp" && current.server_label === tool.server_label &&
        current.transport.type === "http" && current.transport.server_url === endpoints[tool.server_label] &&
        this.confirmedExternalMcp(current,scope))) &&
      this.hasSessionMcpScope(updated, scope) &&
      preserved.filter(tool => tool.type !== "automations" && !(tool.type === "mcp" && tool.server_label === "aicafe")).every(tool => updated.agent.tools.some(current => isDeepStrictEqual(current, tool)));
    if (confirmed) verified?.(updated);
    return confirmed;
  }

  async updateDocumentTool(session: AgentSession, tool: { name: "update_document_draft"; description: string; parameters: Record<string, unknown> }, binding: string, header: string, external?: ExternalMcpBinding) {
    const definition = { ...tool, type: "function" as const, async: true, defer_loading: true };
    const existing = session.agent.tools.find(item => item.type === "function" && item.name === definition.name);
    const scope = { header, value: binding, external };
    if (existing?.type === "function" && existing.description === definition.description &&
        JSON.stringify(existing.parameters) === JSON.stringify(definition.parameters) && existing.async === true &&
        this.hasSessionMcpScope(session, scope)) return;
    const tools = session.agent.tools.filter(item => item.type !== "function" || item.name !== definition.name);
    const updated = await this.api.sessions.update(session.id, {
      agent: { tools: this.withSessionMcpScope(this.withNativeDiscovery([...tools, definition]), scope) },
    }, { maxRetries: 0 });
    if (!this.hasSessionMcpScope(updated, scope)) throw new Error("OpenAI has not confirmed the current session configuration.");
  }

  updateSessionMetadata(id: string, metadata: Record<string, string>) {
    return this.api.sessions.update(id, { metadata }, { maxRetries: 0 });
  }

  deleteSession(id: string) {
    return this.api.sessions.delete(id, { maxRetries: 0 });
  }

  items(sessionId: string, signal?: AbortSignal, order: "asc" | "desc" = "asc", after?: string, limit = 100) {
    return sentItems(this.api.sessions.items.list(sessionId, { order, limit, ...(after ? { after } : {}) }, { signal }));
  }

  turns(sessionId: string, order?: "asc" | "desc", signal?: AbortSignal) {
    return this.api.sessions.turns.list(sessionId, order ? { order } : undefined, { signal });
  }

  turnItems(sessionId: string, turnId: string) {
    return sentItems(this.api.sessions.turns.items.list(turnId, { session_id: sessionId, order: "asc", limit: 100 }));
  }

  /** Files published by sessions of the retired hosted environment stay readable. */
  artifacts(sessionId: string, signal?: AbortSignal) {
    return this.api.sessions.artifacts.list(sessionId, {}, { signal });
  }

  artifact(sessionId: string, artifactId: string, signal?: AbortSignal) {
    return this.api.sessions.artifacts.content(artifactId, { session_id: sessionId }, { signal });
  }

  async subscribe(sessionId: string, signal: AbortSignal): Promise<AsyncIterable<AgentSessionEvent>> {
    const events = await this.api.sessions.events.stream(sessionId, { include_obfuscation: false }, { signal });
    return { async *[Symbol.asyncIterator]() {
      for await (const event of events)
        yield event.type === "agent.session.turn.item.added" || event.type === "agent.session.turn.item.done" ? { ...event, item: asSent(event.item) } as AgentSessionEvent : event;
    } };
  }

  unwrapWebhook(payload: string, headers: Headers, secret: string) {
    return this.client.webhooks.unwrap(payload, headers, secret);
  }

  /** `now` is the café's time at the first attempt: OpenAI takes a retry only with the same key and the same message. */
  async steer(sessionId: string, input: AgentInput, key: string, revalidate?: () => Promise<void>, scope?: SessionMcpScope, now?: string) {
    await this.ensureSessionModel(sessionId, scope, revalidate);
    // Model/tool reconciliation is a remote lookup. Recheck the admission
    // before dispatching the actual native input, even during an active turn.
    await revalidate?.();
    await this.api.sessions.events.create(sessionId, {
      "Idempotency-Key": key,
      events: [{ type: "agent.session.input.message", input: [message(input, now)] }],
    });
  }

  async answerApproval(sessionId: string, requestId: string, decision: "approve" | "deny" | "cancel", revalidate?: () => Promise<void>) {
    await this.currentSession(sessionId);
    // The session read is a remote lookup: recheck the owner's admission right before dispatch, as steer does.
    await revalidate?.();
    return this.api.sessions.events.create(sessionId, {
      events: [{ type: "agent.session.input.mcp_approval_request_result", request_id: requestId,
        response: { type: "mcp_tool_call", decision } }],
    }, { maxRetries: 0 });
  }

  /** Returns the owner's answer to a native function call; an async call's result reaches the running session. */
  async submitToolResult(sessionId: string, result: { callId: string; turnId: string; output: string }, key?: string, revalidate?: () => Promise<void>, now?: string) {
    await this.currentSession(sessionId);
    // The session read is a remote lookup: recheck the admission right before dispatch, as steer does.
    await revalidate?.();
    return this.api.sessions.events.create(sessionId, {
      ...(key ? { "Idempotency-Key": key } : {}),
      events: [{ type: "agent.session.input.tool_result", call_id: result.callId, turn_id: result.turnId, success: true, output: timed(result.output, now) }],
      // With its key OpenAI takes the same result once, so the SDK can send it again, as steer does.
    }, key ? undefined : { maxRetries: 0 });
  }

  cancel(sessionId: string) {
    return this.api.sessions.events.create(sessionId, {
      events: [{ type: "agent.session.input.cancel" }],
    }, { maxRetries: 0 });
  }

  /** A session's routines. OpenAI lists a routine under its session seconds after it was created or moved there, while
   * reading that routine is current at once, so those this process just placed are read directly until listed. */
  async *routines(sessionId: string) {
    for await (const routine of this.api.automations.list({ session_id: sessionId, limit: 100 })) {
      if (this.placed.get(routine.id) === sessionId) this.placed.delete(routine.id);
      yield routine;
    }
    for (const [id, target] of [...this.placed]) {
      if (target !== sessionId) continue;
      const routine = await this.routine(id).catch((error: unknown) => { if (!(error instanceof OpenAI.NotFoundError)) throw error; });
      if (routine?.target.type === "existing_session" && routine.target.session_id === sessionId) yield routine;
      else this.placed.delete(id);
    }
  }

  routine(id: string) {
    return this.api.automations.retrieve(id);
  }

  async latestRoutineDelivery(id: string) {
    return (await this.api.automations.invocations.list(id, { order: "desc", limit: 1 })).data[0] ?? null;
  }

  /** When the model service last turned work away in this session since the delivery was created (a spending limit, an
   * outage). OpenAI reports the delivery as completed either way, and links neither a turn nor a saved message to it, so
   * any refusal since then may be this input's. Nothing can be sent to a deleted session. */
  async refusedSince(delivery: { session_id: string | null; created_at: number }) {
    try {
      for await (const turn of this.turns(delivery.session_id!, "desc")) {
        if (turn.created_at < delivery.created_at) return;
        if (!turn.subagent_id && turn.status === "failed" && refusals.has(turn.error?.code)) return turn.completed_at ?? turn.created_at;
      }
    } catch (error) { if (!(error instanceof OpenAI.NotFoundError)) throw error; }
  }

  /** Whether the model service turned this run away (a spending limit, an outage), rather than failing in it. */
  turnedAway(turn: { status: string; error?: Turn["error"] }) {
    return turn.status === "failed" && refusals.has(turn.error?.code);
  }

  /** The runs a delivery started, when the model service turned every one of them away. A delivery names no turn, and its input
   * can arrive some time after it, so this answers only when there is no other explanation: nothing was running when it was
   * delivered, and whatever started in the minutes after it was refused. */
  async refusedRuns(delivery: { session_id: string | null; created_at: number }) {
    const runs: Turn[] = [];
    try {
      for await (const turn of this.turns(delivery.session_id!, "desc")) {
        if (turn.subagent_id || turn.created_at > delivery.created_at + arrivalSeconds) continue;
        if (turn.created_at < delivery.created_at) {
          if ((turn.completed_at ?? Infinity) > delivery.created_at) return [];
          break;
        }
        if (turn.status !== "failed" || !refusals.has(turn.error?.code)) return [];
        runs.push(turn);
      }
    } catch (error) { if (!(error instanceof OpenAI.NotFoundError)) throw error; return []; }
    return runs;
  }

  async schedule(sessionId: string, schedule: Routine, instructions: string, scope?: SessionMcpScope) {
    await this.ensureSessionModel(sessionId, scope);
    const routine = await this.api.automations.create({
      ...schedule,
      target: { type: "existing_session", session_id: sessionId, instructions },
    }, { maxRetries: 0 });
    this.placed.set(routine.id, sessionId);
    return routine;
  }

  /** The native automation update replaces the whole target: a routine moves to another session of the same employee. */
  moveRoutine(id: string, sessionId: string, instructions: string, metadata?: Record<string, string>) {
    // Noted before the request: a move whose response was lost may still have happened.
    this.placed.set(id, sessionId);
    return this.api.automations.update(id, { target: { type: "existing_session", session_id: sessionId, instructions }, ...(metadata ? { metadata } : {}) }, { maxRetries: 0 });
  }

  editRoutine(id: string, fields: AutomationUpdateParams) {
    return this.api.automations.update(id, fields, { maxRetries: 0 });
  }

  pauseRoutine(id: string) {
    return this.api.automations.pause(id, { maxRetries: 0 });
  }

  async resumeRoutine(id: string, scope?: SessionMcpScope) {
    const routine = await this.routine(id);
    if (routine.target.type === "existing_session") await this.ensureSessionModel(routine.target.session_id, scope);
    return this.api.automations.resume(id, { maxRetries: 0 });
  }

  deleteRoutine(id: string) {
    return this.api.automations.delete(id, { maxRetries: 0 });
  }

}
