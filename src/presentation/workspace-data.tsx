"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { questionKey, signInPage, workFindingTitle, handoverTurns, openOwnerRequests, ownerMessage, promptContext, promptQuestions, ownerRequestTools, ownerRequestApproval, type OwnerPrompt, type SameSignIn, type ConversationApproval, type ConversationHistory, type ConversationInput, type ConversationItem, type OwnerQuestionRecord } from "../application/conversation-contract";
import { isActionId } from "../application/owner-actions";
import {
  workspaceEndpoints as endpoints,
  type CafeAccess, type CafeOpening, type ConversationSummary, type EmployeeAppearance, type EmployeeSummary, type EmployeeTemplate,
  type LessonSummary, type RoutineSummary, type WorkspaceSummary,
} from "../application/workspace-contract";
import { answersComputer, conversationEndpoint, endedRequest, keepSending, onOneConnection, postApproval, postComputer, postNativeToolResult, type Answer, type ObservedSelection } from "./managed-conversation-adapter";
import { cafeWords, timeWords } from "../application/cafe-clock";
import type { AvatarFamily, AvatarState } from "./avatar";

export type AuthorizedFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type OwnerPreferences = { avatarFamily?: AvatarFamily; ambient?: boolean };

/** What the application gives the presentation for a signed-in owner. */
export type Account = {
  userId?: string;
  watchWorkspace?: (userId: string, wake: () => void) => (() => void) | undefined;
  email: string | null;
  /** The café entered at sign-up, until it is open. */
  /** As the sign-up form of that day saved it, so a field may be missing. */
  cafe?: Partial<CafeOpening>;
  /** An AI Cafe admin: the server decides again on every request. */
  admin?: boolean;
  preferences: OwnerPreferences;
  savePreferences: (change: OwnerPreferences) => Promise<void>;
  updatePassword: (password: string) => Promise<void>;
  signOut: () => Promise<void>;
  fetch: AuthorizedFetch;
};

/** Something that still waits for the owner: an employee's native `prompt_user` call without a result, or a native
 * approval request that holds the employee's session until the owner answers it in the conversation. */
export type PendingItem = { conversationId: string; employeeId: string } & (
  | { kind: "prompt"; call: Pick<OwnerPrompt, "call_id" | "turn_id" | "arguments">;
      /** When the question was first asked (seconds), across every run that asked it again. */
      askedAt?: number;
      /** How many open copies the same question has; only the newest is shown and answered. */
      copies?: number;
      /** How many reminders the owner's account has already shown for it. */
      reminded?: number;
      /** Other employees who need the same thing from the owner, each with their own question. One answer settles them all. */
      also?: { employeeId: string; arguments: unknown }[] }
  | { kind: "approval"; approval: ConversationApproval;
      /** How many requests wait for the same website's sign-in, and who else on the team asked. One sign-in answers them all. */
      copies?: number; also?: { employeeId: string }[] }
);

const nativePromptKey = (conversationId: string, turnId: string, callId: string) =>
  JSON.stringify([conversationId, "prompt", turnId, callId]);
export const pendingKey = (pending: PendingItem) => pending.kind === "approval"
  ? JSON.stringify([pending.conversationId, "approval", pending.approval.turnId, pending.approval.id])
  : nativePromptKey(pending.conversationId, pending.call.turn_id, pending.call.call_id);

/** A short name for what waits: the prompt's own title or label, or the approval's native message. */
export function pendingTitle(pending: PendingItem) {
  if (pending.kind === "approval") return pending.approval.message || "Approve a step before it runs";
  return promptContext(pending.call.arguments).title ?? promptQuestions(pending.call.arguments)[0]?.prompt ?? "A question for you";
}

/** The app's own follow-up on an owner question, with no model run (docs/owner-requests.md). */
export type ReminderClaim = { sessionId: string; employeeId: string; callId: string; count: number };

export function dueReminders(items: PendingItem[], now: number, plans: readonly OwnerQuestionRecord[] = []) {
  return [...plans.flatMap(r => {
    const count = questionReminders(r.askedAt / 1000, now);
    return r.employeeId && count > r.reminders ? [{ sessionId: r.conversationId, employeeId: r.employeeId, callId: r.callId, count }] : [];
  }), ...items.flatMap(p => {
    if (p.kind !== "prompt") return [];
    const count = questionReminders(p.askedAt, now);
    return count > (p.reminded ?? 0) ? [{ sessionId: p.conversationId, employeeId: p.employeeId, callId: p.call.call_id, count }] : [];
  })];
}

/** The app's own questions about plans it checked, still waiting for the owner: whether the plan was put in place. */
export const openPlanAsks = (records: readonly OwnerQuestionRecord[], now = Date.now()) => records.filter(r =>
  r.employeeId && r.settledAt === undefined && !r.held && now - r.askedAt < questionFollowUp.scrapAfterMs);

export const questionFollowUp = { remindEveryMs: 3 * 60 * 60 * 1000, scrapAfterMs: 12 * 60 * 60 * 1000 };

export { questionKey };

/** How many 3-hour reminders a question asked at `askedAt` (seconds) has reached: 0 to 3. */
export function questionReminders(askedAt: number | undefined, now = Date.now()) {
  if (askedAt === undefined || now - askedAt * 1000 >= questionFollowUp.scrapAfterMs) return 0;
  return Math.max(0, Math.min(3, Math.floor((now - askedAt * 1000) / questionFollowUp.remindEveryMs)));
}

/** Questions the owner settled, by `questionKey`, with when (ms), from the owner's account. */
export type SettledQuestions = Readonly<Record<string, number>>;
/** When each open question (by `pendingKey`) was asked, in seconds, as the owner's account recorded it. */
export type AskedTimes = Readonly<Record<string, number>>;

/** The account's follow-up records (docs/owner-requests.md) applied to the open questions: when each was asked, how
 * many reminders it has had, and which questions the owner settled. The same on every device. */
export function questionFollowUpState(items: PendingItem[], records: readonly OwnerQuestionRecord[]) {
  const byCall = new Map(records.map(r => [r.conversationId + "\n" + r.callId, r]));
  const asked: Record<string, number> = {};
  const discovered: Record<string, number> = {};
  const reminded: Record<string, number> = {};
  const settled: Record<string, number> = {};
  const same: Record<string, string> = {};
  // Asked while the team was already waiting on the owner with nothing new: never shown or reminded.
  const held = new Set<string>();
  for (const item of items) {
    const record = item.kind === "prompt" ? byCall.get(item.conversationId + "\n" + item.call.call_id) : undefined;
    if (!record) continue;
    if (record.same) same[pendingKey(item)] = record.same;
    if (record.held || record.settledAt !== undefined) held.add(pendingKey(item));
    // Discovery proves the call existed before a later matching answer,
    // even when the native turn date is unavailable for reminders or expiry.
    if (record.ageUnknown) discovered[pendingKey(item)] = record.askedAt;
    else asked[pendingKey(item)] = record.askedAt / 1000;
    reminded[pendingKey(item)] = record.reminders;
  }
  for (const r of records) if (r.settledAt !== undefined) settled[r.key] = Math.max(settled[r.key] ?? 0, r.settledAt);
  return { asked, reminded, settled, held, discovered, same };
}

/** Open copies of one question, by one employee or by several in their own words, collapse into the newest copy that can
 * be answered, which carries when it was first asked: a paused employee never hides a colleague's question. A question
 * left unanswered for 12 hours is scrapped, and copies asked before the owner settled it no longer wait. Nothing is
 * sent to an employee for a hidden or scrapped copy, so no model runs. */
