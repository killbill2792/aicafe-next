"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ownerInteractionPrefix, type ConversationHistory, type ConversationItem, type OwnerInteraction } from "../application/conversation-contract";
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

/** A presented component that still waits for the owner. */
export type PendingItem = {
  conversationId: string;
  employeeId: string;
  item: Extract<ConversationItem, { type: "presentation" }>;
};

type HistoryEntry = { lastActiveAt?: number; history: ConversationHistory };

type State = {
  loaded: boolean;
  failure: string | null;
  /** Conversations whose saved history couldn't be read on the latest refresh. */
  historyGaps: string[];
  /** Employees whose routines couldn't be read on the latest refresh; their last confirmed routines are kept. */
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

/** How the owner answered each decision in a history, keyed by presentation ID.
 * A typed interaction answers its own decision. Decision cards invite the owner to answer in the chat
 * instead, so a plain owner message answers every decision still open before it; the employee reads
 * that message natively and presents a new decision if it still needs one. */
export function answeredInteractions(history: ConversationHistory | undefined) {
  const answered = new Map<string, OwnerInteraction>();
  const open: Array<{ id: string; component: string }> = [];
  for (const item of history?.items ?? []) {
    if (item.type === "presentation") {
      if (actionableDecision(item.content.component, item.content.props)) open.push({ id: item.id, component: item.content.component });
      continue;
    }
    if (item.type !== "message" || item.role !== "user") continue;
    for (const part of item.content) {
      if (part.type !== "input_text") continue;
      const interaction = parseOwnerInteraction(part.text);
      if (interaction) {
        answered.set(interaction.presentation, interaction);
      } else if (part.text.trim()) {
        for (const decision of open) {
          if (!answered.has(decision.id)) {
            answered.set(decision.id, { presentation: decision.id, component: decision.component, action: "reply", label: "Answered in chat" });
          }
        }
      }
    }
  }
  return answered;
}

export function pendingItems(conversationId: string, employeeId: string, history: ConversationHistory | undefined): PendingItem[] {
  const answered = answeredInteractions(history);
  return (history?.items ?? []).flatMap((item) =>
    item.type === "presentation" && actionableDecision(item.content.component, item.content.props) && !answered.has(item.id)
      ? [{ conversationId, employeeId, item }] : []);
}

type Request = <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;

/** A paused employee can't receive an answer, so their decisions wait separately and never block the others. */
export function splitPending(all: PendingItem[], employees: Pick<EmployeeSummary, "id" | "state">[]) {
  const active = new Set(employees.filter((e) => e.state === "active").map((e) => e.id));
  return { pending: all.filter((p) => active.has(p.employeeId)), pausedPending: all.filter((p) => !active.has(p.employeeId)) };
}

/** Reads the workspace once. Saved histories and confirmed routines are caches updated in place:
 * a read that fails keeps the last confirmed value and is reported as a gap instead of as "none". */
export async function readWorkspace(
  request: Request,
  histories: Record<string, HistoryEntry>,
  confirmedRoutines: Record<string, RoutineSummary[]>,
) {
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
  const stale = ordered.filter((c) => !histories[c.id] || c.lastActiveAt == null || histories[c.id].lastActiveAt !== c.lastActiveAt);
  const historyGaps: string[] = [];
  for (let i = 0; i < stale.length; i += 4) {
    await Promise.all(stale.slice(i, i + 4).map(async (c) => {
      try {
        histories[c.id] = { lastActiveAt: c.lastActiveAt, history: await request<ConversationHistory>(conversationEndpoint(c.id)) };
      } catch {
        // Keep the last confirmed history and report the gap, so nothing claims there are no decisions.
        historyGaps.push(c.id);
      }
    }));
  }
  return { business: workspace.business, employees: team.employees, conversations: catalog.conversations, routines, routineGaps, historyGaps };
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
    loaded: false, failure: null, historyGaps: [], routineGaps: [], business: null, employees: [], conversations: [], routines: {}, histories: {},
  });
  const histories = useRef<Record<string, HistoryEntry>>({});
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
      setState({ loaded: true, failure: null, ...read, histories: { ...histories.current } });
    } catch (error) {
      setState((s) => ({ ...s, loaded: true, failure: error instanceof Error ? error.message : "The workspace is unavailable." }));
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

  // A first visit treats existing conversations as already seen.
  useEffect(() => {
    if (!state.loaded || readLocal<Record<string, number> | null>("aicafe:seen", null)) return;
    const initial = Object.fromEntries(state.conversations.map((c) => [c.id, c.lastActiveAt ?? 0]));
    writeLocal("aicafe:seen", initial);
    setSeen(initial);
  }, [state.loaded, state.conversations]);

  const markSeen = useCallback((conversation: ConversationSummary) => {
    setSeen((current) => {
      const next = { ...current, [conversation.id]: conversation.lastActiveAt ?? Math.floor(Date.now() / 1000) };
      writeLocal("aicafe:seen", next);
      return next;
    });
  }, []);

  const recordHistory = useCallback((id: string, history: ConversationHistory) => {
    const existing = histories.current[id];
    histories.current[id] = { lastActiveAt: existing?.lastActiveAt, history };
    setState((s) => ({ ...s, histories: { ...s.histories, [id]: histories.current[id] } }));
  }, []);

  const flash = useCallback((employeeId: string) => {
    setFlashes((f) => ({ ...f, [employeeId]: Date.now() }));
    setTimeout(() => setFlashes((f) => {
      const next = { ...f };
      delete next[employeeId];
      return next;
    }), 3600);
  }, []);

  const allPending = useMemo(() => state.conversations.flatMap((c) =>
    pendingItems(c.id, c.employee.id, state.histories[c.id]?.history)), [state.conversations, state.histories]);
  const { pending, pausedPending } = useMemo(() => splitPending(allPending, state.employees), [allPending, state.employees]);

  const respond = useCallback(async (conversationId: string, interaction: OwnerInteraction) => {
    await submitConversationInput(fetchAuthorized, conversationEndpoint(conversationId), [{
      type: "input_text", text: ownerInteractionPrefix + JSON.stringify(interaction),
    // The native idempotency key survives a reload, so retrying an unconfirmed answer can't submit it twice.
    }], window.sessionStorage);
    const conversation = state.conversations.find((c) => c.id === conversationId);
    if (conversation) flash(conversation.employee.id);
    const entry = histories.current[conversationId];
    if (entry) {
      // Show the answer at once; the next refresh replaces it with saved history.
      recordHistory(conversationId, {
        ...entry.history,
        items: [...entry.history.items, {
          type: "message", id: "local-" + interaction.presentation, turn_id: "local", role: "user", status: "completed", phase: null,
          content: [{ type: "input_text", text: ownerInteractionPrefix + JSON.stringify(interaction) }],
        }],
      });
    }
  }, [fetchAuthorized, flash, recordHistory, state.conversations]);

  const creating = useRef(new Map<string, string>());
  const startConversation = useCallback(async (employeeId: string, input: string) => {
    const signature = employeeId + "\0" + input;
    const requestId = creating.current.get(signature) ?? crypto.randomUUID();
    creating.current.set(signature, requestId);
    const title = input.length > 60 ? input.slice(0, 57).trimEnd() + "…" : input;
    const created = await request<{ id: string }>(endpoints.employee(employeeId) + "/conversations", {
      method: "POST", json: { requestId, title, input },
    });
    creating.current.delete(signature);
    await load();
    return created.id;
  }, [load, request]);

  const mutate = useCallback(async <T,>(path: string, init: RequestInit & { json?: unknown }) => {
    const result = await request<T>(path, init);
    await load();
    return result;
  }, [load, request]);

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

  return {
    ...state, pending, pausedPending, seen, markSeen, titleOf, recordHistory, flash, respond, startConversation, employeeMood,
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
