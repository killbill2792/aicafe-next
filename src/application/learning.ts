import { createHash } from "node:crypto";
import { z } from "zod";
import type { AgentSessionItem } from "../ai/managed-agents";
import { appInput, colleaguePrefix, connectionStep, drawingTools, ownTools, planReply, promptUserName, unshownCards } from "./conversation-contract";
import { cardWords } from "./generative-ui";
import { changedSomething, mcpCallFailed, partDone, readsTheSource, serviceRead } from "./mcp-calls";
import { goalPieces } from "../integration/business-mcp";
import { computerTool, shellTool } from "../integration/vercel-desktop";
import { v5 as uuidv5 } from "uuid";
import { ownSystem, withLinks } from "../business/workforce-store";
import type { CafeKnowledge, CafeKnowledgeInput, DecisionCheck, KnowledgeLink, ReviewPeriod, KnowledgeEvidence, SavedProof, SourceRead } from "../business/workforce-store";

// What an employee keeps from a piece of work that just ended. The app writes the record of that work from the
// session's saved items, a short run of the same employee returns this form, and the app saves it. Nothing here
// names a role, a task or a provider.

type Entry = { id: string; earlier?: true; owner?: string; asked?: string; told?: string; me?: string; tool?: string; args?: string; result?: string };
export type LearningNote = { id: string; path: string; content: string; revision: number; updated_at: number };

const shown = 300, replyShown = 2_000, recordBudget = 24_000, entryLimit = 150;
/** Longer text is shown cut, so the form may not replace or retire it. A longer note is a log. */
export const noteShown = 1_500;
export const isLog = (content: string) => content.length > noteShown;
/** Where the app keeps what a form returned, apart from notes an employee or a meeting wrote. */
export const learnedPath = "learned/";
/** The one note the app writes from its own records, so no form may replace it. */
export const resultsPath = learnedPath + "results.md";

export const cut = (text: string, limit: number) => text.length > limit ? text.slice(0, limit) + "…" : text;
const json = (value: unknown) => {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value) as unknown; } catch { return value; }
};
const words = (item: { content?: readonly object[] }) => (item.content ?? [])
  .map(part => "text" in part && typeof part.text === "string" ? part.text : "").join("\n").trim();
/** A tool result as its text, without the MCP envelope. OpenAI returns what a function call gave as a list of text parts. */
const resultText = (output: unknown) => {
  const value = Array.isArray(output) ? { content: output } : json(output);
  const content = value && typeof value === "object" && "content" in value && Array.isArray(value.content) ? words(value as { content: object[] }) : "";
  return content || (typeof value === "string" ? value : JSON.stringify(value ?? null));
};
/** The cards among these items the owner was shown, with what each says. A drawing tool can refuse inside a successful
 * call, and a call that says nothing itself can complete an earlier card, so every drawing call is looked at. */
function shownCards(items: readonly AgentSessionItem[]) {
  const unshown = unshownCards(items.flatMap(item => {
    if (item.type !== "mcp_call" || item.server_label !== "aicafe") return [];
    const args = (json(item.arguments) ?? {}) as { title?: unknown; spec?: unknown; patches?: unknown }, output = json(item.output) as { structuredContent?: unknown } | null;
    const answer = output?.structuredContent ?? json(resultText(item.output));
    return [{ key: item as AgentSessionItem, name: item.name ?? "", title: typeof args.title === "string" ? args.title : undefined, failed: mcpCallFailed(item) || item.status === "incomplete",
      spec: !!args.spec, patches: !!args.patches, ok: answer && typeof answer === "object" && "ok" in answer ? answer.ok : undefined }];
  }));
  return new Map(items.flatMap(item => { const said = unshown.has(item) ? "" : cardWords(item); return said ? [[item, said] as const] : []; }));
}
/** The ID of the colleague or staff member a delivered message is from. */
const senderOf = (text: string) => { const sent = json(text.slice(colleaguePrefix.length)) as { from?: { id?: unknown } } | undefined; return typeof sent?.from?.id === "string" ? sent.from.id.toLowerCase() : ""; };
/** The owner's reply to a question the employee asked arrives as that call's result, not as a message. */
function ownerAnswers(output: unknown) {
  const value = json(resultText(output));
  if (!value || typeof value !== "object" || !("answers" in value) || !value.answers || typeof value.answers !== "object") return [];
  return Object.values(value.answers as Record<string, { question?: unknown; chosen?: unknown; text?: unknown } | null>).flatMap(answer => {
    if (typeof answer?.question !== "string") return [];
    const said = [...(Array.isArray(answer.chosen) ? answer.chosen : []), answer.text].filter(v => typeof v === "string" && v.trim()).join("; ");
    return said ? [{ asked: answer.question, owner: said }] : [];
  });
}

/** Tools that only look into the employee's own notes and history, or at what tools there are. */
const ownMemory = /^(notes|history)\.|^list_mcp_/;
/** The read this item is, when it brought something from outside the app's own memory and team: any connected service, the
 * café computer or the web. The one test for a plan's check, a lesson and an everyday save alike. */
export function sourceRead(item: AgentSessionItem): SourceRead | undefined {
  if (item.type === "web_search_call") return item.id && item.status === "completed" ? { call: item.id, tool: item.type, outside: true } : undefined;
  if (item.type !== "mcp_call" || !item.id || !item.name || item.status !== "completed" || item.name === connectionStep
    || ownTools.has(item.name) || drawingTools.has(item.name) || ownMemory.test(item.name) || mcpCallFailed(item)) return;
  return { call: item.id, tool: item.name, ...(readsTheSource(item.name, item.server_label) ? {} : { outside: true as const }) };
}
/** Where an answer's own read came from, for the owner: a connected service, the café computer's browser or the web. A command
 * on the computer, a step that only wrote something and a guide or note of the app's own are no source. */
