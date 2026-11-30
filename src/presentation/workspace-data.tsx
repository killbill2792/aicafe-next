"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ownerInteractionPrefix, type ConversationApproval, type ConversationHistory, type ConversationInput, type ConversationItem, type OwnerInteraction } from "../application/conversation-contract";
import {
  workspaceEndpoints as endpoints,
  type ConversationSummary, type EmployeeAppearance, type EmployeeSummary, type EmployeeTemplate,
  type LessonSummary, type RoutineSummary, type WorkspaceSummary,
} from "../application/workspace-contract";
import { conversationEndpoint, parseOwnerInteraction, submitConversationInput } from "./managed-conversation-adapter";
import type { AvatarFamily, AvatarState } from "./avatar";

export type AuthorizedFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type OwnerPreferences = { avatarFamily?: AvatarFamily; ambient?: boolean };

/** What the application gives the presentation for a signed-in owner. */
export type Account = {
  email: string | null;
  preferences: OwnerPreferences;
  savePreferences: (change: OwnerPreferences) => Promise<void>;
  updatePassword: (password: string) => Promise<void>;
  signOut: () => Promise<void>;
  fetch: AuthorizedFetch;
};

/** Something that still waits for the owner: a presented decision, or a native approval request that holds the
 * employee's session until the owner answers it in the conversation. */
export type PendingItem = { conversationId: string; employeeId: string } & (
  | { kind: "presentation"; item: Extract<ConversationItem, { type: "presentation" }> }
  | { kind: "approval"; approval: ConversationApproval }
);

export const pendingKey = (pending: PendingItem) => pending.kind === "approval" ? "approval:" + pending.approval.id : pending.item.id;

export function pendingTitle(pending: PendingItem) {
  if (pending.kind === "approval") return pending.approval.message || "Approve a step before it runs";
  const props = pending.item.content.props;
  return typeof props.question === "string" ? props.question : typeof props.subject === "string" ? props.subject : pending.item.content.fallback;
}

type HistoryEntry = { lastActiveAt?: number; history: ConversationHistory };

/**
 * How much a view of native state can be trusted.
 * - confirmed: read successfully, and nothing known since supersedes it.
 * - refreshing: known to be superseded (the owner changed something, or native activity was seen) and a read
 *   that began afterwards is due; not current, but not a failure either.
 * - stale: the latest read failed; this is the last confirmed value.
 * - unavailable: never read successfully; nothing is known, which is not the same as empty.
 * Only `confirmed` may support a claim that something is empty, absent or complete.
 */
export type Certainty = "confirmed" | "refreshing" | "stale" | "unavailable";

/** Whether a view should be reported as a failure the owner can retry. */
export const failed = (certainty: Certainty) => certainty === "stale" || certainty === "unavailable";

/** Decisions waiting for the owner. `complete` is true only when the catalog is confirmed, every saved history
 * was read, and no history is known to be superseded by native activity it doesn't reflect yet. A surface may
 * say nothing is waiting only when `complete` is true and both lists are empty. */
export type Decisions = {
  actionable: PendingItem[];
  /** Decisions from paused employees: listed, never blocking, not answerable until the employee resumes. */
  paused: PendingItem[];
  complete: boolean;
  /** Conversations whose saved history couldn't be read on the latest refresh. */
  unchecked: string[];
  /** Conversations with native activity that their saved history doesn't reflect yet; a read is due. */
  reconciling: string[];
};

export type RoutineView = { certainty: Certainty; routines: RoutineSummary[] };

type State = {
  loaded: boolean;
  failure: string | null;
  /** The employee and conversation catalog: confirmed, the last confirmed copy, or never read. */
  catalog: Certainty;
  historyGaps: string[];
  /** Conversations whose saved history is known to be superseded and not yet reconciled by a later read. */
  superseded: string[];
  routineGaps: string[];
  business: WorkspaceSummary["business"];
  employees: EmployeeSummary[];
  conversations: ConversationSummary[];
  routines: Record<string, RoutineSummary[]>;
  histories: Record<string, HistoryEntry>;
};

export class RequestFailure extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
/** A decision the owner can act on: a choice with options, or a draft with a recipient and a body.
 * Anything else is shown as its readable fallback and never waits on the owner. */
export function actionableDecision(component: string, props: Record<string, unknown>) {
  if (component === "choice") return Array.isArray(props.options) && props.options.some((o) => !!o && typeof (o as { label?: unknown }).label === "string");
  if (component === "draft") return !!text(props.to) && !!text(props.body);
  return false;
}

