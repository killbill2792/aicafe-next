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
export function cardFigure(amount: number, unit: string, beside: "at_least" | "at_most" | number) {
  const words = figure(amount, unit), at = words.indexOf(" "), value = at < 0 ? words : words.slice(0, at), rest = at < 0 ? "" : words.slice(at + 1);
  return { value, note: typeof beside === "number" ? [rest, "goal was " + figure(beside, unit).split(" ")[0]].filter(Boolean).join(", ")
    : [rest, beside === "at_least" ? "or more" : "or less"].filter(Boolean).join(" ") };
}

const month = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const datesAtEnd = new RegExp(`\\s+(?:on|by|across|from|during|over|between|for)\\s+((?:(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|${month}|to|and|through|\\d{1,2}(?:st|nd|rd|th)?|\\d{4})(?![a-z\\d])|[\\s,.–—-])+)$`, "i");
/** What is counted, without the plan's own days at the end of it: the app says when, next to it. Other words, and days that
 * are not exactly the plan's, stay as the employee wrote them. */
function counted(unit: string, period: ReviewPeriod | undefined) {
  const said = unit.trim(), named = period && datesAtEnd.exec(said);
  if (!named) return said;
  const months = [...named[1].matchAll(new RegExp(`\\b(?:${month})(?![a-z])`, "gi"))].map(([name]) => name.slice(0, 3).toLowerCase());
  const days = [...named[1].matchAll(/(?<!\d)(\d{1,2})(?!\d)/g)].map(([number]) => Number(number));
  const ends = [period.from, period.through].map(date => ({ day: Number(date.slice(8)), month: new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short" }).toLowerCase() }));
  const same = months.length > 0 && days.length > 0 && days.length <= 2 && days[0] === ends[0].day && days.at(-1) === ends[1].day
    && months[0] === ends[0].month && months.at(-1) === ends[1].month;
  return same ? said.slice(0, named.index) : said;
}

/** A goal from the pieces an employee gives, such as "Sell", 20 and "samosas before noon", and the short name of what is
 * counted. The app writes the sentence, so no date, source or record number ends up in the middle of it. */
export function goalOf({ aim, direction, target, unit, period }: { aim: string; direction: "at_least" | "at_most"; target: number; unit: string; period?: ReviewPeriod }) {
  const start = aim.trim().replace(/\s+at (?:least|most)$/i, ""), end = counted(unit, period);
  return { unit: end, goal: [start, direction === "at_least" ? "at least" : "at most", figure(target, end)].join(" "),
    metric: /^\W/.test(end) || / to$/i.test(start) ? start.replace(/ to$/i, "") + " (" + end + ")" : start + " " + end };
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
export function goalWords(measure: PlanMeasure, timeZone: string) {
  const goal = sentence(measure), when = whenWords(measure, timeZone);
  return goal ? [goal, when].filter(Boolean).join(" ") : [named(measure) + ": " + boundOf(measure), when].filter(Boolean).join(", ");
}

/** What was found against the goal, such as "Found 24 samosas. Goal: Sell at least 20 samosas." */
export function foundWords(measure: PlanMeasure, amount: number) {
  const goal = sentence(measure);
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
