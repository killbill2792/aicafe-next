import { createHash } from "node:crypto";
import { z } from "zod";
import type { AgentSessionItem } from "../ai/managed-agents";
import { colleaguePrefix, promptUserName, standingInputs } from "./conversation-contract";

// What an employee keeps from a piece of work that just ended. The app writes the record of that work from the
// session's saved items, a short run of the same employee returns this form, and the app saves it. Nothing here
// names a role, a task or a provider.

type Entry = { id: string; owner?: string; asked?: string; me?: string; tool?: string; args?: string; result?: string };
export type LearningNote = { id: string; path: string; content: string; revision: number; updated_at: number };

const shown = 300, replyShown = 2_000, recordBudget = 24_000, entryLimit = 150;
/** Longer text is shown cut, so the form may not replace or retire it. A longer note is a log. */
const noteShown = 1_500;
export const isLog = (content: string) => content.length > noteShown;
/** Where the app keeps what a form returned, apart from notes an employee or a meeting wrote. */
export const learnedPath = "learned/";

const cut = (text: string, limit: number) => text.length > limit ? text.slice(0, limit) + "…" : text;
const json = (value: unknown) => {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value) as unknown; } catch { return value; }
};
const words = (item: { content?: readonly object[] }) => (item.content ?? [])
  .map(part => "text" in part && typeof part.text === "string" ? part.text : "").join("\n").trim();
/** A tool result as its text, without the MCP envelope. */
const resultText = (output: unknown) => {
  const value = json(output);
  const content = value && typeof value === "object" && "content" in value && Array.isArray(value.content) ? words(value as { content: object[] }) : "";
  return content || (typeof value === "string" ? value : JSON.stringify(value ?? null));
};
/** The owner's reply to a question the employee asked arrives as that call's result, not as a message. */
function ownerAnswers(output: unknown) {
  const value = json(output);
  if (!value || typeof value !== "object" || !("answers" in value) || !value.answers || typeof value.answers !== "object") return [];
  return Object.values(value.answers as Record<string, { question?: unknown; chosen?: unknown; text?: unknown } | null>).flatMap(answer => {
    if (typeof answer?.question !== "string") return [];
    const said = [...(Array.isArray(answer.chosen) ? answer.chosen : []), answer.text].filter(v => typeof v === "string" && v.trim()).join("; ");
    return said ? [{ asked: answer.question, owner: said }] : [];
  });
}

/** The work in these saved items that has something to learn from: turns with the owner's words, and turns nobody
 * wrote to (a routine's delivery is not a saved message) in which a tool was used. A message between employees
 * belongs to a job, and that job's own end covers it. `to` is the last item read; an unfinished item ends the read. */
export function workRecord(items: readonly AgentSessionItem[]) {
  type Turn = { entries: Omit<Entry, "id">[]; owner: boolean; written: boolean; used: boolean };
  const turns = new Map<string, Turn>();
  const calls = new Map<string, Omit<Entry, "id">>();
  let to: string | undefined;
  for (const item of items) {
    if ("status" in item && item.status === "in_progress") break;
    if (item.id) to = item.id;
    const key = ("turn_id" in item && item.turn_id) || "";
    const turn = turns.get(key) ?? { entries: [], owner: false, written: false, used: false };
    turns.set(key, turn);
    if (item.type === "message") {
      const text = words(item);
      if (item.role === "assistant") {
        if (text && item.phase !== "commentary") turn.entries.push({ me: cut(text, replyShown) });
      } else if (item.role === "user" && !standingInputs.includes(text)) {
        turn.written = true;
        if (text && !text.startsWith(colleaguePrefix)) { turn.owner = true; turn.entries.push({ owner: text }); }
      }
      continue;
    }
    if (item.type === "function_call_output") {
      const answers = ownerAnswers(item.output);
      if (answers.length) { turn.owner = true; turn.entries.push(...answers); }
      const call = calls.get(item.call_id);
      if (call) call.result = cut(resultText(item.output), shown);
      continue;
    }
    if (!item.type.endsWith("_call")) continue;
    const name = "name" in item && typeof item.name === "string" ? item.name : item.type;
    // Reading its own notes, its history or a tool list is not work done; a question to the owner is recorded with its answer.
    if (/^(notes|history)\.|^list_mcp_/.test(name) || name === promptUserName) continue;
    const entry = { tool: name, ...("arguments" in item ? { args: cut(typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {}), shown) } : {}),
      ...("output" in item && item.output != null ? { result: cut(resultText(item.output), shown) }
        : "error" in item && item.error != null ? { result: "Failed: " + cut(JSON.stringify(item.error), shown) } : {}) };
    turn.used = true;
    turn.entries.push(entry);
    if ("call_id" in item && typeof item.call_id === "string") calls.set(item.call_id, entry);
  }
  const all = [...turns.values()].filter(turn => turn.owner || (!turn.written && turn.used)).flatMap(turn => turn.entries);
  // Every word of the owner stays; the latest other entries fill what is left.
  const kept = new Set(all.filter(entry => entry.owner !== undefined));
  let free = recordBudget - JSON.stringify([...kept]).length;
  for (const entry of [...all].reverse()) {
    if (kept.has(entry)) continue;
    free -= JSON.stringify(entry).length;
    if (free < 0 || kept.size >= entryLimit) break;
    kept.add(entry);
  }
  const count = { owner: 0, read: 0, reply: 0 };
  const record: Entry[] = all.filter(entry => kept.has(entry)).map(entry => {
    const kind = entry.owner !== undefined ? "owner" : entry.tool !== undefined ? "read" : "reply";
    return { id: kind + "-" + ++count[kind], ...entry };
  });
  return { record, to };
}