/** How each decision in a history was settled, keyed by presentation ID.
 * Only explicit evidence settles a decision: the owner's typed interaction with that decision, or the
 * employee who raised it presenting `resolved` with the reference the server assigned to it. Ordinary
 * chat never settles a decision by itself, because only the employee can tell whether a reply answered it. */
export function answeredInteractions(history: ConversationHistory | undefined) {
  const answered = new Map<string, OwnerInteraction>();
  const decisions = new Map<string, { id: string; component: string }>();
  for (const item of history?.items ?? []) {
    if (item.type === "presentation") {
      const { component, props } = item.content;
      if (actionableDecision(component, props) && item.reference) decisions.set(item.reference, { id: item.id, component });
      if (component === "resolved") {
        const decision = decisions.get(text(props.reference));
        if (decision && !answered.has(decision.id)) {
          answered.set(decision.id, { presentation: decision.id, component: decision.component, action: "resolved", label: text(props.outcome) || "Settled in the conversation" });
        }
      }
      continue;
    }
    if (item.type !== "message" || item.role !== "user") continue;
    for (const part of item.content) {
      if (part.type !== "input_text") continue;
      const interaction = parseOwnerInteraction(part.text);
      if (interaction) answered.set(interaction.presentation, interaction);
    }
  }
  return answered;
}

export function pendingItems(conversationId: string, employeeId: string, history: ConversationHistory | undefined): PendingItem[] {
  const answered = answeredInteractions(history);
  const decisions = (history?.items ?? []).flatMap((item): PendingItem[] =>
    item.type === "presentation" && actionableDecision(item.content.component, item.content.props) && !answered.has(item.id)
      ? [{ kind: "presentation", conversationId, employeeId, item }] : []);
  const approvals = (history?.approvals ?? []).map((approval): PendingItem => ({ kind: "approval", conversationId, employeeId, approval }));
  return [...decisions, ...approvals];
}

type Request = <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;

/** Derives the decisions waiting for the owner, and whether that answer is complete. */
export function deriveDecisions(
  state: Pick<State, "catalog" | "historyGaps" | "superseded" | "conversations" | "employees" | "histories">,
  /** Answers the provider acknowledged that saved history doesn't show yet. They no longer wait for the owner,
   * but they are kept apart from confirmed history and dropped once a read shows them. */
  acknowledged: ReadonlySet<string> = new Set(),
): Decisions {
  const all = state.conversations.flatMap((c) => pendingItems(c.id, c.employee.id, state.histories[c.id]?.history))
    .filter((p) => p.kind === "approval" || !acknowledged.has(p.item.id));
  // A paused employee can't receive an answer, so their decisions wait separately and never block the others.
  const active = new Set(state.employees.filter((e) => e.state === "active").map((e) => e.id));
  return {
    actionable: all.filter((p) => active.has(p.employeeId)),
    paused: all.filter((p) => !active.has(p.employeeId)),
    complete: state.catalog === "confirmed" && state.historyGaps.length === 0 && state.superseded.length === 0,
    unchecked: state.historyGaps,
    reconciling: state.superseded.filter((id) => !state.historyGaps.includes(id)),
  };
}

/** What may honestly be said about waiting decisions. Nothing is called clear, and no team is called
 * empty, unless every source was confirmed on the latest refresh. */
export type DecisionSummary =
  | { kind: "waiting"; count: number; coverage: Coverage }
  | { kind: "unknown" }
  | { kind: "incomplete" }
  | { kind: "refreshing" }
  | { kind: "paused"; count: number }
  | { kind: "no-team" }
  | { kind: "clear" };

/** How complete a list of decisions is: every source current, some known to be catching up with native
 * activity, or some that couldn't be read (or a catalog that isn't current). Failures outrank catching up. */
export type Coverage = "complete" | "refreshing" | "incomplete";

export function decisionCoverage(decisions: Decisions, catalog: Certainty): Coverage {
  if (decisions.complete) return "complete";
  return !failed(catalog) && decisions.unchecked.length === 0 ? "refreshing" : "incomplete";
}

