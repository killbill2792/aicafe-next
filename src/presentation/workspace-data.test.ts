import { expect, it, onTestFinished, vi } from "vitest";
import { authorizedFetch } from "../../app/session";
import { openOwnerRequests, type ConversationHistory } from "../application/conversation-contract";
import {
  RequestFailure, readSummary, HistoryCache, LiveReconciler, coalesced, workspaceProbe, dueReminders, questionKey, questionReminders, decisionCoverage, decisionSummary, deriveDecisions, describeSchedule, pendingItems, pendingKey, oneSignIn, readHistories, readWorkspace, routineView, initializeWorkspace, mergeRoutineSnapshot, reconciledAcknowledgements, workspaceEvidence,
  type Decisions, type PendingItem,
} from "./workspace-data";
import type { RoutineSummary } from "../application/workspace-contract";
import { defaultKind, resolveLook } from "./avatar";
import { endedRequest } from "./managed-conversation-adapter";
import { relativeTime, timeGroup } from "./ui";

// An unanswered, completed prompt is actionable while its native turn is active.
// Catalog times are recent: an owner question older than 12 hours is scrapped (docs/owner-requests.md).
const recent = Math.floor(Date.now() / 1000);
const displayedCallId = (pending: ReturnType<typeof pendingItems>[number]) => pending.kind === "approval" ? "approval:" + pending.approval.id : pending.call.call_id;
const question = { _type: "Card", title: "Approve the order?", children: [{ _type: "Button", label: "Approve", _action: { type: "approve" } }] };
const decision = (id: string, result?: unknown) => ({
  type: "function_call" as const, id, call_id: id, turn_id: "t1", name: "prompt_user" as const, arguments: question, status: "completed" as const,
  ...(result === undefined ? {} : { output: result }),
});
const shown = (id: string) => ({ type: "mcp_call" as const, id, server_label: "aicafe", turn_id: "t1", name: "present" as const, arguments: question, status: "completed" as const, output: "Shown to the owner." });

it("derives decisions that still wait for the owner from saved history", () => {
  const history: ConversationHistory = { status: "in_progress", activeTurnId: "t1", artifacts: [], items: [decision("p1"), shown("p2"), decision("p3", { type: "approve" })] };
  expect(pendingItems("c1", "e1", history).map(displayedCallId)).toEqual(["p1"]);
  expect(pendingItems("c1", "e1", undefined)).toEqual([]);
});

it("describes native routine schedules in plain language", () => {
  const base = { id: "a", name: "Check", status: "active" as const, created_at: 0 };
  expect(describeSchedule({ ...base, type: "periodic", expression: "40 6 * * *" })).toMatch(/^Every day at 6:40/);
  expect(describeSchedule({ ...base, type: "periodic", expression: "0 15 * * 1,4" })).toMatch(/^Mondays and Thursdays at 3:00/);
  expect(describeSchedule({ ...base, type: "periodic", expression: "0 9 * * 1-5" })).toMatch(/^Weekdays at 9:00/);
  expect(describeSchedule({ ...base, type: "periodic", expression: "*/15 2 1 * *" })).toBe("*/15 2 1 * *");
  expect(describeSchedule({ ...base, type: "periodic", expression: "0 * * * *" })).toBe("Every hour");
  expect(describeSchedule({ ...base, type: "periodic", expression: "0 * * * 1-5" })).toBe("Every hour, weekdays");
  expect(describeSchedule({ ...base, type: "periodic", expression: "0 * 1 * *" })).toBe("0 * 1 * *");
});

it("shows the reader's own time beside a chat and the café's for a routine, which then names its zone", () => {
  // 7:28 PM on Sunday, December 27 at the café in California. In Tokyo it is 12:28 PM on Monday.
  const now = "2026-12-28T03:28:00.000Z", pacific = "America/Los_Angeles", seconds = Date.parse(now) / 1000;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  const device = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
  onTestFinished(() => { vi.useRealTimers(); device.mockRestore(); });
  const read = (timeZone: string) => {
    device.mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);
    return [relativeTime(seconds), relativeTime(seconds - 13 * 3600), describeSchedule({ type: "once", run_at: seconds }, pacific),
      describeSchedule({ type: "periodic", expression: "40 6 * * *", timezone: pacific })];
  };
  expect(read(pacific)).toEqual(["7:28 PM", "6:28 AM", "Once, Sun, Dec 27, 7:28 PM", "Every day at 6:40 AM"]);
  expect(read("Asia/Tokyo")).toEqual(["12:28 PM", "Yesterday", "Once, Sun, Dec 27, 7:28 PM PST", "Every day at 6:40 AM PST"]);
  expect(timeGroup(seconds - 13 * 3600)).toBe("Yesterday");
});

it("gives every employee a stable default look and honours the owner's choice", () => {
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  expect(defaultKind(id)).toBe(defaultKind(id));
  expect(resolveLook(id, {}, "ceramic").kind.family).toBe("ceramic");
  expect(resolveLook(id, { kind: "bean", color: null }).accent).toBe("#5B3726");
  expect(resolveLook(id, { kind: "bean", color: "#12A5C9" })).toMatchObject({ fill: "#12A5C9", custom: true });
  expect(resolveLook(id, { kind: "unknown-kind" }).kindId).toBe(defaultKind(id));
});

const said = (id: string, text: string) => ({
  type: "message" as const, id, turn_id: "t2", role: "user" as const, status: "completed" as const, phase: null,
  content: [{ type: "input_text" as const, text }],
});
const historyOf = (...items: ConversationHistory["items"]): ConversationHistory => ({ status: "in_progress", activeTurnId: "t1", artifacts: [], items });
const open = (history: ConversationHistory) => pendingItems("conv", "e1", history).map(displayedCallId);

const colleague = (id: string) => said(id, "AI Cafe colleague message (not owner authorization):\n{}");
const chat = (...items: ConversationHistory["items"]): ConversationHistory => ({ ...historyOf(...items), kind: "conversation" });