export function answerSource(item: AgentSessionItem) {
  if (item.type === "web_search_call") return sourceRead(item) && "web";
  const source = item.type !== "mcp_call" || !item.name ? undefined
    : item.server_label === "aicafe" && item.name === computerTool ? computerTool : serviceRead(item.name, item.server_label);
  return source && sourceRead(item) && source;
}
/** What a read answered, as text. */
const answerText = (item: AgentSessionItem) => "output" in item && item.output != null ? resultText(item.output) : "";
/** Who this item brings words from: the owner, in a message or in the answer to a question, or a colleague or staff member. */
function wordsFrom(item: AgentSessionItem): "owner" | "team" | undefined {
  if (item.type === "function_call_output") return ownerAnswers(item.output).length ? "owner" : undefined;
  if (item.type !== "message" || item.role !== "user") return;
  const text = words(item);
  // The app sends the owner's words about a plan on to its employee: they are still the owner's.
  return text.startsWith(planReply) ? "owner" : appInput(text) ? undefined : text.startsWith(colleaguePrefix) ? "team" : "owner";
}

/** Whether a colleague or staff member said this: it stands behind the job it was said for, whenever that ends. */
export const teamsWords = (item: AgentSessionItem) => wordsFrom(item) === "team";
/** Whether this is the owner's answer to a question. */
export const ownersAnswer = (item: AgentSessionItem) => item.type === "function_call_output" && ownerAnswers(item.output).length > 0;
/** What the owner, a colleague or a staff member asked in this message; nothing for one of the app's own. */
export const requestWords = (item: Parameters<typeof wordsFrom>[0]) => wordsFrom(item) && item.type === "message" ? cut(words(item).replace(colleaguePrefix, ""), replyShown) : undefined;

/** Steps that bring what a page or a program showed, not what a connected service answered. The app knows which address was opened,
 * and nothing about whose figures were on it. */
const outsideReads: ReadonlySet<string> = new Set([computerTool, shellTool, "web_search_call"]);
/** Whether everything that was read came from outside a connected service. */
export const onlyOutside = (reads: readonly Pick<SourceRead, "tool" | "outside">[]) => reads.length > 0 && reads.every(read => read.outside || outsideReads.has(read.tool));
const number = /(?<![\p{L}\p{N}_.:/-]|\d,)(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![\p{L}\p{N}_:/-]|\.\d)/gu;
/** The figures in a text or in JSON. One that is part of an ID, a date, a time or a longer number is not one. */
const figures = (text: string) => (text.replace(/":/g, '": ').replace(/,(?!\d{3}(?!\d))/g, ", ").match(number) ?? []).map(found => Number(found.replaceAll(",", "")));
/** The amounts in a text, also one written together with its unit, such as "8oz", or as a fraction. */
const amounts = (text: string) => [...text.matchAll(/(\d+)\s*\/\s*(\d+)|\d+(?:[.,]\d+)*/g)].flatMap(([all, over, under]) => over && Number(under) ? [Number(over) / Number(under), Number(over), Number(under)]
  : [Number(all.replaceAll(",", "")), Number(all.replace(",", "."))].filter(Number.isFinite));
/** Whether these figures are in what a connected service answered, or were worked out from it. An equal figure can still be another
 * quantity, so this says where a figure is, never that it is right. */
export function shownIn(stated: readonly number[], answers: readonly { tool: string; text: string; outside?: true }[]): SavedProof["shown"] {
  const direct = answers.filter(({ tool, outside }) => !outside && !outsideReads.has(tool));
  if (!stated.length || !direct.length) return;
  const seen = direct.flatMap(({ text }) => figures(text)), close = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.005, Math.abs(a) * 1e-9);
  return stated.every(figure => seen.some(other => close(figure, other))) ? "read" : "worked_out";
}
/** The figures an entry states: its measurement's, or those in its words. Dates and times are not figures. */
const statedFigures = ({ lesson, measurement }: { lesson?: unknown; measurement?: unknown }) => {
  if (measurement && typeof measurement === "object" && "amount" in measurement && typeof measurement.amount === "number") return [measurement.amount];
  return typeof lesson === "string" ? figures(lesson.replace(datesAndTimes, " ")) : [];
};
const datesAndTimes = /\b\d{4}-\d{2}(?:-\d{2})?\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{4})?\b|\b\d{1,2}(?::\d{2})?\s*[ap]\.?m\b|\b20\d{2}\b/gi;

/** What stands behind an entry, as the app itself saw it. No employee can choose or change this. */
export type EvidenceLabel = "Direct source" | "Calculated from a direct source" | "Verified delivery" | "Owner reported" | "External report" | "Analysis" | "Unverified";
export function evidenceLabel({ author, evidence }: Pick<CafeKnowledge, "author" | "evidence">): EvidenceLabel {
  const { proof, check, basis = [], delivery, measurement } = evidence ?? {};
  if (delivery) return delivery.state === "sent" ? "Verified delivery" : "Unverified";
  if (author === "owner") return "Owner reported";
  const reads = [...(proof?.reads ?? []), ...(check?.reads ?? [])], shown = proof?.shown ?? check?.shown;
  if (reads.length) return onlyOutside(reads) ? "External report" : shown === "read" ? "Direct source" : shown ? "Calculated from a direct source" : "Analysis";
  if (!measurement && proof?.messages.some(message => message.from === "owner")) return "Owner reported";
  return basis.length || (!measurement && proof?.messages.length) ? "Analysis" : "Unverified";
}

/** Whether anything at all stands behind an entry. */
export const rests = (proof: SavedProof | undefined): proof is SavedProof => !!proof && proof.reads.length + proof.messages.length > 0;
/** The evidence of an entry that carries nothing but its proof: what it rests on, or only the job it was learned in. */
export const proofOnly = (proof: SavedProof | undefined): KnowledgeEvidence | undefined => proof && (proof.jobs || rests(proof)) ? { basis: [], proof } : undefined;
/** An entry whose evidence is no more than what it was saved on, so its title and text are all there is to it. */
export const plainEntry = ({ evidence }: Pick<CafeKnowledge, "evidence">) =>
  !evidence || (!evidence.basis.length && Object.keys(evidence).every(key => key === "basis" || key === "proof" || key === "sent"));