export function decisionSummary(decisions: Decisions, catalog: Certainty, activeEmployees: number): DecisionSummary {
  const coverage = decisionCoverage(decisions, catalog);
  if (decisions.actionable.length) return { kind: "waiting", count: decisions.actionable.length, coverage };
  if (catalog === "unavailable") return { kind: "unknown" };
  if (coverage !== "complete") return { kind: coverage };
  if (decisions.paused.length) return { kind: "paused", count: decisions.paused.length };
  return activeEmployees ? { kind: "clear" } : { kind: "no-team" };
}

/** An employee's routines with how far they can be trusted. */
export function routineView(state: Pick<State, "catalog" | "routineGaps" | "routines">, employeeId: string): RoutineView {
  const routines = state.routines[employeeId];
  if (!routines) return { certainty: "unavailable", routines: [] };
  if (state.routineGaps.includes(employeeId) || failed(state.catalog)) return { certainty: "stale", routines };
  return { certainty: state.catalog, routines };
}

/**
 * The workspace's saved conversation history. It holds only authoritative snapshots read from the
 * server; nothing else writes here. An open conversation renders its own live stream and, when that
 * stream records a settled change, invalidates its entry so the next read replaces it. Reads are
 * sequenced: a read that started earlier can never replace one that started later.
 */
/**
 * Decides when an open conversation's live stream supersedes the workspace's saved copy: on every
 * authoritative snapshot the stream connects with (never assumed to match the saved copy), and on every
 * settled change after it (an item completes or the session status changes). Streamed text deltas alone
 * don't count; they settle into a completed item.
 */
export class LiveReconciler {
  private last: string | null = null;

  /** Returns true when the saved copy must be re-read. */
  observe(connected: boolean, history: ConversationHistory) {
    if (!connected) {
      this.last = null;
      return false;
    }
    const settled = history.status + "|" + (history.approvals ?? []).map((approval) => approval.id).join(",") + "|" + history.items
      .filter((item) => item.type === "presentation" || item.status !== "in_progress").map((item) => item.id).join(",");
    const superseded = this.last !== settled;
    this.last = settled;
    return superseded;
  }
}

const CATALOG = "\u0000catalog";

export class HistoryCache {
  readonly entries: Record<string, HistoryEntry> = {};
  /** For each invalidated conversation, the first read sequence that can satisfy the invalidation. */
  private readonly invalidUntil = new Map<string, number>();
  private readonly committed = new Map<string, number>();
  private sequence = 0;

  /** Whether a conversation needs reading, given the catalog's latest activity time for it. */
  needsRead(id: string, lastActiveAt: number | undefined) {
    const entry = this.entries[id];
    return !entry || lastActiveAt == null || entry.lastActiveAt !== lastActiveAt || this.invalidUntil.has(id);
  }

  /** Marks a conversation's saved history as superseded by native activity seen elsewhere.
   * Only a read that begins after this call can satisfy it. */
  invalidate(id: string) {
    this.invalidUntil.set(id, this.sequence + 1);
  }

  /** Marks the start of a read and returns its sequence number. */
  begin() {
    return ++this.sequence;
  }

  /** Commits a read. Returns false when a read that started later has already been committed. */
  commit(id: string, sequence: number, lastActiveAt: number | undefined, history: ConversationHistory) {
    if ((this.committed.get(id) ?? 0) > sequence) return false;
    this.committed.set(id, sequence);
    this.entries[id] = { lastActiveAt, history };
    const until = this.invalidUntil.get(id);
    if (until !== undefined && sequence >= until) this.invalidUntil.delete(id);
    return true;
  }

  /** Conversations known to be superseded and not yet reconciled by a read that began after it. */
  superseded() {
    return [...this.invalidUntil.keys()].filter((id) => id !== CATALOG);
  }

  /** Marks the catalog (employees, conversations, routines) as superseded by a change the owner made. */
  invalidateCatalog() {
    this.invalidate(CATALOG);
  }

  /** Whether the catalog is known to be superseded and awaits a read that began after the change. */
  catalogSuperseded() {
    return this.invalidUntil.has(CATALOG);
  }

  /** Reconciles the catalog with a read started at `sequence`. Returns whether that read is current. */
  reconcileCatalog(sequence: number) {
    const until = this.invalidUntil.get(CATALOG);
    if (until === undefined) return true;
    if (sequence < until) return false;
    this.invalidUntil.delete(CATALOG);
    return true;
  }

  snapshot() {
    return { ...this.entries };
  }
}

/** Reads the workspace once. A history or routine read that fails keeps the last confirmed value and is
 * reported as a gap instead of as "none". A failed catalog read throws, and the caller keeps the last copy. */