/** What the record is about, in words only: a quote, a number or a date would turn a search into an exact lookup. */
export const recordTopic = (record: readonly Entry[]) => cut([...record.filter(e => e.owner), ...record.filter(e => !e.owner)]
  .map(e => [e.asked, e.owner, e.me, e.args].filter(Boolean).join(" ")).join(" ").match(/\p{L}{2,}/gu)?.join(" ") ?? "", 6_000);

/** The form for exactly this record. The provider holds the answer to this schema, so no owner message can be skipped
 * and nothing can cite a message, a read or a note that was not given. */
export function learningForm(record: readonly Entry[], notes: readonly { whole: boolean }[], shared: readonly { whole: boolean }[]) {
  const ids = record.map(entry => entry.id);
  const from = z.array(ids.length ? z.enum(ids) : z.string());
  const oneOf = (names: string[], description: string) => (names.length ? z.enum(names).nullable() : z.null()).describe(description);
  const entries = shared.map((_, i) => "shared-" + (i + 1)), seen = entries.filter((_, i) => shared[i].whole);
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
      replaces: oneOf(seen, "The shared entry this one takes the place of, or null for a new entry"),
    })),
    shared: z.strictObject(Object.fromEntries(seen.map(id => [id, z.strictObject({
      repeats: oneOf(entries.filter(other => other !== id), "The other entry that already says everything this one says, or null"),
    })]))),
  });
}
export type LearningAnswer = z.infer<ReturnType<typeof learningForm>>;

export const learningInstructions = (employee: { name: string; role: string }) =>
  `You are a cafe's ${employee.role} (${employee.name}). Complete the form about the work that just ended.`;

export const learningInput = (record: readonly Entry[], notes: readonly { content: string }[], shared: readonly { subject: string; lesson: string }[]) => [
  "Related notes from your notebook:\n" + JSON.stringify(notes.map((note, i) => ({ id: "note-" + (i + 1), note: cut(note.content, noteShown) }))),
  ...(shared.length ? ["Related shared entries you wrote:\n" + JSON.stringify(shared.map((entry, i) => ({ id: "shared-" + (i + 1), title: entry.subject, lesson: cut(entry.lesson, noteShown) })))] : []),
  "Record of the work that just ended:\n" + JSON.stringify(record),
].join("\n");

const slug = (title: string) => title.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
const noteText = (title: string, about: string, body: string) => [title.trim(), about.trim() && "For: " + about.trim(), body.trim()].filter(Boolean).join("\n");

/** The notes to save. `key` names this one piece of work, so saving the same answer again finds the same paths.
 * A correction or preference no note was made from is kept in the owner's own words. A note forgotten since the form
 * was shown it (`gone`, by position) does not come back reworded. */
export function learnedNotes(answer: LearningAnswer, record: readonly Entry[], key: string, gone: readonly number[] = []) {
  const path = (title: string, part: string) =>
    learnedPath + [slug(title), createHash("sha256").update(key + "\n" + part).digest("hex").slice(0, 8)].filter(Boolean).join("-") + ".md";
  const at = (note: LearningAnswer["notebook"][number]) => note.replaces ? Number(note.replaces.slice("note-".length)) - 1 : undefined;
  const kept = (note: LearningAnswer["notebook"][number]) => note.note.trim() && !gone.includes(at(note) ?? -1);
  const used = new Set(answer.notebook.flatMap(note => kept(note) ? note.from : []));
  return [
    ...answer.notebook.flatMap((note, i) => kept(note) ? [{ path: path(note.title, "note-" + i), content: noteText(note.title, note.applies_to, note.note),
      replaces: at(note) }] : []),
    ...record.flatMap(entry => {
      const label = answer.owner_messages[entry.id];
      if (!entry.owner || !label || used.has(entry.id) || !["correction", "preference"].includes(label.kind)) return [];
      return [{ path: path("owner-" + label.kind, entry.id), replaces: undefined,
        content: noteText("The owner's own words", label.applies_to, (entry.asked ? `Asked: ${entry.asked}\n` : "") + entry.owner) }];
    }),
  ];
}

/** Which of the given shared entries only repeat another one, as they are now (undefined once changed or retired).
 * One of two that repeat each other stays. An entry is never dropped for one that is less certain or that fewer roles can read. */
export function repeatedEntries(answer: LearningAnswer, now: readonly ({ status: string; role: string | null } | undefined)[]) {
  const at = (id: string) => Number(id.slice("shared-".length)) - 1;
  const repeated: { gone: number; kept: number }[] = [];
  for (const [id, { repeats }] of Object.entries(answer.shared)) {
    if (!repeats) continue;
    const gone = at(id), kept = at(repeats), one = now[gone], other = now[kept];
    if (!one || !other || repeated.some(pair => pair.gone === kept) || (one.status === "confirmed" && other.status !== "confirmed")
      || (other.role && !one.role)) continue;
    repeated.push({ gone, kept });
  }
  return repeated;
}
