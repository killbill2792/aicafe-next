import { createHash } from "node:crypto";
import type { AgentSessionItem } from "../ai/managed-agents";
import type { CafeKnowledge } from "../business/workforce-store";
import { decoded, mcpCallFailed } from "./mcp-calls";
import { nativeToolResult } from "./generative-ui";
import { plainName, type Concept } from "./learning";
import type { UniversalLesson } from "./workspace-contract";

/** Checked results a lesson needs before it is offered for every café. */
export const enoughResults = 3;
/** How alike two results must read, in general words, to be the same lesson. */
export const sameLesson = 0.72;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wholeWords = (text: string) => `(?<![\\p{L}\\p{N}])${text}(?![\\p{L}\\p{N}])`;

/** A café's words made general: its menu items become the way they are sold, and the names it uses, money and contact
 * details are taken out. */
export function inGeneralWords(text: string, menu: ReadonlyMap<string, string>, names: ReadonlyMap<string, string>) {
  let general = text.normalize("NFC").replace(/https?:\/\/\S+|\S+@\S+\.\S+/g, "(contact)").replace(/\+?\d[\d ().-]{8,}\d/g, "(contact)")
    .replace(/[$€£¥]\s?\d[\d.,]*\d|[$€£¥]\s?\d|\b\d[\d.,]*\s?(?:dollars?|cents?|usd|eur|gbp)\b/gi, "a set amount");
  // The longest name first, so "Iced Pistachio Latte" is not read as "Latte". A person's name can be an ordinary word, so only as written.
  const known = [...[...names].map(([name, stands]) => ({ name, stands, flags: "gu" })), ...[...menu].map(([name, stands]) => ({ name, stands, flags: "giu" }))]
    .filter(({ name }) => name.trim()).sort((a, b) => b.name.length - a.name.length);
  for (const { name, stands, flags } of known) general = general.replace(new RegExp(wholeWords("(?:([Aa]n?|[Tt]he) )?" + escaped(name.trim()) + "(e?s)?"), flags), (_, article?: string, plural?: string) =>
    (!article || /^(?:the|an?) /.test(stands) ? "" : /^an?$/i.test(article) ? (/^[aeiou]/i.test(stands) ? article[0] + "n " : article[0] + " ") : article + " ") + stands + (plural ? "s" : ""));
  return general.replace(/\s+/g, " ").trim();
}

const calendar = new Set("monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december am pm i".split(" "));
/** Capitalised words left inside a sentence. Any of them can be a name the app does not know, so a person reads them. */
export const possibleNames = (text: string) => [...new Set([...text.matchAll(/(?<=[\p{L}\p{N},;:)'"’] )\p{Lu}[\p{L}\p{N}'’&-]*/gu)].map(([word]) => word)
  .filter(word => !calendar.has(word.toLowerCase().replace(/s$/, "")) && !calendar.has(word.toLowerCase())))];

type Row = { path: string; text: string; numbers: Map<string, number> };
/** Every object in a tool's answer, with its own figures and words. Where it sits is kept without list positions. */
function rowsOf(value: unknown, path = ""): Row[] {
  if (Array.isArray(value)) return value.flatMap(item => rowsOf(item, path + "[]"));
  if (!value || typeof value !== "object") return [];
  const numbers = new Map<string, number>(), words: string[] = [], inner: Row[] = [];
  const own = (object: object, prefix: string) => { for (const [key, part] of Object.entries(object)) {
    if (typeof part === "number") numbers.set(prefix + key, part);
    else if (typeof part === "string") words.push(part);
    else if (Array.isArray(part)) inner.push(...rowsOf(part, path + "." + prefix + key + "[]"));
    else if (part && typeof part === "object") own(part, prefix + key + ".");
  } };
  own(value, "");
  return [{ path, text: " " + plainName(words.join(" ")) + " ", numbers }, ...inner];
}

/** The figure worked out again from the reads the check named: a figure in them, a total, or a count, over every row or
 * over the rows that name an item the plan is about. Nothing here knows any provider's fields. */
export function recomputed(amount: number, items: readonly AgentSessionItem[], reads: readonly { call: string; tool: string }[], about: readonly string[]) {
  const named = about.map(name => " " + plainName(name) + " ").filter(name => name.trim());
  const totals = new Map<string, { sum: number; count: number; tool: string; key: string; which: string }>();
  for (const { call, tool } of reads) {
    const item = items.find(entry => entry.type === "mcp_call" && entry.id === call);
    if (item?.type !== "mcp_call" || mcpCallFailed(item)) continue;
    const result = nativeToolResult(decoded(item.output));
    const answers = !result.success ? [decoded(item.output)] : result.data.structuredContent ? [result.data.structuredContent]
      : result.data.content.flatMap(part => part.type === "text" ? [decoded(part.text)] : []);
    for (const row of answers.flatMap(answer => rowsOf(answer))) for (const which of ["every row", ...(named.some(name => row.text.includes(name)) ? ["the rows naming it"] : [])]) {
      for (const [key, figure] of [["rows", 1] as const, ...row.numbers]) {
        const id = JSON.stringify([tool, row.path, key, which]), total = totals.get(id) ?? { sum: 0, count: 0, tool, key, which };
        totals.set(id, { ...total, sum: total.sum + figure, count: total.count + 1 });
      }
    }
  }
  const close = (figure: number) => Math.abs(figure - amount) <= Math.max(0.005, Math.abs(amount) * 1e-9);
  // Counting rows can agree by accident when nothing says which rows matter.
  const found = [...totals.values()].filter(total => close(total.sum) && !(total.key === "rows" && total.which === "every row"))
    .sort((a, b) => Number(b.which !== "every row") - Number(a.which !== "every row"))[0];
  return found && `${found.key === "rows" ? "Count" : "Total of " + found.key} over ${found.which}, from ${found.tool}`;
}