export async function readWorkspace(
  request: Request,
  histories: HistoryCache,
  confirmedRoutines: Record<string, RoutineSummary[]>,
) {
  const started = histories.begin();
  const [workspace, team, catalog] = await Promise.all([
    // The business profile is display data; its absence never blocks the workspace.
    request<WorkspaceSummary>(endpoints.workspace).catch((): WorkspaceSummary => ({ business: null })),
    request<{ employees: EmployeeSummary[] }>(endpoints.employees),
    request<{ conversations: ConversationSummary[] }>(endpoints.conversations),
  ]);
  const routines: Record<string, RoutineSummary[]> = {};
  const routineGaps: string[] = [];
  await Promise.all(team.employees.filter((e) => e.autonomous && (e.state === "active" || e.state === "paused")).map(async (e) => {
    try {
      routines[e.id] = confirmedRoutines[e.id] = (await request<{ routines: RoutineSummary[] }>(endpoints.employee(e.id) + "/routines")).routines;
    } catch {
      // An unavailable list is not an empty one: keep what was last confirmed.
      routineGaps.push(e.id);
      if (confirmedRoutines[e.id]) routines[e.id] = confirmedRoutines[e.id];
    }
  }));
  // Every conversation's saved history is read once and refreshed only when its activity changes,
  // so a decision raised long ago still reaches Home and Work. A conversation without an activity
  // time can't show that it changed, so its history is read on every refresh.
  const ordered = [...catalog.conversations].sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
  const stale = ordered.filter((c) => histories.needsRead(c.id, c.lastActiveAt));
  const historyGaps: string[] = [];
  for (let i = 0; i < stale.length; i += 4) {
    await Promise.all(stale.slice(i, i + 4).map(async (c) => {
      const sequence = histories.begin();
      try {
        histories.commit(c.id, sequence, c.lastActiveAt, await request<ConversationHistory>(conversationEndpoint(c.id)));
      } catch {
        // Keep the last confirmed history and report the gap, so nothing claims there are no decisions.
        historyGaps.push(c.id);
      }
    }));
  }
  // A read that began before an invalidation committed an older snapshot: it stays superseded until a later read.
  const listed = new Set(catalog.conversations.map((c) => c.id));
  const superseded = histories.superseded().filter((id) => listed.has(id));
  // A catalog read that began before the owner's latest change is not current; the follow-up read is.
  const current = histories.reconcileCatalog(started);
  return {
    business: workspace.business, employees: team.employees, conversations: catalog.conversations, routines, routineGaps, historyGaps, superseded,
    catalog: current ? "confirmed" as const : "refreshing" as const,
  };
}

/** Runs `task` one call at a time. Calls made while it runs share one more run afterwards,
 * and every caller resolves only after a run that started after its call has finished. */
export function coalesced(task: () => Promise<void>) {
  let running: Promise<void> | null = null;
  let again = false;
  return (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await task();
        } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  };
}

function readLocal<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) as T : fallback;
  } catch {
    return fallback;
  }
}
function writeLocal(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is a convenience only */ }
}

