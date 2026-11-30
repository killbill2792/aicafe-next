import OpenAI from "openai";
import type {
  AgentSession,
  AgentSessionEvent,
  AgentSessionInputMessageParam,
  AgentSessionItem,
  AgentToolParam,
  PersistedAgentToolParam,
} from "openai/resources/beta/agents";
import type {
  Automation,
  AutomationCreateParams,
  AutomationUpdateParams,
} from "openai/resources/beta/agents/automations/automations";
import type { Turn } from "openai/resources/beta/agents/sessions/turns/turns";

export type { AgentSession, AgentSessionEvent, AgentSessionItem, Turn, Automation };
export type AgentInput = AgentSessionInputMessageParam["content"];
export type Routine = Omit<
  Extract<AutomationCreateParams, { type: "periodic" }>,
  "target"
> | Omit<Extract<AutomationCreateParams, { type: "once" }>, "target">;

type ConversationInput = {
  agentId: string;
  vaultId: string;
  metadata: Record<string, string>;
  input: string;
  hosted?: boolean;
};

const message = (input: AgentInput): AgentSessionInputMessageParam => ({
  role: "user",
  content: input,
});

export class ManagedAgents {
  private readonly api;

  constructor(
    client: OpenAI,
    private readonly model: string,
    private readonly mcpUrl: string,
  ) {
    this.api = client.beta.agents;
  }

  private tools(autonomous: boolean): PersistedAgentToolParam[] {
    const tools: PersistedAgentToolParam[] = [{
      type: "mcp",
      server_label: "aicafe",
      required: true,
      transport: { type: "http", server_url: this.mcpUrl },
    }];
    if (autonomous) tools.push({ type: "automations" });
    return tools;
  }

  saveEmployee(profile: { name: string; instructions: string; id: string; businessId: string; autonomous: boolean }) {
    return this.api.create({
      name: profile.name,
      instructions: profile.instructions,
      model: this.model,
      metadata: { employee_id: profile.id, business_id: profile.businessId },
      tools: this.tools(profile.autonomous),
      multi_agent: { enabled: true },
    });
  }

  editEmployee(id: string, name: string) {
    return this.api.update(id, { name });
  }

  async agentForEmployee(businessId: string, employeeId: string) {
    for await (const agent of this.api.list()) {
      if (agent.metadata?.business_id === businessId && agent.metadata?.employee_id === employeeId) return agent;
    }
  }

  createVault(employeeId: string, businessId: string) {
    return this.api.vaults.create({
      name: "AI Cafe employee access",
      metadata: { employee_id: employeeId, business_id: businessId },
    });
  }

  async vaultForEmployee(businessId: string, employeeId: string) {
    for await (const vault of this.api.vaults.list({ metadata: { business_id: businessId, employee_id: employeeId } })) {
      if (vault.metadata?.business_id === businessId && vault.metadata?.employee_id === employeeId) return vault;
    }
  }

  async grantVault(vaultId: string, token: string) {
    for await (const credential of this.api.vaults.credentials.list(vaultId, { status: "active" })) {
      if (credential.auth.type === "static_bearer" && credential.auth.mcp_server_url === this.mcpUrl) return;
    }
    await this.api.vaults.credentials.create(vaultId, {
      name: "AI Cafe business MCP",
      auth: { type: "static_bearer", mcp_server_url: this.mcpUrl, token },
    });
  }

  async createSession(input: ConversationInput) {
    return this.api.sessions.create({
      agent_id: input.agentId,
      vault_ids: [input.vaultId],
      environment: input.hosted ? { type: "openai_hosted" } : { type: "none" },
      metadata: input.metadata,
      input: input.input,
    });
  }

  session(id: string, signal?: AbortSignal) {
    return this.api.sessions.retrieve(id, { signal });
  }

  sessions(agentId: string, metadata: Record<string, string>, signal?: AbortSignal) {
    return this.api.sessions.list({ agent_id: agentId, metadata }, { signal });
  }

  items(sessionId: string, signal?: AbortSignal) {
    return this.api.sessions.items.list(sessionId, { order: "asc" }, { signal });
  }

  turns(sessionId: string) {
    return this.api.sessions.turns.list(sessionId);
  }

  artifacts(sessionId: string, signal?: AbortSignal) {
    return this.api.sessions.artifacts.list(sessionId, {}, { signal });
  }

  artifact(sessionId: string, artifactId: string, signal?: AbortSignal) {
    return this.api.sessions.artifacts.content(artifactId, { session_id: sessionId }, { signal });
  }

  subscribe(sessionId: string, signal: AbortSignal) {
    return this.api.sessions.events.stream(sessionId, { include_obfuscation: false }, { signal });
  }

  async steer(sessionId: string, input: AgentInput, key: string) {
    await this.api.sessions.events.create(sessionId, {
      "Idempotency-Key": key,
      events: [{ type: "agent.session.input.message", input: [message(input)] }],
    });
  }

  cancel(sessionId: string) {
    return this.api.sessions.events.create(sessionId, {
      events: [{ type: "agent.session.input.cancel" }],
    });
  }

  setScheduling(session: AgentSession, enabled: boolean) {
    if (session.agent.tools.some(({ type }) => type === "automations") === enabled) return;
    const tools: AgentToolParam[] = session.agent.tools.filter(({ type }) => type !== "automations");
    if (enabled) tools.push({ type: "automations" });
    return this.api.sessions.update(session.id, {
      agent: { tools },
    });
  }

  routines(sessionId: string) {
    return this.api.automations.list({ session_id: sessionId });
  }

  routine(id: string) {
    return this.api.automations.retrieve(id);
  }

  schedule(sessionId: string, schedule: Routine, instructions: string) {
    return this.api.automations.create({
      ...schedule,
      target: { type: "existing_session", session_id: sessionId, instructions },
    });
  }

  editRoutine(id: string, fields: AutomationUpdateParams) {
    return this.api.automations.update(id, fields);
  }

  pauseRoutine(id: string) {
    return this.api.automations.pause(id);
  }

  resumeRoutine(id: string) {
    return this.api.automations.resume(id);
  }

  deleteRoutine(id: string) {
    return this.api.automations.delete(id);
  }

}