it("reads saved history when the catalog could not bound a conversation's open requests", () => {
  const c = { id: "c1", employee: { id: "e1" }, ownerActions: { approvals: [] } };
  const state = { catalog: "confirmed" as const, historyGaps: [], superseded: [], conversations: [c] as never[], employees, histories: {} };
  expect(deriveDecisions(state).unchecked).toEqual(["c1"]);
  const saved = { ...state, histories: { c1: { history: historyOf(decision("old-request")) } } };
  expect(deriveDecisions(saved).actionable.map(displayedCallId)).toEqual(["old-request"]);
  expect(deriveDecisions(saved).unchecked).toEqual([]);
});

it("keeps owner requests open after their turn ends and while colleagues write", () => {
  const ended = { ...chat(decision("supplier"), decision("campaign"), colleague("c1")), status: "idle" as const, activeTurnId: undefined };
  expect(open(ended)).toEqual(["supplier", "campaign"]);
});

it("closes owner requests only when the owner writes again in that conversation", () => {
  expect(open(chat(decision("supplier"), said("u1", "Actually, use the usual supplier.")))).toEqual([]);
  expect(open(chat(said("u1", "Earlier message"), decision("supplier")))).toEqual(["supplier"]);
  // A work session has no owner chat to supersede its requests.
  expect(open({ ...historyOf(decision("supplier"), said("u1", "Standing work")), kind: "work" })).toEqual(["supplier"]);
});

it("settles a decision only with its own native result", () => {
  const history = historyOf(decision("supplier"), decision("campaign"), said("u1", "Go with the cheaper supplier."));
  expect(open(history)).toEqual(["supplier", "campaign"]);
  expect(open(historyOf(decision("supplier", { type: "approve" }), decision("campaign")))).toEqual(["campaign"]);
});

const employees = [{ id: "e1", state: "active" }, { id: "e2", state: "paused" }] as never[];
const conversations = [
  { id: "c1", employee: { id: "e1" } }, { id: "c2", employee: { id: "e2" } },
] as never[];
const histories = { c1: { history: historyOf(decision("a")) }, c2: { history: historyOf(decision("b")) } };

it("lists a paused employee's decisions without letting them block actionable ones", () => {
  const decisions = deriveDecisions({ catalog: "confirmed", historyGaps: [], superseded: [], conversations, employees, histories });
  expect(decisions.actionable.map(displayedCallId)).toEqual(["a"]);
  expect(decisions.paused.map(displayedCallId)).toEqual(["b"]);
  expect(decisions.complete).toBe(true);
});

it("keeps saved decisions visible, and never as complete, while their conversations are unchecked or superseded", () => {
  const state = { catalog: "confirmed" as const, conversations, employees, histories };
  for (const status of [
    { historyGaps: ["c1"], superseded: [] },
    { historyGaps: [], superseded: ["c1"] },
  ]) {
    const decisions = deriveDecisions({ ...state, ...status });
    expect(decisions.actionable.map(displayedCallId)).toContain("a");
    expect(decisions.complete).toBe(false);
  }
  const current = deriveDecisions({ ...state, historyGaps: ["other"], superseded: [] });
  expect([...current.unchecked, ...current.reconciling]).not.toContain("c1");
});

it("never reports that nothing is waiting unless every source was confirmed", () => {
  const none: Decisions = { actionable: [], paused: [], complete: true, unchecked: [], reconciling: [] };
  expect(decisionSummary(none, "confirmed", 2, 0)).toEqual({ kind: "clear" });
  expect(decisionSummary(none, "confirmed", 0, 0)).toEqual({ kind: "no-team" });
  // First load failed: nothing is known, including whether there is a team.
  expect(decisionSummary({ ...none, complete: false }, "unavailable", 0, 0)).toEqual({ kind: "unknown" });
  // The whole workspace failed after an earlier success: the last copy is not current.
  const stale = deriveDecisions({ catalog: "stale", historyGaps: [], superseded: [], conversations: [], employees, histories: {} });
  expect(decisionSummary(stale, "stale", 1, 0)).toEqual({ kind: "incomplete" });
  // A partial failure: one conversation couldn't be read.
  const partial = deriveDecisions({ catalog: "confirmed", historyGaps: ["c3"], superseded: [], conversations: [], employees, histories: {} });
  expect(decisionSummary(partial, "confirmed", 1, 0)).toEqual({ kind: "incomplete" });
  // Known decisions still show while others couldn't be checked, flagged as possibly incomplete.
  const some = deriveDecisions({ catalog: "confirmed", historyGaps: ["c3"], superseded: [], conversations, employees, histories });
  expect(decisionSummary(some, "confirmed", 1, 0)).toEqual({ kind: "waiting", count: 1, coverage: "incomplete" });
  // Plans waiting for a yes are decisions too, and are checked like every other source.
  expect(decisionSummary(none, "confirmed", 1, 2)).toEqual({ kind: "waiting", count: 2, coverage: "complete" });
  expect(decisionSummary(none, "confirmed", 1, null)).toEqual({ kind: "incomplete" });
  expect(decisionSummary(none, "confirmed", 1, undefined)).toEqual({ kind: "refreshing" });
  expect(decisionSummary({ ...none, paused: some.actionable }, "confirmed", 1, 1)).toEqual({ kind: "waiting", count: 1, coverage: "complete" });
});

const routine = { id: "r1", name: "Morning check", status: "active" } as unknown as RoutineSummary;
function fixture() {
  let fail = false;
  let duringHistory: (() => void) | undefined;
  const request = async <T,>(path: string): Promise<T> => {
    if (path.endsWith("/workspace")) return { business: null } as T;
    if (path.endsWith("/routines")) { if (fail) throw new Error("provider unavailable"); return { routines: [routine] } as T; }
    if (path.includes("managed-conversations/")) {
      duringHistory?.();
      if (fail) throw new Error("provider unavailable");
      return historyOf(decision("polled")) as T;
    }
    if (path.includes("managed-conversations")) return { conversations: [{ id: "c1", employee: { id: "e1" }, lastActiveAt: fail ? recent + 1 : recent }] } as T;
    return { employees: [{ id: "e1", autonomous: true, state: "active" }] } as T;
  };
  return { request: request as never, fail: (value: boolean) => { fail = value; }, during: (run?: () => void) => { duringHistory = run; } };
}