export function followUpQuestions(items: PendingItem[],
  settled: SettledQuestions = {}, now = Date.now(), asked: AskedTimes = {}, reminded: Readonly<Record<string, number>> = {},
  discovered: Readonly<Record<string, number>> = {}, same: Readonly<Record<string, string>> = {},
  active?: ReadonlySet<string>): PendingItem[] {
  // Only a time the account recorded counts: until then a question is shown, never reminded or scrapped.
  const at = (item: PendingItem) => asked[pendingKey(item)];
  const groups = new Map<string, Extract<PendingItem, { kind: "prompt" }>[]>();
  for (const item of items) {
    if (item.kind !== "prompt") continue;
    const own = questionKey(item.employeeId, item.call.arguments), key = same[pendingKey(item)] ?? own;
    // Strictly earlier: a copy asked at or after the settled one is a new ask.
    const time = at(item);
    const knownBy = time === undefined ? discovered[pendingKey(item)] : time * 1000;
    if (knownBy !== undefined && [own, key].some(k => settled[k] !== undefined && knownBy < settled[k])) continue;
    if (time !== undefined && now - time * 1000 >= questionFollowUp.scrapAfterMs) continue;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const shown = new Map<PendingItem, PendingItem>();
  for (const copies of groups.values()) {
    const times = copies.flatMap(p => { const t = at(p); return t === undefined ? [] : [t]; });
    const first = times.length ? Math.min(...times) : undefined;
    const answerable = active ? copies.filter(p => active.has(p.employeeId)) : copies;
    const newest = (answerable.length ? answerable : copies).reduce((a, b) => (at(b) ?? 0) >= (at(a) ?? 0) ? b : a);
    const count = Math.max(0, ...copies.map(p => reminded[pendingKey(p)] ?? 0));
    // Each colleague once, with what they asked last.
    const also = [...new Map(copies.toSorted((a, b) => (at(a) ?? 0) - (at(b) ?? 0)).map(p => [p.employeeId, { employeeId: p.employeeId, arguments: p.call.arguments }])).values()]
      .filter(other => other.employeeId !== newest.employeeId);
    shown.set(copies[0], { ...newest, ...(first !== undefined ? { askedAt: first } : {}), copies: copies.length, reminded: count, ...(also.length ? { also } : {}) });
  }
  return items.flatMap(item => item.kind !== "prompt" ? [item] : shown.has(item) ? [shown.get(item)!] : []);
}

/** Requests to sign in to one website are one card, whoever asked and wherever: there is one café computer, and one sign-in
 * answers them all (answerSameSignIn in workforce.ts). The one already `shown` stays the card, so a later one never takes the
 * place of what the owner is typing. Before any is, it is the one that waits longest. */
export function oneSignIn(items: PendingItem[], since: (conversationId: string) => number | undefined, active: ReadonlySet<string>, shown: ReadonlySet<string> = new Set()): PendingItem[] {
  const site = (item: PendingItem) => item.kind === "approval" && item.approval.id.startsWith("desktop:") ? signInPage(item.approval.arguments)?.origin : undefined;
  const groups = Map.groupBy(items.filter(item => site(item)), site);
  return items.flatMap(item => {
    const same = groups.get(site(item));
    if (!site(item) || !same || same.length === 1) return [item];
    // A paused employee can't be answered, so their request never stands for a colleague's.
    const open = same.filter(other => active.has(other.employeeId));
    const first = open.find(other => shown.has(pendingKey(other))) ?? (open.length ? open : same).reduce((a, b) => (since(b.conversationId) ?? Infinity) < (since(a.conversationId) ?? Infinity) ? b : a);
    if (item !== first || item.kind !== "approval") return [];
    const also = [...new Set(same.map(other => other.employeeId))].filter(id => id !== item.employeeId).map(employeeId => ({ employeeId }));
    return [{ ...item, copies: same.length, ...(also.length ? { also } : {}) }];
  });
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
  activity?: string;
  loaded: boolean;
  /** The account is signed in and has no café yet. */
  noCafe?: boolean;
  /** Whether the café may use its team now. Without a team yet, starting the café is the owner's only screen. */
  access?: WorkspaceSummary["access"];
  failure: string | null;
  startupFailure: string | null;
  /** The employee and conversation catalog: confirmed, the last confirmed copy, or never read. */
  catalog: Certainty;
  historyGaps: string[];
  /** Conversations whose saved history is known to be superseded and not yet reconciled by a later read. */
  superseded: string[];
  routineGaps: string[];
  meeting?: boolean;
  business: WorkspaceSummary["business"];
  recordedQuestions?: WorkspaceSummary["recordedQuestions"];
  employees: EmployeeSummary[];
  conversations: ConversationSummary[];
  /** The account's owner-question follow-up records, read with the catalog and as certain as it. */
  questions: OwnerQuestionRecord[];
  routines: Record<string, RoutineSummary[]>;
  histories: Record<string, HistoryEntry>;
};

/** One answered card: whether it has left the screen, was saved, is taking long, or came back and why. */
export type CardAnswer = { to?: string | undefined; left?: boolean; saved?: number; late?: boolean; returned?: string;
  /** The saved plans the card asked about: their own cards wait too, until the records say what the answer made of them. */
  plans?: { id: string; revision: number }[] };
/** How long an answer is on its way before the owner is told that it still is. */
export const lateAfter = 8000;
/** The saved plans a waiting item asks about. */
export const plansAskedIn = (item: PendingItem) => item.kind === "prompt" ? promptQuestions(item.call.arguments).flatMap(q => (q.options ?? []).flatMap(o => o.proposal ?? [])) : [];

export class RequestFailure extends Error {
  constructor(public readonly status: number, message: string, public readonly retryAfter?: string | null) {
    super(message);
  }
}

type DecisionEvidence = Pick<ConversationHistory, "items"> & Partial<ConversationHistory>;

/** What waits for the owner: open owner requests (docs/owner-requests.md) and native platform approvals.
 * Ordinary chat does not count as a tool result. */
export function pendingItems(conversationId: string, employeeId: string, history: DecisionEvidence | undefined): PendingItem[] {
  const open = history ? openOwnerRequests(history) : [];
  const prompts = open.flatMap((call): PendingItem[] => call.name === "prompt_user" ? [{ kind: "prompt", conversationId, employeeId, call }] : []);
  const approvals = [...(history?.approvals ?? []), ...open.flatMap(call => { const approval = ownerRequestApproval(call); return approval ? [approval] : []; })]
    .map((approval): PendingItem => ({ kind: "approval", conversationId, employeeId, approval }));
  return [...prompts, ...approvals];
}

/** The catalog already reports each conversation's open owner requests and native approvals,
 * so a decision never waits for a full history read. */
function decisionEvidence(conversation: ConversationSummary, saved: ConversationHistory | undefined): DecisionEvidence | undefined {
  const current = conversation.ownerActions;
  if (!current?.requests) return current && saved ? { ...saved, approvals: current.approvals } : saved;
  return { approvals: current.approvals, items: current.requests };
}

type Request = <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;

/** What an answer was given to, as either page that takes one knows it. */
type AnsweredItem = { conversationId: string } & ({ kind: "prompt"; call: { call_id: string; turn_id: string; arguments?: unknown } } | { kind: "approval"; approval: ConversationApproval });

/** Derives the decisions waiting for the owner, and whether that answer is complete. */
export function deriveDecisions(
  state: Pick<State, "catalog" | "historyGaps" | "superseded" | "conversations" | "employees" | "histories"> & { questions?: readonly OwnerQuestionRecord[] },
  /** Answers the provider acknowledged that saved history doesn't show yet. They no longer wait for the owner,
   * but they are kept apart from confirmed history and dropped once a read shows them. */
  acknowledged: ReadonlySet<string> = new Set(),
  /** Questions answered from this page that the account's records don't show yet. */
  answered: SettledQuestions = {},
  now = Date.now(),
  /** The decisions this page shows already, by their key. */
  shown: ReadonlySet<string> = new Set(),
): Decisions {
  const evidence = state.conversations.map(c => ({ c, history: decisionEvidence(c, state.histories[c.id]?.history) }));
  const open = evidence.flatMap(({ c, history }) => pendingItems(c.id, c.employee.id, history))
    .filter(p => !acknowledged.has(pendingKey(p)));
  const { asked, reminded, settled, held, discovered, same } = questionFollowUpState(open, state.questions ?? []);
  for (const [key, at] of Object.entries(answered)) settled[key] = Math.max(settled[key] ?? 0, at);
  // A paused employee can't receive an answer, so their decisions wait separately and never block the others.
  const active = new Set(state.employees.filter((e) => e.state === "active").map((e) => e.id));
  const all = oneSignIn(followUpQuestions(open.filter(p => !held.has(pendingKey(p))), settled, now, asked, reminded, discovered, same, active),
    id => state.conversations.find(c => c.id === id)?.lastActiveAt, active, shown);
  // Missing required-action arguments are incomplete evidence, not an empty list.
  // A native action list is independent of the historical document/title read.
  const historyGaps = state.historyGaps.filter(id => !state.conversations.some(c => c.id === id && c.ownerActions?.requests));
  const unchecked = [...new Set([...historyGaps, ...evidence.flatMap(({ c, history }) => !history ? [c.id] : [])])];
  return {
    actionable: all.filter((p) => active.has(p.employeeId)),
    paused: all.filter((p) => !active.has(p.employeeId)),
    complete: state.catalog === "confirmed" && unchecked.length === 0 && state.superseded.length === 0,
    unchecked,
    reconciling: state.superseded.filter((id) => !unchecked.includes(id)),
  };
}

/** Retire accepted-answer markers only when their native evidence is current.
 * No answer is written into a transcript or an alternate provider state. */
export function reconciledAcknowledgements(
  state: Pick<State, "catalog" | "historyGaps" | "superseded" | "conversations" | "histories">,
  current: ReadonlySet<string>,
): ReadonlySet<string> {
  if (!current.size || state.catalog !== "confirmed") return current;
  const settled = new Set<string>();
  for (const c of state.conversations) {
    if (state.superseded.includes(c.id)) continue;
    const history = state.histories[c.id]?.history;
    const pending = pendingItems(c.id, c.employee.id, decisionEvidence(c, history)).map(pendingKey);
    for (const item of history?.items ?? []) {
      if (item.type !== "function_call" || !item.call_id || item.output === undefined) continue;
      const key = nativePromptKey(c.id, item.turn_id, item.call_id);
      if (!pending.includes(key)) settled.add(key);
    }
  }
  const next = new Set([...current].filter(key => !settled.has(key)));
  return next.size === current.size ? current : next;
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

/** `plans` are the proposals waiting for a yes: undefined while they are read, null when they could not be. */
export function decisionSummary(decisions: Decisions, catalog: Certainty, activeEmployees: number, plans: number | null | undefined): DecisionSummary {
  const read = decisionCoverage(decisions, catalog);
  const coverage = plans === null ? "incomplete" : plans === undefined && read === "complete" ? "refreshing" : read;
  const count = decisions.actionable.length + (plans ?? 0);
  if (count) return { kind: "waiting", count, coverage };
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

/** Business overview projection, not a second transcript. Preserve only the native
 * items used by Home decisions, profile documents and the standing-work title. */
/** A card an employee showed the owner: `render_spec`, or a saved call of the retired `present` tool. */
const presentedCard = (item: ConversationHistory["items"][number]) =>
  item.type === "mcp_call" && item.server_label === "aicafe" && (item.name === "render_spec" || item.name === "present");

export function workspaceEvidence(history: ConversationHistory): ConversationHistory {
  const first = history.items.find(item => item.type === "message" && item.role === "assistant"
    && item.phase !== "commentary" && item.status !== "in_progress"
    && item.content.some(part => part.type === "output_text" && part.text.trim()));
  return {
    status: history.status, activeTurnId: history.activeTurnId, latestTurn: history.latestTurn,
    approvals: history.approvals, artifacts: history.artifacts, ...(history.kind ? { kind: history.kind } : {}),
    // Owner messages and owner-request calls are the evidence for the owner-request rule.
    items: history.items.filter(item => item === first || ownerMessage(item)
      || item.type === "function_call" && ownerRequestTools.includes(item.name ?? "")
      || presentedCard(item)),
  };
}
/**
 * Identifies a meaningful change in native business overview evidence.
 * Text deltas and unrelated tool activity are not another dashboard refresh.
 */
export class LiveReconciler {
  private last: string | null = null;

  /** Returns true when the selected native projection changes. */
  observe(connected: boolean, history: ConversationHistory) {
    if (!connected) {
      this.last = null;
      return false;
    }
    const settled = history.status + "|" + (history.activeTurnId ?? "") + "|" + (history.latestTurn?.status ?? "") + "|" + (history.approvals ?? []).map((approval) => approval.id).join(",") + "|" + history.items
      .filter((item) => item.status !== "in_progress" && (
        (item.type === "function_call" && ownerRequestTools.includes(item.name ?? "")) || ownerMessage(item) ||
        presentedCard(item) ||
        (item.type === "message" && item.phase === "final_answer")
      ))
      .map((item) => item.type === "function_call" && item.output !== undefined ? item.id + ":answered" : item.id).join(",") + "|" + history.artifacts.map(file => file.id).join(",");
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
  private readonly live = new Map<string, {
    status: ConversationHistory["status"];
    approvals: ConversationHistory["approvals"];
    requests?: OwnerPrompt[];
    complete: boolean;
    windowed: boolean;
    changed: boolean;
  }>();

  /** A selected authorized stream already supplies native evidence. No second
   * request or transcript while it is attached. A later saved read must not
   * overwrite its state. */
  observeNative(id: string, history: ConversationHistory) {
    const complete = !history.page?.hasEarlier;
    // In an owner chat the latest owner input supersedes prior requests. A
    // standing session has no such boundary, so its earlier requests remain
    // the responsibility of the authorized catalog while history is partial.
    const requests = complete || (history.kind === "conversation" && history.items.some(ownerMessage))
      ? openOwnerRequests(history) : undefined;
    const previous = this.live.get(id);
    const approvals = history.approvals;
    const status = history.status;
    const changed = !!previous && (previous.changed || JSON.stringify([previous.status, previous.approvals, previous.requests]) !==
      JSON.stringify([status, approvals, requests]));
    this.live.set(id, { status, approvals, requests, complete, changed, windowed: history.page !== undefined });
    if (complete) this.commit(id, this.begin(), this.entries[id]?.lastActiveAt, history, true);
    else if (!previous && this.entries[id]) {
      // A recent page cannot refresh the older documents in an existing
      // profile view. Let an explicit Files visit reconcile that evidence.
      this.entries[id] = { ...this.entries[id], lastActiveAt: undefined };
    }
  }

  releaseNative(id: string, disconnected = false) {
    const last = this.live.get(id);
    if (!last) return false;
    this.live.delete(id);
    if (!last.windowed) this.invalidate(id);
    return disconnected || last.changed || !last.windowed;
  }

  applyNativeStatus(conversation: ConversationSummary): ConversationSummary {
    const entry = this.live.get(conversation.id);
    return entry ? { ...conversation, status: entry.status,
      ownerActions: { approvals: entry.approvals, requests: entry.requests ?? conversation.ownerActions?.requests } } : conversation;
  }

  /** Whether a conversation needs reading, given the catalog's latest activity time for it. */
  needsRead(id: string, lastActiveAt: number | undefined) {
    if (this.live.get(id)?.complete) return false;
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
  commit(id: string, sequence: number, lastActiveAt: number | undefined, history: ConversationHistory, native = false) {
    if ((!native && this.live.get(id)?.complete) || (this.committed.get(id) ?? 0) > sequence) return false;
    this.committed.set(id, sequence);
    this.entries[id] = { lastActiveAt, history: workspaceEvidence(history) };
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

/** A failed provider startup must never prevent the owner from reading the saved team. */
export async function initializeWorkspace(request: Request): Promise<string | null> {
  try {
    await request<null>(endpoints.initialize, { method: "POST" });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Starter workforce setup could not finish.";
  }
}

/** Reads the saved history of each listed conversation whose last activity is newer than the cached copy.
 * A failed read keeps the last confirmed copy and is returned as a gap, never as "no history". */
export async function readHistories(request: Request, histories: HistoryCache, conversations: ConversationSummary[],
  files?: { employeeId: string; signal: AbortSignal; publish: () => void }) {
  const ordered = [...conversations].sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
  const stale = ordered.filter((c) => (!files || c.employee.id === files.employeeId) && histories.needsRead(c.id, c.lastActiveAt));
  const gaps: string[] = [];
  for (let i = 0; i < stale.length; i += 2) {
    if (files?.signal.aborted) break;
    await Promise.all(stale.slice(i, i + 2).map(async (c) => {
      if (!histories.needsRead(c.id, c.lastActiveAt)) return;
      const sequence = histories.begin();
      try {
        const history = await request<ConversationHistory>(conversationEndpoint(c.id), { signal: files?.signal });
        if (!files?.signal.aborted) histories.commit(c.id, sequence, c.lastActiveAt, history);
      } catch {
        gaps.push(c.id);
      }
    }));
    if (files && !files.signal.aborted) files.publish();
  }
  return gaps;
}

type Team = { activity?: string; employees: EmployeeSummary[] };
type Catalog = Pick<State, "conversations" | "questions" | "activity">;
type ConfirmedCatalog = Pick<Catalog, "conversations" | "questions"> & { revision: string };

async function readCatalog(request: Request, previous?: ConfirmedCatalog): Promise<Catalog> {
  const read = () => request<Catalog & { previous?: string }>(endpoints.conversations,
    previous ? { headers: { "X-AICafe-Revision": previous.revision } } : undefined);
  const result = await read().catch(async error => {
    // One delayed recovery for a transient catalog GET. Never replay a
    // mutation, denied request or rate limit. Preserve the signed revision.
    if (!(error instanceof RequestFailure) || ![502, 503, 504].includes(error.status)) throw error;
    const seconds = Number(error.retryAfter ?? 1);
    if (!Number.isFinite(seconds) || seconds > 10) throw error;
    await new Promise(resolve => setTimeout(resolve, Math.max(1, seconds) * 1000 + Math.random() * 1000));
    return read();
  });
  if (result.previous === undefined) return result;
  const [changed] = result.conversations;
  // Never treat a partial response as the entire list. Keep the previous
  // order, open questions and approvals outside the one verified session.
  if (!previous || result.previous !== previous.revision || !result.activity ||
      result.conversations.length !== 1 || !changed.ownerActions?.requests ||
      result.questions.some(question => question.conversationId !== changed.id))
    throw new Error("The conversation list could not be reconciled.");
  const known = previous.conversations.some(entry => entry.id === changed.id);
  return {
    activity: result.activity,
    conversations: known ? previous.conversations.map(entry => entry.id === changed.id ? changed : entry)
      : [changed, ...previous.conversations],
    questions: [...previous.questions.filter(question => question.conversationId !== changed.id), ...result.questions],
  };
}

/** The business profile is display data: a read that fails never blocks the workspace, and what was read before stays. */
export const readSummary = (request: Request, previous: WorkspaceSummary = { business: null }, init?: RequestInit) =>
  request<WorkspaceSummary>(endpoints.workspace, init).catch(() => previous);

/** Reads the workspace once. A history or routine read that fails keeps the last confirmed value and is
 * reported as a gap instead of as "none". A failed catalog read throws, and the caller keeps the last copy. */
export async function readWorkspace(
  request: Request,
  histories: HistoryCache,
  base?: { workspace: WorkspaceSummary; team: Team; started?: number; previous?: ConfirmedCatalog },
  onRoutines?: (snapshot: Pick<State, "routines" | "routineGaps">) => void,
) {
  const started = base?.started ?? histories.begin();
  const [workspace, team] = await Promise.all([
    base?.workspace ?? readSummary(request),
    base?.team ?? request<Team>(endpoints.employees),
  ]);
  const routines: Record<string, RoutineSummary[]> = {};
  const routineGaps: string[] = [];
  const schedules = Promise.all(team.employees.filter((e) => e.autonomous && (e.state === "active" || e.state === "paused")).map(async (e) => {
    try {
      routines[e.id] = (await request<{ routines: RoutineSummary[] }>(endpoints.employee(e.id) + "/routines")).routines;
    } catch {
      // Preserve the gap; the existing React state retains the last confirmed list.
      routineGaps.push(e.id);
    }
  })).then(() => {
    if (!histories.catalogSuperseded()) onRoutines?.({ routines, routineGaps });
  });
  const [catalog] = await Promise.all([
    readCatalog(request, base?.previous), schedules,
  ]);
  // Only missing native actions or a locally invalidated conversation need saved evidence.
  const invalid = new Set(histories.superseded());
  const historyGaps = await readHistories(request, histories,
    catalog.conversations.filter(c => !c.ownerActions?.requests || invalid.has(c.id)));
  // A read that began before an invalidation committed an older snapshot: it stays superseded until a later read.
  const listed = new Set(catalog.conversations.map((c) => c.id));
  const superseded = histories.superseded().filter((id) => listed.has(id));
  // A catalog read that began before the owner's latest change is not current; the follow-up read is.
  const current = histories.reconcileCatalog(started);
  // The team and the café were read before the conversations. What is held is only as recent as its oldest part: a change
  // in between, such as this week's usage or a paused team, is then read by the next check instead of taken as seen.
  // `activity` stays the newest version known, which an open conversation is told of.
  const revision = [workspace.activity, team.activity].find(older => older && older !== catalog.activity) ?? catalog.activity;
  return {
    business: workspace.business, meeting: workspace.meeting, employees: team.employees, conversations: catalog.conversations.map(c => histories.applyNativeStatus(c)), routines, routineGaps, historyGaps, superseded,
    activity: catalog.activity, revision, questions: catalog.questions ?? [],
    catalog: current ? "confirmed" as const : "refreshing" as const,
  };
}

/** Merge an authorized read into the single workspace projection. Failed reads
 * retain previous confirmed lists, and superseded reads cannot replace them. */
export function mergeRoutineSnapshot(previous: State["routines"], read: Pick<State, "catalog" | "routines" | "routineGaps">): State["routines"] {
  if (read.catalog !== "confirmed") return previous;
  const next = { ...read.routines };
  for (const id of read.routineGaps) if (previous[id]) next[id] = previous[id];
  return next;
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


// A socket subscription can complete before the initial catalog, and again
// while a refresh is running. Compare against the completed read in either case.
export function workspaceProbe(
  load: () => Promise<void>, current: () => { revision: string } | undefined,
  check: () => Promise<string | undefined>, notify: (revision: string) => void,
  visible: () => boolean,
) {
  let startup = true;
  const probe = coalesced(async () => {
    if (startup) {
      startup = false;
      return load();
    }
    if (!visible()) return;
    const previous = current();
    if (previous) {
      const revision = await check();
      if (!visible() || revision === previous.revision) return;
      if (current() !== previous) { void probe(); return; }
      // Do not strand the selected session behind every employee's decisions.
      if (revision) notify(revision);
    }
    await load();
  });
  return probe;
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
    loaded: false, failure: null, startupFailure: null, catalog: "unavailable", historyGaps: [], superseded: [], routineGaps: [], business: null, employees: [], conversations: [], questions: [], routines: {}, histories: {},
  });
  const histories = useRef(new HistoryCache());
  // This describes the outstanding owner request, not a provider execution state.
  const [employeeStatePending, setEmployeeStatePending] = useState<Record<string, "active" | "paused" | undefined>>({});
  const [seen, setSeen] = useState<Record<string, number>>(() => readLocal("aicafe:seen", {}));

  const request = useCallback(async <T,>(path: string, init?: RequestInit & { json?: unknown; answer?: boolean; send?: Account["fetch"] }): Promise<T> => {
    // An answer of the owner's is sent until the app has it.
    const { json: body, answer, send = fetchAuthorized, ...rest } = init ?? {};
    const response = await (answer ? keepSending(send) : send)(path, {
      ...rest,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => null) as { error?: string } | null;
      throw new RequestFailure(response.status, detail?.error ?? "The request could not be completed.", response.headers.get("Retry-After"));
    }
    // Accepted inputs (202) and deletions (204) carry no body.
    const text = await response.text();
    return (text ? JSON.parse(text) : null) as T;
  }, [fetchAuthorized]);

  const startup = useRef<{ attempted: boolean; failure: string | null }>({ attempted: false, failure: null });
  const [recheck, setRecheck] = useState(0);
  const [selectedCheck, setSelectedCheck] = useState(0);
  const selection = useRef<ObservedSelection | undefined>(undefined);
  const unresolved = useRef<ConversationSummary[]>([]);
  useEffect(() => {
    unresolved.current = state.conversations.filter(c => c.status === "in_progress" || c.status === "requires_action");
  }, [state.conversations]);
  const unaffected = useRef<{ revision: string; id: string } | undefined>(undefined);
  const checked = useRef<ConfirmedCatalog | undefined>(undefined);
  const announced = useRef<string | undefined>(undefined);
  const notify = useCallback((revision?: string) => {
    if (announced.current === revision) return;
    announced.current = revision;
    const skip = unaffected.current;
    unaffected.current = undefined;
    if (!skip || skip.revision !== revision || skip.id !== selection.current?.id)
      setSelectedCheck(value => value + 1);
    setRecheck(value => value + 1);
  }, []);
  const opened = useRef(false);
  const summary = useRef<WorkspaceSummary | undefined>(undefined);
  const loadOnce = useCallback(async () => {
    const started = histories.current.begin();
    let confirmedTeam: Team | undefined, newest: string | undefined;
    try {
      // Business profile and employee data are independent of native thread state.
      const [workspace, initialTeam] = await Promise.all([
        readSummary(request, summary.current, startup.current.attempted ? undefined : { headers: { "X-AICafe-Opening": "1" } }),
        request<Team>(endpoints.employees),
      ]);
      summary.current = workspace;
      let team = confirmedTeam = initialTeam;
      setState((s) => ({ ...s, loaded: true, noCafe: false, access: workspace.access ?? s.access, business: workspace.business, meeting: workspace.meeting, recordedQuestions: workspace.recordedQuestions, employees: histories.current.catalogSuperseded() ? s.employees : team.employees }));
      const closed = !!workspace.access && workspace.access.state !== "open";
      if (closed && !team.employees.length) {
        // Nothing to read until the café starts. The regular check asks again, so an approval shows by itself.
        checked.current = undefined;
        setState(s => ({ ...s, failure: null }));
        return;
      }
      if (!startup.current.attempted && !closed) {
        startup.current.attempted = true;
        if (!team.employees.length || team.employees.some((e) => e.state === "provisioning" || (e.state === "active" && e.autonomous && !e.conversationId))) {
          startup.current.failure = await initializeWorkspace(request);
          team = confirmedTeam = await request<Team>(endpoints.employees);
          setState((s) => ({ ...s, employees: histories.current.catalogSuperseded() ? s.employees : team.employees, startupFailure: startup.current.failure }));
        }
      }
      // Explicit refreshes and local mutations need a complete read. Only
      // a notification ahead of a confirmed baseline can use a scoped repair.
      const previous = checked.current && announced.current !== checked.current.revision &&
        !histories.current.catalogSuperseded() ? checked.current : undefined;
      const read = await readWorkspace(request, histories.current, {
        workspace, team, started, previous,
      }, snapshot => {
        setState(s => s.catalog === "unavailable" && !s.failure && !histories.current.catalogSuperseded()
          ? { ...s, ...snapshot } : s);
      });
      checked.current = read.catalog === "confirmed" && read.revision && !read.routineGaps.length && !read.historyGaps.length
        ? { revision: read.revision, conversations: read.conversations, questions: read.questions } : undefined;
      newest = read.activity;
      setState(s => ({ ...s, ...(read.catalog === "confirmed" ? read : { catalog: read.catalog, business: read.business }),
        routines: mergeRoutineSnapshot(s.routines, read), loaded: true, failure: null, startupFailure: startup.current.failure, histories: histories.current.snapshot() }));
    } catch (error) {
      checked.current = undefined;
      if (!opened.current && !confirmedTeam && error instanceof RequestFailure && error.status === 404) {
        setState(s => ({ ...s, loaded: true, noCafe: true, failure: null }));
        return;
      }
      // A provider catalog outage must not hide the independently persisted employee list.
      // The already confirmed employee read does not need repeating just
      // because the independent conversation catalog failed.
      const team = confirmedTeam ?? await request<Team>(endpoints.employees).catch(() => null);
      // Keep the last confirmed copy, but never present it as current.
      setState((s) => ({
        ...s, loaded: true, catalog: s.catalog === "unavailable" ? "unavailable" : "stale",
        startupFailure: startup.current.failure,
        ...(team && !histories.current.catalogSuperseded() ? { employees: team.employees } : {}),
        failure: error instanceof Error ? error.message : "The workspace is unavailable.",
      }));
    } finally {
      // The catalog can capture a newer revision than the probe. Only wake
      // again for that newer baseline or if we lost confirmed coverage.
      notify(checked.current && newest);
    }
  }, [request, notify]);
  // One refresh runs at a time, so an older response can never replace newer state.
  const load = useMemo(() => coalesced(loadOnce), [loadOnce]);
  // Once the café exists the workspace is the owner's screen, whether or not its first read succeeds.
  const openCafe = useCallback(async (cafe: CafeOpening) => {
    await request(endpoints.workspace, { method: "POST", json: cafe });
    opened.current = true;
    setState(s => ({ ...s, loaded: false, noCafe: false }));
    await load();
  }, [request, load]);
  const startCafe = useCallback(async (packageCents: number, code: string) => {
    const { access } = await request<{ access: CafeAccess }>(endpoints.access, { method: "POST", json: { packageCents, code } });
    setState(s => ({ ...s, access }));
    await load();
  }, [request, load]);
  const retryStartup = useCallback(() => {
    if (startup.current.failure) startup.current.attempted = false;
    return load();
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    const visible = () => document.visibilityState === "visible" && !controller.signal.aborted;
    let nextAudit = Date.now() + 120_000;
    let cursor = 0;
    const probe = workspaceProbe(load, () => checked.current,
      async () => {
        const selected = selection.current;
        const previous = checked.current?.revision;
        const verify = selected && (selected.disconnected ||
          (selected.parked && Date.now() - selected.verified >= 120_000));
        // Rotate through known unfinished sessions when a transition may
        // have been lost upstream. At most one metadata read per probe.
        const audit = !verify && Date.now() >= nextAudit && unresolved.current.length
          ? unresolved.current[cursor++ % unresolved.current.length] : undefined;
        if (audit) nextAudit = Date.now() + 120_000;
        const result = await request<{ activity: string; unrelated?: boolean; repair?: boolean;
          observed?: Pick<ConversationSummary, "status" | "lastActiveAt"> }>(
          endpoints.conversations + "?activity", { signal: controller.signal, headers: {
            ...(previous && { "X-AICafe-Revision": previous }),
            ...(audit && { "X-AICafe-Unresolved": audit.id }),
            ...(selected && { "X-AICafe-Selected": selected.id }),
            ...(verify && selected.scope && { "X-AICafe-Verify": selected.scope }),
          } }).catch(() => undefined);
        if (selected && selected === selection.current && visible()) {
          if (result?.unrelated && !verify) unaffected.current = { revision: result.activity, id: selected.id };
          if (verify && result && result.activity === previous) {
            selected.verified = Date.now();
            if (result.repair || !selected.scope) {
              setSelectedCheck(value => value + 1);
              // A missed upstream notification also invalidates Home and the
              // list. Do not block the selected refresh behind enrichment.
              if (result.repair) { setRecheck(value => value + 1); return undefined; }
            }
          }
          // Loss of the ability to check membership must also re-admit the
          // selected view. A failed catalog alone cannot clear its contents.
          if (!result) setSelectedCheck(value => value + 1);
        }
        if (visible() && audit && result?.observed && (audit.status !== result.observed.status ||
          audit.lastActiveAt !== result.observed.lastActiveAt)) {
          if (audit.id === selection.current?.id) setSelectedCheck(value => value + 1);
          setRecheck(value => value + 1);
          return undefined;
        }
        return result?.activity;
      },
      notify, visible);
    void probe();
    const unwatch = account.userId ? account.watchWorkspace?.(account.userId, probe) : undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const offline = () => {
      const selected = selection.current;
      if (selected) { selected.disconnected = true; selected.scope = undefined; }
    };
    let wakeTimer: ReturnType<typeof setTimeout> | undefined;
    const wake = () => {
      clearTimeout(wakeTimer);
      if (visible()) wakeTimer = setTimeout(probe, 0);
    };
    const visibility = () => {
      clearInterval(timer);
      if (visible()) {
        timer = setInterval(probe, 20_000);
        wake();
      }
    };
    if (visible()) timer = setInterval(probe, 20_000);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("offline", offline);
    window.addEventListener("online", wake);
    return () => {
      controller.abort();
      unwatch?.();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", wake);
      clearTimeout(wakeTimer);
    };
  }, [load, request, notify, account.userId, account.watchWorkspace]);

  // Files uses the same history cache. Leaving the employee stops both in-flight
  // requests and later batches. Document gaps never invalidate known owner actions.
  const [filesEmployee, setFilesEmployee] = useState<string | null>(null);
  const [filesRead, setFilesRead] = useState<{ employeeId: string; list: ConversationSummary[]; gaps: string[] } | null>(null);
  const fileRead = useRef<((list: ConversationSummary[]) => void) | null>(null);
  useEffect(() => {
    if (!filesEmployee || state.catalog !== "confirmed") return;
    const controller = new AbortController();
    const { signal } = controller;
    const publish = () => setState(s => ({ ...s, histories: histories.current.snapshot() }));
    // A periodic refresh must not restart a slow download every 20 seconds.
    let latest: ConversationSummary[];
    const loadFiles = coalesced(async () => {
      if (signal.aborted) return;
      const list = latest;
      const gaps = await readHistories(request, histories.current, list, { employeeId: filesEmployee, signal, publish });
      if (!signal.aborted) setFilesRead({ employeeId: filesEmployee, list, gaps });
    });
    fileRead.current = list => { latest = list; void loadFiles(); };
    return () => { controller.abort(); fileRead.current = null; };
  }, [filesEmployee, request, state.catalog]);
  useEffect(() => {
    fileRead.current?.(state.conversations);
  }, [filesEmployee, request, state.catalog, state.conversations]);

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

  /** Share the authorized native session projection with the business overview.
   * Do not restart the catalog or fetch the same conversation on every native state change. */
  const observeNativeHistory = useCallback((id: string, history: ConversationHistory) => {
    histories.current.observeNative(id, history);
    setState(s => ({ ...s, conversations: s.conversations.map(c => histories.current.applyNativeStatus(c)),
      histories: histories.current.snapshot(), historyGaps: history.page?.hasEarlier ? s.historyGaps : s.historyGaps.filter(cid => cid !== id),
      superseded: histories.current.superseded().filter(cid => s.conversations.some(c => c.id === cid)) }));
  }, []);
  const releaseNativeHistory = useCallback((id: string, disconnected = false) => {
    if (!histories.current.releaseNative(id, disconnected)) return;
    // An in-flight list may predate the selected stream's last action. Reuse
    // the existing catalog invalidation and coalesced read on detachment.
    histories.current.invalidateCatalog();
    setState(s => ({ ...s, catalog: s.catalog === "confirmed" ? "refreshing" : s.catalog,
      superseded: histories.current.superseded().filter(cid => s.conversations.some(c => c.id === cid)),
    }));
    void load();
  }, [load]);

  /** An owner answer outside the open native stream requires a fresh saved read. */
  const invalidate = useCallback((id: string) => {
    histories.current.invalidate(id);
    // The action now comes from the native catalog, so a list that began before
    // the accepted answer must not restore that action or assert completeness.
    histories.current.invalidateCatalog();
    setState((s) => ({ ...s, catalog: s.catalog === "confirmed" ? "refreshing" : s.catalog,
      superseded: histories.current.superseded().filter((cid) => s.conversations.some((c) => c.id === cid)) }));
    return load();
  }, [load]);

  /** After the owner changes something, the catalog is refreshing until a read that began afterwards. */
  const changed = useCallback(() => {
    histories.current.invalidateCatalog();
    setState((s) => ({ ...s, catalog: s.catalog === "confirmed" ? "refreshing" : s.catalog }));
    return load();
  }, [load]);

  // Answers the provider accepted, until saved history shows their native results.
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    // A saved result must not retire an acknowledgement while an older
    // native catalog still advertises that exact action.
    if (state.catalog !== "confirmed") return;
    setAcknowledged(current => reconciledAcknowledgements(state, current));
  }, [state.catalog, state.conversations, state.histories, state.historyGaps, state.superseded]);
  // Answers given on this page hide the question's older copies at once; the account records them for every device
  // and the next catalog carries them.
  const [answered, setAnswered] = useState<SettledQuestions>({});
  // A question is scrapped after 12 hours even when nothing else changes.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const tick = setInterval(() => setClock(Date.now()), 60_000); return () => clearInterval(tick); }, []);
  const shownDecisions = useRef<ReadonlySet<string>>(new Set());
  const decisions = useMemo(() => deriveDecisions(state, acknowledged, answered, clock, shownDecisions.current), [state, acknowledged, answered, clock]);
  useEffect(() => { shownDecisions.current = new Set(decisions.actionable.map(pendingKey)); }, [decisions]);
  const pending = decisions.actionable;
  const routinesOf = useCallback((employeeId: string) => routineView(state, employeeId), [state]);

  // What the owner answered on a card, by the card's key. It is kept here because an answer goes on being sent while they
  // look at another page, where the same card must not ask again.
  const [answers, setAnswers] = useState<ReadonlyMap<string, CardAnswer>>(new Map());
  /** When the last answer was saved: what was read before then can still ask what it answered. */
  const [answeredAt, setAnsweredAt] = useState(0);
  const markAnswer = useCallback((key: string, change: Partial<CardAnswer> | null, start = false) => {
    if (change?.saved) setAnsweredAt(change.saved);
    setAnswers(current => {
      const known = current.get(key);
      if (!known && !(start && change)) return current;
      const next = new Map(current);
      if (change) next.set(key, start ? change : { ...known, ...change });
      else next.delete(key);
      return next;
    });
  }, []);
  /** The provider accepted an answer, wherever it was given: the item stops waiting on every page at once, and saved
   * history confirms it on the next read. */
  const acknowledge = useCallback((item: AnsweredItem, employeeId: string | undefined) => {
    const { conversationId } = item;
    setAcknowledged(current => new Set(current).add(item.kind === "prompt" ? nativePromptKey(conversationId, item.call.turn_id, item.call.call_id) : pendingKey({ ...item, employeeId: "" })));
    if (item.kind !== "prompt" || !employeeId || item.call.arguments === undefined) return;
    const key = questionKey(employeeId, item.call.arguments), at = Date.now();
    const same = state.questions.find(q => q.conversationId === conversationId && q.callId === item.call.call_id)?.same;
    setAnswered(current => ({ ...current, [key]: at, ...(same ? { [same]: at } : {}) }));
  }, [state.questions]);

  // The server checks every answer against the live session, so one can be given while the lists here are still being read.
  // Refused, the lists are read first: a decision that no longer waits is gone, any other comes back as it stands now.
  /** Answers a `prompt_user` call outside its conversation (Home), as the call's native tool result. */
  const respond = useCallback(async (conversationId: string, call: { call_id: string; turn_id: string; arguments?: unknown }, output: unknown) => {
    const response = await postNativeToolResult(fetchAuthorized, conversationEndpoint(conversationId), call.call_id, call, output);
    if (!response.ok) {
      await invalidate(conversationId);
      throw new Error((await response.json().catch(() => null) as { error?: string } | null)?.error ?? "Your answer was not confirmed. Try again.");
    }
    acknowledge({ kind: "prompt", conversationId, call }, state.conversations.find(c => c.id === conversationId)?.employee.id);
    void invalidate(conversationId);
  }, [invalidate, fetchAuthorized, state.conversations, acknowledge]);

  /** Answers a waiting approval outside its conversation, and says what came of it. */
  const decide = useCallback(async (conversationId: string, approval: ConversationApproval, response: { approved?: boolean; reason?: string; text?: string }) => {
    const result = await postApproval(fetchAuthorized, conversationEndpoint(conversationId), approval.id, response)
      .catch(async (error: unknown) => { await invalidate(conversationId); throw error; });
    acknowledge({ kind: "approval", conversationId, approval }, undefined);
    void invalidate(conversationId);
    return result;
  }, [invalidate, fetchAuthorized, acknowledge]);
  /** The café computer as one conversation's waiting request sees it. A choice that ends the request takes it off the list. */
  const computer = useCallback(async (conversationId: string, approval: ConversationApproval, action: Record<string, unknown>, callId?: string, signal?: AbortSignal) => {
    const result = await postComputer(fetchAuthorized, conversationEndpoint(conversationId), action, callId, signal)
      .catch(async (error: unknown) => { if (answersComputer(action)) await invalidate(conversationId); throw error; });
    if (endedRequest(result)) {
      acknowledge({ kind: "approval", conversationId, approval }, undefined);
      // The same sign-in answered these too.
      for (const { session, turnId, callId: call } of (result as { also?: SameSignIn[] }).also ?? [])
        acknowledge({ kind: "approval", conversationId: session, approval: { id: "desktop:" + call, turnId } as ConversationApproval }, undefined);
      void invalidate(conversationId);
    }
    return result;
  }, [fetchAuthorized, invalidate, acknowledge]);
  /** An answer the owner gives in the open conversation. Its own stream shows the conversation what came of it; every other
   * page treats it as one given there: gone once tapped, and back only when it was refused. */
  const answeredInChat = useCallback((chat: { id: string; employee: EmployeeSummary }, history: ConversationHistory, request: string, sending: Promise<boolean>) => {
    const item = pendingItems(chat.id, chat.employee.id, history).find(p => (p.kind === "prompt" ? "prompt:" + p.call.call_id : p.approval.id) === request);
    const key = item && pendingKey(item);
    if (key) markAnswer(key, { to: chat.employee.name, left: true, plans: plansAskedIn(item) }, true);
    const late = setTimeout(() => { if (key) markAnswer(key, { late: true }); }, lateAfter);
    sending.then(ended => {
      if (key) markAnswer(key, ended ? { saved: Date.now() } : null);
      if (item && ended) acknowledge(item, chat.employee.id);
      if (isActionId(request)) void changed();
    }, (error: unknown) => { if (key) markAnswer(key, { returned: error instanceof Error ? error.message : String(error) }); }).finally(() => clearTimeout(late));
  }, [markAnswer, acknowledge, changed]);

  const remind = useCallback(async (calls: ReminderClaim[]) => {
    const response = await fetchAuthorized(conversationEndpoint("question-reminders"), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(calls),
    }).catch(() => null);
    if (!response?.ok) return undefined;
    const claimed = (await response.json().catch(() => null) as { claimed?: unknown } | null)?.claimed;
    return typeof claimed === "number" ? claimed : undefined;
  }, [fetchAuthorized]);

  const creating = useRef(new Map<string, string>());
  /** `carry` takes the first answer, which arrives on the request that starts the chat. Without it the chat is only started. */
  const startConversation = useCallback(async (employeeId: string, input: ConversationInput["content"], files?: File[], carry?: (id: string, answer: Answer) => void) => {
    // The same composer submission reuses its request ID, so a retried start creates one conversation.
    const signature = employeeId + "\0" + JSON.stringify([false, input]);
    const requestId = creating.current.get(signature) ?? crypto.randomUUID();
    creating.current.set(signature, requestId);
    const words = input.map((part) => part.type === "input_text" ? part.text : "").join(" ").replace(/\s+/g, " ").trim();
    const summary = words || "Shared an image";
    const title = summary.length > 60 ? summary.slice(0, 57).trimEnd() + "…" : summary;
    const message = { requestId, title, input };
    const json = JSON.stringify(message);
    let body: FormData | undefined;
    if (files?.length) {
      if (new TextEncoder().encode(json).length + files.reduce((size, file) => size + file.size, 0) > 4_000_000) throw new RequestFailure(413, "Combined attachments and message are limited to 4 MB.");
      body = new FormData(); body.set("message", json);
      for (const file of files) body.append("files", file);
    }
    let answer: Answer | undefined;
    const created = await request<{ id: string }>(endpoints.employee(employeeId) + "/conversations", {
      method: "POST", ...(body ? { body } : { json: message }), ...(carry ? { send: onOneConnection(fetchAuthorized, line => { answer = line; }) } : {}),
    });
    if (answer) carry?.(created.id, answer);
    creating.current.delete(signature);
    // Native creation is confirmed. Do not make Assistant UI wait for
    // unrelated routine/history reads before opening this exact session.
    void changed();
    return created.id;
  }, [changed, request, fetchAuthorized]);

  // Native exclusive Web Lock spans the request AND confirmed projection, not
  // the unrelated catalog refresh. No competing writes, deferred intent, or
  // custom mutation queue. Server authorization/transactions remain authoritative.
  const mutate = useCallback(async <T,>(employeeId: string, path: string, init: RequestInit & { json?: unknown }, onConfirmed: (result: T) => void, pendingState?: "active" | "paused") => {
    if (!navigator.locks) throw new Error("Use a current browser over a secure connection to change employee settings.");
    return navigator.locks.request("aicafe:employee:" + employeeId, { ifAvailable: true }, async lock => {
      if (!lock) throw new Error("An employee update is already in progress. Try again when it finishes.");
      if (pendingState) setEmployeeStatePending(s => ({ ...s, [employeeId]: pendingState }));
      try {
        const result = await request<T>(path, init);
        void changed();
        onConfirmed(result);
        return result;
      } finally {
        if (pendingState) setEmployeeStatePending(s => ({ ...s, [employeeId]: undefined }));
      }
    });
  }, [changed, request]);

  const saveEmployee = useCallback((id: string, path: string, init: RequestInit & { json?: unknown }, pendingState?: "active" | "paused") =>
    mutate<EmployeeSummary>(id, path, init, employee => {
      setState(s => ({ ...s, employees: s.employees.some(e => e.id === employee.id)
        ? s.employees.map(e => e.id === employee.id ? employee : e)
        : path === endpoints.employees && init.method === "POST" ? [...s.employees, employee] : s.employees,
        conversations: s.conversations.map(c => c.employee.id === employee.id
          ? { ...c, employee: { id: employee.id, name: employee.name, role: employee.role } } : c) }));
    }, pendingState), [mutate]);

  const removeEmployee = useCallback((id: string) =>
    mutate<null>(id, endpoints.employee(id), { method: "DELETE" }, () => {
      setState(s => ({ ...s, employees: s.employees.filter(e => e.id !== id),
        conversations: s.conversations.filter(c => c.employee.id !== id),
        routines: Object.fromEntries(Object.entries(s.routines).filter(([employeeId]) => employeeId !== id)) }));
    }), [mutate]);

  const changeRoutine = useCallback((employeeId: string, routineId: string, init: RequestInit & { json?: unknown }) =>
    mutate<RoutineSummary | null>(employeeId, endpoints.employee(employeeId) + "/routines/" + encodeURIComponent(routineId), init, result => {
      setState(s => {
        if (!s.employees.some(e => e.id === employeeId)) return s;
        const current = s.routines[employeeId] ?? [];
        const next = result ? current.some(r => r.id === routineId)
          ? current.map(r => r.id === routineId ? result : r) : [...current, result]
          : current.filter(r => r.id !== routineId);
        return { ...s, routines: { ...s.routines, [employeeId]: next } };
      });
    }), [mutate]);

  // Both employee controls consume the same confirmed employee response.
  const changeEmployeeState = useCallback((id: string, state: "active" | "paused") =>
    saveEmployee(id, endpoints.employee(id) + "/state", { method: "POST", json: { state } }, state), [saveEmployee]);

  const employeeMood = useCallback((employee: EmployeeSummary, openThread?: { employeeId: string; running: boolean; awaitingReply: boolean }): AvatarState => {
    if (employee.state === "paused") return "paused";
    if (pending.some((p) => p.employeeId === employee.id)) return "needs";
    if (openThread?.employeeId === employee.id && openThread.running && openThread.awaitingReply) return "thinking";
    if (state.conversations.some((c) => c.employee.id === employee.id && (c.status === "in_progress" || c.status === "requires_action"))) return "working";
    return "idle";
  }, [pending, state.conversations]);

  /** A stable label: standing work is named by its opening finding. */
  const titleOf = useCallback((c: ConversationSummary) => {
    if (c.kind !== "work") return c.title ?? "Conversation";
    const items = state.histories[c.id]?.history.items ?? [];
    const handover = handoverTurns(items);
    for (const item of items) {
      const title = workFindingTitle(item, handover);
      if (title) return title;
    }
    return c.title ?? "Standing work";
  }, [state.histories]);

  // Routines and gaps are exposed only with their certainty, so no surface can mistake unknown for empty.
  const recordedQuestions = state.catalog === "unavailable" && !state.failure && !state.startupFailure
    ? state.recordedQuestions?.filter(q => state.employees.some(e => e.id === q.employeeId && e.state === "active")) ?? [] : [];
  const { routines: _routines, historyGaps: _historyGaps, superseded: _superseded, routineGaps: _routineGaps, ...visible } = state;
  return {
    ...visible, recordedQuestions, recheck, selection, selectedCheck, decisions, pending, routinesOf, seen, markSeen, titleOf, invalidate, observeNativeHistory, releaseNativeHistory, respond, decide, computer, answeredInChat, answers, answeredAt, markAnswer, remind, startConversation, employeeMood,
    setFilesEmployee,
    loadingFiles: (id: string) => !state.failure && (state.catalog !== "confirmed"
      || filesRead?.employeeId !== id || filesRead.list !== state.conversations),
    historyAvailable: (c: ConversationSummary) => state.catalog === "confirmed" && !!state.histories[c.id]
      && !state.superseded.includes(c.id) && (!histories.current.needsRead(c.id, c.lastActiveAt)
        || (c.lastActiveAt == null && filesRead?.employeeId === c.employee.id && filesRead.list === state.conversations && !filesRead.gaps.includes(c.id))),
    refresh: load, openCafe, startCafe, retryStartup, refreshCatalog: changed, request, mutate, saveEmployee, removeEmployee, changeRoutine, changeEmployeeState, employeeStatePending,
    templates: () => request<{ templates: EmployeeTemplate[] }>(endpoints.templates),
    lessons: (employeeId: string) => request<{ lessons: LessonSummary[]; missed: { sessionId: string; at: number }[] }>(endpoints.employee(employeeId) + "/lessons"),
    setAppearance: (employeeId: string, appearance: EmployeeAppearance) =>
      saveEmployee(employeeId, endpoints.employee(employeeId) + "/appearance", { method: "PATCH", json: appearance }),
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

/** Human description of a native routine schedule, on the café's clock. */
export function describeSchedule(routine: Pick<RoutineSummary, "type" | "expression" | "run_at" | "timezone">, timeZone?: string | null) {
  if (routine.type === "once") {
    return routine.run_at ? "Once, " + cafeWords(routine.run_at * 1000, timeZone, { weekday: "short", hour: "numeric", minute: "2-digit", day: "numeric", month: "short" }) : "Once";
  }
  const parts = (routine.expression ?? "").trim().split(/\s+/);
  if (parts.length !== 5) return routine.expression ?? "Recurring";
  const [minute, hour, dom, month, dow] = parts;
  const time = /^\d+$/.test(hour) && /^\d+$/.test(minute)
    ? timeWords(Number(hour), Number(minute), routine.timezone ?? timeZone)
    : null;
  const days = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
  const dayText = dow === "*" ? null : dow === "1-5" ? "Weekdays" : dow.split(",").every((d) => /^[0-6]$/.test(d))
    ? dow.split(",").map((d) => days[Number(d)]).join(" and ") : null;
  if (dom === "*" && month === "*" && time) {
    if (!dayText && dow === "*") return "Every day at " + time;
    if (dayText) return `${dayText} at ${time}`;
  }
  // Words only when they carry every field; otherwise the exact expression, so no restriction is hidden.
  if (minute === "0" && hour === "*" && dom === "*" && month === "*") {
    if (dow === "*") return "Every hour";
    if (dayText) return "Every hour, " + dayText.toLowerCase();
  }
  return routine.expression ?? "Recurring";
}
