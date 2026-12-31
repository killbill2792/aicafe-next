import type { AgentSessionItem } from "../ai/managed-agents";
import { heldWindowMs, settledJob, type Job, type JobFacts, type JobStatus, type JobStep, type JobTurn, type JobWait, type JobWork } from "../business/workforce-store";
import type { Measures } from "../../lib/luna/workforce/responsibility-library";
import type { JobEntry } from "./workspace-contract";
import { addCalendarDays, cafeDay, clockTime, localClock } from "./cafe-clock";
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
  messages: string[]; questions: string[]; plans: string[]; steps: (JobStep & { request: string })[];
  /** Follow-ups set earlier that it moved, or stopped when there is no time. */
  moved: { id: string; at?: number }[];
  used: boolean;
};

const said = (item: Extract<AgentSessionItem, { type: "message" }>) => item.content.map(part => "text" in part && typeof part.text === "string" ? part.text : "").join("\n").trim();
const record = (value: unknown) => { const read = decoded(value); return read && typeof read === "object" && !Array.isArray(read) ? read as Record<string, unknown> : {}; };
const uuid = (value: unknown) => typeof value === "string" ? value.toLowerCase() : undefined;

/** The app's answers to a request about a follow-up that mean it was done. */
const doneSteps = new Set(["created", "already_scheduled", "combined", "updated"]);