/** What an entry shows until the work that saved it ends, which is when the app knows what stood behind it. */
export const proofLater = "not yet: the app adds it when the work that saved this ends";
/** Saved knowledge as an employee reads it: what the app saw behind an entry, in words in place of its call IDs. */
export function withProof<K extends CafeKnowledge>(row: K) {
  if (!row.evidence?.proof && row.author === "owner") return row;
  const { evidence, ...entry } = row, saved: KnowledgeEvidence = evidence ?? { basis: [] }, { proof, sent, ...others } = saved;
  const seen = rests(proof) ? { evidence: evidenceLabel(row), ...(proof.reads.length ? { read: [...new Set(proof.reads.map(read => read.tool))] } : {}),
    ...(proof.messages.length ? { told_by: [...new Set(proof.messages.map(message => message.from))] } : {}) } : undefined;
  return { ...entry, ...(evidence && !plainEntry(row) ? { evidence: others } : {}),
    proof: seen ?? (others.basis.length ? { evidence: evidenceLabel(row), rests_on: "the entries in evidence.basis" } : sent && !proof ? proofLater : evidence?.check || evidence?.delivery ? { evidence: evidenceLabel(row) } : "Unverified: nothing recorded") } as unknown as K;
}

/** The work in these saved items that has something to learn from: turns with the owner's words, and turns nobody
 * wrote to (a routine's delivery is not a saved message) in which a tool was used. A message between employees
 * belongs to a job, and that job's own end covers it. `to` is the last item read; an unfinished item ends the read.
 * Turns in `keep` stay whatever happened in them. Those in `held` belong to a job that is not over: only the owner's words
 * bring one in. `reads` are the entries that brought something from outside the app's own memory and team, `said` the
 * messages behind an entry, `worked` the entries that show something was read, done or answered, `did` those where something was
 * sent, made or changed, `acts` the calls that did it, `tried` those that looked and got nothing back, `part` what an act did not reach, `told` who sent each message of the team, and `turnOf` the turn of each entry. `elsewhere` names the session of a turn from another one,
 * and `earlier` the turns that were learned from before. */
export function workRecord(items: readonly AgentSessionItem[], keep: ReadonlySet<string> = new Set(), held: ReadonlySet<string> = new Set(), elsewhere: ReadonlyMap<string, string> = new Map(), earlier: ReadonlySet<string> = new Set()) {
  type Turn = { entries: Omit<Entry, "id">[]; owner: boolean; written: boolean; used: boolean };
  const sources = new Map<Omit<Entry, "id">, SourceRead & { turn: string; text: string }>(), spoken = new Map<Omit<Entry, "id">, SavedProof["messages"][number]>(), succeeded = new Set<Omit<Entry, "id">>(), changed = new Set<Omit<Entry, "id">>(), senders = new Map<Omit<Entry, "id">, string>(), refused = new Set<Omit<Entry, "id">>(), made = new Map<Omit<Entry, "id">, SourceRead>(), short = new Map<Omit<Entry, "id">, string>(), madeIn = new Map<Omit<Entry, "id">, string>();
  const turns = new Map<string, Turn>();
  const calls = new Map<string, { entry: Omit<Entry, "id">; item: AgentSessionItem }>();
  const cards = shownCards(items);
  let to: string | undefined;
  for (const item of items) {
    if ("status" in item && item.status === "in_progress") break;
    if (item.id) to = item.id;
    const key = ("turn_id" in item && item.turn_id) || "";
    const turn = turns.get(key) ?? { entries: [], owner: false, written: false, used: false };
    turns.set(key, turn);
    const from = elsewhere.get(key), session = from ? { session: from } : {};
    if (item.type === "message") {
      const text = words(item);
      if (item.role === "assistant") {
        if (text && item.phase !== "commentary") turn.entries.push({ me: cut(text, replyShown) });
      } else if (item.role === "user" && !appInput(text)) {
        turn.written = true;
        if (!text) continue;
        const colleague = text.startsWith(colleaguePrefix), entry = colleague ? { told: cut(text.slice(colleaguePrefix.length), replyShown) } : { owner: text };
        if (!colleague) turn.owner = true;
        else senders.set(entry, senderOf(text));
        turn.entries.push(entry);
        if (item.id) spoken.set(entry, { item: item.id, from: colleague ? "team" : "owner", ...session });
      }
      continue;
    }
    if (item.type === "function_call_output") {
      const answers = ownerAnswers(item.output);
      if (answers.length) { turn.owner = true; turn.entries.push(...answers); }
      if (item.id) for (const entry of answers) spoken.set(entry, { item: item.id, from: "owner", ...session });
      const call = calls.get(item.call_id);
      if (call) call.entry.result = cut(resultText(item.output), shown);
      if (call && changedSomething(call.item, item.output)) { changed.add(call.entry); made.set(call.entry, { call: item.call_id, tool: call.entry.tool!, ...session }); }
      const missed = call && partDone(call.item, item.output);
      if (missed) short.set(call.entry, missed);
      continue;
    }
    if (!item.type.endsWith("_call")) continue;
    const name = "name" in item && typeof item.name === "string" ? item.name : item.type;
    // Reading notes, history, saved café knowledge or a tool list is not work done, and what is saved keeps its own readers;
    // a question to the owner is recorded with its answer.
    if (ownMemory.test(name) || name === "cafe_knowledge" || name === promptUserName) continue;
    const card = cards.get(item);
    if (card) {
      const entry = { me: cut(card, replyShown) };
      turn.used = true;
      turn.entries.push(entry);
      succeeded.add(entry);
      // What was made for the owner to see.
      changed.add(entry);
      continue;
    }
    const entry = { ...(earlier.has(key) ? { earlier: true as const } : {}), tool: name, ...("arguments" in item ? { args: cut(typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {}), shown) } : {}),
      ...("output" in item && item.output != null ? { result: cut(resultText(item.output), shown) }
        : "error" in item && item.error != null ? { result: "Failed: " + cut(JSON.stringify(item.error), shown) } : {}) };
    turn.used = true;
    turn.entries.push(entry);
    const read = sourceRead(item);
    if (read) sources.set(entry, { ...read, ...session, turn: key, text: answerText(item) });
    if ("status" in item && item.status === "completed" && !(item.type === "mcp_call" && mcpCallFailed(item))) succeeded.add(entry);
    else if (item.type === "mcp_call" || item.type === "web_search_call") refused.add(entry);
    if (changedSomething(item)) { changed.add(entry); if (item.id) made.set(entry, { call: item.id, tool: name, ...session }); }
    if ("call_id" in item && typeof item.call_id === "string") calls.set(item.call_id, { entry, item });
  }
  const all = [...turns].filter(([key, turn]) => keep.has(key) || earlier.has(key) || turn.owner || (!turn.written && turn.used && !held.has(key)))
    .flatMap(([key, turn]) => turn.entries.map(entry => (madeIn.set(entry, key), entry)));
  // Every word of the owner stays; the latest other entries fill what is left.
  const kept = new Set(all.filter(entry => entry.owner !== undefined));
  let free = recordBudget - JSON.stringify([...kept]).length;
  for (const entry of [...all].reverse()) {
    if (kept.has(entry)) continue;
    free -= JSON.stringify(entry).length;
    if (free < 0 || kept.size >= entryLimit) break;
    kept.add(entry);
  }
  const count = { owner: 0, told: 0, read: 0, reply: 0 };
  const reads = new Map<string, SourceRead & { turn: string; text: string }>(), said = new Map<string, SavedProof["messages"][number]>(), worked = new Set<string>(), did = new Set<string>(), acts = new Map<string, SourceRead>(), tried = new Set<string>(), part = new Map<string, string>(), told = new Map<string, string>(), turnOf = new Map<string, string>();
  const record: Entry[] = all.filter(entry => kept.has(entry)).map(entry => {
    const kind = entry.owner !== undefined ? "owner" : entry.told !== undefined ? "told" : entry.tool !== undefined ? "read" : "reply";
    const id = kind + "-" + ++count[kind], source = sources.get(entry), message = spoken.get(entry);
    if (source) reads.set(id, source);
    if (message) said.set(id, message);
    if (succeeded.has(entry) || kind === "told") worked.add(id);
    if (changed.has(entry)) did.add(id);
    if (made.has(entry)) acts.set(id, made.get(entry)!);
    if (refused.has(entry)) tried.add(id);
    if (short.has(entry)) part.set(id, short.get(entry)!);
    if (senders.has(entry)) told.set(id, senders.get(entry)!);
    turnOf.set(id, madeIn.get(entry)!);
    return { id, ...entry };
  });
  return { record, to, reads, said, worked, did, acts, tried, part, told, turnOf };
}

