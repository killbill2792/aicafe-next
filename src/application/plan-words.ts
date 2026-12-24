import type { ReviewPeriod } from "../business/workforce-store";
import { staffDone, staffNotDone } from "./workspace-contract";

// A plan in the words a café owner uses. Every place a plan is shown or sent reads from here (the chat card, Home, Work,
// the daily brief, a message to staff, its result), so it says the same thing everywhere. How a figure was read, its
// sources and its record numbers stay in the saved record for the employees; they are never part of these words.

export type PlanMeasure = { metric: string; unit: string; target: number; direction?: "at_least" | "at_most"; period?: ReviewPeriod; due?: number;
  /** The goal as a sentence, such as "Sell at least 20 samosas". */
  goal?: string };

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const singular = (word: string) => /[^s]s$/i.test(word) ? word.slice(0, -1) : word;

/** An amount with its unit, such as "24 samosas", "1 samosa", "$1,250" or "12%". */
export function figure(amount: number, unit: string) {
  const number = amount.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (/^(\$|usd|us dollars?|dollars?)$/i.test(unit.trim())) return (amount < 0 ? "-$" : "$") + number.replace("-", "");
  if (/^(%|percent|percentage)$/i.test(unit.trim())) return number + "%";
  return number + " " + (Math.abs(amount) === 1 ? singular(unit.trim()) : unit.trim());
}

/** The amount for this measure. A unit its name already says is not said twice. */
function amountOf({ metric, unit }: Pick<PlanMeasure, "metric" | "unit">, amount: number) {
  const said = (" " + plain(metric) + " ").includes(" " + plain(unit) + " ") && plain(unit) !== "";
  return said ? amount.toLocaleString("en-US", { maximumFractionDigits: 2 }) : figure(amount, unit);
}
const named = ({ metric }: Pick<PlanMeasure, "metric">) => metric.charAt(0).toUpperCase() + metric.slice(1);
const boundOf = (measure: PlanMeasure, target = measure.target, direction = measure.direction) =>
  (direction === "at_least" ? "at least " : direction === "at_most" ? "at most " : "") + amountOf(measure, target);

const day = (date: string) => new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
/** A moment on the café's clock, such as "5:29 PM on Wed, Dec 23". */
export function momentWords(at: number | string, timeZone: string) {
  const date = new Date(at);
  return date.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ") + " on "
    + date.toLocaleDateString("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" });
}

/** When the figure counts, such as "from Thu, Dec 24 to Mon, Dec 28" or "by 5:29 PM on Wed, Dec 23". */
export function whenWords({ period, due }: Pick<PlanMeasure, "period" | "due">, timeZone: string) {
  if (period) return period.from === period.through ? "on " + day(period.from) : "from " + day(period.from) + " to " + day(period.through);
  return due ? "by " + momentWords(due * 1000, timeZone) : "";
}

const bound = /\bat (?:least|most) (\$?)\d[\d,]*(?:\.\d+)?/gi;
/** The goal in one line, such as "Sell at least 20 samosas by 5:29 PM on Wed, Dec 23". The employee's sentence is used only
 * when it says the bound once, and the bound in it is always written from the saved figure, so what the owner reads is what
 * they accept and what is checked, also after they change it. Otherwise the figure is named: "Samosas sold: at least 20, by …". */
export function goalWords(measure: PlanMeasure, timeZone: string) {
  const said = measure.goal?.trim().replace(/[.!]+$/, "") ?? "", when = whenWords(measure, timeZone);
  if (!measure.direction || said.match(bound)?.length !== 1) return [named(measure) + ": " + boundOf(measure), when].filter(Boolean).join(", ");
  const words = said.replace(bound, (_, sign: string) => (measure.direction === "at_least" ? "at least " : "at most ") + sign + measure.target.toLocaleString("en-US", { maximumFractionDigits: 2 }));
  return [words.charAt(0).toUpperCase() + words.slice(1), when].filter(Boolean).join(" ");
}

/** What was found against the goal, such as "Samosas sold: 24. The goal was at least 20." */
export const foundWords = (measure: PlanMeasure, amount: number) =>
  named(measure) + ": " + amountOf(measure, amount) + "." + (measure.direction ? " The goal was " + boundOf(measure) + "." : "");

/** What the employee who proposed it does once the owner says yes. */
export const nextWords = (at: number | string, timeZone: string, who?: { name: string; kind?: "employee" | "owner" | "staff" }) =>
  (who?.kind === "staff" ? "Message " + who.name + ", then check" : "Check") + " the result at " + momentWords(at, timeZone) + " and tell you how it went";

/** Whether a reply to a plan says it was done. The staff screen's own choices are the first line; any other words count
 * only when they are plain. Words that leave a doubt decide nothing, and the owner is asked with the reply beside it. */
export function replyAnswer(body: string): "observed" | "unimplemented" | "unknown" {
  const [first] = body.trim().split("\n"), said = plain(first.replace(/['’]/g, ""));
  if (said === plain(staffDone)) return "observed";
  if (said === plain(staffNotDone.replace(/['’]/g, ""))) return "unimplemented";
  if (/^(done|its done|all done|finished|completed|did it|yes done)\b/.test(said) && !/\b(not|no|never|but|except|until|later|tomorrow|half|partly|cant|cannot|couldnt|didnt|wont|isnt|wasnt|havent|almost|soon|if|when|will|with my|for today|my shift)\b/.test(said)) return "observed";
  if (/^(not done|couldnt|could not|didnt|did not|cant|cannot|unable)\b/.test(said)) return "unimplemented";
  return "unknown";
}
