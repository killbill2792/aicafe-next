import type { AgentSessionItem } from "../ai/managed-agents";
import { heldWindowMs, settledJob, type Job, type JobFacts, type JobStatus, type JobTurn, type JobWait, type JobWork } from "../business/workforce-store";
import { addCalendarDays, cafeDay } from "./cafe-clock";
import { askedPlans, colleaguePrefix, planPrefix, promptUserName, standingInputs } from "./conversation-contract";
import { decoded, mcpCallFailed } from "./mcp-calls";
import { parseRoutineAction, routineToolName } from "./routines";

// What became of each piece of work. The app decides everything it can from its own records and asks the employee, in the
// form about the work (learning.ts), only what no record shows. Nothing here names a role, a business, a provider or a
// kind of thing.

/** The repeating work every employee has: what its daily run is for. */
export const daysWork = "day";
/** How long an open job waits before it is looked at once more with what there is. */
export const longestWaitMs = 7 * 86_400_000;
/** How long after its time expected work may still begin before the app looks for it. */
export const startGraceMs = 15 * 60_000;

/** What one turn of a session is about, read from its saved items. */
export type TurnFacts = {
  turn: string;
  /** Who started it: the owner, a message from a colleague or staff member, an approved plan, the answer to earlier questions, or the clock. */
  from: { by: "owner"; text: string } | { by: "message"; id: string; sender: string; replyTo?: string; text: string } | { by: "plan"; id: string }
    | { by: "answers" } | { by: "clock" } | { by: "app" };
  /** Earlier questions answered in it. */
  answered: string[];
  /** What it asked for, in the order it did. */
  messages: string[]; questions: string[]; plans: string[]; steps: { request: string; at: number }[];
  used: boolean;
};

const said = (item: Extract<AgentSessionItem, { type: "message" }>) => item.content.map(part => "text" in part && typeof part.text === "string" ? part.text : "").join("\n").trim();
const record = (value: unknown) => { const read = decoded(value); return read && typeof read === "object" && !Array.isArray(read) ? read as Record<string, unknown> : {}; };
const uuid = (value: unknown) => typeof value === "string" ? value.toLowerCase() : undefined;

export function turnFacts(items: readonly AgentSessionItem[]): TurnFacts[] {
  const turns = new Map<string, TurnFacts>(), callsOf = new Map<string, Set<string>>();
  for (const item of items) {
    if ("status" in item && item.status === "in_progress") break;
    const key = "turn_id" in item && item.turn_id;
    if (!key) continue;
    const turn: TurnFacts = turns.get(key) ?? { turn: key, from: { by: "clock" }, answered: [], messages: [], questions: [], plans: [], steps: [], used: false };
    const calls = callsOf.get(key) ?? new Set<string>();
    turns.set(key, turn);
    callsOf.set(key, calls);
    if (item.type === "message") {
      if (item.role !== "user" || (turn.from.by !== "clock" && turn.from.by !== "answers")) continue;
      const text = said(item), sent = text.startsWith(colleaguePrefix) ? record(text.slice(colleaguePrefix.length))
        : text.startsWith(planPrefix) ? record(text.slice(text.lastIndexOf("\n") + 1)) : undefined;
      const id = uuid(sent?.messageId), sender = record(sent?.from), decision = record(sent?.decision);
      // What the app itself sent, or a message it cannot trace, is nobody's request.
      turn.from = standingInputs.includes(text) || (text.startsWith(colleaguePrefix) && !id) ? { by: "app" }
        : id ? { by: "message", id, sender: uuid(sender.id) ?? "", ...(uuid(sent?.replyTo) ? { replyTo: uuid(sent?.replyTo) } : {}), text: typeof sent?.message === "string" ? sent.message : "" }
        : uuid(decision.id) ? { by: "plan", id: uuid(decision.id)! } : { by: "owner", text };
      continue;
    }
    if (item.type === "function_call_output") {
      // An answer to a question from an earlier turn starts its own turn, without a message.
      if (calls.has(item.call_id)) continue;
      turn.answered.push(item.call_id);
      if (turn.from.by === "clock" && !turn.used) turn.from = { by: "answers" };
      continue;
    }
    if (!item.type.endsWith("_call")) continue;
    if ("call_id" in item && typeof item.call_id === "string") calls.add(item.call_id);
    turn.used = true;
    if (item.type === "function_call" && item.name === promptUserName) {
      turn.questions.push(item.call_id);
      turn.plans.push(...askedPlans(decoded(item.arguments)).map(id => id.toLowerCase()));
    } else if (item.type === "function_call" && item.name === routineToolName) {
      const read = parseRoutineAction(item.arguments), action = read.success ? read.data.action : undefined;
      if (action?.operation === "create" && action.schedule.purpose !== "reply_check") turn.steps.push({ request: item.call_id, at: action.schedule.run_at * 1000 });
    } else if (item.type === "mcp_call" && item.name && !mcpCallFailed(item)) {
      const args = record(item.arguments), id = uuid(item.name === "message_coworker" ? args.requestId : args.id);
      if (id && item.name === "message_coworker") turn.messages.push(id);
      if (id && item.name === "propose_plan") turn.plans.push(id);
    }
  }
  return [...turns.values()].map(turn => ({ ...turn, plans: [...new Set(turn.plans)] }));
}