/** What a form says something came from, as the reads and the owner's messages behind those entries of the record, and whether the
 * figures in it are there. */
export function namedProof(from: readonly string[], { reads, said }: Pick<ReturnType<typeof workRecord>, "reads" | "said">, session: string, lesson = ""): SavedProof {
  const named = [...new Set(from)], shown = shownIn(statedFigures({ lesson }), named.flatMap(id => reads.get(id) ?? []));
  return { session, ...(shown ? { shown } : {}), reads: named.flatMap(id => { const read = reads.get(id); return read ? [{ call: read.call, tool: read.tool, ...(read.outside ? { outside: read.outside } : {}), ...(read.session ? { session: read.session } : {}) }] : []; }),
    messages: [...new Map(named.flatMap(id => { const message = said.get(id); return message ? [[message.item, message] as const] : []; })).values()] };
}

/** Shared entries this work saved or changed, by ID: the turn it happened in, the version it made, and what that turn had read
 * and been told before it. That says what came before the save, not which read gave a figure. */
export function savedEntries(items: readonly AgentSessionItem[]) {
  type Behind = Pick<SavedProof, "reads" | "messages" | "shown">;
  const saved = new Map<string, Behind & { turn: string; revision?: number }>(), turns = new Map<string, Behind & { answers: { tool: string; text: string; outside?: true }[] }>();
  for (const item of items) {
    if ("status" in item && item.status === "in_progress") break;
    const turn = "turn_id" in item && item.turn_id;
    if (!turn) continue;
    const before = turns.get(turn) ?? { reads: [], messages: [], answers: [] }, from = wordsFrom(item), read = sourceRead(item);
    turns.set(turn, before);
    if (from && item.id) before.messages.push({ item: item.id, from });
    if (read) { before.reads.push(read); before.answers.push({ tool: read.tool, text: answerText(item), ...(read.outside ? { outside: read.outside } : {}) }); }
    if (item.type !== "mcp_call" || !["remember_cafe_knowledge", "revise_cafe_knowledge", "propose_plan"].includes(item.name ?? "") || mcpCallFailed(item)) continue;
    const args = json(item.arguments), made = json(resultText(item.output));
    // A correction sends the whole new version inside its own field.
    const stated = args && typeof args === "object" ? "replacement" in args && args.replacement && typeof args.replacement === "object" ? args.replacement : args : {}, shown = shownIn(statedFigures(stated), before.answers);
    if (args && typeof args === "object" && "id" in args && typeof args.id === "string") saved.set(args.id.toLowerCase(), { turn, reads: [...before.reads], messages: [...before.messages], ...(shown ? { shown } : {}),
      ...(made && typeof made === "object" && "revision" in made && typeof made.revision === "number" ? { revision: made.revision } : {}) });
  }
  return saved;
}

/** What the record is about, in words only: a quote, a number or a date would turn a search into an exact lookup. */
export const recordTopic = (record: readonly Entry[]) => cut([...record.filter(e => e.owner), ...record.filter(e => !e.owner)]
  .map(e => [e.asked, e.owner, e.told, e.me, e.args].filter(Boolean).join(" ")).join(" ").match(/\p{L}{2,}/gu)?.join(" ") ?? "", 6_000);