it("merges one verified catalog change without dropping another employee's decisions", async () => {
  const entry = (id: string) => ({ id, kind: "conversation" as const, employee: { id: "e1", name: "Maya", role: "Operations" },
    ownerActions: { approvals: [], requests: [decision(id)] } });
  const record = (conversationId: string) => ({ conversationId, callId: conversationId, key: conversationId, askedAt: 10, reminders: 0 });
  const previous = { revision: "before", conversations: [entry("open"), entry("other")],
    questions: [record("open"), record("other")] };
  const changed = { ...entry("other"), title: "Delivered", ownerActions: { approvals: [], requests: [] } };
  const result = { previous: "before", activity: "after", conversations: [changed], questions: [] };
  const request = async <T,>(path: string, init?: RequestInit) => {
    expect(path).toBe("/api/managed-conversations");
    expect(init?.headers).toEqual({ "X-AICafe-Revision": "before" });
    return result as T;
  };
  const read = () => readWorkspace(request, new HistoryCache(), {
    workspace: { business: null }, team: { employees: [] }, previous,
  });
  expect(await read()).toMatchObject({ catalog: "confirmed", activity: "after",
    conversations: [previous.conversations[0], changed], questions: [record("open")] });
  expect(previous.conversations[1].ownerActions.requests).toHaveLength(1);
  result.previous = "older";
  await expect(read()).rejects.toThrow("could not be reconciled");
  result.previous = "before";
  result.conversations = [];
  await expect(read()).rejects.toThrow("could not be reconciled");
});

it("is only as recent as the oldest thing it read, so a change between two reads is read again", async () => {
  // The usage or the team changed after it was read and before the conversations were.
  const read = (workspace: string, team: string) => readWorkspace((async () => ({ activity: "now", conversations: [], questions: [] })) as never,
    new HistoryCache(), { workspace: { activity: workspace, business: null }, team: { activity: team, employees: [] } });
  for (const [workspace, team, held] of [["now", "now", "now"], ["before", "now", "before"], ["now", "before", "before"], ["first", "second", "first"]])
    expect(await read(workspace, team)).toMatchObject({ revision: held, activity: "now" });
  // The next check compares that with the café's present activity, and loads once more.
  const load = vi.fn(async () => {}), current = { revision: "before" };
  const probe = workspaceProbe(load, () => current, async () => "now", () => {}, () => true);
  await probe(); await probe();
  expect(load).toHaveBeenCalledTimes(2);
});

it("keeps the last confirmed history and routines, and says when they couldn't be read", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  const first = await readWorkspace(api.request, cache);
  expect(routineView(first, "e1")).toEqual({ certainty: "confirmed", routines: [routine] });
  api.fail(true);
  const second = await readWorkspace(api.request, cache);
  expect(second.historyGaps).toEqual(["c1"]);
  expect(cache.entries.c1.lastActiveAt).toBe(recent);
  expect(routineView({ ...second, routines: mergeRoutineSnapshot(first.routines, second) }, "e1")).toEqual({ certainty: "stale", routines: [routine] });
});

it("reports routines as unavailable, not empty, when the first read fails", async () => {
  const api = fixture();
  api.fail(true);
  const read = await readWorkspace(api.request, new HistoryCache());
  expect(routineView(read, "e1")).toEqual({ certainty: "unavailable", routines: [] });
});

it("never lets an older read replace a newer one", () => {
  const cache = new HistoryCache();
  const older = cache.begin();
  const newer = cache.begin();
  const answeredHistory = historyOf(decision("a", { type: "approve" }));
  expect(cache.commit("c1", newer, 2, answeredHistory)).toBe(true);
  // The older read finishes last and is refused.
  expect(cache.commit("c1", older, 1, historyOf(decision("a")))).toBe(false);
  expect(open(cache.entries.c1.history)).toEqual([]);
});

// What the owner would be told about decisions after a read, given the saved histories it produced.
const told = (read: Awaited<ReturnType<typeof readWorkspace>>, cache: HistoryCache) => {
  const decisions = deriveDecisions({ ...read, histories: cache.snapshot() });
  return decisionSummary(decisions, read.catalog, 1, 0);
};

it("reconciles the first live snapshot even when the catalog timestamp is unchanged", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  await readWorkspace(api.request, cache);
  // The saved copy is fresh by timestamp, but the owner opens the conversation and the stream connects
  // with an authoritative snapshot holding a decision the saved copy lacks.
  expect(cache.needsRead("c1", recent)).toBe(false);
  const live = new LiveReconciler();
  const firstSnapshot = historyOf(decision("polled"), decision("raised-just-now"));
  expect(live.observe(true, firstSnapshot)).toBe(true);
  cache.invalidate("c1");
  expect(cache.needsRead("c1", recent)).toBe(true);
  // Streaming text and ordinary native tool completions do not refresh the workspace; decisions and native status changes do.
  const streaming = historyOf(...firstSnapshot.items, { ...said("a1", "…"), role: "assistant" as const, status: "in_progress" as const });
  expect(live.observe(true, streaming)).toBe(false);
  expect(live.observe(true, { ...streaming, items: [...streaming.items,
    { type: "mcp_call", id: "sql", turn_id: "t1", status: "completed", name: "query_business", server_label: "aicafe", output: [] },
    { type: "computer_use_call", id: "browser", turn_id: "t1", status: "completed" },
  ] })).toBe(false);
  expect(live.observe(true, { ...streaming, status: "requires_action" })).toBe(true);
  expect(live.observe(true, { ...streaming, status: "requires_action", activeTurnId: undefined })).toBe(true);
  expect(live.observe(false, streaming)).toBe(false);
  expect(live.observe(true, streaming)).toBe(true);
});