function useWorkspaceState(account: Account) {
  const fetchAuthorized = account.fetch;
  const [state, setState] = useState<State>({
    loaded: false, failure: null, catalog: "unavailable", historyGaps: [], superseded: [], routineGaps: [], business: null, employees: [], conversations: [], routines: {}, histories: {},
  });
  const histories = useRef(new HistoryCache());
  const [flashes, setFlashes] = useState<Record<string, number>>({});
  const [seen, setSeen] = useState<Record<string, number>>(() => readLocal("aicafe:seen", {}));

  const request = useCallback(async <T,>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> => {
    const { json: body, ...rest } = init ?? {};
    const response = await fetchAuthorized(path, {
      ...rest,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => null) as { error?: string } | null;
      throw new RequestFailure(response.status, detail?.error ?? "The request could not be completed.");
    }
    return (response.status === 204 ? null : await response.json()) as T;
  }, [fetchAuthorized]);

  const confirmedRoutines = useRef<Record<string, RoutineSummary[]>>({});
  const loadOnce = useCallback(async () => {
    try {
      const read = await readWorkspace(request, histories.current, confirmedRoutines.current);
      setState({ loaded: true, failure: null, ...read, histories: histories.current.snapshot() });
    } catch (error) {
      // Keep the last confirmed copy, but never present it as current.
      setState((s) => ({
        ...s, loaded: true, catalog: s.catalog === "unavailable" ? "unavailable" : "stale",
        failure: error instanceof Error ? error.message : "The workspace is unavailable.",
      }));
    }
  }, [request]);
  // One refresh runs at a time, so an older response can never replace newer state.
  const load = useMemo(() => coalesced(loadOnce), [loadOnce]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 20_000);
    const wake = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", wake);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", wake); };
  }, [load]);

  // A first visit treats existing conversations as already seen, once the catalog is confirmed.
  useEffect(() => {
    if (state.catalog !== "confirmed" || readLocal<Record<string, number> | null>("aicafe:seen", null)) return;
    const initial = Object.fromEntries(state.conversations.map((c) => [c.id, c.lastActiveAt ?? 0]));
    writeLocal("aicafe:seen", initial);
    setSeen(initial);
  }, [state.catalog, state.conversations]);

  const markSeen = useCallback((conversation: ConversationSummary) => {
    setSeen((current) => {
      const next = { ...current, [conversation.id]: conversation.lastActiveAt ?? Math.floor(Date.now() / 1000) };
      writeLocal("aicafe:seen", next);
      return next;
    });
  }, []);

  /** Called when an open conversation's live stream records a settled change: re-read its saved history. */
  const invalidate = useCallback((id: string) => {
    histories.current.invalidate(id);
    // Publish the supersession at once, so nothing reads as complete before the reconciling read finishes.
    setState((s) => ({ ...s, superseded: histories.current.superseded().filter((cid) => s.conversations.some((c) => c.id === cid)) }));
    void load();
  }, [load]);

  /** After the owner changes something, the catalog is refreshing until a read that began afterwards. */
  const changed = useCallback(() => {
    histories.current.invalidateCatalog();
    setState((s) => ({ ...s, catalog: s.catalog === "confirmed" ? "refreshing" : s.catalog }));
    return load();
  }, [load]);

  const flash = useCallback((employeeId: string) => {
    setFlashes((f) => ({ ...f, [employeeId]: Date.now() }));
    setTimeout(() => setFlashes((f) => {
      const next = { ...f };
      delete next[employeeId];
      return next;
    }), 3600);
  }, []);

  // Answers the provider acknowledged, until saved history shows them.
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    setAcknowledged((current) => {
      if (!current.size) return current;
      const shown = new Set(state.conversations.flatMap((c) => [...answeredInteractions(state.histories[c.id]?.history).keys()]));
      const next = new Set([...current].filter((id) => !shown.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [state.conversations, state.histories]);
  const decisions = useMemo(() => deriveDecisions(state, acknowledged), [state, acknowledged]);
  const pending = decisions.actionable;
  const routinesOf = useCallback((employeeId: string) => routineView(state, employeeId), [state]);

  const respond = useCallback(async (conversationId: string, interaction: OwnerInteraction) => {
    await submitConversationInput(fetchAuthorized, conversationEndpoint(conversationId), [{
      type: "input_text", text: ownerInteractionPrefix + JSON.stringify(interaction),
    // The native idempotency key survives a reload, so retrying an unconfirmed answer can't submit it twice.
    }], window.sessionStorage);
    const conversation = state.conversations.find((c) => c.id === conversationId);
    if (conversation) flash(conversation.employee.id);
    // The provider acknowledged the answer: it stops waiting at once, and saved history confirms it on the next read.
    setAcknowledged((current) => new Set(current).add(interaction.presentation));
    invalidate(conversationId);
  }, [fetchAuthorized, flash, invalidate, state.conversations]);

  const creating = useRef(new Map<string, string>());
  const startConversation = useCallback(async (employeeId: string, input: ConversationInput["content"]) => {
    // The same composer submission reuses its request ID, so a retried start creates one conversation.
    const signature = employeeId + "\0" + JSON.stringify(input);
    const requestId = creating.current.get(signature) ?? crypto.randomUUID();
    creating.current.set(signature, requestId);
    const words = input.map((part) => part.type === "input_text" ? part.text : "").join(" ").replace(/\s+/g, " ").trim();
    const summary = words || "Shared an image";
    const title = summary.length > 60 ? summary.slice(0, 57).trimEnd() + "…" : summary;
    const created = await request<{ id: string }>(endpoints.employee(employeeId) + "/conversations", {
      method: "POST", json: { requestId, title, input },
    });
    creating.current.delete(signature);
    await changed();
    return created.id;
  }, [changed, request]);

  const mutate = useCallback(async <T,>(path: string, init: RequestInit & { json?: unknown }) => {
    const result = await request<T>(path, init);
    await changed();
    return result;
  }, [changed, request]);

  const employeeMood = useCallback((employee: EmployeeSummary, openThread?: { employeeId: string; running: boolean; awaitingReply: boolean }): AvatarState => {
    if (employee.state === "paused") return "paused";
    if (flashes[employee.id]) return "done";
    if (openThread?.employeeId === employee.id && openThread.running && openThread.awaitingReply) return "thinking";
    if (pending.some((p) => p.employeeId === employee.id)) return "needs";
    if (state.conversations.some((c) => c.employee.id === employee.id && (c.status === "in_progress" || c.status === "requires_action"))) return "working";
    return "idle";
  }, [flashes, pending, state.conversations]);

  /** A stable label: standing work is named by its opening finding. */
  const titleOf = useCallback((c: ConversationSummary) => {
    if (c.kind !== "work") return c.title ?? "Conversation";
    const items = state.histories[c.id]?.history.items ?? [];
    for (const item of items) {
      if (item.type !== "message" || item.role !== "assistant" || item.phase === "commentary") continue;
      const text = item.content.map((p) => p.type === "output_text" ? p.text : "").join(" ")
        .replace(/[*_`#>|]/g, "").replace(/\s+/g, " ").trim();
      const sentence = text.split(/(?<=[.!?])\s/)[0] ?? "";
      if (sentence) return sentence.length > 56 ? sentence.slice(0, 53).trimEnd() + "…" : sentence;
    }
    return c.title ?? "Standing work";
  }, [state.histories]);

  // Routines and gaps are exposed only with their certainty, so no surface can mistake unknown for empty.
  const { routines: _routines, historyGaps: _historyGaps, superseded: _superseded, routineGaps: _routineGaps, ...visible } = state;
  return {
    ...visible, decisions, pending, routinesOf, seen, markSeen, titleOf, invalidate, flash, respond, startConversation, employeeMood,
    refresh: load, request, mutate,
    templates: () => request<{ templates: EmployeeTemplate[] }>(endpoints.templates),
    lessons: (employeeId: string) => request<{ lessons: LessonSummary[] }>(endpoints.employee(employeeId) + "/lessons"),
    setAppearance: (employeeId: string, appearance: EmployeeAppearance) =>
      mutate(endpoints.employee(employeeId) + "/appearance", { method: "PATCH", json: appearance }),
  };
}

export type WorkspaceData = ReturnType<typeof useWorkspaceState>;
const WorkspaceContext = createContext<WorkspaceData | null>(null);
const AccountContext = createContext<Account | null>(null);

export function WorkspaceProvider({ account, children }: { account: Account; children: React.ReactNode }) {
  const data = useWorkspaceState(account);
  return (
    <AccountContext.Provider value={account}>
      <WorkspaceContext.Provider value={data}>{children}</WorkspaceContext.Provider>
    </AccountContext.Provider>
  );
}

export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("Workspace data is unavailable outside its provider.");
  return value;
}

export function useAccount() {
  const value = useContext(AccountContext);
  if (!value) throw new Error("The owner account is unavailable outside its provider.");
  return value;
}

/** Human description of a native routine schedule. */
export function describeSchedule(routine: RoutineSummary) {
  if (routine.type === "once") {
    return routine.run_at ? "Once, " + new Date(routine.run_at * 1000).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit", day: "numeric", month: "short" }) : "Once";
  }
  const parts = (routine.expression ?? "").trim().split(/\s+/);
  if (parts.length !== 5) return routine.expression ?? "Recurring";
  const [minute, hour, dom, month, dow] = parts;
  const time = /^\d+$/.test(hour) && /^\d+$/.test(minute)
    ? new Date(2000, 0, 1, Number(hour), Number(minute)).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : null;
  const days = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
  const dayText = dow === "*" ? null : dow === "1-5" ? "Weekdays" : dow.split(",").every((d) => /^[0-6]$/.test(d))
    ? dow.split(",").map((d) => days[Number(d)]).join(" and ") : null;
  if (dom === "*" && month === "*" && time) {
    if (!dayText && dow === "*") return "Every day at " + time;
    if (dayText) return `${dayText} at ${time}`;
  }
  if (minute === "0" && hour === "*") return "Every hour";
  return routine.expression ?? "Recurring";
}