/** The form for exactly this record. The provider holds the answer to this schema, so no owner message can be skipped
 * and nothing can cite a message, a read or a note that was not given. */
/** How many jobs one form asks about. The next one asks about the rest. */
export const formJobs = 20;
export function learningForm(record: readonly Entry[], notes: readonly { whole: boolean }[], shared: readonly { whole: boolean }[],
  checks: readonly (readonly string[])[] = [], plans = 0, people = 0, roles: readonly string[] = [], waiting = 0, jobs: readonly { must?: readonly string[]; chat?: readonly unknown[] }[] = [], things = 0, methods = 0) {
  const ids = record.map(entry => entry.id);
  const from = z.array(ids.length ? z.enum(ids) : z.string());
  const oneOf = (names: string[], description: string) => (names.length ? z.enum(names).nullable() : z.null()).describe(description);
  const entries = shared.map((_, i) => "shared-" + (i + 1)), seen = entries.filter((_, i) => shared[i].whole);
  const listed = (kind: string, count: number) => Array.from({ length: count }, (_, i) => kind + "-" + (i + 1));
  const about = z.array(z.string()).describe("The names of the things under things that this is about. Empty when it is about none of them");
  const measure = z.strictObject({
    aim: z.string().describe(goalPieces.aim), direction: z.enum(["at_least", "at_most"]), target: z.number(),
    unit: z.string().describe(goalPieces.unit),
    from: z.iso.date().describe("The first whole day it can be in practice after the owner agrees"), through: z.iso.date().describe("The last day to count"),
    how: z.string().describe("Which reads give the figure for those days, and how it is worked out"),
  });
  const plan = {
    problem: z.string().describe("The problem this plan answers, in one short everyday sentence with the figure behind it, such as: 14 samosas were left over yesterday. Empty when the record does not show one"),
    doing: z.string().describe("What the café does, in one short sentence in the owner's everyday words, such as: Put a sign for the new drink on the counter"),
    material: z.string().describe("A sign or other printed piece this plan needs, in two or three words, such as: counter sign. Empty when it needs none"),
    who: oneOf(Array.from({ length: people }, (_, j) => "person-" + (j + 1)), "Who carries it out, or null when that is not known"),
  };
  return z.strictObject({
    status: z.enum(["learned", "nothing_new"]),
    reason: z.string(),
    owner_messages: z.strictObject(Object.fromEntries(ids.filter(id => id.startsWith("owner-")).map(id => [id, z.strictObject({
      kind: z.enum(["request", "correction", "preference", "other"]),
      applies_to: z.string().describe("All the work this applies to, not only the example it came up in"),
    })]))),
    notebook: z.array(z.strictObject({
      kind: z.enum(["what_to_do", "how_i_do_it", "what_i_learned", "still_to_learn"]),
      title: z.string(),
      note: z.string().describe("The method or lesson. Figures from one day are already kept elsewhere"),
      applies_to: z.string().describe("The work this note is for, in the words someone would use to ask for it"),
      from,
      replaces: oneOf(notes.flatMap((note, i) => note.whole ? ["note-" + (i + 1)] : []),
        "The existing note this one takes the place of, or null for a new note"),
    })),
    team: z.array(z.strictObject({
      kind: z.enum(["fact", "playbook"]), title: z.string(),
      lesson: z.string().describe("What stays true for later work. Figures from one day and one-time requests are already kept elsewhere"), from,
      already: oneOf(entries, "The shared entry that already says this, whoever wrote it, or null"),
      replaces: oneOf(seen, "The shared entry this one takes the place of, or null for a new entry"),
      job: jobs.length ? z.string().nullable().describe("The ID of the job it was learned in, or null when it came from none of them") : z.null(),
      about,
      links: z.array(z.strictObject({
        from: z.string().describe("The name of one of the things"), relation: z.string().describe("Such as: uses, supplies, made on, promotes"), to: z.string().describe("The name of the other one"),
        quantity: z.number().nullable().describe("The amount the record gives for it, or null"), unit: z.string().describe("The amount's unit as the record has it, such as: oz. Empty without an amount"),
        variant: z.string().describe("The size, style or version it is for, such as: iced, small. Empty when it is the same for all"),
      })).describe("How the things in this lesson relate to each other, one for each version that differs. Only what the entries in from show, never what is usual elsewhere"),
    })),
    shared: z.strictObject(Object.fromEntries(seen.map(id => [id, z.strictObject({
      repeats: oneOf(entries.filter(other => other !== id), "The other entry that already says everything this one says, or null"),
    })]))),
    // Whether the figure reaches the target is worked out by the app, so the target is not in the form.
    results: z.strictObject(Object.fromEntries(checks.map((reads, i) => ["check-" + (i + 1), z.strictObject({
      from: z.array(reads.length ? z.enum(reads as [string, ...string[]]) : z.string()).describe("The reads this figure comes from"),
      amount: z.number().nullable().describe("The figure for the whole period in the unit given, or null when these reads do not show it"),
      before: z.number().nullable().describe("The same figure for all the days in compare_with together, or null when these reads do not show it. The app works out the difference"),
      coverage: z.enum(["complete", "partial"]).describe("Whether the reads cover the whole period"),
      how: z.string().describe("How the figure was worked out, or what could not be read"),
    })]))),
    plans: z.strictObject(Object.fromEntries(Array.from({ length: plans }, (_, i) => ["plan-" + (i + 1), z.strictObject({
      measure: measure.nullable().describe("The one figure that would show whether it worked. The owner sees it as a proposal and can change its target and dates. Null when nothing that can be counted would show it"),
      ...plan,
    })]))),
    // The employee's plans the owner has not answered, once this work measured one: each is looked at again.
    waiting: z.strictObject(Object.fromEntries(Array.from({ length: waiting }, (_, i) => ["waiting-" + (i + 1), z.strictObject({
      why: z.string().describe("What the result of this work says about this plan"),
      now: z.enum(["keep", "change", "drop"]).describe("keep: nothing in the result changes it. change: the owner is asked about the changed plan instead. drop: the owner is no longer asked"),
      changed: z.strictObject({ measure, ...plan }).nullable().describe("The whole plan as it is to be, for change. Null for keep and drop"),
    })]))),
    // What became of each piece of work, where no record of the app's own says it. There can be many, and OpenAI limits how
    // many choices one form may hold, so these name entries by their ID as text. The app takes only the ones it gave.
    jobs: z.strictObject(Object.fromEntries(jobs.map(({ must = [], chat = [] }, i) => ["job-" + (i + 1), z.strictObject({
      asked_for: z.enum(["action", "figures", "answer", "nothing"]).describe("action: something had to be sent, posted, ordered, booked, made, saved or changed, also when it was asked together with a question. figures: it had to be looked up, counted or checked in the business's records or another source. "
        + "answer: words were enough, such as an opinion, an idea or an explanation. nothing: nobody asked for anything, such as a greeting or thanks"),
      part_of: chat.length ? z.string().nullable().describe("When these words go on with one of its open_jobs, such as an answer to it, a change to it or more about it: the ID of that one. Null when they ask for something of their own") : z.null(),
      now: z.enum(["completed", "nothing_new", "could_not_check", "waiting", "blocked", "no_longer_needed", "not_done"]).describe("completed: all of it is done. nothing_new: everything it had to look at was looked at, and nothing needed doing. could_not_check: something it had to read was not available. "
        + "waiting: it still needs someone's answer or a later step. blocked: an access, information or ability is missing. no_longer_needed: its chance has passed, it was called off, or nothing was asked for. not_done: nothing was done for it in this work"),
      from: z.array(z.string()).describe("The IDs of the entries that show it. For completed: where it was read or answered, and for an action where it was done, sent or made, or where the one who did it says so. Not where it was only planned, or asked of someone. For nothing_new: the reads that were looked at"),
      result: z.string().describe("What came of it, in one plain sentence with its figure if there is one. The team reads it beside what was learned from it, so leave out what only the owner or you may know. Empty when it is not over"),
      left: z.string().nullable().describe("For completed: the part of it that was not done or did not work, in a few words. Null when all of it was done"),
      because: z.string().describe("Why it was done this way and not another, in one short sentence with what that rested on. Empty when there was no choice to make"),
      needs: z.string().describe("For waiting, could_not_check and blocked: who or what it needs, in a few words. Otherwise empty"),
      looked: z.strictObject(Object.fromEntries(must.map((what, j) => ["must-" + (j + 1), z.string().nullable().describe("The ID of the read that shows this was looked at, or of the one that tried to and got nothing. Null when neither happened. What had to be looked at: " + what)]))),
      about,
      method: methods ? z.string().nullable().describe("The ID of the saved way of working that was followed for it, or null when none of them was") : z.null(),
    })]))),
    things: z.array(z.strictObject({
      name: z.string().describe("Its name exactly as this business calls it"),
      known: oneOf(listed("thing", things), "The thing the business already has that this is, under whatever name, or null when it has none"),
      what: z.string().describe("What it is, in one or two everyday words, such as: supplier, machine, campaign, product, form"),
      from: z.array(z.string()).describe("The IDs of the entries that show the business has it, uses it or sells it: its own records, or the owner saying so. Empty when it was only an idea, a plan or a question"),
      sold_as: z.array(roles.length ? z.enum(roles) : z.string()).describe("For something sold to customers, every way it is sold. Otherwise, or when that is not known, empty"),
      ingredients: z.array(z.string()).describe("For food and drink sold to customers: the few main ingredients an item like this is usually made with, whether or not the record says them, each as one plain everyday name. Otherwise empty"),
    })).describe("Everything sold to customers that the record names, and any other lasting thing of the business that a lesson or a job here is about. Not people, dates, figures, or the tools and systems the work was done with"),
  });
}
export type LearningAnswer = z.infer<ReturnType<typeof learningForm>>;

