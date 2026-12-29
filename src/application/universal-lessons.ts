import { inCafeTime } from "./cafe-clock";
import { createHash } from "node:crypto";
import type { AgentSessionItem } from "../ai/managed-agents";
import type { CafeKnowledge } from "../business/workforce-store";
import { employeeMeasured } from "./decision-review";
import { decoded, mcpCallFailed } from "./mcp-calls";
import { nativeToolResult } from "./generative-ui";
import { plainName, type Concept } from "./learning";
import type { UniversalLesson } from "./workspace-contract";

/** How alike two results must read, in general words, to be shown together. */
export const readsAlike = 0.65;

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

/** Where the amount can be found in the reads the check named: a figure in one row, a total, or a count, and whether the
 * rows, or the question the call asked, name the item the plan is about. An equal figure can still be another quantity, and
 * an average or a share is in no row, and nothing here knows any provider's fields. So this only shows a person where to
 * look, and finding nothing decides nothing. */
export function foundIn(amount: number, items: readonly AgentSessionItem[], reads: readonly { call: string; tool: string }[], about: readonly string[]) {
  const named = about.map(name => " " + plainName(name) + " ").filter(name => name.trim()), names = (text: string) => named.some(name => text.includes(name));
  // Narrowest first. Counting rows can agree by accident when nothing says which rows matter, so the last is never counted.
  const scopes = ["the rows naming it", "every row of a call that asked for it", named.length ? "every row, though nothing in the call names it" : "every row"];
  const close = (figure: number) => Math.abs(figure - amount) <= Math.max(0.005, Math.abs(amount) * 1e-9);
  const totals = scopes.map(() => new Map<string, { sum: number; tool: string; key: string; alone: boolean }>());
  for (const { call, tool } of reads) {
    const item = items.find(entry => entry.type === "mcp_call" && entry.id === call);
    if (item?.type !== "mcp_call" || mcpCallFailed(item)) continue;
    const result = nativeToolResult(decoded(item.output)), asked = names(" " + plainName(typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? "")) + " ");
    const answers = !result.success ? [decoded(item.output)] : result.data.structuredContent ? [result.data.structuredContent]
      : result.data.content.flatMap(part => part.type === "text" ? [decoded(part.text)] : []);
    for (const row of answers.flatMap(answer => rowsOf(answer))) for (const [scope, applies] of [names(row.text), asked, true].entries()) {
      if (applies) for (const [key, figure] of [...(scope < 2 ? [["", 1] as const] : []), ...row.numbers]) {
        const id = JSON.stringify([tool, row.path, key]);
        const before = totals[scope].get(id);
        totals[scope].set(id, { tool, key, sum: (before?.sum ?? 0) + figure, alone: !!before?.alone || (key !== "" && close(figure)) });
      }
    }
  }
  const seen = new Set<string>();
  return [...new Set(totals.flatMap((places, scope) => [...places].flatMap(([id, { sum, key, tool, alone }]) => {
    if (!(alone || close(sum)) || seen.has(id)) return [];
    seen.add(id);
    return [`${!key ? "count over" : close(sum) ? `total of "${key}" over` : `one "${key}" among`} ${scopes[scope]}, from ${tool}`];
  })))];
}

/** `kinds` are every way a café can sell an item, in words. */
export type CafeRecords = { cafe: string; kinds: readonly string[]; records: readonly CafeKnowledge[]; menu: ReadonlyMap<string, string>; names: ReadonlyMap<string, string>; zone?: string };
/** `kinds` are the ways of selling the idea is about, so an idea for sweet snacks is never counted with one for savory snacks. */
export type CafeResult = { id: string; cafe: string; playbook?: string; text: string; kinds: readonly string[]; at: string; met: boolean; metric: string; atMost: boolean; reached: number; target: string; amount: number; how: string; byOwner: boolean; found: string[] };

/** Results a café's own plans reached or missed, in general words. Only a plan the owner accepted, that was carried out and
 * then measured, counts, and only while that finding stands. */