/** A new job, before anything was done for it. */
export const newJob = (work: Pick<JobWork, "title"> & Partial<JobWork>): JobWork => ({ turns: [], attempts: [], ...work });
const sameTurn = (a: JobTurn) => (b: JobTurn) => a.session === b.session && a.turn === b.turn;
const distinct = <T>(...lists: (readonly T[] | undefined)[]) => [...new Set(lists.flatMap(list => list ?? []))];

/** The job with what this turn adds: the turn itself when its own employee did it, and everything it now waits for. */
export function withTurn(work: JobWork, session: string, facts: TurnFacts, own: boolean, steps: readonly { at: number }[]): JobWork {
  const turn = { session, turn: facts.turn }, asked = work.asked ?? {};
  // In a chat the owner's next words close the questions before them.
  const open = (asked.questions ?? []).filter(q => !(q.session === session && (facts.from.by === "owner" || facts.answered.includes(q.call))));
  return { ...work, ...(own && !work.turns.some(sameTurn(turn)) ? { turns: [...work.turns, turn] } : {}), asked: {
    questions: [...open, ...facts.questions.filter(call => !open.some(q => q.session === session && q.call === call)).map(call => ({ session, call }))],
    messages: distinct(asked.messages, facts.messages), steps: distinct(asked.steps, steps.map(step => step.at)) } };
}

export const noted = (work: JobWork, status: JobStatus, at: number, session?: string, why?: string): JobWork => {
  const last = work.attempts.at(-1);
  if (last && last.status === status && last.session === session) return work;
  return { ...work, attempts: [...work.attempts, { at, status, ...(session ? { session } : {}), ...(why ? { why } : {}) }].slice(-20) };
};

export type JobState = { status: JobStatus; wait?: JobWait; why?: string; result?: string };
/** What the records show a job waits for. Nothing when no one and no time is waited for any longer. */
export function waitsFor(work: JobWork, facts: JobFacts, now: number): JobWait | undefined {
  const waits: JobWait[] = [
    ...facts.questions.map(q => ({ on: "owner" as const, what: q.title, until: q.at + longestWaitMs })),
    ...facts.staff.map(m => ({ on: "staff" as const, who: m.who, until: m.at + heldWindowMs })),
    ...facts.messages.map(m => ({ on: "colleague" as const, who: m.who, until: m.at + heldWindowMs })),
    ...(work.asked?.steps ?? []).map(at => ({ on: "later" as const, until: at })),
  ].filter(wait => wait.until > now);
  return waits[0];
}

/** What came of an approved or proposed plan, from the owner's answer and its own finding. */
export function planState(plan: JobFacts["plan"], now: number): JobState | undefined {
  if (!plan) return;
  const { withdrawn, accepted, due, outcome, note, asked } = plan;
  if (withdrawn) return { status: "no_longer_needed", why: "The plan was withdrawn." };
  if (accepted === false) return { status: "declined", ...(note ? { why: note } : {}) };
  if (outcome) return outcome.result === "met" || outcome.result === "missed" ? { status: "completed", result: outcome.comparison }
    : outcome.result === "unimplemented" ? { status: "no_longer_needed", why: outcome.comparison }
    : outcome.result === "unknown" ? { status: "waiting", wait: { on: "owner", what: "Was it done?" }, result: outcome.comparison }
    : { status: "unknown", why: outcome.comparison };
  if (accepted === undefined) return asked + longestWaitMs > now ? { status: "waiting", wait: { on: "owner", what: "A yes or no to the plan", until: asked + longestWaitMs } }
    : { status: "no_longer_needed", why: "The plan was never answered." };
  if (due) return due + longestWaitMs > now ? { status: "waiting", wait: { on: "result", until: due } } : { status: "unknown", why: "The check of this plan never ran." };
  return undefined;
}

type JobAnswer = { now: "completed" | "nothing_new" | "could_not_check" | "waiting" | "blocked" | "no_longer_needed" | "not_done"; from: string[]; result: string; needs: string };
/** What became of a job, from the employee's answer and what the app saw behind it. Finished means that something read, done
 * or answered in the work shows it: words alone finish only what the owner asked for in words. */