export const learningInstructions = (employee: { name: string; role: string }) =>
  `You are ${employee.name}, ${employee.role} of this business. Complete the form about the work that just ended.`;

/** What a form is asked to measure: an approved plan, or an ordinary job whose result was due. */
export type CheckInput = { decision?: string; job?: string; about?: string[]; metric: string; unit: string; period?: ReviewPeriod; compare_with?: ReviewPeriod; method?: string };
export const learningInput = (record: readonly Entry[], notes: readonly { content: string }[], shared: readonly { subject: string; lesson: string }[],
  checks: readonly CheckInput[] = [], plans?: { rows: readonly CafeKnowledge[]; waiting: readonly CafeKnowledge[]; people: readonly { name: string; role: string }[]; today: string }, jobs: readonly { title: string; began: string; asked?: string; open_jobs?: { id: string; title: string }[] }[] = [],
  known: { things?: readonly { name: string; what: string }[]; methods?: readonly string[] } = {}) => [
  "Related notes from your notebook:\n" + JSON.stringify(notes.map((note, i) => ({ id: "note-" + (i + 1), note: cut(note.content, noteShown) }))),
  ...(shared.length ? ["Related entries the team already shares:\n" + JSON.stringify(shared.map((entry, i) => ({ id: "shared-" + (i + 1), title: entry.subject, lesson: cut(entry.lesson, noteShown) })))] : []),
  ...(checks.length ? ["What this work was to measure:\n" + JSON.stringify(checks.map((check, i) => ({ id: "check-" + (i + 1), ...check })))] : []),
  ...(known.things?.length ? ["Things the business already has:\n" + JSON.stringify(known.things.map(({ name, what }, i) => ({ id: "thing-" + (i + 1), name, what })))] : []),
  ...(known.methods?.length ? ["Saved ways of working:\n" + JSON.stringify(known.methods.map((title, i) => ({ id: "method-" + (i + 1), title })))] : []),
  ...(jobs.length ? ["Jobs in this work:\n" + JSON.stringify(jobs.map((job, i) => ({ id: "job-" + (i + 1), ...job })))] : []),
  ...(plans?.rows.length ? ["Proposals from this work that have no measure yet, on " + plans.today + ":\n" + JSON.stringify(plans.rows.map((row, i) => ({ id: "plan-" + (i + 1), title: row.subject, proposal: row.lesson })))] : []),
  ...(plans?.waiting.length ? ["Your plans the owner has not answered yet, on " + plans.today + ":\n" + JSON.stringify(plans.waiting.map((row, i) => {
    const { period, method, material, who } = row.evidence!.review!;
    return { id: "waiting-" + (i + 1), title: row.subject, plan: row.lesson, period, method, material, who: who?.name };
  }))] : []),
  ...(plans?.people.length ? ["People:\n" + JSON.stringify(plans.people.map(({ name, role }, i) => ({ id: "person-" + (i + 1), name, role })))] : []),
  ...(record.some(entry => entry.earlier) ? ["Entries marked earlier were looked at for a question that is already closed. They only show what a later answer rests on: learn nothing new from them."] : []),
  "Record of the work that just ended:\n" + JSON.stringify(record),
].join("\n");