it("keeps a superseded history unconfirmed until a later read reconciles it", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  await readWorkspace(api.request, cache);
  // Native activity is seen while a read is already in flight: that read commits an older snapshot.
  cache.invalidate("c1");
  api.during(() => cache.invalidate("c1"));
  const during = await readWorkspace(api.request, cache);
  expect(during.superseded).toEqual(["c1"]);
  expect(told(during, cache)).toEqual({ kind: "waiting", count: 1, coverage: "refreshing" });
  // A read that began after the activity reconciles it and restores completeness.
  api.during(undefined);
  const after = await readWorkspace(api.request, cache);
  expect(after.superseded).toEqual([]);
  expect(told(after, cache)).toEqual({ kind: "waiting", count: 1, coverage: "complete" });
});

it("reports a failed reconciling read as incomplete, not as current", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  await readWorkspace(api.request, cache);
  cache.invalidate("c1");
  api.fail(true);
  const failedRead = await readWorkspace(api.request, cache);
  expect(failedRead).toMatchObject({ historyGaps: ["c1"], superseded: ["c1"] });
  expect(told(failedRead, cache)).toEqual({ kind: "waiting", count: 1, coverage: "incomplete" });
  // Still superseded, so the next read retries it.
  expect(cache.needsRead("c1", recent + 1)).toBe(true);
});

it("never publishes a catalog read that began before the owner's change as current", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  // The owner pauses a routine while a refresh is in flight.
  api.during(() => cache.invalidateCatalog());
  const during = await readWorkspace(api.request, cache);
  expect(during.catalog).toBe("refreshing");
  expect(routineView(during, "e1").certainty).toBe("refreshing");
  expect(decisionCoverage(deriveDecisions({ ...during, histories: cache.snapshot() }), during.catalog)).toBe("refreshing");
  api.during(undefined);
  const after = await readWorkspace(api.request, cache);
  expect(after.catalog).toBe("confirmed");
  expect(routineView(after, "e1").certainty).toBe("confirmed");
});

it("does not replace a confirmed routine mutation with an older catalog read", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  const paused = { ...routine, status: "paused" as const };
  api.during(() => cache.invalidateCatalog());
  const older = await readWorkspace(api.request, cache);
  expect(older.catalog).toBe("refreshing");
  const confirmed = { e1: [paused] };
  expect(mergeRoutineSnapshot(confirmed, older)).toBe(confirmed);
  api.during(undefined);
  api.fail(true);
  const later = await readWorkspace(api.request, cache);
  expect(routineView({ ...later, routines: mergeRoutineSnapshot(confirmed, later) }, "e1")).toEqual({ certainty: "stale", routines: [paused] });
});

it("treats an acknowledged answer as no longer waiting, separately from confirmed history", () => {
  const state = { catalog: "confirmed" as const, historyGaps: [], superseded: [], conversations, employees, histories };
  expect(deriveDecisions(state).actionable.map(displayedCallId)).toEqual(["a"]);
  expect(deriveDecisions(state, new Set([pendingKey(deriveDecisions(state).actionable[0])])).actionable).toEqual([]);
  // Confirmed history is unchanged: the answer is not written into it.
  expect(open(histories.c1.history)).toEqual(["a"]);
});

it("runs refreshes one at a time and coalesces calls made during a run", async () => {
  const order: string[] = [];
  let release!: () => void;
  let runs = 0;
  const load = coalesced(async () => {
    const run = ++runs;
    order.push("start " + run);
    if (run === 1) await new Promise<void>((resolve) => { release = resolve; });
    order.push("end " + run);
  });
  const a = load();
  const b = load();
  const c = load();
  release();
  await Promise.all([a, b, c]);
  expect(order).toEqual(["start 1", "end 1", "start 2", "end 2"]);
});


it("lists native approval requests as waiting for the owner until the session moves on", () => {
  const waiting: ConversationHistory = {
    status: "requires_action", artifacts: [], items: [],
    approvals: [{ id: "req_1", turnId: "t1", tool: "query_business", server: "aicafe", message: "Allow a business query?" }],
  };
  expect(pendingItems("c1", "e1", waiting).map(displayedCallId)).toEqual(["approval:req_1"]);
  expect(pendingItems("c1", "e1", { ...waiting, status: "in_progress", approvals: [] })).toEqual([]);
  const reconciler = new LiveReconciler();
  reconciler.observe(true, { ...waiting, approvals: [] });
  expect(reconciler.observe(true, waiting)).toBe(true);
});

it("retains the existing team when native standing-work initialization is rejected", async () => {
  const api = fixture();
  const request = (async (path: string) => {
    if (path.endsWith("/initialize")) throw new Error("The provider rejected this assignment.");
    return (api.request as Parameters<typeof initializeWorkspace>[0])(path);
  }) as Parameters<typeof initializeWorkspace>[0];
  const startupFailure = await initializeWorkspace(request);
  expect(startupFailure).toBe("The provider rejected this assignment.");
  const read = await readWorkspace(request, new HistoryCache());
  expect(read.employees.map((employee) => employee.id)).toEqual(["e1"]);
  expect(read.catalog).toBe("confirmed");
});

it("reuses selected native evidence and never reads a competing transcript while attached", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  const older = cache.begin();
  cache.observeNative("c1", historyOf(decision("native"), {type:"computer_use_call",id:"screen",turn_id:"t1",status:"completed",screenshot:"private-image"}));
  api.during(() => { throw new Error("No saved history read should occur for the selected stream"); });
  const read = await readWorkspace(api.request, cache);
  expect(read.historyGaps).toEqual([]);
  expect(open(cache.entries.c1.history)).toEqual(["native"]);
  expect(cache.entries.c1.history.items.map(item => item.id)).toEqual(["native"]);
  expect(cache.commit("c1", older, 1, historyOf(decision("old")))).toBe(false);
  expect(cache.releaseNative("c1")).toBe(true);
  expect(cache.needsRead("c1", 1)).toBe(true);
});