export function turnFacts(items: readonly AgentSessionItem[]): TurnFacts[] {
  const turns = new Map<string, TurnFacts>(), callsOf = new Map<string, Set<string>>(), requested = new Map<string, (routine: Record<string, unknown>) => void>();
  for (const item of items) {
    if ("status" in item && item.status === "in_progress") break;
    const key = "turn_id" in item && item.turn_id;
    if (!key) continue;
    const turn: TurnFacts = turns.get(key) ?? { turn: key, from: { by: "clock" }, answered: [], messages: [], questions: [], plans: [], steps: [], moved: [], used: false };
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
      // A follow-up is a next step only when the app said that it was set.
      const answer = record(item.output);
      if (doneSteps.has(String(answer.status))) requested.get(item.call_id)?.(record(answer.routine));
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
      if (action?.operation === "create" && action.schedule.purpose !== "reply_check") {
        const step = { request: item.call_id, at: action.schedule.run_at * 1000 };
        requested.set(item.call_id, ({ id }) => turn.steps.push({ ...step, ...(typeof id === "string" ? { id } : {}) }));
      } else if (action?.operation === "stop") requested.set(item.call_id, () => turn.moved.push({ id: action.id }));
      else if (action?.operation === "reschedule") requested.set(item.call_id, () => turn.moved.push({ id: action.id, at: action.run_at * 1000 }));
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
export function withTurn(work: JobWork, session: string, facts: TurnFacts, own: boolean, steps: readonly JobStep[]): JobWork {
  const turn = { session, turn: facts.turn }, asked = work.asked ?? {};
  // In a chat the owner's next words close the questions before them.
  const open = (asked.questions ?? []).filter(q => !(q.session === session && (facts.from.by === "owner" || facts.answered.includes(q.call))));
  return { ...work, ...(own && !work.turns.some(sameTurn(turn)) ? { turns: [...work.turns, turn] } : {}), asked: {
    questions: [...open, ...facts.questions.filter(call => !open.some(q => q.session === session && q.call === call)).map(call => ({ session, call }))],
    messages: distinct(asked.messages, facts.messages), steps: [...asked.steps ?? [], ...steps.filter(step => !asked.steps?.some(set => set.at === step.at && set.id === step.id)).map(({ at, id }) => ({ at, ...(id ? { id } : {}) }))] } };
}
/** The job with its follow-ups as they are after some were moved or stopped, whichever work did that. */
export function withMoved(work: JobWork, moved: TurnFacts["moved"]): JobWork {
  if (!moved.some(({ id }) => work.asked?.steps?.some(step => step.id === id))) return work;
  return { ...work, asked: { ...work.asked, steps: moved.reduce((steps, { id, at }) => steps.flatMap(step => step.id !== id ? [step] : at ? [{ ...step, at }] : []), work.asked!.steps!) } };
}

export const noted = (work: JobWork, status: JobStatus, at: number, session?: string, why?: string): JobWork => {
  const last = work.attempts.at(-1);
  if (last && !last.request && last.status === status && last.session === session) return work;
  return { ...work, attempts: [...work.attempts, { at, status, ...(session ? { session } : {}), ...(why ? { why } : {}) }].slice(-20) };
};

export type JobState = { status: JobStatus; wait?: JobWait; why?: string; result?: string };
/** Why a job failed whose run the AI service ended early: nothing its employee did. */
export const cutOff = "It was cut off before it finished.";
/** What the records show a job waits for. Nothing when no one and no time is waited for any longer. */
export function waitsFor(work: JobWork, facts: JobFacts, now: number): JobWait | undefined {
  const waits: JobWait[] = [
    ...facts.questions.map(q => ({ on: "owner" as const, what: q.title, until: q.at + longestWaitMs })),
    ...facts.staff.map(m => ({ on: "staff" as const, who: m.who, until: m.at + heldWindowMs })),
    ...facts.messages.map(m => ({ on: "colleague" as const, who: m.who, until: m.at + heldWindowMs })),
    ...(work.asked?.steps ?? []).map(({ at }) => ({ on: "later" as const, until: at })),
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

/** What a responsibility is measured by, where nothing says otherwise: how often its own words say it is due. */
export function measuresOf({ instructions, measures }: { instructions: string; measures?: Measures }): Measures {
  const [, often] = /\b(?:each|every|once an?|twice an?) (day|morning|evening|night|week|month|quarter|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i.exec(instructions) ?? [], said = often?.toLowerCase();
  const every = !said ? undefined : said === "week" || said === "month" || said === "quarter" ? said : /^(?:day|morning|evening|night)$/.test(said) ? "day" as const : "week" as const;
  return { ...(every ? { every } : {}), ...measures };
}

/** The days a finished job's result is counted over, from the first whole day after it. */
export function reviewFrom({ metric, unit, better, days, before }: NonNullable<Measures["result"]>, day: string): NonNullable<JobWork["review"]> {
  return { metric, unit, better, before, period: { from: addCalendarDays(day, 1), through: addCalendarDays(day, days) } };
}
/** When a job's result can be counted: once its last day is over. */
export const reviewReady = (review: NonNullable<JobWork["review"]>, zone: string) => clockTime(addCalendarDays(review.period.through, 1), 0, zone);

type JobAnswer = { now: "completed" | "nothing_new" | "could_not_check" | "waiting" | "blocked" | "no_longer_needed" | "not_done"; from: string[]; result: string; needs: string; looked?: Record<string, string | null> };
/** What became of a job, from the employee's answer and what the app saw behind it. Finished means that something read, done
 * or answered in the work shows it: words alone finish only what the owner asked for in words. */
export function jobEnd({ now: said, from, result, needs, looked = {} }: JobAnswer, { worked, reads }: { worked: ReadonlySet<string>; reads: ReadonlyMap<string, unknown> }, job: Pick<JobWork, "occurrence">, now: number, must: readonly string[] = []): JobState & { nothingNew?: true } {
  // What it had to look at and no read shows.
  const unseen = must.filter((_, i) => !reads.has(looked["must-" + (i + 1)] ?? "")), missed = unseen.join(", ").toLowerCase();
  const came = result.trim(), lacks = needs.trim(), shown = from.some(id => worked.has(id) || (!job.occurrence && id.startsWith("reply-")));
  if (said === "completed") return shown ? { status: "completed", ...(came ? { result: came } : {}), ...(missed ? { why: "Not looked at: " + missed + "." } : {}) } : { status: "unknown", why: "Nothing in the work shows it was finished." };
  if (said === "nothing_new" && missed) return { status: "failed", why: "It said nothing was new without looking at " + missed + "." };
  if (said === "nothing_new") return must.length || from.some(id => reads.has(id)) ? { status: "completed", nothingNew: true, result: came || "Checked. Nothing new." } : { status: "failed", why: "It said nothing was new without checking." };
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

const span = ({ from, through }: { from: string; through: string }) => from + " through " + through;
/** The earlier days a stretch of days is compared with: this many of the same length, right before it. */
export function daysBefore({ from, through }: { from: string; through: string }, times: number) {
  const days = Math.round((Date.parse(through) - Date.parse(from)) / 86_400_000) + 1;
  return { from: addCalendarDays(from, -days * times), through: addCalendarDays(from, -1) };
}
/** What to read for a job's result, for the employee that did it. */
const measureWords = ({ review, about }: JobWork) => "Read " + review!.metric.toLowerCase() + (about?.length ? " (" + about.map(thing => thing.name).join(", ") + ")" : "") + " for " + span(review!.period)
  + ", and one total of the same for " + span(daysBefore(review!.period, review!.before)) + ". The app compares them.";

/** Why a responsibility's open work ended when the owner took the responsibility back. */
export const switchedOff = "You switched it off.";

/** The employee's own jobs as its next session reads them: what is due, what is still open and why, what was missed, and what
 * is already done, so nothing is started twice or forgotten. A colleague's jobs can hold what only that colleague may read:
 * what the team may know of them is in café knowledge, which checks that. */
export function jobLines(all: readonly Job[], employeeId: string, zone: string, now = Date.now(), must: (key: string) => readonly string[] = () => []) {
  const jobs = all.filter(job => job.employeeId.toLowerCase() === employeeId.toLowerCase()), day = (job: Job) => cafeDay(job.at, zone);
  // A long reason or result is told in part: the job itself is what has to be seen.
  const brief = (words: string) => words.length > 400 ? words.slice(0, 399).trimEnd() + "…" : words;
  const line = (job: Job, words: string) => `- your job "${job.work.title}" (${day(job)}): ${brief(words)}`;
  const open = jobs.filter(job => !settledJob(job.status)).map(job => line(job, job.status === "scheduled" ? "due now. Do it in this working session." + (must(job.work.occurrence?.key ?? "").length ? " Look at these first: " + must(job.work.occurrence!.key).join("; ").toLowerCase() + "." : "")
    : job.work.review && (job.work.wait?.until ?? 0) <= now ? "its result is due. " + measureWords(job.work)
    : job.status === "waiting" ? "waiting for " + (job.work.wait ? waitWords(job.work.wait, zone).replace(/^your answer/, "the owner's answer") : "its next step") + ". Continue it when that arrives."
    : job.status === "blocked" ? "blocked" + (job.work.why ? ": " + job.work.why : "") + ". Continue this same job once that is solved."
    : "already being worked on."));
  const missed = jobs.filter(job => ["refused", "not_started", "failed"].includes(job.status) && !job.work.into)
    .map(job => line(job, "missed. " + (job.work.why ?? statusWords[job.status] + ".") + " Do what still matters of it with today's work, and leave out what is out of date."));
  const done = jobs.filter(job => job.status === "completed" && job.work.result).slice(0, 8).map(job => line(job, "already done: " + job.work.result));
  return [...open, ...missed, ...done];
}

/** The runs of a job: a request that was turned away along the way says nothing about whether its work could run. */
const runsOf = ({ attempts }: JobWork) => attempts.filter(attempt => !attempt.request);
/** How a job ended by itself, also when later work took over what was left of it. */
function ownEnd({ status, work }: Job) {
  const { into, why } = work, last = into ? runsOf(work).at(-1) : undefined;
  return last ? { status: last.status, why: last.why } : { status, why };
}

/** A job as the owner reads it. */
export function jobEntry(job: Job, zone: string): JobEntry {
  const { title, wait, result, outcome, into, occurrence, attempts, turns } = job.work, { status, why } = ownEnd(job), never = ["refused", "not_started", "failed"].includes(status);
  const came = [result, outcome?.comparison].filter(Boolean).join(" ");
  return { id: job.id, employeeId: job.employeeId, title, state: !settledJob(job.status) ? "open" : never && !into ? "missed" : "over",
    words: job.status === "waiting" && wait ? "Waiting for " + waitWords(wait, zone) : [statusWords[status], why].filter(Boolean).join(" · "), ...(came ? { result: came } : {}),
    at: new Date(job.settledAt ?? job.at).toISOString(), day: localClock(job.at, zone).today, sessions: distinct(turns.map(turn => turn.session), attempts.flatMap(attempt => attempt.session ?? [])),
    ...(occurrence && occurrence.key !== daysWork ? { responsibility: occurrence.key } : {}) };
}

/** Three questions that are never mixed: could the work run, did the employee finish what it could act on, and did it do the
 * business good. Work that was turned away, never started, is waiting or blocked says nothing about the employee, and a plan
 * nobody approved nothing about anyone. */
export function workMeasures(jobs: readonly Job[], results: readonly string[]) {
  const expected = jobs.filter(job => job.work.occurrence?.key === daysWork && (job.status !== "scheduled" || runsOf(job.work).length)), cut = (job: Job) => ownEnd(job).why === cutOff;
  const stopped = expected.filter(job => cut(job) || [job, ...runsOf(job.work)].some(({ status }) => status === "refused" || status === "not_started"));
  const acted = jobs.filter(job => !job.work.plan && !cut(job) && ["completed", "failed", "unknown"].includes(ownEnd(job).status)), won = results.filter(result => result === "met").length;
  return { ran: [expected.length - stopped.length, expected.length], finished: [acted.filter(job => job.status === "completed").length, acted.length],
    worked: [won, won + results.filter(result => result === "missed").length] } as const;
}