export function jobEnd({ now: said, from, result, needs }: JobAnswer, { worked, reads }: { worked: ReadonlySet<string>; reads: ReadonlyMap<string, unknown> }, job: Pick<JobWork, "occurrence">, now: number): JobState & { nothingNew?: true } {
  const came = result.trim(), lacks = needs.trim(), shown = from.some(id => worked.has(id) || (!job.occurrence && id.startsWith("reply-")));
  if (said === "completed") return shown ? { status: "completed", ...(came ? { result: came } : {}) } : { status: "unknown", why: "Nothing in the work shows it was finished." };
  if (said === "nothing_new") return from.some(id => reads.has(id)) ? { status: "completed", nothingNew: true, result: came || "Checked. Nothing new." } : { status: "failed", why: "It said nothing was new without checking." };
  if (said === "waiting") return { status: "waiting", wait: { on: "later", ...(lacks ? { what: lacks } : {}), until: now + longestWaitMs } };
  if (said === "blocked" || said === "could_not_check") return { status: "blocked", why: lacks || came || "Something it needs is missing." };
  if (said === "no_longer_needed") return { status: "no_longer_needed", ...(came ? { why: came } : {}) };
  // A responsibility with days left in its period is still due. The day's own work, and what was asked for, was not done.
  return job.occurrence && job.occurrence.key !== daysWork ? { status: "scheduled" } : { status: "failed", why: came || "It was not done." };
}

/** The day, week, month or quarter a repeating responsibility falls in, named by its first day. */
export type Every = "day" | "week" | "month" | "quarter";
export function periodOf(every: Every, day: string) {
  const [year, month] = day.split("-").map(Number), two = (n: number) => String(n).padStart(2, "0");
  if (every === "week") return addCalendarDays(day, -((new Date(day + "T12:00:00Z").getUTCDay() + 6) % 7));
  if (every === "month") return `${year}-${two(month)}-01`;
  return every === "quarter" ? `${year}-${two(month - (month - 1) % 3)}-01` : day;
}

const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** The hour of the day a daily or weekday schedule runs at on this day; null when it does not run then, and undefined for
 * a schedule written another way, whose times only its deliveries can show. */
export function runsAt(expression: string, day: string): number | null | undefined {
  const [minute, hour, date, month, week, extra] = expression.trim().split(/\s+/);
  if (extra !== undefined || !week || date !== "*" || month !== "*" || !/^\d{1,2}$/.test(minute) || !/^\d{1,2}$/.test(hour)) return;
  const at = Number(hour) + Number(minute) / 60;
  if (at >= 24) return;
  if (week === "*") return at;
  const place = (name: string) => /^[0-7]$/.test(name) ? Number(name) % 7 : weekdays.indexOf(name.toLowerCase());
  const days = new Set<number>();
  for (const part of week.split(",")) {
    const [from, to = from, more] = part.split("-");
    if (more !== undefined || place(from) < 0 || place(to) < 0) return;
    for (let d = place(from); ; d = (d + 1) % 7) { days.add(d); if (d === place(to)) break; }
  }
  return days.has(new Date(day + "T12:00:00Z").getUTCDay()) ? at : null;
}

/** What a waiting job waits for, in words. */
export function waitWords({ on, who, what, until }: JobWait, zone: string) {
  const when = until && on !== "owner" && on !== "staff" && on !== "colleague" ? " on " + cafeDay(until, zone) : "";
  return on === "owner" ? "your answer" + (what ? ": " + what : "") : on === "staff" || on === "colleague" ? "a reply from " + (who ?? "a colleague")
    : on === "result" ? "its result" + when : (what || "its next step") + when;
}
/** Every status in the owner's words. */
export const statusWords: Record<JobStatus, string> = { scheduled: "Due", in_progress: "Working on it", waiting: "Waiting", blocked: "Blocked", completed: "Done",
  refused: "Refused by the AI service", not_started: "Never started", declined: "Declined", failed: "Failed", no_longer_needed: "No longer needed", unknown: "Not known" };

/** The employee's jobs as its next session reads them: what is due, what is still open and why, what was missed, and what
 * is already done, so nothing is started twice or forgotten. */
export function jobLines(jobs: readonly Job[], employeeId: string, zone: string, names: ReadonlyMap<string, string>) {
  const own = (job: Job) => job.employeeId.toLowerCase() === employeeId.toLowerCase(), day = (job: Job) => cafeDay(job.at, zone);
  const line = (job: Job, words: string) => `- ${own(job) ? "your" : (names.get(job.employeeId.toLowerCase()) ?? "a colleague") + "'s"} job "${job.work.title}" (${day(job)}): ${words}`;
  const open = jobs.filter(job => own(job) && !settledJob(job.status)).map(job => line(job, job.status === "scheduled" ? "due now. Do it in this working session."
    : job.status === "waiting" ? "waiting for " + (job.work.wait ? waitWords(job.work.wait, zone).replace(/^your answer/, "the owner's answer") : "its next step") + ". Continue it when that arrives."
    : job.status === "blocked" ? "blocked" + (job.work.why ? ": " + job.work.why : "") + ". Continue this same job once that is solved."
    : "already being worked on."));
  const missed = jobs.filter(job => own(job) && ["refused", "not_started", "failed"].includes(job.status) && !job.work.into)
    .map(job => line(job, "missed. " + (job.work.why ?? statusWords[job.status] + ".") + " Do what still matters of it with today's work, and leave out what is out of date."));
  const done = jobs.filter(job => job.status === "completed" && job.work.result).slice(0, 8).map(job => line(job, "already done: " + job.work.result));
  return [...open, ...missed, ...done];
}