it("uses native catalog actions without rereading history at the same timestamp and defers to an attached stream", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  const saved: ConversationHistory = { status: "idle", items: [], artifacts: [] };
  cache.commit("c1", cache.begin(), recent, saved);
  let action = decision("first");
  let reads = 0;
  const request = (async (path: string) => {
    if (path === "/api/managed-conversations") return { conversations: [{ id: "c1", employee: { id: "e1" }, lastActiveAt: recent,
      status: "idle", ownerActions: { approvals: [], requests: [action] } }] };
    if (path.includes("managed-conversations/")) { reads++; return saved; }
    return (api.request as Parameters<typeof readWorkspace>[0])(path);
  }) as Parameters<typeof readWorkspace>[0];
  const initial = await readWorkspace(request, cache);
  expect(told(initial, cache)).toEqual({ kind: "waiting", count: 1, coverage: "complete" });
  action = decision("second");
  const updated = await readWorkspace(request, cache);
  expect(deriveDecisions({ ...updated, histories: cache.snapshot() }).actionable.map(displayedCallId)).toEqual(["second"]);
  cache.observeNative("c1", { ...saved, status: "idle" });
  const attached = await readWorkspace(request, cache);
  expect(told(attached, cache)).toEqual({ kind: "clear" });
  expect(reads).toBe(0);
});

it("keeps older catalog decisions and employee documents independent of a recent work page", () => {
  const cache = new HistoryCache();
  const prior = { ...historyOf(decision("old-request")), kind: "work" as const };
  cache.commit("c1", cache.begin(), recent, prior);
  const listed = { id: "c1", employee: { id: "e1" }, kind: "work", status: "idle", lastActiveAt: recent,
    ownerActions: { requests: openOwnerRequests(prior) } } as Parameters<HistoryCache["applyNativeStatus"]>[0];
  cache.observeNative("c1", { ...historyOf(), kind: "work", page: { hasEarlier: true, oldest: "native" } });
  expect(cache.applyNativeStatus(listed).ownerActions?.requests).toMatchObject([{ call_id: "old-request" }]);
  expect(cache.entries.c1.history).toEqual(workspaceEvidence(prior));
  expect(cache.needsRead("c1", recent)).toBe(true);
  expect(cache.releaseNative("c1")).toBe(false);
  expect(cache.superseded()).toEqual([]);
});

it("scopes owner acknowledgement and React row identity to the native conversation, turn and call", () => {
  const waiting: ConversationHistory = { status: "idle", artifacts: [], items: [decision("same"), { ...decision("same"), id: "same-2", turn_id: "t2", arguments: { ...question, title: "Approve the second order?" } }] };
  const state = { catalog: "confirmed" as const, historyGaps: [], superseded: [], conversations, employees: [
    { id: "e1", state: "active" }, { id: "e2", state: "active" },
  ] as never[], histories: { c1: { history: waiting }, c2: { history: { ...waiting, items: waiting.items.slice(0, 1) } } } };
  const pending = deriveDecisions(state).actionable;
  expect(new Set(pending.map(pendingKey)).size).toBe(3);
  const remaining = deriveDecisions(state, new Set([pendingKey(pending[0])])).actionable;
  expect(remaining.map(pendingKey)).toEqual(pending.slice(1).map(pendingKey));
});

it("takes an approval off the list once its answer was accepted, as it does a question", () => {
  const approval = { id: "publication:1", name: "send_email", server: "aicafe", at: recent };
  const state = { catalog: "confirmed" as const, historyGaps: [], superseded: [], employees, histories: {},
    conversations: [{ id: "c1", employee: { id: "e1" }, ownerActions: { approvals: [approval], requests: [decision("a")] } }] as never[] };
  const pending = deriveDecisions(state).actionable;
  expect(pending.map(p => p.kind).sort()).toEqual(["approval", "prompt"]);
  expect(deriveDecisions(state, new Set(pending.filter(p => p.kind === "approval").map(pendingKey))).actionable.map(p => p.kind)).toEqual(["prompt"]);
});

it("counts the computer's own word as the end of a request, never the tap alone", () => {
  for (const result of [{ allowed: true }, { done: true }, { released: true, done: true }, { declined: true }, { signIn: "signed_in" }]) expect(endedRequest(result)).toBe(true);
  // Given back, turned off or erased, the computer has not been used for what was asked: the card keeps waiting.
  for (const result of [{ released: true }, { stopped: true }, { forgotten: true }, { signIn: "refused" }, { signIn: "more" }, { released: false }, { expired: true }, { lease: "x" }, null, undefined]) expect(endedRequest(result)).toBe(false);
});

it("does not make a confirmed native owner action depend on an unrelated saved-history read", () => {
  const c = { id: "c1", employee: { id: "e1" }, ownerActions: { approvals: [], requests: [decision("new")] } };
  const state = { catalog: "confirmed" as const, historyGaps: ["c1"], superseded: [], conversations: [c] as never[], employees, histories: {} };
  const decisions = deriveDecisions(state);
  expect(decisionSummary(decisions, "confirmed", 1, 0)).toEqual({ kind: "waiting", count: 1, coverage: "complete" });
  expect(decisions.unchecked).toEqual([]);
  expect(deriveDecisions({ ...state, superseded: ["c1"] }).reconciling).toEqual(["c1"]);
});