export type CafeRecords = { cafe: string; records: readonly CafeKnowledge[]; menu: ReadonlyMap<string, string>; names: ReadonlyMap<string, string> };
export type CafeResult = { id: string; cafe: string; playbook?: string; text: string; at: string; met: boolean; metric: string; reached: number; target: string; amount: number; recomputed?: string };

/** Results a café's own plans reached or missed, in general words. Only a plan the owner accepted, that was carried out and
 * then measured, counts, and only while that finding stands. */
export function cafeResults({ cafe, records, menu, names }: CafeRecords, recompute: (finding: CafeKnowledge, about: readonly string[]) => string | undefined): CafeResult[] {
  const decisions = new Map(records.map(row => [row.id, row]));
  return records.flatMap(finding => {
    const { outcome, measurement } = finding.evidence ?? {}, decision = outcome && decisions.get(outcome.decision.id), review = decision?.evidence?.review;
    if (!outcome || !measurement || !["met", "missed"].includes(outcome.result) || finding.retired || finding.basis_changed || finding.status === "contradicted" ||
        !decision || decision.revision !== outcome.decision.revision || decision.role || decision.retired || !decision.evidence?.choice?.accepted || !review) return [];
    const said = " " + plainName(decision.lesson + " " + review.metric) + " ";
    const about = [...menu.keys()].filter(name => said.includes(" " + plainName(name) + " ") || said.includes(" " + plainName(name) + "s "));
    const general = (text: string) => inGeneralWords(text, menu, names);
    return [{ id: decision.id, cafe, playbook: decision.evidence.basis.find(ref => decisions.get(ref.id)?.kind === "playbook")?.id,
      text: general(decision.lesson), at: new Date(finding.recorded_at).toISOString(), met: outcome.result === "met", amount: measurement.amount,
      metric: general(review.metric), reached: review.target ? Math.round(measurement.amount / review.target * 100) : 0,
      target: general(`${review.metric}: ${review.direction === "at_most" ? "at most" : "at least"} ${review.target} ${review.unit}`), recomputed: recompute(finding, about) }];
  });
}

const alike = (a: readonly number[], b: readonly number[]) => a.reduce((total, value, i) => total + value * b[i], 0);

/** The same lesson from any café, counted together. A lesson is offered only when enough of its results were worked out
 * again from their reads and more reached the target than missed it. Which cafés they came from is not shown. */
export function universalLessons(results: readonly CafeResult[], meanings: readonly (readonly number[])[], shared: ReadonlySet<string>): UniversalLesson[] {
  const groups: { meaning: readonly number[]; results: CafeResult[] }[] = [];
  results.map((result, i) => ({ result, meaning: meanings[i] })).sort((a, b) => a.result.at.localeCompare(b.result.at)).forEach(({ result, meaning }) => {
    const own = groups.find(group => result.playbook && group.results.some(other => other.cafe === result.cafe && other.playbook === result.playbook));
    const [closest] = groups.map(group => ({ group, score: alike(group.meaning, meaning) })).filter(({ score }) => score >= sameLesson).sort((a, b) => b.score - a.score);
    const group = own ?? closest?.group;
    if (group) group.results.push(result); else groups.push({ meaning, results: [result] });
  });
  return groups.map(({ results }) => {
    const [first] = results, checked = results.filter(result => result.recomputed), met = checked.filter(result => result.met).length, missed = checked.length - met;
    const id = "AICAFE:lesson-" + createHash("sha256").update(first.id).digest("hex").slice(0, 10), cafes = new Set(checked.map(result => result.cafe)).size;
    return { id, text: first.text, met, missed, unchecked: results.length - checked.length, cafes, shared: shared.has(id),
      ready: checked.length >= enoughResults && met > missed, names: possibleNames(results.map(result => result.text + ". " + result.target).join(". ")),
      results: results.map(({ text, target, amount, metric, reached, met, recomputed, at }) => ({ text, target, amount, metric, reached, met, recomputed: recomputed ?? null, day: at.slice(0, 10) })) };
  }).sort((a, b) => Number(b.ready) - Number(a.ready) || b.met - a.met || a.id.localeCompare(b.id));
}

/** Where an approved lesson lives, in Git with the rest of what every café starts with. */
export const lessonFile = "skills/workforce/cafe-general-management/references/cafe-lessons.tsv";
const cell = (text: string) => text.replace(/\s+/g, " ").trim();
/** The lesson as a row of that file, without any café's own figures. A person checks the wording and adds it in a reviewed change. */
export function lessonRow(lesson: UniversalLesson) {
  const checked = lesson.results.filter(result => result.recomputed), reached = checked.map(result => result.reached);
  return [lesson.id, cell(lesson.text).slice(0, 80), cell(lesson.text), checked.length ? `${cell(checked[0].metric)}: ${Math.min(...reached)}% to ${Math.max(...reached)}% of the target that was set` : "",
  lesson.missed ? `${lesson.missed} of ${lesson.met + lesson.missed} checks missed the target.` : "None of the checks missed. Few checks so far.",
  `${lesson.met} of ${lesson.met + lesson.missed} checks reached the target, ${lesson.cafes === 1 ? "one café" : "several cafés"}. This does not show the idea caused it.`].join("\t");
}
