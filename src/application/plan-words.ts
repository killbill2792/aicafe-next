import type { ReviewPeriod } from "../business/workforce-store";
import { staffDone, staffNotDone } from "./workspace-contract";

// A plan in the words a café owner uses. Every place a plan is shown or sent reads from here (the chat card, Home, Work,
// the daily brief, a message to staff, its result), so it says the same thing everywhere. How a figure was read, its
// sources and its record numbers stay in the saved record for the employees; they are never part of these words.

export type PlanMeasure = { metric: string; unit: string; target: number; direction?: "at_least" | "at_most"; period?: ReviewPeriod; due?: number;
  /** The goal as a sentence, such as "Sell at least 20 samosas". */
  goal?: string };

const plain = (text: string) => text.toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** The thing counted as one of it, also when words follow it, such as "samosa before noon". */
const singular = (unit: string) => unit.replace(/([^s])s(?=$| (?:before|after|by|between|of|on|in|from|at|per|with|for|to|a|an|each|over|sold)\b)/i, "$1");

/** An amount with its unit, such as "24 samosas", "1 samosa before noon", "$1,250 on milk" or "12% of reviews". */
export function figure(amount: number, unit: string) {
  const number = amount.toLocaleString("en-US", { maximumFractionDigits: 2 }), said = unit.trim();
  const money = /^(?:\$|usd\b|us dollars?\b|dollars?\b)/i.exec(said), share = /^(?:%|percent(?:age)?\b)/i.exec(said);
  if (money) return (amount < 0 ? "-$" : "$") + number.replace("-", "") + said.slice(money[0].length);
  if (share) return number + "%" + said.slice(share[0].length);
  return number + " " + (Math.abs(amount) === 1 ? singular(said) : said);
}

/** The same amount for a card: the number large, and its unit, with what it is measured against, small beside it. */
export function cardFigure(amount: number, measure: Pick<PlanMeasure, "unit" | "period">, beside: "at_least" | "at_most" | number) {
  const unit = withoutDays(measure.unit, measure), words = figure(amount, unit), at = words.indexOf(" "), value = at < 0 ? words : words.slice(0, at), rest = at < 0 ? "" : words.slice(at + 1);
  return { value, note: typeof beside === "number" ? [rest, "goal was " + figure(beside, unit).split(" ")[0]].filter(Boolean).join(", ")
    : [rest, beside === "at_least" ? "or more" : "or less"].filter(Boolean).join(" ") };
}

/** A goal from the pieces an employee gives, such as "Sell", 20 and "samosas before noon", and the short name of what is
 * counted. The app writes the sentence, so no date, source or record number ends up in the middle of it. */
export function goalOf({ aim, direction, target, unit }: { aim: string; direction: "at_least" | "at_most"; target: number; unit: string }) {
  const start = aim.trim().replace(/\s+at (?:least|most)$/i, ""), end = unit.trim();
  return { goal: [start, direction === "at_least" ? "at least" : "at most", figure(target, end)].join(" "),
    metric: /^\W/.test(end) || / to$/i.test(start) ? start.replace(/ to$/i, "") + " (" + end + ")" : start + " " + end };
}

/** A plan as it reads wherever its text is shown or searched: what it answers when that is known, what the café does, and its goal. */
export const planText = (plan: { problem?: string; doing?: string; goal?: string }) =>
  [plan.problem, plan.doing, plan.goal].flatMap(said => said?.trim() ? said.replace(/[.\s]*$/, ".") : []).join(" ");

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

/** The ways to write the plan's own days, each with or without what is the same in both. */
const longDay = (date: string) => {
  const said = (options: Intl.DateTimeFormatOptions) => new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", ...options });
  return `(?:(?:${said({ weekday: "long" })}|${said({ weekday: "short" })}),? )?(?:${said({ month: "long" })}|${said({ month: "short" })}) ${said({ day: "numeric" })}(?:st|nd|rd|th)?(?:,? ${date.slice(0, 4)})?|${date}`;
};
/** An employee's words without the plan's own days at their end: wherever the goal or a figure is shown, the app says the
 * days itself. The record keeps the employee's words. */
function withoutDays(words: string, { period }: Pick<PlanMeasure, "period">) {
  if (!period) return words;
  const { from, through } = period, last = longDay(through) + (from.slice(0, 7) === through.slice(0, 7) ? "|" + Number(through.slice(8)) : "");
  const days = from === through ? `(?:on |for )(?:${longDay(from)})` : `(?:from |between |across |over )?(?:${longDay(from)}) ?(?:to|through|and|[-–]) ?(?:${last})`;
  return words.replace(new RegExp(` ${days}$`, "i"), "");
}
/** A plan's measure as it is said to anyone, and as it is kept when the days of the plan move. */
export const withoutOwnDays = <T extends PlanMeasure>(measure: T): T => ({ ...measure, metric: withoutDays(measure.metric, measure), unit: withoutDays(measure.unit, measure),
  ...(measure.goal ? { goal: withoutDays(measure.goal.trim().replace(/[.!]+$/, ""), measure) } : {}) });
const bound = /\bat (?:least|most) (\$?)\d[\d,]*(?:\.\d+)?/gi;
/** The saved goal sentence, used only when it says the bound once. The bound in it is always written from the saved figure,
 * so what the owner reads is what they accept and what is checked, also after they change it. */
function sentence(measure: PlanMeasure) {
  const said = measure.goal?.trim().replace(/[.!]+$/, "") ?? "";
  if (!measure.direction || said.match(bound)?.length !== 1) return;
  const words = said.replace(bound, (_, sign: string) => (measure.direction === "at_least" ? "at least " : "at most ") + sign + measure.target.toLocaleString("en-US", { maximumFractionDigits: 2 }));
  return words.charAt(0).toUpperCase() + words.slice(1);
}
/** The goal in one line, such as "Sell at least 20 samosas by 5:29 PM on Wed, Dec 23". Without a sentence the figure is
 * named: "Samosas sold: at least 20, by …". */
export function goalWords(plan: PlanMeasure, timeZone: string) {
  const measure = withoutOwnDays(plan), goal = sentence(measure), when = whenWords(measure, timeZone);
  return goal ? [goal, when].filter(Boolean).join(" ") : [named(measure) + ": " + boundOf(measure), when].filter(Boolean).join(", ");
}

/** What was found against the goal, such as "Found 24 samosas. Goal: Sell at least 20 samosas." */
export function foundWords(plan: PlanMeasure, amount: number) {
  const measure = withoutOwnDays(plan), goal = sentence(measure);
  return goal ? "Found " + figure(amount, measure.unit) + ". Goal: " + goal + "."
    : named(measure) + ": " + amountOf(measure, amount) + "." + (measure.direction ? " The goal was " + boundOf(measure) + "." : "");
}

/** What the employee who proposed it does once the owner says yes. */
export const nextWords = (at: number | string, timeZone: string, who?: { name: string; kind?: "employee" | "owner" | "staff" }) =>
  (who?.kind === "staff" ? "Message " + who.name + ", then check" : "Check") + " the result at " + momentWords(at, timeZone) + " and tell you how it went";

/** Whether a staff member answered a plan with one of their screen's two choices, tapped or typed. Any other words are theirs:
 * they decide nothing, and the owner is asked with the reply beside the question. */
export function replyAnswer(body: string): "observed" | "unimplemented" | "unknown" {
  const said = plain(body);
  return said === plain(staffDone) ? "observed" : said === plain(staffNotDone) ? "unimplemented" : "unknown";
}