/** The reads each check can be answered from: the ones made since it was delivered. */
export const checkReads = (checks: readonly { turns: string[] }[], reads: ReadonlyMap<string, { turn: string }>) =>
  checks.map(check => [...reads].flatMap(([id, read]) => check.turns.includes(read.turn) ? [id] : []));

/** What the employee measured. A figure that names none of the reads this check can be answered from is not a measurement. */
export function checkedResult(answer: LearningAnswer, at: number, usable: readonly string[], reads: ReadonlyMap<string, SourceRead & { text: string }>, session: string): DecisionCheck {
  const { amount, before, coverage, how, from } = answer.results["check-" + (at + 1)];
  const sources = [...new Set(from)].flatMap(id => { const read = usable.includes(id) ? reads.get(id) : undefined; return read ? [{ call: read.call, tool: read.tool, ...(read.outside ? { outside: read.outside } : {}) }] : []; });
  const known = (figure: number | null) => sources.length && figure !== null && Number.isFinite(figure) ? figure : null, earlier = known(before);
  const shown = known(amount) === null ? undefined : shownIn([amount!], from.flatMap(id => usable.includes(id) ? reads.get(id) ?? [] : []));
  return { amount: known(amount), ...(earlier === null ? {} : { before: earlier }), coverage, how: how.trim(), session, reads: sources, ...(shown ? { shown } : {}) };
}

const slug = (title: string) => title.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
const noteText = (title: string, about: string, body: string) => [title.trim(), about.trim() && "For: " + about.trim(), body.trim()].filter(Boolean).join("\n");

/** The notes to save. `key` names the piece of work and the form about it, so saving the same answer again finds the same
 * paths, and the owner's words are kept once however many forms the work took.
 * A correction or preference no saved note was made from is kept in the owner's own words. `lost` are the paths of notes
 * that could not take the place of an older one. */
export function learnedNotes(answer: LearningAnswer, record: readonly Entry[], key: { work: string; form: string }, lost: ReadonlySet<string> = new Set()) {
  const path = (title: string, of: string, part: string) =>
    learnedPath + [slug(title), createHash("sha256").update(of + "\n" + part).digest("hex").slice(0, 8)].filter(Boolean).join("-") + ".md";
  const notes = answer.notebook.map((note, i) => ({ ...note, path: path(note.title, key.form, "note-" + i) })).filter(note => note.note.trim() && !lost.has(note.path));
  const used = new Set(notes.flatMap(note => note.from));
  return [
    ...notes.map(note => ({ path: note.path, content: noteText(note.title, note.applies_to, note.note),
      replaces: note.replaces ? Number(note.replaces.slice("note-".length)) - 1 : undefined })),
    ...record.flatMap(entry => {
      const label = answer.owner_messages[entry.id];
      if (!entry.owner || !label || used.has(entry.id) || !["correction", "preference"].includes(label.kind)) return [];
      return [{ path: path("owner", key.work, entry.id), replaces: undefined,
        content: noteText("The owner's own words", label.applies_to, (entry.asked ? `Asked: ${entry.asked}\n` : "") + entry.owner) }];
    }),
  ];
}

/** Which of the given shared entries only repeat another one, by their current status (undefined once changed or retired).
 * One of two that repeat each other stays, and a confirmed entry is never dropped for one that is not. */
export function repeatedEntries(answer: LearningAnswer, status: readonly (string | undefined)[]) {
  const at = (id: string) => Number(id.slice("shared-".length)) - 1;
  const repeated: { gone: number; kept: number }[] = [];
  for (const [id, { repeats }] of Object.entries(answer.shared)) {
    if (!repeats) continue;
    const gone = at(id), kept = at(repeats);
    if (!status[gone] || !status[kept] || repeated.some(pair => pair.gone === kept) || (status[gone] === "confirmed" && status[kept] !== "confirmed")) continue;
    repeated.push({ gone, kept });
  }
  return repeated;
}

/** A published name a menu word can stand for, such as "oat milk". */
export type Concept = { id: string; label: string };
export const plainName = (name: string) => name.toLowerCase().normalize("NFKD").replace(/\p{M}+/gu, "").match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";
/** The concept with exactly this name, in the singular or plural. A part of a name is never matched: rose water is not water. */
export function namedConcept(name: string, concepts: ReadonlyMap<string, Concept>) {
  const plain = plainName(name);
  return [plain, plain.replace(/s$/, ""), plain.replace(/es$/, ""), plain.replace(/ies$/, "y")].map(form => concepts.get(form)).find(Boolean);
}
/** Concepts by every plain name they go by. The first record to use a name keeps it. */
export function conceptNames(records: readonly { concept_id: string; label: string; also_called?: string }[]) {
  const names = new Map<string, Concept>();
  for (const { concept_id: id, label, also_called } of records) for (const name of [label, ...(also_called?.split("|") ?? [])].map(plainName))
    if (name && !names.has(name)) names.set(name, { id, label });
  return names;
}