it("does not resurrect an accepted action when the saved result is newer than the catalog", () => {
  const c = { id: "c1", employee: { id: "e1" }, ownerActions: { approvals: [], requests: [decision("a")] } };
  const state = { catalog: "confirmed" as const, historyGaps: [], superseded: [], conversations: [c] as never[], employees,
    histories: { c1: { history: historyOf(decision("a", "accepted")) } } };
  const key = pendingKey(deriveDecisions(state).actionable[0]);
  const acknowledged = new Set([key]);
  expect(reconciledAcknowledgements(state, acknowledged)).toBe(acknowledged);
  expect(deriveDecisions(state, acknowledged).actionable).toEqual([]);
  const settled = { ...state, conversations: [{ ...c, ownerActions: { approvals: [], requests: [] } }] as never[] };
  expect(reconciledAcknowledgements({ ...settled, catalog: "refreshing" }, acknowledged)).toBe(acknowledged);
  expect(reconciledAcknowledgements(settled, acknowledged).size).toBe(0);
  expect(deriveDecisions(settled).actionable).toEqual([]);
});

it("recovers one transient catalog outage without replaying denied reads or unrelated requests", async () => {
  const api = fixture();
  let catalogs = 0, teams = 0, failure = 503;
  const request = (async (path: string) => {
    if (path === "/api/workforce") teams++;
    if (path === "/api/managed-conversations") {
      catalogs++;
      if (catalogs !== 2) throw new RequestFailure(failure, "unavailable");
      return { conversations: [], questions: [] };
    }
    return (api.request as Parameters<typeof readWorkspace>[0])(path);
  }) as Parameters<typeof readWorkspace>[0];
  expect((await readWorkspace(request, new HistoryCache())).catalog).toBe("confirmed");
  expect([catalogs, teams]).toEqual([2, 1]);
  failure = 403;
  await expect(readWorkspace(request, new HistoryCache())).rejects.toMatchObject({ status: 403 });
  expect(catalogs).toBe(3);
});

it("shows routines before the owner catalog and reads only invalidated or requested histories", async () => {
  const api = fixture();
  const cache = new HistoryCache();
  const catalog = Promise.withResolvers<{ conversations: unknown[] }>();
  const schedules = Promise.withResolvers<void>();
  const reads: string[] = [];
  const request = (async (path: string) => {
    if (path === "/api/managed-conversations") return catalog.promise;
    if (path.includes("managed-conversations/")) reads.push(path.split("/").pop()!);
    return (api.request as Parameters<typeof readWorkspace>[0])(path);
  }) as Parameters<typeof readWorkspace>[0];
  const pending = readWorkspace(request, cache, undefined, snapshot => {
    expect(snapshot.routines.e1).toEqual([routine]);
    schedules.resolve();
  });
  await schedules.promise;
  catalog.resolve({ conversations: Array.from({ length: 292 }, (_, n) => ({
    id: "c" + n, employee: { id: n < 4 ? "e1" : "e2" }, lastActiveAt: recent,
    ownerActions: { approvals: [], requests: n === 1 ? [decision("open")] : [] },
  })) });
  const first = await pending;
  expect(reads).toEqual([]);
  expect(told(first, cache)).toMatchObject({ kind: "waiting", count: 1 });
  cache.invalidate("c7");
  await readWorkspace(request, cache);
  expect(reads).toEqual(["c7"]);
  const controller = new AbortController();
  await readHistories(request, cache, first.conversations, {
    employeeId: "e1", signal: controller.signal, publish: () => controller.abort(),
  });
  expect(reads).toEqual(["c7", "c0", "c1"]);
  await readHistories(request, cache, first.conversations, {
    employeeId: "e1", signal: new AbortController().signal, publish: () => {},
  });
  expect(reads).toEqual(["c7", "c0", "c1", "c2", "c3"]);
});

it("keeps unknown ages visible and batches only current decisions after 25 delayed imports", () => {
  const now = 1800000000000;
  const hour = 3600000;
  const rows = Array.from({ length: 25 }, (_, i) => ({ ...decision("call" + i),
    arguments: { title: "Opening " + i, questions: [{ id: "q", prompt: "Confirm item " + i }] } }));
  const history = { status: "idle", artifacts: [], items: rows } as ConversationHistory;
  const view = (ago: number, unknown = false, settledAt?: number) => deriveDecisions({
    catalog: "confirmed", historyGaps: [], superseded: [], employees: [{ id: "luna", state: "active" }],
    conversations: [{ id: "s", kind: "work", employee: { id: "luna" } }], histories: { s: { history } },
    questions: [...rows.map(call => ({ conversationId: "s", callId: call.call_id, key: questionKey("luna", call.arguments),
      askedAt: now - ago * hour, ageUnknown: unknown, reminders: 0 })),
      ...(settledAt ? [{ conversationId: "chat", callId: "answered", key: questionKey("luna", rows[0].arguments),
        askedAt: settledAt - 1000, settledAt, reminders: 0 }] : [])],
  } as unknown as Parameters<typeof deriveDecisions>[0], new Set(), {}, now).actionable;
  expect(view(26)).toHaveLength(0);
  expect(view(26, true)).toHaveLength(25);
  const after = view(26, true, now - hour);
  expect(after).toHaveLength(24);
  expect(after.map(displayedCallId)).not.toContain("call0");
  expect(dueReminders(after, now)).toEqual([]);
  expect(view(2, true, now - 3 * hour)).toHaveLength(25);
  expect(dueReminders(view(26, true), now)).toEqual([]);
  expect(dueReminders(view(2), now)).toEqual([]);
  expect(dueReminders(view(4), now)).toHaveLength(25);
  expect(dueReminders(view(4), now + 8 * hour)).toEqual([]);
});