export function cafeResults({ cafe, kinds: allKinds, records, menu, names, zone }: CafeRecords, find: (finding: CafeKnowledge, about: readonly string[]) => string[]): CafeResult[] {
  const decisions = new Map(records.map(row => [row.id, row]));
  return records.flatMap(finding => {
    const { outcome, measurement } = finding.evidence ?? {}, decision = outcome && decisions.get(outcome.decision.id), review = decision?.evidence?.review;
    if (!outcome || !measurement || !["met", "missed"].includes(outcome.result) || finding.retired || finding.basis_changed || finding.status === "contradicted" ||
        !decision || decision.revision !== outcome.decision.revision || decision.role || decision.retired || !decision.evidence?.choice?.accepted || !review) return [];
    const said = " " + plainName(decision.lesson + " " + review.metric) + " ";
    const about = [...menu.keys()].filter(name => said.includes(" " + plainName(name) + " ") || said.includes(" " + plainName(name) + "s "));
    const general = (text: string) => inGeneralWords(text, menu, names);
    const text = general(decision.lesson), kinds = allKinds.filter(kind => text.toLowerCase().includes(kind)).sort();
    return [{ id: decision.id, cafe, kinds, playbook: decision.evidence.basis.find(ref => decisions.get(ref.id)?.kind === "playbook")?.id,
      text, at: inCafeTime(new Date(finding.recorded_at).toISOString(), zone), met: outcome.result === "met", amount: measurement.amount,
      metric: general(review.metric), atMost: review.direction === "at_most", how: general(measurement.method), byOwner: measurement.limitations !== employeeMeasured, reached: review.target ? Math.round(measurement.amount / review.target * 100) : 0,
      target: general(`${review.metric}: ${review.direction === "at_most" ? "at most" : "at least"} ${review.target} ${review.unit}`), found: find(finding, about) }];
  });
}

const alike = (a: readonly number[], b: readonly number[]) => a.reduce((total, value, i) => total + value * b[i], 0);
const lessonId = (result: CafeResult) => "AICAFE:lesson-" + createHash("sha256").update(result.id).digest("hex").slice(0, 10);
const sameKinds = (a: CafeResult, b: CafeResult) => !a.kinds.length || !b.kinds.length || a.kinds.join() === b.kinds.join();

/** Results that read alike, from any café, shown together for a person to read. Closeness of meaning cannot tell an idea
 * from its opposite, so none of them counts until that person says so. Cafés are numbered, never named. */
export function universalLessons(results: readonly CafeResult[], meanings: readonly (readonly number[])[], shared: ReadonlySet<string>): UniversalLesson[] {
  const groups: { meaning: readonly number[]; results: CafeResult[] }[] = [], cafes = [...new Set(results.map(result => result.cafe))];
  results.map((result, i) => ({ result, meaning: meanings[i] })).sort((a, b) => Date.parse(a.result.at) - Date.parse(b.result.at)).forEach(({ result, meaning }) => {
    const own = groups.find(group => result.playbook && group.results.some(other => other.cafe === result.cafe && other.playbook === result.playbook));
    const [closest] = groups.filter(group => group.results.every(other => sameKinds(other, result)))
      .map(group => ({ group, score: alike(group.meaning, meaning) })).filter(({ score }) => score >= readsAlike).sort((a, b) => b.score - a.score);
    const group = own ?? closest?.group;
    if (group) group.results.push(result); else groups.push({ meaning, results: [result] });
  });
  return groups.sort((a, b) => b.results.length - a.results.length).map(({ results: [first, ...others] }) => ({
    id: lessonId(first), text: first.text,
    names: possibleNames([first, ...others].map(result => result.text + ". " + result.target).join(". ")),
    results: [first, ...others].map(result => { const { text, metric, atMost, target, amount, reached, met, how, byOwner, found } = result;
      return { id: lessonId(result), cafe: cafes.indexOf(result.cafe) + 1, text, metric, atMost, target, amount, reached, met, how, byOwner, found, shared: shared.has(lessonId(result)), day: result.at.slice(0, 10) }; }),
  }));
}

/** How close in meaning a search must be to a shared lesson, and how many it can bring. */
const closeEnough = 0.35, mostLessons = 3;
export type SharedLesson = { record: Record<string, string>; meaning: readonly number[] };
/** What a shared lesson is about, in the words its closeness is measured by. */
export const lessonTopic = (record: Record<string, string>) => record.label + ". " + record.summary;
/** The shared lessons a café's own search is about, closest first. */
export const closestLessons = (meaning: readonly number[], lessons: readonly SharedLesson[]) => lessons.map(({ record, meaning: about }) => ({ record, score: alike(meaning, about) }))
  .filter(({ score }) => score >= closeEnough).sort((a, b) => b.score - a.score).slice(0, mostLessons).map(({ record }) => record);

/** Where an approved lesson lives, in Git with the rest of what every café starts with. */
export const lessonFile = "skills/workforce/cafe-general-management/references/cafe-lessons.tsv";