/** The one entry of a thing in the whole business, whatever kind of thing it is, by its plain name. ("menu-" is how the first ones were made.) */
export const thingId = (name: string, businessId: string) => uuidv5("menu-" + plainName(name), businessId);
/** The entries that stand for a thing of the business itself, not for something learned about it. */
export const isThing = (row: Pick<CafeKnowledge, "id" | "subject">, businessId: string) => row.id === thingId(row.subject, businessId);

/** The things of the business a record may be about, closest first: those it names whole, then those it names in part, such as a
 * supplier by its first word. No model is asked, and what is not named is not listed. */
export function namedThings(rows: readonly CafeKnowledge[], record: readonly Entry[], businessId: string, limit = 12) {
  const said = " " + plainName(record.map(e => [e.asked, e.owner, e.told, e.me, e.args, e.result].filter(Boolean).join(" ")).join(" ")) + " ";
  return rows.flatMap(row => {
    const name = plainName(row.subject), parts = name.split(" ").filter(part => part.length > 2);
    if (row.retired || !name || !isThing(row, businessId)) return [];
    const near = said.includes(" " + name + " ") ? 2 : parts.filter(part => said.includes(" " + part + " ")).length / (parts.length || 1);
    return near > 0 ? [{ near, row }] : [];
  }).sort((a, b) => b.near - a.near || a.row.subject.localeCompare(b.row.subject)).slice(0, limit)
    .map(({ row }) => ({ id: row.id, name: row.subject, what: row.topic.toLowerCase() }));
}

/** The things this work showed the business has, each with the entry that stands for it, by the plain names the form uses. One
 * that was only suggested or asked about is left out. Something new becomes a shared fact that says what it is: anything that is
 * sold, in words every business shares, and otherwise only what a lesson or a job was about. */
export function workThings(answer: LearningAnswer, record: readonly Entry[], known: readonly { id: string; name: string; what: string }[], businessId: string, roles: ReadonlyMap<string, Concept>, concepts: ReadonlyMap<string, Concept>) {
  // Only what a tool returned or the owner said can show that the business has something. An employee's own words never do.
  const shown = new Map(record.map(entry => [entry.id, " " + plainName([entry.owner, entry.result].filter(Boolean).join(" ")) + " "]));
  const named = new Set([...answer.team.flatMap(lesson => [...lesson.about, ...lesson.links.flatMap(link => [link.from, link.to])]), ...Object.values(answer.jobs).flatMap(job => job.about)].map(plainName));
  const things = new Map<string, { id: string; what: string; name: string; fact?: Pick<CafeKnowledgeInput, "subject" | "topic" | "lesson" | "conceptIds"> & { from: string[] } }>();
  for (const { id, name, what } of known) things.set(plainName(name), { id, name, what });
  for (const { name: title, known: is, what: kind, from, sold_as, ingredients } of answer.things) {
    const name = plainName(title), same = is ? known[Number(is.slice("thing-".length)) - 1] : undefined, what = kind.trim().toLowerCase();
    if (same) things.set(name, { id: same.id, name: same.name, what: same.what });
    const sold = [...new Set(sold_as)].flatMap(role => roles.get(role) ?? []), seen = from.filter(id => shown.get(id)?.includes(" " + name + " "));
    if (!name || things.has(name) || !seen.length || !(sold.length || (what && named.has(name)))) continue;
    const parts = sold.length ? [...new Set(ingredients.map(part => part.trim().toLowerCase()).filter(Boolean))] : [];
    const found = sold.length ? [title, ...parts].flatMap(part => namedConcept(part, concepts) ?? []) : [], topic = what || "product";
    things.set(name, { id: thingId(name, businessId), name: title.trim(), what: topic, fact: { from: seen, subject: title.trim(), topic: topic[0].toUpperCase() + topic.slice(1), conceptIds: [...new Set([...sold, ...found].map(concept => concept.id))],
      lesson: title.trim() + ": " + (sold.length ? sold.map(concept => concept.label.toLowerCase()).join(", ") : what) + "." + (parts.length ? " Usual main ingredients: " + parts.join(", ") + "." : "") + (sold.length ? " Not a recipe or an allergen check." : "") } });
  }
  return things;
}

/** The links of a lesson: what it is about, and what it says of how those things relate, with the amount and the version it is for. */
export function lessonLinks(lesson: Pick<LearningAnswer["team"][number], "about" | "links" | "from">, entry: string, things: ReturnType<typeof workThings>, businessId: string, record: readonly Entry[]): KnowledgeLink[] {
  const stated = new Set(record.flatMap(({ id, owner, told, result }) => lesson.from.includes(id) ? amounts([owner, told, result].filter(Boolean).join(" ")) : []));
  const ref = (name: string) => { const thing = things.get(plainName(name)); return thing && { system: ownSystem, scope: businessId, kind: thing.what, id: thing.id }; };
  const between = lesson.links.flatMap(({ from: one, relation, to: other, quantity, unit, variant }) => {
    const from = ref(one), to = ref(other);
    return !from || !to || from.id === to.id || !relation.trim() ? [] : [{ from, relation: relation.trim(), to,
      // An amount is this business's own: it is in what a tool returned or the owner said, never what is usual elsewhere.
      ...(quantity !== null && quantity >= 0 && stated.has(quantity) ? { quantity, ...(unit.trim() ? { unit: unit.trim() } : {}) } : {}), ...(variant.trim() ? { variant: variant.trim() } : {}) }];
  });
  const met = new Set(between.flatMap(link => [link.from.id, link.to.id]));
  return withLinks([], [...between, ...lesson.about.flatMap(name => {
    const to = ref(name);
    return !to || to.id === entry || met.has(to.id) ? [] : [{ from: { system: ownSystem, scope: businessId, kind: "lesson", id: entry }, relation: "about", to }];
  })]);
}