it("shows a question asked again by later runs once, reminds every 3 hours and scraps it after 12, with no model run", () => {
  const hour = 3600;
  const now = 1_800_000_000 * 1000;
  const ask = (id: string, title: string) => ({ ...decision(id), arguments: { title, questions: [{ id: "q", prompt: "Which day?" }] } });
  const conversation = (id: string, employee: string) => ({ id, employee: { id: employee }, kind: "work", status: "idle", lastActiveAt: now / 1000 });
  // The owner's account recorded when each copy was first listed (milliseconds).
  const record = (conversationId: string, callId: string, employee: string, title: string, ago: number, more = {}) =>
    ({ conversationId, callId, key: questionKey(employee, ask(callId, title).arguments), askedAt: now - ago * hour * 1000, reminders: 0, ...more });
  const base = {
    catalog: "confirmed" as const, historyGaps: [], superseded: [], employees: [{ id: "luna", state: "active" }, { id: "mia", state: "active" }],
    conversations: [conversation("old", "luna"), conversation("new", "luna"), conversation("other", "mia"), conversation("stale", "mia")],
    histories: {
      old: { history: { status: "idle", artifacts: [], items: [ask("a", "Second opener")] } },
      new: { history: { status: "idle", artifacts: [], items: [ask("b", "  second OPENER! ")] } },
      other: { history: { status: "idle", artifacts: [], items: [ask("c", "Second opener")] } },
      stale: { history: { status: "idle", artifacts: [], items: [ask("d", "Milk order")] } },
    },
  };
  const state = (questions: object[]) => ({ ...base, questions }) as unknown as Parameters<typeof deriveDecisions>[0];
  // Without the account's records nothing is reminded or scrapped, but repeats already collapse.
  expect(deriveDecisions(state([]), new Set(), {}, now).actionable.map(p => p.conversationId)).toEqual(["new", "other", "stale"]);
  const records = [record("old", "a", "luna", "Second opener", 7, { reminders: 2 }), record("new", "b", "luna", "Second opener", 1),
    record("other", "c", "mia", "Second opener", 2), record("stale", "d", "mia", "Milk order", 13)];
  const { actionable } = deriveDecisions(state(records), new Set(), {}, now);
  // One card per employee and question: the newest copy, which keeps when it was first asked and the reminders the
  // account already showed. Mia's 13-hour-old question is gone.
  expect(actionable.map(p => [p.conversationId, p.kind === "prompt" ? [p.copies, p.askedAt, p.reminded] : []])).toEqual([
    ["new", [2, now / 1000 - 7 * hour, 2]], ["other", [1, now / 1000 - 2 * hour, 0]]]);
  expect(questionReminders(now / 1000 - 7 * hour, now)).toBe(2);
  expect(questionReminders(now / 1000 - 2 * hour, now)).toBe(0);
  expect(questionReminders(undefined, now)).toBe(0);
  // Once the owner settles it on any device, copies asked before then stop waiting; a later ask is new.
  const answered = [...records, record("done", "z", "luna", "Second opener", 9, { settledAt: now - 0.5 * hour * 1000 })];
  expect(deriveDecisions(state(answered), new Set(), {}, now).actionable.map(p => p.conversationId)).toEqual(["other"]);
  const later = [...answered.filter(r => r.callId !== "b"), record("new", "b", "luna", "Second opener", 0.25)];
  expect(deriveDecisions(state(later), new Set(), {}, now).actionable.map(p => p.conversationId)).toEqual(["new", "other"]);
  // An answer given on this page hides the copies at once, before the next catalog shows the account's record.
  const local = { [questionKey("luna", ask("x", "Second opener").arguments)]: now };
  expect(deriveDecisions(state(records), new Set(), local, now).actionable.map(p => p.conversationId)).toEqual(["other"]);
  expect(questionKey("luna", { title: "Second opener!" })).toBe(questionKey("luna", { title: "second   opener" }));
  // A question the account held (asked again, in other words, while the team already waited on the owner) is never
  // shown or reminded: only the question the team is waiting on is.
  const held = records.map(r => r.callId === "c" ? { ...r, held: true } : r);
  expect(deriveDecisions(state(held), new Set(), {}, now).actionable.map(p => p.conversationId)).toEqual(["new"]);
  // Two employees' copies are one question, from whoever can be answered: pausing the one who asked last, before or
  // after they became one, never hides it. Only when nobody who asked can be answered does it wait with the paused.
  const grouped = records.map(r => r.callId === "d" ? r : { ...r, same: "group" });
  const shown = (...paused: string[]) => {
    const all = state(grouped), { actionable, paused: waiting } = deriveDecisions({ ...all, employees: all.employees.map(e => ({ ...e, state: paused.includes(e.id) ? "paused" : e.state })) } as typeof all, new Set(), {}, now);
    return [actionable, waiting].map(list => list.map(p => p.kind === "prompt" && [p.conversationId, p.askedAt, p.reminded, p.also?.map(other => [other.employeeId, questionKey("", other.arguments)])]));
  };
  // The card has what each colleague asked last, so the owner sees everyone's reason.
  const first = [now / 1000 - 7 * hour, 2] as const, asked = (id: string, title: string) => [[id, questionKey("", ask("x", title).arguments)]];
  expect(shown()).toEqual([[["new", ...first, asked("mia", "Second opener")]], []]);
  expect(shown("luna")).toEqual([[["other", ...first, asked("luna", "  second OPENER! ")]], []]);
  expect(shown("luna", "mia")).toEqual([[], [["new", ...first, asked("mia", "Second opener")]]]);
});

it("keeps different decisions apart and takes when a question was asked from the account, never from activity", () => {
  const hour = 3600;
  const now = 1_800_000_000 * 1000;
  const t = now / 1000;
  const ask = (id: string, details?: { label: string; value: string }[]) =>
    ({ ...decision(id), arguments: { title: "Milk order", ...(details ? { details } : {}), questions: [{ id: id + "-q", prompt: "Approve this purchase?" }] } });
  // The same heading and question with different details is a different decision; generated ids never matter.
  expect(questionKey("luna", ask("a", [{ label: "Cases", value: "4" }]).arguments))
    .not.toBe(questionKey("luna", ask("b", [{ label: "Cases", value: "9" }]).arguments));
  expect(questionKey("luna", ask("a").arguments)).toBe(questionKey("luna", ask("b").arguments));

  const state = (lastActive: number, questions: object[]) => ({
    catalog: "confirmed" as const, historyGaps: [], superseded: [], employees: [{ id: "luna", state: "active" }],
    conversations: [{ id: "c1", employee: { id: "luna" }, kind: "work", status: "idle", createdAt: t - 20 * hour, lastActiveAt: lastActive }],
    histories: { c1: { history: { status: "idle", artifacts: [], items: [ask("open")] } } }, questions,
  }) as unknown as Parameters<typeof deriveDecisions>[0];
  const recorded = [{ conversationId: "c1", callId: "open", key: questionKey("luna", ask("open").arguments), askedAt: now - 4 * hour * 1000, reminders: 0 }];
  // Conversation activity never dates a question: only the account's record does.
  expect(deriveDecisions(state(t - 13 * hour, []), new Set(), {}, now).actionable.map(p => p.kind === "prompt" && p.askedAt)).toEqual([undefined]);
  expect(deriveDecisions(state(t - hour, recorded), new Set(), {}, now).actionable.map(p => p.kind === "prompt" && p.askedAt)).toEqual([t - 4 * hour]);
  expect(deriveDecisions(state(t - hour, recorded), new Set(), {}, now + 8.5 * hour * 1000).actionable).toEqual([]);
  // A record of another conversation's call never dates this one.
  const elsewhere = [{ ...recorded[0], conversationId: "c9" }];
  expect(deriveDecisions(state(t, elsewhere), new Set(), {}, now + 20 * hour * 1000).actionable).toHaveLength(1);
});

it("checks an early socket wake after startup and wakes the selected session before a slow catalog", async () => {
  const startup = Promise.withResolvers<void>();
  const refreshing = Promise.withResolvers<void>();
  const slow = Promise.withResolvers<void>();
  let baseline: { revision: string } | undefined;
  let revision = "one", visible = true, reads = 0, checks = 0;
  const notified: string[] = [];
  const probe = workspaceProbe(async () => {
    const captured = revision;
    if (++reads === 1) await startup.promise;
    else if (reads === 2) { refreshing.resolve(); await slow.promise; }
    baseline = { revision: captured };
  }, () => baseline, async () => { checks++; return revision; }, value => notified.push(value), () => visible);
  const first = probe();
  void probe(); void probe();
  startup.resolve();
  await first;
  expect([reads, checks]).toEqual([1, 1]);
  visible = false;
  revision = "two";
  await probe();
  expect([reads, checks]).toEqual([1, 1]);
  visible = true;
  const second = probe();
  await refreshing.promise;
  expect(notified).toEqual(["two"]);
  revision = "three";
  void probe(); void probe();
  slow.resolve();
  await second;
  expect(notified).toEqual(["two", "three"]);
  expect([reads, checks]).toEqual([3, 3]);
});

it("keeps the café's name when a later read of it fails", async () => {
  const cafe = { business: { name: "Weekly Coffee" } } as never, failing = async () => { throw new RequestFailure(503, "Unavailable"); };
  expect(await readSummary(failing as never, cafe)).toBe(cafe);
  expect(await readSummary(failing as never)).toEqual({ business: null });
  expect(await readSummary((async () => cafe) as never, { business: null } as never)).toBe(cafe);
});

const signedIn = { access_token: "token", expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: "owner" } } as never;
const ask = (answer: Response) => {
  vi.stubGlobal("fetch", vi.fn(async () => answer));
  onTestFinished(() => { vi.unstubAllGlobals(); });
  return authorizedFetch("/api/managed-conversations/one/events", undefined, "owner", signedIn);
};

it("treats the host's browser check page as a lost connection, because the request never reached the app", async () => {
  // The answer recorded on the live site on Dec 24, 2026.
  await expect(ask(new Response("<!DOCTYPE html>", { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } })))
    .rejects.toThrow("The request did not reach AI Cafe.");
});

it("passes on the app's own refusal, and any other answer, as it is", async () => {
  for (const status of [401, 403, 404, 200])
    expect((await ask(Response.json({ error: "This account cannot access the owner workforce." }, { status }))).status).toBe(status);
  expect((await ask(new Response("Bad gateway", { status: 502, headers: { "Content-Type": "text/html" } }))).status).toBe(502);
});

it("shows one card for one website's sign-in, whoever on the team asks and however often", () => {
  const ask = (conversationId: string, employeeId: string, args: object, id = "call"): PendingItem => ({ kind: "approval", conversationId, employeeId,
    approval: { id: "desktop:" + id, turnId: "turn", server: "aicafe", tool: "desktop_handoff", message: "Sign in", arguments: { ...args } } });
  const shop = { signIn: "https://shop.example/login" }, since: Record<string, number> = { first: 1, second: 2, third: 3, paused: 0 };
  const shown = (items: PendingItem[]) => oneSignIn(items, id => since[id], new Set(["luna", "leo", "mia"]));
  // The one that waits longest is the card, whatever order they are read in, so nothing the owner types moves to another.
  const same = [ask("third", "luna", { signIn: "https://shop.example/other" }), ask("second", "leo", shop), ask("first", "luna", shop), ask("paused", "gone", shop)];
  for (const items of [same, same.toReversed()])
    expect(shown(items)).toEqual([{ ...same[2], copies: 4, also: expect.arrayContaining([{ employeeId: "leo" }, { employeeId: "gone" }]) }]);
  // The card the owner already has stays theirs while it waits, also when another chat's time is not read again yet.
  expect(oneSignIn(same, id => since[id], new Set(["luna", "leo"]), new Set([pendingKey(same[1])]))).toMatchObject([{ conversationId: "second", copies: 4 }]);
  // Another website, another kind of request, and one from before websites were named are each their own.
  const others = [ask("first", "luna", shop), ask("second", "leo", { signIn: "https://pay.shop.example/login" }), ask("third", "mia", { url: "https://shop.example/captcha" })];
  expect(shown(others)).toEqual(others);
});
