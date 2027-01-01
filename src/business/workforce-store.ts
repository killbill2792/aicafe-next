import { postgresPool, workforceTransactionUrl, workforceSessionUrl } from "./postgres-connection";
import { createClient } from "@supabase/supabase-js";
import { Pool, type PoolClient } from "pg";

export type WorkforceConnection = PoolClient;
/** Persisted UI interaction receipt; storage owns this shape, not the conversation runtime. */
export type WidgetInteraction = { type:"action"; occurredAt:number; payload:Record<string,unknown> };
export type WidgetSnapshot = { toolCallId:string; interaction:WidgetInteraction };
export type OwnerQuestionRecord = { conversationId: string; callId: string; key: string; askedAt: number; ageUnknown?: boolean; settledAt?: number; reminders: number;
  /** For a plan the owner wrote about: the conversation their words went to. */
  session?: string;
  /** Asked while the team was already waiting on the owner's answer to another question, with nothing from the owner
   * since: never shown or reminded, and no answer reaches it. */
  held?: boolean;
  /** The group of questions one answer settles, asked by different employees or in different chats. */
  same?: string;
  /** Only the app's own question about a checked plan names who checked it. */
  employeeId?: string };
/** An owner question as asked, read from the session's own pending function call. */
export type AskedOwnerQuestion = { employeeId: string; sessionId: string; callId: string; key: string; title: string; ownerPresent: boolean; originAt?: number | null;
  /** The one thing it asks, when an answer to someone else's question could settle it too. Whoever sees a question first
   * keeps its record, so each says this, even when there is nothing to compare. */
  text: string | undefined;
  /** The version of a plan it asks yes or no to. */
  plan?: { id: string; revision: number };
  /** The plans it asks about when that is not all it asks. */
  plans?: string[] };
export type OpenQuestion = { employeeId: string; sessionId: string; callId: string; key: string; text: string; compared: boolean };
/** What the team is waiting on from people, and when a person last said anything: the shared "has anything changed?" state. */
export type PeopleWaits = {
  questions: { employeeId: string; callId: string; askedAt: number; title: string; held: boolean }[];
  staff: { staffUserId: string; at: number; body: string }[];
  /** The latest owner answer or dismissal, or staff reply, in milliseconds; 0 when none. */
  lastInput: number;
};
export type Owner = { userId: string; businessId: string };
export type ColleagueReceipt = {
  messageId: string; senderId: string; senderName: string | null; recipientId: string; recipientName: string;
  nativeItemId: string | null; direction: "incoming" | "outgoing";
  status: "queued" | "submitted" | "delivered" | "rejected" | "uncertain";
};
export type Employee = {
  id: string;
  business_id: string;
  authorized_by: string;
  name: string;
  role: string;
  objectives: string;
  state: "provisioning" | "active" | "paused" | "removed";
  agent_id: string | null;
  work_session_id: string | null;
  autonomous: boolean;
  appearance: Appearance;
  /** Set while the café's access, not the owner, stopped this employee. */
  access_pause?: "stopping" | "stopped" | "starting" | null;
};
/** A website login the owner saved, still encrypted. `can_try` when the app may use it by itself, `trying` while it does. */
export type SiteLogin = { id: string; site: string; page: string; login_enc: string; tried_call: string | null; outcome: string | null; can_try: boolean; trying: boolean };
// One that was refused waits for the owner. One used moments ago did not help the employee who asks again.
const canTry = "(outcome is distinct from 'refused' and (tried_at is null or tried_at < now() - interval '10 minutes'))";
const siteLoginColumns = `id, site, page, login_enc, tried_call, outcome, ${canTry} as can_try, (outcome is null and coalesce(tried_at > now() - interval '4 minutes', false)) as trying`;
/** Owner-chosen presentation of an employee. Grants no authority. */
export type Appearance = { kind?: string; color?: string | null };
/** One row of responsibility_switches: a library card's state, or an owner's own responsibility. */
export type ResponsibilitySwitch = { card_id: string; active: boolean; title: string | null; instructions: string | null; due: object | null; changed_at: string };
/** Whether a café may use its employees: `waiting` for the admin, `choose` a first package, `ended` free days,
 * `paused` by the admin, this week's `limit` reached, or `open`, `until` a day when it has one. Prices are cents
 * a month. `used` is the percent of the week's limit that is spent. */
export type CafeAccess = {
  state: "waiting" | "choose" | "ended" | "paused" | "limit" | "open";
  until: string | null; packageCents: number | null; priceCents: number | null; used: number;
};
/** What a café's week is spent on: its employees' OpenAI work, its computer, and its meetings. */
export type SpendKind = "openai" | "computer" | "meeting";
export type BusinessProfile = { name: string | null; timezone: string | null; currency: string | null };
type VersionedEmployee = Employee & { row_version: string };
export type GrantedEmployee = Employee & { authorization_version: string };
export type EmployeeProfile = Pick<Employee, "name" | "role" | "objectives" | "autonomous">;
export type Lesson = {
  id: string;
  topic: string;
  lesson: string;
  source: string;
  revision: number;
  author: "employee" | "owner";
  updated_at: string;
};
export type Learning = Pick<Lesson, "topic" | "lesson" | "source">;
/** Source identities reference evidence, never a permission or copied vendor row. */
export type KnowledgeReference = { system: string; scope: string; kind: string; id: string };
/** How one thing relates to another. An amount and the version of the thing it is for are part of the relationship, so two sizes
 * never look the same. When it holds is on the entry that carries it. */
export type KnowledgeLink = { from: KnowledgeReference; relation: string; to: KnowledgeReference; quantity?: number; unit?: string; variant?: string };
/** Where this business's own entries are, for a link to one of them. */
export const ownSystem = "cafe-knowledge";
const linkEnds = (link: KnowledgeLink) => [link.from, link.to].map(ref => [ref.system, ref.scope, ref.kind, ref.id]);
const plainWords = (text: string | undefined) => (text ?? "").trim().replace(/\s+/g, " ").toLowerCase();
/** What a link says, whole: the one comparison of two links, wherever links are compared. */
export const linkKey = (link: KnowledgeLink) => JSON.stringify([...linkEnds(link), link.relation, link.quantity ?? null, plainWords(link.unit), plainWords(link.variant)]);
/** A saved entry's links with these added. A new amount for the same relationship takes the place of the old one. */
export function withLinks(saved: readonly KnowledgeLink[], added: readonly KnowledgeLink[]) {
  const about = (link: KnowledgeLink) => JSON.stringify([...linkEnds(link), plainWords(link.relation), plainWords(link.variant)]), given = new Map(added.map(link => [about(link), link]));
  return [...saved.filter(link => !given.has(about(link))), ...given.values()];
}
export type KnowledgeVersion = { id: string; revision: number };
export type ReviewPeriod = { from: string; through: string };
/** A completed call that brought something from outside the app, for any connected service, the café computer or the web. */
/** `session` only when it is not the one the record itself names. */
/** `outside` when it is what a page, a program or a service reported, and not a read of the records themselves. */
export type SourceRead = { call: string; tool: string; session?: string; outside?: true };
/** `before` is the same figure for the days it is compared with, all of them together. */
export type DecisionCheck = { amount: number | null; before?: number | null; coverage: "complete" | "partial"; how: string;
  session: string; reads: SourceRead[]; shown?: SavedProof["shown"] };
/** What the app itself saw an entry was saved on: the reads made and the words received in that work. The app adds it when the
 * work ends, as its own version of the entry: `of` is the version the employee saved, and `at` is when. */
export type SavedProof = { session: string; reads: SourceRead[]; messages: { item: string; from: "owner" | "team"; session?: string }[]; of?: number; at?: string;
  /** The jobs it was learned in, once the app knows. How they ended is read from them. */
  jobs?: string[];
  /** Whether the figures it states are in what a read answered, or were worked out from it. Nothing when it states none. */
  shown?: "read" | "worked_out" };
export type KnowledgeEvidence = {
  basis: KnowledgeVersion[];
  measurement?: {
    metric: string; amount: number; unit: string; method: string; period: string; grain: string;
    assumptions?: string; limitations?: string; coverage: "complete" | "partial"; variant?: string;
  };
  review?: { direction?: "at_least" | "at_most"; employeeId: string; due: number; method: string; target: number; unit: string; metric: string; period?: ReviewPeriod;
    /** What the café does, in the owner's everyday words. */
    doing?: string;
    /** The problem it answers and its goal, as sentences the owner reads. */
    problem?: string; goal?: string;
    /** A printed piece the plan needs, which an employee can design. */
    material?: string;
    /** The picture of that piece once it is made, shown to the owner and to whoever puts it up. */
    image?: string;
    /** Who carries the decision out. The ID is set when the name is one person the app knows. */
    who?: { name: string; id?: string };
    /** The revision this was added to by the form about that work. The proposal's own words are unchanged. */
    of?: number };
  /** App-only private proposal metadata. */
  handoff?:{owner:string;employee:string;session:string;source:string;calls?:[string,string][];recovered?:true};
  daily?:{owner:string;day:string};
  /** Owner confirmation of implementation, independent of a plan or a provider send. */
  implementation?: {decision: KnowledgeVersion; adoption: "observed" | "unimplemented"};
  invocation?: string;
  /** App-only: recorded by the app from the work that saved the entry, never by the employee. */
  proof?: SavedProof;
  /** App-only: the status the employee sent, while the app keeps the entry as proposed: until the work that saved it ends, and
   * after that when nothing the app saw stood behind it. */
  sent?: "confirmed";
  /** App-only: the later result that took this one's place. */
  replacedBy?: KnowledgeVersion;
  /** App-only: what came of an ordinary job, which nobody had to approve: the figure it was to move, against the time before. */
  work?: { job: string; comparison: string; result: "met" | "missed" | "inconclusive" };
  /** App-only: what the employee measured when this decision came due, and the successful reads it names. */
  check?: DecisionCheck;
  report?: {assignment?:string;kind:string;source:string;date:string;values:Record<string,string|number>};
  mail?:{asOf:string;replies:number};
  delivery?: {post?:string;metrics?:{asOf:string;likes?:number;comments:number;answered:number;unverifiedAnswers?:number;averageMinutes?:number};purpose?:"order"|"event"|"outreach";terms?:{packs:number;total:number;currency:string};channel?:string; decision: KnowledgeVersion; state: "sent" | "discarded" | "unknown"; request: string};
  choice?: { proposal: KnowledgeVersion; response: string; accepted: boolean; receipt: string;
    /** What the owner added when they decided. */
    note?: string };
  outcome?: { decision: KnowledgeVersion; adoption: "observed" | "unknown" | "unimplemented";
    comparison: string; result: "met" | "missed" | "inconclusive" | "unimplemented" | "unknown" };
};
export type CafeKnowledgeInput = Learning & {
  subject: string;
  conceptIds?: string[];
  links?: KnowledgeLink[];
  evidence?: KnowledgeEvidence;
  /** Left out, it holds from the moment it is saved, and the same words sent again are the same entry whenever they arrive. */
  effectiveFrom?: string | undefined;
  effectiveUntil?: string;
  kind?: KnowledgeKind;
  status?: KnowledgeStatus;
  role?: string;
};
export type KnowledgeKind = "fact" | "decision" | "playbook" | "source";
export type KnowledgeStatus = "proposed" | "confirmed" | "contradicted";
export type CafeKnowledgeQuery = { reviewHistory?:boolean; forOwner?:string; brief?: boolean; ids?: string[]; relatedTo?: string; subject?: string; search?: string; otherNames?: string[]; reference?: KnowledgeReference; asOf?: string; pageSize?: number; offset?: number };
/** The form run for one piece of work: `to` is the last item it covers. Positions in `notes` and `shared` are the ones
 * the form was shown, with the revisions it saw. No note text is kept here. */
export type LearningForm = { id: string; to: string; attempt: number; at: number; session?: string;
  notes: { id: string; revision: number; whole: boolean }[]; shared: { id: string; revision: number; whole: boolean }[];
  /** Decisions whose check was delivered in this work, and the turns that started since. */
  checks?: (KnowledgeVersion & { turns: string[] })[];
  /** Proposals saved in this work without a figure to check them by, and the people the form may name, in its order. */
  plans?: (KnowledgeVersion & { turn: string })[]; people?: { id: string; name: string }[];
  /** The employee's proposals the owner had not answered when this work measured a plan. */
  waiting?: KnowledgeVersion[];
  /** What the business already has that this work names, and the saved ways of working it may have followed. */
  things?: { id: string; name: string; what: string }[]; methods?: KnowledgeVersion[];
  /** The jobs it asks about, each with the turns that were done for it, and the turns of jobs that are not over yet. */
  jobs?: { id: string; turns: JobTurn[]; /** Turns of earlier jobs in the same chat that were learned from already: only what was looked at in them. */ before?: JobTurn[]; /** The turns since its result was due, when this form is to measure it. */ measure?: string[]; must?: readonly string[];
    /** The jobs already open in the same chat, one of which these words may go on with. */ chat?: { id: string; turns: JobTurn[] }[] }[]; held?: string[] };
export type LearningState = { learned: string | null; form: LearningForm | null };
type KnowledgeActor = { id: string; kind: "employee" | "owner" };
export type CafeKnowledge = {
  evidence?: KnowledgeEvidence; basis_changed?: boolean;
  /** Only on a search result that shares some of the words, never on a full match. */
  match?: "related";
  id: string; revision: number; contributor_id: string; contributor_kind: KnowledgeActor["kind"];
  author_id: string; author: KnowledgeActor["kind"]; subject: string;
  topic: string; lesson: string; source: string; concept_ids: string[]; links: KnowledgeLink[];
  effective_from: string; effective_until: string | null; retired: boolean; recorded_at: string;
  kind: KnowledgeKind; status: KnowledgeStatus; role: string | null;
};
const knowledgeIdPattern = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi;
export function knowledgeReferences(text:string) {
  return [...new Set(text.toLowerCase().match(knowledgeIdPattern)??[])];
}

/** Whether this reference is to the entry as it stands: the same version, or the one the app has since only added its proof to. */
export const sameVersion = (row: Pick<CafeKnowledge, "id" | "revision" | "evidence">, ref: KnowledgeVersion) => row.id === ref.id &&
  (row.revision === ref.revision || (row.revision === ref.revision + 1 && row.evidence?.proof?.of === ref.revision));
/** The same test for a later row, given the version named before it. */
const onlyProof = (row: string, revision: string) => `(${row}.revision=${revision}+1 and not ${row}.retired and ${row}.evidence->'proof'->>'of'=(${revision})::text)`;

/** An outside object that more current entries than this name is a place they share, such as the account or a whole report,
 * and says nothing about what any two of them have in common. */
const sharedBy = 20;

/** One hop over a single, already authorized café snapshot. A citation is a
 * discovery key, never an assertion about what a source proves. Do not join
 * untyped vendor IDs, location names or dates across systems. */
export function evidenceNeighbors<K extends CafeKnowledge>(records: K[], businessId: string) {
  const active = new Map(records.filter(r => !r.retired).map(r => [r.id, r]));
  const pinned = new Map<string, K[]>();
  const byKey = new Map<string, K[]>();
  const citations = new Map<string, Set<K>>();
  const competing = new Map<string, K[]>();
  const cite = (row: K, id: string) => {
    const target = active.get(id.toLowerCase());
    if (!target || target === row) return;
    // Store the two directions separately from shared endpoint groups. Two
    // decisions citing one fact are two hops apart, not direct neighbors.
    for (const [from, to] of [[row, target], [target, row]]) {
      const related = citations.get(from.id) ?? new Set<K>();
      related.add(to);
      citations.set(from.id, related);
    }
  };
  const claim = (row: K) => JSON.stringify([row.subject, row.topic]);
  const keys = new Map<string, string[]>();
  for (const row of active.values()) {
    const claims = competing.get(claim(row));
    if (claims) claims.push(row);
    else competing.set(claim(row), [row]);
    const ids = new Set<string>();
    const basis = row.evidence?.basis ?? [];
    for (const ref of basis) {
      const target = active.get(ref.id);
      if (target && sameVersion(target, ref) && target !== row) {
        const inputs = pinned.get(row.id) ?? [];
        inputs.push(target);
        pinned.set(row.id, inputs);
        cite(row, target.id);
      }
    }
    // A prose mention cannot silently retarget a pinned historical basis.
    const legacy = (id: string) => {
      if (!basis.some(ref => ref.id === id.toLowerCase())) cite(row, id);
    };
    for (const [id] of row.source.matchAll(knowledgeIdPattern)) legacy(id);
    for (const link of row.links) for (const ref of [link.from, link.to]) {
      // One of the business's own entries is cited, never a key: two entries about one thing meet at that thing.
      if (ref.system === ownSystem) { if (ref.scope === businessId) legacy(ref.id); continue; }
      // An account or a location is where things are, not one of them.
      if (ref.id === ref.scope) continue;
      ids.add("endpoint:" + JSON.stringify([ref.system, ref.scope, ref.kind, ref.id]));
    }
    keys.set(row.id, [...ids]);
    for (const key of ids) {
      const group = byKey.get(key);
      if (group) group.push(row);
      else byKey.set(key, [row]);
    }
  }
  for (const [key, group] of byKey) if (group.length > sharedBy) byKey.delete(key);
  // Expand each key and claim once even when many lexical hits share it.
  return (id: string, visited = new Set<string>()) => {
    const neighbors = new Set<K>();
    const add = (record:K) => { if (record.id!==id) neighbors.add(record); };
    for (const record of pinned.get(id) ?? []) add(record);
    for (const record of citations.get(id) ?? []) add(record);
    const addCompeting = (record:K) => {
      const group = claim(record);
      if (visited.has(group)) return;
      visited.add(group);
      for (const other of competing.get(group)!) add(other);
    };
    // Keep every actual citation ahead of competing claims. A shared
    // subject must not hide a precise input to another lexical hit.
    const direct=[...neighbors];
    const discovery=new Set<K>();
    for (const key of keys.get(id) ?? []) {
      if (visited.has(key)) continue;
      visited.add(key);
      for (const record of byKey.get(key) ?? []) discovery.add(record);
    }
    for (const record of direct) addCompeting(record);
    for (const record of discovery) add(record);
    for (const record of discovery) if (record.id!==id) addCompeting(record);
    return [...neighbors];
  };
}

const knowledgeFields = "id,revision,contributor_id,contributor_kind,author_id,author,subject,topic,lesson,source,concept_ids,links,effective_from,effective_until,retired,recorded_at,kind,status,role,evidence";
/** The one set of defaults for a knowledge version, shared by first contributions and
 * replacements: owner statements are confirmed, employee contributions are proposals
 * unless they cite evidence for a status, and no role means the whole café. */
const knowledgeVersion = (actor: KnowledgeActor, value: CafeKnowledgeInput) => [
  value.subject,value.topic,value.lesson,value.source,value.conceptIds ?? [],value.effectiveFrom ?? null,value.effectiveUntil ?? null,
  JSON.stringify(value.links ?? []),value.kind ?? "fact",value.status ?? (actor.kind === "owner" ? "confirmed" : "proposed"),value.role ?? null, value.evidence ? JSON.stringify(value.evidence) : null];

/** Whether a stored version is the one being sent again. What the app saw behind it can differ by then, since more was read,
 * and so can the status it gave the entry for that. The status the employee sent cannot. */
const sameEvidence = (status: string, sent: string) => `coalesce(evidence->>'sent',status) = coalesce(${sent}::jsonb->>'sent',${status}::text)
         and coalesce(evidence - '{proof,sent}'::text[] #- '{review,of}','{"basis":[]}') = coalesce(${sent}::jsonb - '{proof,sent}'::text[] #- '{review,of}','{"basis":[]}')`;

// Reporting dates are independent of revision validity and recording time.
// Accept explicit calendar labels, never infer a locale for numeric dates.
const months = Array.from({ length: 12 }, (_, i) => {
  const date = new Date(Date.UTC(2000, i));
  return (["long", "short"] as const).map(month => date.toLocaleString("en-US", { month, timeZone: "UTC" }));
});
const monthName = "(" + months.flat().join("|") + ")\\.?";
const calendarDate = new RegExp("\\b(?:(\\d{4})-(\\d{2})-(\\d{2})|(\\d{4})(\\d{2})(\\d{2})|(?:" +
  monthName + "\\s+(\\d{1,2})|(\\d{1,2})\\s+" + monthName + "),?\\s+(\\d{4}))\\b", "gi");

// The PostgreSQL ARE spelling of the same word boundary is \y.
const subjectDate = calendarDate.source.replaceAll("\\b", "\\y");

function calendarLabels(text: string) {
  return [...text.matchAll(calendarDate)].flatMap(match => {
    const year = match[1] ?? match[4] ?? match[11];
    const month = Number(match[2] ?? match[5] ??
      (months.findIndex(names => names.some(name => name.toLowerCase() === (match[7] ?? match[10]).toLowerCase())) + 1));
    const day = Number(match[3] ?? match[6] ?? match[8] ?? match[9]);
    const iso = [year, String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
    const parsed = new Date(iso);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) return [];
    return [{ literal: match[0], iso, day, month, year }];
  });
}

/** Which result an entry is, when it is one responsibility's result for one day: a fact that stands, with that responsibility's
 * ID as its only concept, dated that day, that names the day it reports. What its subject adds, such as an item or a part of the day,
 * makes it another result. `measured` is what a measurement measured; a period with another date in it is not that day's. */
function dayResult(row: CafeKnowledge, labels: Readonly<Record<string, string>>) {
  const [id] = row.concept_ids, day = new Date(row.effective_from).toISOString().match(/^(.+)T00:00:00\.000Z$/)?.[1], measure = row.evidence?.measurement;
  const dates = calendarLabels(row.subject), period = calendarLabels(measure?.period ?? ""), named = [...dates, ...period];
  if (row.kind !== "fact" || row.status === "contradicted" || row.role || row.effective_until || row.concept_ids.length !== 1 || !id.startsWith("AICAFE:") || !day || !named.length || named.some(date => date.iso !== day)
    || Object.keys(row.evidence ?? {}).some(key => !["basis","proof","sent","measurement"].includes(key))) return;
  // Only case, spacing and, in a title, the marks between its parts are style. A symbol such as $ or % is part of what was measured.
  const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
  const undated = (text: string, found: typeof dates) => found.reduce((rest, date) => rest.replace(date.literal, " "), text);
  const about = undated(row.subject, dates).toLowerCase().replace(id.toLowerCase(), " ").replace(labels[id]?.toLowerCase() ?? id.toLowerCase(), " ");
  return { result: JSON.stringify([id, day, plain(about.replace(/[-–—:;,.()|·]+/g, " "))]), measured: measure && JSON.stringify(
    [measure.metric, measure.unit, measure.grain, measure.variant ?? "", undated(measure.period, period)].map(plain)) };
}
export const isDayResult = (row: CafeKnowledge, labels: Readonly<Record<string, string>>) => !!dayResult(row, labels);

/** The words that may widen a search which nothing fully matches. Whatever the search states exactly is a condition,
 * not a hint: a quote, a negation, a calendar date, or an identifier (a record UUID, or a source ID such as
 * FOODON:00001244). A search still holding one is never widened; a single date is taken out first and kept as a filter. */
export function widenable(search: string) {
  const exact = /"|(?:^|\s)-\S|\b[a-z][\w.]*:\d/i.test(search) || search.match(knowledgeIdPattern) || calendarLabels(search).length;
  return exact ? undefined : search.trim() || undefined;
}

/** What a search is about once a date it names is set aside as a filter. Undefined when the search states something exactly. */
export function searchTopic(query: Pick<CafeKnowledgeQuery, "search" | "otherNames" | "subject">) {
  const words = query.subject ? undefined : knowledgeSearch(query.search, false).words;
  return words && [words, ...query.otherNames ?? []].join(" ");
}

function knowledgeSearch(search: string | undefined, opening: boolean) {
  if (!search) return {};
  // A UUID can start with eight decimal digits that resemble YYYYMMDD.
  const dates = calendarLabels(search.replace(knowledgeIdPattern," "));
  // Preserve native quotes, negation, disjunctions and multi-period queries.
  const date = dates.length === 1 && (opening || !/"|(?:^|\s)-\S|\bor\b/i.test(search)) ? dates[0] : undefined;
  const rest = date ? search.replace(date.literal, " ") : search;
  // Keep identifiers whole. Splitting a UUID at hyphens would admit every
  // other identifier that happens to contain the same short segment.
  const any = [...rest.matchAll(knowledgeIdPattern)].map(([id]) => '"'+id+'"')
    .concat(rest.replace(knowledgeIdPattern, " ").match(/[\p{L}\p{N}]+/gu) ?? []).join(" or ");
  // An opening is a whole message to find context for, not a precise lookup.
  const words = opening ? rest.replace(knowledgeIdPattern, " ").trim() || undefined : widenable(rest);
  if (!date) return { terms: opening ? any || undefined : search, words };
  const { iso, year, day, month } = date;
  const days = new Set([String(day), iso.slice(-2)]);
  const labels = [iso, iso.replaceAll("-", ""), ...months[month - 1].flatMap(name =>
    [...days].flatMap(d => [name+" "+d+" "+year, d+" "+name+" "+year]))];
  return {
    period: labels.map(label => '"'+label+'"').join(" or "),
    terms: any ? rest : undefined,
    words,
  };
}

/** How many subjects a search shows first when fewer than that match every word; an explicit page size continues
 * through the rest. Entries sharing any one common word can be
 * most of the café's knowledge, which every employee turn would then carry; measured on 240 questions, the right fact
 * was within the first eight for all but eight when other names were given (docs/cognitive-learning/cafe-knowledge-design.md). */
const relatedLimit = 8;

/** One ranking for saved text at every layer: `worded` adds to `documents` (id, document) the words each shares with
 * the search, and `sharedScore` totals them. A rare word counts more than a common one, and the searcher's own words
 * (parameter `words`) count twice as much as other names for the same thing (parameter `names`). A number alone does
 * not make two texts related. */
const sharedWords = (documents: string, words: number, names: number) => `asked as materialized (
        select word, max(weight) as weight from (
          select unnest(tsvector_to_array(to_tsvector('english',$${words}::text))) as word, 1.0 as weight
          union all select unnest(tsvector_to_array(to_tsvector('english',$${names}::text))), 0.5 where $${words}::text is not null
        ) w where word ~ '[[:alpha:]]' group by word
      ), worded as materialized (
        select *, case when $${words}::text is null then '{}' else array(
          select word from unnest(tsvector_to_array(to_tsvector('english',document))) as t(word)
          where word in (select word from asked)) end as shared_words from ${documents}
      ), rarity as materialized (
        select word, weight*ln(1+(select count(*) from worded)::numeric/count(*)) as worth
        from asked join (select unnest(shared_words) as word from worded) used using(word) group by word,weight
      )`;
const sharedScore = "coalesce((select sum(worth) from rarity where word=any(shared_words)),0)::real";

export type WorkRequest = { businessId: string; kind: "conversation" | "peer" | "routine" | "work" | "agent" | "vault" | "credential" | "memory" | "history" | "message" | "email" | "publication" | "action" | "job"; requesterId: string; id: string };
type WorkReceipt = {
  kind: WorkRequest["kind"];
  requester_id: string;
  request_id: string;
  recipient_id: string;
  input_digest: string;
  dispatched: boolean;
  native_id: string | null;
  message_source_session_id: string | null;
  message_target_session_id: string | null;
  message_status: MessageStatus | null;
  message_depth: number;
  message_first_attempt_at: Date | null;
};
export type MessageStatus = "queued" | "submitted" | "delivered" | "rejected" | "uncertain";
export type StaffMessage = { id: string; reply_to?: string | null; image_id?: string | null; awaiting?: boolean; author: "staff" | "manager"; body: string; employee_session_id: string | null; created_at: string };
export type CafeImage = { id: string; employee_id: string; revises: string | null; description: string; content_type: string; data: Buffer; piece?: string | null; size?: string | null };
export type ColleagueMessage = {
  businessId: string; ownerId: string; senderId: string; recipientId: string; requestId: string;
  sourceSessionId: string; targetSessionId: string; senderVersion: string; recipientVersion: string; ownerVersion: string;
  input: string; delivery: "now" | "when_idle"; digest: string;
};
/** Where a job stands. The first four are open; every other one is how it ended. */
export const jobStatuses = ["scheduled", "in_progress", "waiting", "blocked", "completed", "refused", "not_started", "declined", "failed", "no_longer_needed", "unknown"] as const;
export type JobStatus = typeof jobStatuses[number];
export const settledJob = (status: JobStatus) => jobStatuses.indexOf(status) > 3;
export type JobTurn = { session: string; turn: string };
/** What an open job waits for, and until when: a person's answer, a colleague, the time its result can be read, or its own next step. */
export type JobWait = { on: "owner" | "staff" | "colleague" | "result" | "later"; who?: string; what?: string; until?: number };
/** A follow-up its employee set for itself, by its native ID, and when it comes. */
export type JobStep = { at: number; id?: string };
/** One piece of work, across every session and request it takes. Times are milliseconds. It keeps references, never the words of a
 * conversation: the sessions and café knowledge hold those. */
export type JobWork = {
  title: string;
  /** Repeating work: what repeats (a responsibility's ID, or the day's own work) and the day its period began. */
  occurrence?: { key: string; day: string };
  /** The approved or proposed plan this job carries out. */
  plan?: string;
  /** What its employee did for it that nothing was learned from yet. */
  turns: JobTurn[];
  /** Where it was last worked on, once it is over: a later question in the same chat can rest on what was looked at there. */
  done?: JobTurn[];
  /** Every try and how it ended, oldest first. With `request` it was one request made for the job, not a run of the job itself. */
  attempts: { at: number; status: JobStatus; session?: string; why?: string; request?: WorkRequest["kind"] }[];
  asked?: { questions?: { session: string; call: string }[]; messages?: string[]; steps?: JobStep[] };
  wait?: JobWait; why?: string; result?: string;
  /** What it is to change, for a job whose result shows only later: the days to count, and how many stretches of the same length before them. */
  review?: { metric: string; unit: string; better: "more" | "less"; before: number; period: ReviewPeriod };
  outcome?: { result: "met" | "missed" | "inconclusive"; comparison: string };
  /** What each colleague's own work for it shows, by their ID: that something was looked at, or done. One never vouches for another. */
  helped?: Record<string, "said" | "looked" | "did">;
  /** The jobs that were open in the same chat when the owner asked for this. Its employee says whether it goes on with one of them. */
  chat?: string[];
  /** Why it was done this way, and what shows how it ended: the calls that did it, the reads made and the words received. */
  because?: string; proof?: Pick<SavedProof, "session" | "reads" | "messages"> & { did?: SourceRead[] };
  /** Who said how it ended: the app from its own records, or its employee, checked against them. */
  said?: "app" | "employee";
  /** Nothing was asked for, such as a greeting. The owner is not shown it. */
  nothing?: true;
  /** What of the business it was about, and the saved way of working that was followed. */
  about?: { id: string; name: string }[]; method?: KnowledgeVersion;
  /** Everything it had to look at was looked at, and nothing had changed. */
  nothingNew?: true;
  /** The later job that took over what was left of this one. */
  into?: string;
  /** The form that is asking what became of it, and since when. */
  form?: { id: string; at: number; session: string };
};
export type Job = { id: string; employeeId: string; status: JobStatus; at: number; settledAt: number | null; work: JobWork;
  /** What was learned from it has been put right since (`changedSince`): where that is now, and whether its own result still holds.
   * `counted` when the figure it was judged by no longer stands. */
  changed?: { subject?: string; holds: boolean; counted?: true } };
/** What the app's own records show about an open job: the questions and messages nobody answered yet, and its plan. */
export type JobFacts = {
  questions: { title: string; at: number }[]; staff: { who?: string; at: number }[]; messages: { who?: string; at: number }[];
  plan?: { withdrawn?: boolean; accepted?: boolean; asked: number; due?: number; note?: string; outcome?: { result: NonNullable<KnowledgeEvidence["outcome"]>["result"]; comparison: string } };
};
/** How long a message, staff text or owner question that is still waiting keeps a repeat held: a later run may ask once more. */
export const heldWindowMs = 12 * 60 * 60 * 1000;
const requestKeys = (request: WorkRequest) => [request.businessId, request.kind, request.requesterId, request.id];

/** An advisory lock key: exclusive by default, or shared with other `{ shared }` holders of the same key. */
export type LockKey = string | { shared: string };

export class Membership {
  constructor(private readonly url: string, private readonly key: string, private readonly defaultBusinessId?: string) {}

  /** The signed-in Supabase Auth user, for accounts that are not owners (staff). */
  async user(bearer: string) {
    const supabase = createClient(this.url, this.key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const { data, error } = await supabase.auth.getUser(bearer);
    if (error && (error.status === undefined || error.status >= 500)) throw error;
    return data.user ?? null;
  }

  async authorize(bearer: string, requestedBusinessId?: string): Promise<{ owner: Owner; business: () => Promise<BusinessProfile | null> } | "unauthenticated" | "forbidden" | "no-cafe"> {
    const supabase = createClient(this.url, this.key, {
      global: { headers: { Authorization: `Bearer ${bearer}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data, error } = await supabase.auth.getUser(bearer);
    if (error && (error.status === undefined || error.status >= 500)) throw error;
    if (!data.user) return "unauthenticated";
    // The application owns Supabase. Auth identifies the owner; existing RLS
    // and membership rows decide which workspace(s) the owner may use.
    let memberships = supabase.from("memberships")
      .select("business_id, role, can_see_profit").eq("user_id", data.user.id)
      .eq("role", "owner").eq("can_see_profit", true);
    if (requestedBusinessId) memberships = memberships.eq("business_id", requestedBusinessId);
    const result = await memberships;
    if (result.error) throw result.error;
    const eligible = (result.data ?? []).filter(row => row.role === "owner" && row.can_see_profit);
    // A single café needs no selector. For existing multi-café accounts a
    // configured default is permitted only if membership independently proves it.
    const selected = eligible.length === 1 ? eligible[0]
      : eligible.find(row => row.business_id === this.defaultBusinessId && !requestedBusinessId);
    if (!selected) return requestedBusinessId || eligible.length ? "forbidden" : "no-cafe";
    const businessId = selected.business_id;
    return {
      owner: { userId: data.user.id, businessId },
      // Reuse this request's authenticated SDK client and selected business.
      // The profile query still uses the caller's native Supabase RLS.
      business: async () => {
        const { data, error } = await supabase.from("businesses")
          .select("name, timezone, currency").eq("id", businessId).maybeSingle();
        if (error) throw error;
        return data ?? null;
      },
    };
  }
}

export class WorkforceStore {
  private readonly pool: Pool;
  private readonly lockPool: Pool;

  constructor(connectionString: string) {
    const transactionUrl = workforceTransactionUrl(connectionString);
    this.pool = postgresPool(transactionUrl, "transaction");
    const sessionUrl = workforceSessionUrl(connectionString);
    // Keep long-lived advisory locks isolated from ordinary short operations.
    this.lockPool = postgresPool(sessionUrl, "session");
  }

  async close() {
    await Promise.all([this.pool.end(), this.lockPool.end()]);
  }

  /** Runs `run` holding PostgreSQL session advisory locks on `id`. A `{ shared }` key is taken with
   * PostgreSQL's shared advisory lock: any number of shared holders run together and only an exclusive
   * holder of the same key excludes them. Pass `held`, the connection of an enclosing lock, to take a
   * nested lock on that same session: advisory locks are re-entrant per session, so nesting needs no
   * second pinned connection (the managed session pool holds one per instance). */
  async lock<T>(id: LockKey | readonly LockKey[], run: (connection: PoolClient) => Promise<T>, held?: PoolClient): Promise<T | undefined> {
    // Session advisory locks must never travel through transaction pooling.
    const connection = held ?? await this.lockPool.connect();
    const requested = new Map<string, boolean>();
    for (const value of Array.isArray(id) ? id : [id as LockKey]) {
      const key = `aicafe-workforce:${(typeof value === "string" ? value : value.shared).toLowerCase()}`;
      // Exclusive wins when the same key is asked for both ways.
      requested.set(key, (requested.get(key) ?? true) && typeof value !== "string");
    }
    const keys = [...requested].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const acquired: Array<[string, boolean]> = [];
    try {
      for (const [key, shared] of keys) {
        const lock = await connection.query<{ acquired: boolean }>(shared
          ? "select pg_try_advisory_lock_shared(hashtextextended($1, 0)) as acquired"
          : "select pg_try_advisory_lock(hashtextextended($1, 0)) as acquired", [key]);
        if (!lock.rows[0].acquired) return;
        acquired.push([key, shared]);
      }
      return await run(connection);
    } finally {
      if (held) {
        // Release only this nesting level; the enclosing lock still holds its own keys.
        for (const [key, shared] of acquired.reverse()) await held.query(shared
          ? "select pg_advisory_unlock_shared(hashtextextended($1, 0))" : "select pg_advisory_unlock(hashtextextended($1, 0))", [key]);
      } else {
        // Release native session locks before returning; socket close alone can leave a short
        // race before PostgreSQL observes disconnect. Destroy the connection as a fallback.
        try { await connection.query("select pg_advisory_unlock_all()"); }
        catch { /* A broken connection is discarded; PostgreSQL releases its session locks. */ }
        finally { connection.release(true); }
      }
    }
  }

  async employees(owner: Owner, connection: Pool | PoolClient = this.pool, forShare = false) {
    return (await connection.query<VersionedEmployee>(
      `select *, created_at::text || ':' || authority_version::text as row_version from aicafe_workforce.employees
       where business_id = $1 and authorized_by = $2 and state <> 'removed' order by created_at, id
       ${forShare ? "for share" : ""}`,
      [owner.businessId, owner.userId],
    )).rows;
  }

  async employee(owner: Owner, id: string, connection = this.pool as Pool | PoolClient, forShare = false) {
    return (await connection.query<VersionedEmployee>(
      `select *, created_at::text || ':' || authority_version::text as row_version from aicafe_workforce.employees where business_id = $1 and authorized_by = $2 and id = $3
       ${forShare ? "for share" : ""}`,
      [owner.businessId, owner.userId, id],
    )).rows[0];
  }

  /** The responsibilities switched on or written for one employee. No row means a library card is off. */
  async responsibilitySwitches(businessId: string, employeeId: string, connection: Pool | PoolClient = this.pool) {
    // Before the responsibility_switches migration is applied nothing can be on, so every employee works as before.
    // A savepoint keeps that missing table from aborting a caller's transaction.
    const inTransaction = connection !== this.pool;
    if (inTransaction) await connection.query("savepoint responsibility_switches");
    try {
      const { rows } = await connection.query<ResponsibilitySwitch>(
        `select card_id, active, title, instructions, to_jsonb(s)->'due' as due, to_char(changed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as changed_at from aicafe_workforce.responsibility_switches s
         where business_id = $1 and employee_id = $2 order by changed_at, card_id`,
        [businessId, employeeId],
      );
      if (inTransaction) await connection.query("release savepoint responsibility_switches");
      return rows;
    } catch (error) {
      if ((error as { code?: string }).code !== "42P01") throw error;
      if (inTransaction) await connection.query("rollback to savepoint responsibility_switches");
      return [];
    }
  }

  /** Switches one responsibility for an employee of this owner; an owner's own one also keeps its words. */
  async switchResponsibility(owner: Owner, employeeId: string, change: { cardId: string; active: boolean; title?: string; instructions?: string; due?: object },
    connection: Pool | PoolClient = this.pool) {
    return (await connection.query<ResponsibilitySwitch>(
      `insert into aicafe_workforce.responsibility_switches as s (business_id, employee_id, card_id, active, title, instructions, due, changed_by)
       select e.business_id, e.id, $4, $5, $6, $7, $8::jsonb, $2 from aicafe_workforce.employees e
       where e.business_id = $1 and e.authorized_by = $2 and e.id = $3 and e.state <> 'removed'
       on conflict (business_id, employee_id, card_id) do update
         set active = excluded.active, title = coalesce(excluded.title, s.title), instructions = coalesce(excluded.instructions, s.instructions), due = coalesce(excluded.due, s.due),
             changed_by = excluded.changed_by, changed_at = now()
       returning card_id, active, title, instructions, due, to_char(s.changed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as changed_at`,
      [owner.businessId, owner.userId, employeeId, change.cardId, change.active, change.title ?? null, change.instructions ?? null, change.due ? JSON.stringify(change.due) : null],
    )).rows[0];
  }

  async allEmployeeIds(owner: Owner, connection: WorkforceConnection) {
    const { rows } = await connection.query<{ id: string }>(
      "select id from aicafe_workforce.employees where business_id = $1 and authorized_by = $2 order by created_at, id",
      [owner.businessId, owner.userId],
    );
    return rows.map(({ id }) => id);
  }

  async widgetInteractions(owner:Owner,employeeId:string,sessionId:string,connection:WorkforceConnection) {
    return (await connection.query<WidgetSnapshot>(
      'select tool_call_id as "toolCallId", interaction from aicafe_workforce.widget_interactions where business_id=$1 and owner_id=$2 and employee_id=$3 and session_id=$4 and tool_call_id not like \'question:%\' and tool_call_id <> \'history:questions\' order by updated_at',
      [owner.businessId,owner.userId,employeeId,sessionId])).rows;
  }

  async saveWidgetInteraction(owner:Owner,employeeId:string,sessionId:string,snapshot:WidgetSnapshot,connection:WorkforceConnection) {
    return (await connection.query<WidgetSnapshot>(
      'insert into aicafe_workforce.widget_interactions(business_id,owner_id,employee_id,session_id,tool_call_id,interaction) values($1,$2,$3,$4,$5,$6::jsonb) on conflict(business_id,owner_id,employee_id,session_id,tool_call_id) do update set interaction=excluded.interaction,updated_at=now() returning tool_call_id as "toolCallId",interaction',
      [owner.businessId,owner.userId,employeeId,sessionId,snapshot.toolCallId,JSON.stringify(snapshot.interaction)])).rows[0];
  }

  async deleteWidgetInteractions(owner:Owner,employeeId:string,sessionId:string,connection:WorkforceConnection) {
    await this.lockOwnerQuestions(owner, connection);
    // A question's record that settled it or claimed a reminder outlives its conversation until it expires (a week): it
    // is the account's evidence for the question's other copies, which must neither come back nor be reminded twice.
    // Everything else of the conversation goes with it.
    await connection.query("delete from aicafe_workforce.widget_interactions where business_id=$1 and owner_id=$2 and employee_id=$3 and session_id=$4 and (tool_call_id not like 'question:%' or (interaction#>>'{payload,settledAt}' is null and coalesce((interaction#>>'{payload,reminders}')::int,0)=0))",[owner.businessId,owner.userId,employeeId,sessionId]);
  }

  /** A sign-in hint from existing question receipts, never approval or answer authority.
   * Exclude held copies and collapse repeats, one employee's or several's, as the owner's cards do. */
  async recordedQuestions(owner: Owner, connection: WorkforceConnection) {
    return (await connection.query<{ employeeId: string; count: number }>(
      `select employee_id as "employeeId", count(*)::int as count
       from (select distinct on (coalesce(same,employee_id::text||chr(10)||question)) employee_id from (
         select w.employee_id, w.interaction#>>'{payload,key}' as question, max(w.interaction#>>'{payload,same}')
           filter (where w.interaction#>'{payload,held}' is null and w.interaction#>>'{payload,settledAt}' is null) as same
         from aicafe_workforce.widget_interactions w
         join aicafe_workforce.employees e on e.id=w.employee_id and e.business_id=w.business_id
         where w.business_id=$1 and w.owner_id=$2 and e.authorized_by=$2 and e.state='active'
           and w.tool_call_id like 'question:%' and w.tool_call_id not like 'question:plan:%' and w.interaction#>>'{payload,key}' is not null
         group by w.employee_id, w.interaction#>>'{payload,key}'
         having max((w.interaction#>>'{payload,askedAt}')::bigint)
           filter (where w.interaction#>'{payload,held}' is null and w.interaction#>>'{payload,settledAt}' is null)
           >= coalesce(max((w.interaction#>>'{payload,settledAt}')::bigint),0)
       ) asked order by coalesce(same,employee_id::text||chr(10)||question), employee_id) recorded group by employee_id`, [owner.businessId, owner.userId])).rows;
  }

  /** Owner questions share the owner's per-tool-call interaction record, under `question:<call id>`. The first catalog
   * that lists an open question fixes when it was asked; nothing later moves it. Records of questions no longer open
   * are kept two days for the views and dropped after a week. */
  async datedQuestions(owner: Owner, ids: string[], connection: WorkforceConnection) {
    const rows = await connection.query<{ session_id: string; call_id: string }>(
      `select session_id, substr(tool_call_id,10) as call_id from aicafe_workforce.widget_interactions
       where business_id=$1 and owner_id=$2 and tool_call_id=any($3::text[]) and interaction#>>'{payload,dated}'='true'`,
      [owner.businessId, owner.userId, ids.map(id => "question:" + id)]);
    return new Set(rows.rows.map(row => row.session_id + "\n" + row.call_id));
  }

  async ownerQuestions(owner: Owner, open: AskedOwnerQuestion[], now: number,
    connection: WorkforceConnection, verifyFresh?: (q: AskedOwnerQuestion) => Promise<boolean>, only?: string): Promise<OwnerQuestionRecord[]> {
    const ids = open.map(q => "question:" + q.callId);
    // A question the catalog sees before its webhook is recorded through the same hold decision.
    for (const q of await this.recordAskedOwnerQuestions(owner, open, now, connection, verifyFresh))
      if (q.held) console.info("owner question held", { employee: q.employeeId, session: q.sessionId, call: q.callId, from: "catalog" });
    // Prune only after a complete catalog. A single session cannot prove
    // that an older question in another conversation is no longer open.
    if (!only) await connection.query(
      `delete from aicafe_workforce.widget_interactions where business_id=$1 and owner_id=$2 and tool_call_id like 'question:%'
       and updated_at < now()-interval '7 days' and not (tool_call_id = any($3::text[]))`, [owner.businessId, owner.userId, ids]);
    return (await connection.query<OwnerQuestionRecord>(
      `select session_id as "conversationId", substr(tool_call_id,10) as "callId", interaction#>>'{payload,key}' as key,
         (interaction#>>'{payload,askedAt}')::float8 as "askedAt", (interaction#>>'{payload,settledAt}')::float8 as "settledAt",
         coalesce((interaction#>>'{payload,reminders}')::int,0) as reminders, interaction#>>'{payload,dated}' is distinct from 'true' as "ageUnknown", interaction#>'{payload,held}' is not null as held,
         interaction#>>'{payload,same}' as same, interaction#>>'{payload,session}' as session, case when tool_call_id like 'question:plan:%' then employee_id end as "employeeId"
       from aicafe_workforce.widget_interactions where business_id=$1 and owner_id=$2 and tool_call_id like 'question:%'
       and ($4::text is null or session_id = $4)
       and (updated_at > now()-interval '2 days' or tool_call_id = any($3::text[]))`, [owner.businessId, owner.userId, ids, only ?? null]))
      .rows.map(({ settledAt, held, same, session, employeeId, ...record }) => ({ ...record, ...(settledAt == null ? {} : { settledAt }), ...(held ? { held } : {}),
        ...(same ? { same } : {}), ...(session ? { session } : {}), ...(employeeId ? { employeeId } : {}) }));
  }

  /** Records owner questions when they are asked, read from the session's pending calls, under one lock for the
   * owner's account. The central "has anything changed?" check, as for staff texts: a question asked outside the
   * owner's own chat while the same employee is waiting on the same normalized question, asked within 12 hours
   * without a matching answer, is held. Unrelated questions, including from that employee, remain visible.
   * Rewordings are not deterministically equivalent; the working context tells employees what is already pending.
   * A held question is never shown or reminded and nothing is sent for it,
   * so no model runs; the open question's answer reaches the employee who asked it. A question already recorded keeps
   * its record. Returns the questions recorded now. */
  async recordAskedOwnerQuestions(owner: Owner, asked: AskedOwnerQuestion[], now: number, connection: WorkforceConnection,
    verifyFresh?: (q: AskedOwnerQuestion) => Promise<boolean>) {
    if (!asked.length) return [];
    await this.lockOwnerQuestions(owner, connection);
    // Most calls report questions already recorded (the catalog repeats every open one): one read skips them.
    const identity = (q: AskedOwnerQuestion) => [q.employeeId, q.sessionId, "question:" + q.callId].join("\n");
    const known = new Set((await connection.query<{ employee_id: string; session_id: string; tool_call_id: string }>(
      `select employee_id, session_id, tool_call_id from aicafe_workforce.widget_interactions
       where business_id=$1 and owner_id=$2 and tool_call_id = any($3::text[])`,
      [owner.businessId, owner.userId, asked.map(q => "question:" + q.callId)])).rows
      .map(r => [r.employee_id, r.session_id, r.tool_call_id].join("\n")));
    // Repair discovery-time imports once. Preserve claims, holds, settlements and the discovery time.
    const dates = asked.filter(q => q.originAt != null && known.has(identity(q)));
    if (dates.length) await connection.query(
      `update aicafe_workforce.widget_interactions w set interaction=jsonb_set(jsonb_set(interaction,
          '{payload,askedAt}',to_jsonb(least((interaction#>>'{payload,askedAt}')::bigint,d.origin))),'{payload,dated}','true')
       from unnest($3::uuid[], $4::text[], $5::text[], $6::bigint[]) d(employee,session,call,origin)
       where w.business_id=$1 and w.owner_id=$2 and w.employee_id=d.employee and w.session_id=d.session
         and w.tool_call_id=d.call and interaction#>>'{payload,dated}' is distinct from 'true'
         and interaction#>>'{payload,settledAt}' is null`,
      [owner.businessId, owner.userId, dates.map(q => q.employeeId), dates.map(q => q.sessionId),
        dates.map(q => "question:" + q.callId), dates.map(q => q.originAt)]);
    // A record made before chat questions were marked gets its mark: the owner's own chat is never a wait.
    const chat = asked.filter(q => q.ownerPresent && known.has(identity(q))).map(q => "question:" + q.callId);
    if (chat.length) await connection.query(
      `update aicafe_workforce.widget_interactions set interaction=jsonb_set(interaction,'{payload,chat}','true')
       where business_id=$1 and owner_id=$2 and tool_call_id = any($3::text[]) and interaction#>'{payload,chat}' is null`,
      [owner.businessId, owner.userId, chat]);
    const fresh = asked.filter(q => !known.has(identity(q)));
    if (!fresh.length) return [];
    const recorded: { employeeId: string; sessionId: string; callId: string; held: boolean }[] = [];
    for (const q of fresh) {
      // Catalog history can be stale by the time it is recorded. Check native existence/archival only for new calls,
      // while serialized with archive/delete cleanup, not on every catalog refresh.
      if (verifyFresh && !await verifyFresh(q)) continue;
      const { rows: [open] } = q.ownerPresent ? { rows: [] } : await connection.query<{ employee_id: string; call_id: string; asked: number }>(
        `select w.employee_id, substr(w.tool_call_id,10) as call_id, (w.interaction#>>'{payload,askedAt}')::float8 as asked
         from aicafe_workforce.widget_interactions w
         where w.business_id=$1 and w.owner_id=$2 and w.employee_id=$6 and w.tool_call_id like 'question:%' and w.tool_call_id <> 'question:'||$4
           and w.interaction#>>'{payload,key}' = $7
           and w.interaction#>>'{payload,settledAt}' is null and w.interaction#>'{payload,held}' is null and w.interaction#>'{payload,chat}' is null
           and (w.interaction#>>'{payload,askedAt}')::float8 > $3::float8 - $5::float8
           and not exists (select 1 from aicafe_workforce.widget_interactions settled
             where settled.business_id=w.business_id and settled.owner_id=w.owner_id and settled.employee_id=w.employee_id
               and settled.tool_call_id like 'question:%' and settled.interaction#>>'{payload,key}'=$7
               and (settled.interaction#>>'{payload,settledAt}')::float8 > (w.interaction#>>'{payload,askedAt}')::float8)
         order by asked limit 1`, [owner.businessId, owner.userId, now, q.callId, heldWindowMs, q.employeeId, q.key]);
      const inserted = await connection.query(
        `insert into aicafe_workforce.widget_interactions(business_id,owner_id,employee_id,session_id,tool_call_id,interaction)
         select $1,$2,e.id,$4,'question:'||$5,jsonb_build_object('type','action','occurredAt',$8::bigint,'payload',
           jsonb_strip_nulls(jsonb_build_object('type','question','key',$6::text,'askedAt',$11::bigint,'dated',$12::boolean,'reminders',0,'title',$7::text,'held',$9::jsonb,'chat',$10::jsonb,'text',$13::text,'plan',$14::jsonb,'plans',$15::jsonb)))
         from aicafe_workforce.employees e where e.business_id=$1 and e.id=$3
         on conflict(business_id,owner_id,employee_id,session_id,tool_call_id) do nothing`,
        [owner.businessId, owner.userId, q.employeeId, q.sessionId, q.callId, q.key, q.title.slice(0, 300), now,
          open ? JSON.stringify({ callId: open.call_id, employeeId: open.employee_id, askedAt: Number(open.asked) }) : null,
          q.ownerPresent ? "true" : null, Math.min(q.originAt ?? now, now), q.originAt !== null, q.text ?? null, q.plan ? JSON.stringify(q.plan) : null, q.plans ? JSON.stringify(q.plans) : null]);
      if (inserted.rowCount === 1) recorded.push({ employeeId: q.employeeId, sessionId: q.sessionId, callId: q.callId, held: !!open });
      // Only the newest version of a plan is asked about in one conversation (`rewords`), whichever question is read first.
      if (q.plan) await connection.query(
        `update aicafe_workforce.widget_interactions w set interaction=jsonb_set(w.interaction,'{payload,settledAt}',to_jsonb($5::bigint)),updated_at=now()
         where w.business_id=$1 and w.owner_id=$2 and w.employee_id=$3 and w.session_id=$4 and w.tool_call_id like 'question:%'
           and w.interaction#>>'{payload,settledAt}' is null and w.interaction#>>'{payload,plan,id}'=$6
           and (w.interaction#>>'{payload,plan,revision}')::int < (select max((n.interaction#>>'{payload,plan,revision}')::int) from aicafe_workforce.widget_interactions n
             where n.business_id=$1 and n.owner_id=$2 and n.employee_id=$3 and n.session_id=$4 and n.interaction#>>'{payload,plan,id}'=$6 and n.interaction#>'{payload,held}' is null)`,
        [owner.businessId, owner.userId, q.employeeId, q.sessionId, now, q.plan.id]);
    }
    return recorded;
  }

  /** What the team is waiting on from people within the last 12 hours: the owner's open and held questions and the
   * staff texts with no reply yet, and when a person last answered anything. */
  async peopleWaits(owner: Owner, now: number, connection: WorkforceConnection): Promise<PeopleWaits> {
    await connection.query("select set_config('aicafe.staff_business',$1,true)", [owner.businessId]);
    const since = now - heldWindowMs;
    const questions = (await connection.query<{ employeeId: string; callId: string; askedAt: number; title: string | null; held: boolean }>(
      `select w.employee_id as "employeeId", substr(w.tool_call_id,10) as "callId", (w.interaction#>>'{payload,askedAt}')::float8 as "askedAt",
         w.interaction#>>'{payload,title}' as title, w.interaction#>'{payload,held}' is not null as held
       from aicafe_workforce.widget_interactions w
       where w.business_id=$1 and w.owner_id=$2 and w.tool_call_id like 'question:%'
         and w.interaction#>>'{payload,settledAt}' is null and w.interaction#>'{payload,chat}' is null
         and (w.interaction#>>'{payload,askedAt}')::float8 >= $3::float8
         -- Removed employees cannot receive answers; retain their interaction records only for history.
         and exists (select 1 from aicafe_workforce.employees e
           where e.business_id=w.business_id and e.id=w.employee_id and e.state <> 'removed')
         -- Same strict earlier-than-settlement cutoff as owner follow-up cards and reminder claims.
         and not exists (select 1 from aicafe_workforce.widget_interactions settled
           where settled.business_id=w.business_id and settled.owner_id=w.owner_id and settled.employee_id=w.employee_id
             and settled.tool_call_id like 'question:%'
             and settled.interaction#>>'{payload,key}' = w.interaction#>>'{payload,key}'
             and (settled.interaction#>>'{payload,settledAt}')::float8 > (w.interaction#>>'{payload,askedAt}')::float8)
       order by 3`, [owner.businessId, owner.userId, since])).rows;
    const staff = await this.pendingStaff(owner.businessId, connection, since);
    const { rows: [last] } = await connection.query<{ at: number | null }>(
      `select greatest(
         (select max((interaction#>>'{payload,settledAt}')::float8) from aicafe_workforce.widget_interactions
           where business_id=$1 and owner_id=$2 and tool_call_id like 'question:%'),
         (select extract(epoch from max(created_at))*1000 from aicafe_workforce.staff_messages where business_id=$1 and author='staff')) as at`,
      [owner.businessId, owner.userId]);
    return { questions: questions.map(q => ({ ...q, askedAt: Number(q.askedAt), title: q.title ?? "" })),
      staff: staff.map(w => ({ staffUserId: w.staff_user_id, body: w.body, at: w.created_at.getTime() })), lastInput: Number(last?.at ?? 0) };
  }

  /** Colleague messages one employee sent another since a time, queued ones included. */
  async messagesSince(connection: WorkforceConnection, businessId: string, senderId: string, recipientId: string, since: number) {
    return (await connection.query<{ count: number }>(
      `select count(*)::int as count from aicafe_workforce.work_requests where business_id=$1 and kind='message' and requester_id=$2
         and recipient_id=$3 and message_status <> 'rejected' and coalesce(message_first_attempt_at, now()) >= to_timestamp($4::float8/1000)`,
      [businessId, senderId, recipientId, since])).rows[0].count;
  }

  /** One existing account admission lock also orders archival, deletion and settlement against new records. */
  private lockOwnerQuestions(owner: Owner, connection: WorkforceConnection) {
    return connection.query("select pg_advisory_xact_lock(hashtextextended($1::text,0))", ["owner-questions\n" + owner.businessId + "\n" + owner.userId]);
  }

  /** A late native result can arrive after an earlier history checkpoint. Close only actual existing question rows;
   * never manufacture a question or replace a previously recorded settlement. */
  async settleRecordedOwnerQuestions(owner: Owner, employeeId: string, sessionId: string, callIds: string[], now: number, connection: WorkforceConnection) {
    if (!callIds.length) return;
    await this.lockOwnerQuestions(owner, connection);
    await connection.query(
      `update aicafe_workforce.widget_interactions set interaction=jsonb_set(interaction,'{payload,settledAt}',to_jsonb($5::bigint)),updated_at=now()
       where business_id=$1 and owner_id=$2 and employee_id=$3 and session_id=$4 and tool_call_id=any($6::text[])
         and interaction#>>'{payload,settledAt}' is null`,
      [owner.businessId, owner.userId, employeeId, sessionId, now, callIds.map(id => "question:" + id)]);
  }

  /** The owner answered or dismissed a question: its copies asked before now no longer wait, on every device. */
  async settleOwnerQuestion(owner: Owner, employeeId: string, sessionId: string, callId: string, key: string, now: number,
    connection: WorkforceConnection, session?: string) {
    await this.lockOwnerQuestions(owner, connection);
    await connection.query(
      `insert into aicafe_workforce.widget_interactions(business_id,owner_id,employee_id,session_id,tool_call_id,interaction)
       values($1,$2,$3,$4,'question:'||$5,jsonb_build_object('type','action','occurredAt',$7::bigint,'payload',
         jsonb_build_object('type','question','key',$6::text,'askedAt',$7::bigint,'settledAt',$7::bigint,'reminders',0)||$8::jsonb))
       on conflict(business_id,owner_id,employee_id,session_id,tool_call_id) do update
       set interaction=jsonb_set(widget_interactions.interaction,'{payload}',
         (widget_interactions.interaction->'payload')||jsonb_build_object('settledAt',$7::bigint)||$8::jsonb),updated_at=now()`,
      [owner.businessId, owner.userId, employeeId, sessionId, callId, key, now, JSON.stringify(session ? { session } : {})]);
  }

  /** The sessions in which an employee's question to the owner is still open, newest question first. */
  async askingSessions(owner: Owner, employeeId: string, connection: WorkforceConnection) {
    return (await connection.query<{ session_id: string }>(
      `select session_id from aicafe_workforce.widget_interactions
       where business_id=$1 and owner_id=$2 and employee_id=$3 and tool_call_id like 'question:%'
         and tool_call_id not like 'question:plan:%' and interaction#>>'{payload,settledAt}' is null and interaction#>'{payload,held}' is null
       group by session_id order by max((interaction#>>'{payload,askedAt}')::bigint) desc`, [owner.businessId, owner.userId, employeeId])).rows.map(row => row.session_id);
  }

  /** The owner archived a conversation, closing its open questions unanswered (docs/owner-requests.md): they no longer
   * wait, so they can't hold the team's next question. */
  async closeSessionQuestions(owner: Owner, sessionId: string, now: number, connection: WorkforceConnection) {
    await this.lockOwnerQuestions(owner, connection);
    await connection.query(
      `update aicafe_workforce.widget_interactions set interaction=jsonb_set(interaction,'{payload,settledAt}',to_jsonb($4::bigint)),updated_at=now()
       where business_id=$1 and owner_id=$2 and session_id=$3 and tool_call_id like 'question:%' and interaction#>>'{payload,settledAt}' is null`,
      [owner.businessId, owner.userId, sessionId, now]);
  }

  /** How far a session's saved history has been read for owner questions: the id of the last item read, kept with
   * the conversation's other interaction records. A retried or overlapping read may repeat items, but a stale
   * reader cannot move the committed checkpoint backward. */
  async questionHistoryCursor(owner: Owner, employeeId: string, sessionId: string, connection: WorkforceConnection) {
    const { rows: [row] } = await connection.query<{ after: string | null }>(
      `select interaction->>'after' as after from aicafe_workforce.widget_interactions
       where business_id=$1 and owner_id=$2 and employee_id=$3 and session_id=$4 and tool_call_id='history:questions'`,
      [owner.businessId, owner.userId, employeeId, sessionId]);
    return row?.after ?? undefined;
  }

  async saveQuestionHistoryCursor(owner: Owner, employeeId: string, sessionId: string, after: string, connection: WorkforceConnection) {
    await connection.query(
      `insert into aicafe_workforce.widget_interactions as w(business_id,owner_id,employee_id,session_id,tool_call_id,interaction)
       values($1,$2,$3,$4,'history:questions',jsonb_build_object('type','history','after',$5::text,'learned',null))
       on conflict(business_id,owner_id,employee_id,session_id,tool_call_id) do update set
         -- History read before the app kept what employees learn is not learned from again.
         interaction=jsonb_build_object('learned',w.interaction->'after') || w.interaction || jsonb_build_object('after',$5::text),updated_at=now()`,
      [owner.businessId, owner.userId, employeeId, sessionId, after]);
  }

  /** How far a session's work has been learned from, and the form being filled in about what came next. It is kept
   * beside the question checkpoint: both follow the same saved history. Work that failed before it first settled has no
   * checkpoint yet, so it starts here. */
  async learningState(owner: Owner, employeeId: string, sessionId: string, connection: WorkforceConnection) {
    await connection.query(
      `insert into aicafe_workforce.widget_interactions(business_id,owner_id,employee_id,session_id,tool_call_id,interaction)
       values($1,$2,$3,$4,'history:questions','{"type":"history","learned":null}') on conflict do nothing`,
      [owner.businessId, owner.userId, employeeId, sessionId]);
    return (await connection.query<LearningState>(
      `select case when interaction ? 'learned' then interaction->>'learned' else interaction->>'after' end as learned,
         nullif(interaction->'form','null'::jsonb) as form from aicafe_workforce.widget_interactions
       where business_id=$1 and owner_id=$2 and employee_id=$3 and session_id=$4 and tool_call_id='history:questions'`,
      [owner.businessId, owner.userId, employeeId, sessionId])).rows[0];
  }

  /** False when another delivery has moved on since `prior` was read. */
  async saveLearningState(owner: Owner, employeeId: string, sessionId: string, prior: LearningState,
    next: LearningState & { missed?: number }, connection: WorkforceConnection) {
    return (await connection.query(
      `update aicafe_workforce.widget_interactions set interaction=interaction || $7::jsonb, updated_at=now()
       where business_id=$1 and owner_id=$2 and employee_id=$3 and session_id=$4 and tool_call_id='history:questions'
         and (case when interaction ? 'learned' then interaction->>'learned' else interaction->>'after' end) is not distinct from $5
         and nullif(interaction->'form','null'::jsonb) is not distinct from $6::jsonb`,
      [owner.businessId, owner.userId, employeeId, sessionId, prior.learned, prior.form && JSON.stringify(prior.form), JSON.stringify(next)])).rowCount === 1;
  }

  /** Recent work whose notes could not be written after a second try. */
  async missedLearning(owner: Owner, employeeId: string, connection: WorkforceConnection) {
    return (await connection.query<{ sessionId: string; at: number }>(
      `select session_id as "sessionId", (interaction->>'missed')::float8 as at from aicafe_workforce.widget_interactions
       where business_id=$1 and owner_id=$2 and employee_id=$3 and tool_call_id='history:questions'
         and (interaction->>'missed')::float8 > extract(epoch from now()-interval '7 days')*1000 order by at desc`,
      [owner.businessId, owner.userId, employeeId])).rows;
  }

  /** Whether a question is held: a repeat while the team already waits on the owner, which is never shown or answered. */
  async ownerQuestionHeld(owner: Owner, sessionId: string, callId: string, connection: WorkforceConnection) {
    return (await connection.query(
      `select 1 from aicafe_workforce.widget_interactions where business_id=$1 and owner_id=$2 and session_id=$3
       and tool_call_id='question:'||$4 and interaction#>'{payload,held}' is not null and interaction#>>'{payload,settledAt}' is null`,
      [owner.businessId, owner.userId, sessionId, callId])).rowCount === 1;
  }

  async ownerQuestionSettled(owner: Owner, sessionId: string, callId: string, connection: WorkforceConnection) {
    return (await connection.query(
      `select 1 from aicafe_workforce.widget_interactions where business_id=$1 and owner_id=$2 and session_id=$3
       and tool_call_id='question:'||$4 and interaction#>>'{payload,settledAt}' is not null`,
      [owner.businessId, owner.userId, sessionId, callId])).rowCount === 1;
  }

  /** The owner's open questions that one answer to another question could settle, whoever asked and wherever. */
  async openQuestions(owner: Owner, now: number, connection: WorkforceConnection) {
    return (await connection.query<OpenQuestion>(
      `select w.employee_id as "employeeId", w.session_id as "sessionId", substr(w.tool_call_id,10) as "callId", w.interaction#>>'{payload,key}' as key,
         w.interaction#>>'{payload,text}' as text, w.interaction#>'{payload,compared}' is not null as compared
       from aicafe_workforce.widget_interactions w join aicafe_workforce.employees e on e.business_id=w.business_id and e.id=w.employee_id and e.state <> 'removed'
       where w.business_id=$1 and w.owner_id=$2 and w.tool_call_id like 'question:%' and w.interaction#>>'{payload,text}' is not null
         and w.interaction#>>'{payload,settledAt}' is null and w.interaction#>'{payload,held}' is null
         and (w.interaction#>>'{payload,askedAt}')::float8 > $3::float8 - $4::float8
       order by w.interaction#>>'{payload,askedAt}', w.tool_call_id`, [owner.businessId, owner.userId, now, heldWindowMs])).rows;
  }

  /** One question was read beside the others. Those it repeats become one group with it: shown, reminded and answered once.
   * A question settled meanwhile is left out. */
  async groupQuestions(owner: Owner, question: OpenQuestion, repeats: readonly OpenQuestion[], connection: WorkforceConnection) {
    await this.lockOwnerQuestions(owner, connection);
    const rows = [question, ...repeats];
    await connection.query(
      `with members as (
        select w.employee_id, w.session_id, w.tool_call_id, w.interaction#>>'{payload,same}' as same
        from aicafe_workforce.widget_interactions w join unnest($3::text[],$4::text[]) q(session,call) on w.session_id=q.session and w.tool_call_id=q.call
        where w.business_id=$1 and w.owner_id=$2 and w.interaction#>>'{payload,settledAt}' is null
      ), chosen as (select coalesce(min(same), gen_random_uuid()::text) as id, count(*) as size from members)
      update aicafe_workforce.widget_interactions w set interaction=jsonb_set(w.interaction,'{payload}',(w.interaction->'payload')
          || case when c.size > 1 then jsonb_build_object('same',c.id) else '{}' end
          || case when w.session_id=$6 and w.tool_call_id=$5 then '{"compared":true}'::jsonb else '{}' end)
      from chosen c where w.business_id=$1 and w.owner_id=$2 and w.tool_call_id like 'question:%' and w.interaction#>>'{payload,settledAt}' is null
        and ((w.session_id,w.tool_call_id) in (select session_id,tool_call_id from members) or w.interaction#>>'{payload,same}' in (select same from members))`,
      [owner.businessId, owner.userId, rows.map(q => q.sessionId), rows.map(q => "question:" + q.callId), "question:" + question.callId, question.sessionId]);
  }

  /** The other open questions this one's answer settles. */
  async questionCopies(owner: Owner, sessionId: string, callId: string, connection: WorkforceConnection) {
    return (await connection.query<{ employeeId: string; sessionId: string; callId: string }>(
      `select w.employee_id as "employeeId", w.session_id as "sessionId", substr(w.tool_call_id,10) as "callId"
       from aicafe_workforce.widget_interactions w join aicafe_workforce.widget_interactions answered on answered.business_id=w.business_id and answered.owner_id=w.owner_id
         and answered.session_id=$3 and answered.tool_call_id='question:'||$4 and answered.interaction#>>'{payload,same}' = w.interaction#>>'{payload,same}'
       where w.business_id=$1 and w.owner_id=$2 and w.tool_call_id like 'question:%' and (w.session_id,w.tool_call_id) <> (answered.session_id,answered.tool_call_id)
         and w.interaction#>>'{payload,settledAt}' is null and w.interaction#>'{payload,held}' is null`, [owner.businessId, owner.userId, sessionId, callId])).rows;
  }

  /** The answer could not reach this copy, so it waits for the owner by itself again. */
  async separateQuestion(owner: Owner, sessionId: string, callId: string, connection: WorkforceConnection) {
    await connection.query(`update aicafe_workforce.widget_interactions set interaction=interaction #- '{payload,same}', updated_at=now()
      where business_id=$1 and owner_id=$2 and session_id=$3 and tool_call_id='question:'||$4`, [owner.businessId, owner.userId, sessionId, callId]);
  }

  /** Serialize the entire visible batch with settlement, archive and other devices.
   * The client supplies candidates. Only the server clock determines the current stage. */
  async claimReminders(owner: Owner, calls: { employeeId: string; sessionId: string; callId: string; count: number }[],
    connection: WorkforceConnection, now = Date.now()) {
    if (!calls.length) return 0;
    await this.lockOwnerQuestions(owner, connection);
    const result = await connection.query(
      `with copies as (
        select w.employee_id, w.session_id, w.tool_call_id, w.interaction#>>'{payload,key}' as key,
          (w.interaction#>>'{payload,askedAt}')::bigint as asked, (w.interaction#>>'{payload,settledAt}')::bigint as settled,
          coalesce((w.interaction#>>'{payload,reminders}')::int,0) as reminders,
          w.interaction#>>'{payload,dated}'='true' and w.interaction#>'{payload,held}' is null as visible,
          coalesce(w.interaction#>>'{payload,same}', w.employee_id::text||chr(10)||(w.interaction#>>'{payload,key}')) as same
        from aicafe_workforce.widget_interactions w where w.business_id=$1 and w.owner_id=$2 and w.tool_call_id like 'question:%'
      ), open as (
        select c.* from copies c where visible and settled is null and asked > $3::bigint - $4::bigint and asked <= $3
          and not exists (select 1 from copies s where s.employee_id=c.employee_id and s.key=c.key and s.settled>c.asked)
      ), stages as (
        select same,($3::bigint-min(asked))/($4::bigint/4) as due,max(reminders) as claimed
        from open group by same
      ), due as (
        select distinct on (o.same) o.employee_id,o.session_id,o.tool_call_id,s.due
        from open o join stages s using(same)
        join unnest($5::uuid[], $6::text[], $7::text[], $8::int[]) q(employee,session,call,stage)
          on q.employee=o.employee_id and q.session=o.session_id and q.call=o.tool_call_id and q.stage=s.due
        join aicafe_workforce.employees e on e.business_id=$1 and e.id=o.employee_id and e.state='active' and e.authorized_by=$2
        where s.due between 1 and 3 and s.due>s.claimed
        order by o.same,o.asked desc,o.tool_call_id
      )
      update aicafe_workforce.widget_interactions w set interaction=jsonb_set(interaction,'{payload,reminders}',to_jsonb(d.due)),updated_at=now()
      from due d where w.business_id=$1 and w.owner_id=$2 and w.employee_id=d.employee_id and w.session_id=d.session_id and w.tool_call_id=d.tool_call_id`,
      [owner.businessId, owner.userId, now, heldWindowMs, calls.map(q => q.employeeId), calls.map(q => q.sessionId),
        calls.map(q => "question:" + q.callId), calls.map(q => q.count)]);
    return result.rowCount ?? 0;
  }

  async remindOwnerQuestion(owner: Owner, employeeId: string, sessionId: string, callId: string, count: number,
    connection: WorkforceConnection, now = Date.now()) {
    return await this.claimReminders(owner, [{ employeeId, sessionId, callId, count }], connection, now) === 1;
  }

  async conversationFeedback(owner: Owner, employeeId: string, sessionId: string, connection: WorkforceConnection) {
    return (await connection.query<{ messageId: string; rating: "positive" | "negative"; comment: string | null }>(
      `select message_id as "messageId", rating, comment from aicafe_workforce.conversation_feedback
       where business_id = $1 and owner_id = $2 and employee_id = $3 and session_id = $4 order by message_id`,
      [owner.businessId, owner.userId, employeeId, sessionId],
    )).rows;
  }

  async saveConversationFeedback(owner: Owner, employeeId: string, sessionId: string,
    feedback: { messageId: string; rating: "positive" | "negative"; comment?: string | null }, connection: WorkforceConnection) {
    return (await connection.query<{ messageId: string; rating: "positive" | "negative"; comment: string | null }>(
      `insert into aicafe_workforce.conversation_feedback (business_id, owner_id, employee_id, session_id, message_id, rating, comment)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (business_id, owner_id, employee_id, session_id, message_id)
       do update set rating = excluded.rating, comment = excluded.comment, updated_at = now()
       returning message_id as "messageId", rating, comment`,
      [owner.businessId, owner.userId, employeeId, sessionId, feedback.messageId, feedback.rating, feedback.comment ?? null],
    )).rows[0];
  }

  /** What the owner wrote when rating this employee's replies, newest first. */
  async ratedReplies(owner: Owner, employeeId: string, connection: WorkforceConnection) {
    return (await connection.query<{ rating: "positive" | "negative"; comment: string; at: Date }>(
      `select rating, comment, updated_at as at from aicafe_workforce.conversation_feedback
       where business_id=$1 and owner_id=$2 and employee_id=$3 and btrim(comment)<>'' order by updated_at desc limit 20`,
      [owner.businessId, owner.userId, employeeId])).rows;
  }

  async deleteConversationFeedback(owner: Owner, employeeId: string, sessionId: string, connection: WorkforceConnection) {
    await connection.query(
      "delete from aicafe_workforce.conversation_feedback where business_id = $1 and owner_id = $2 and employee_id = $3 and session_id = $4",
      [owner.businessId, owner.userId, employeeId, sessionId],
    );
  }

  async enqueueSessionEvent(delivery: string, kind: string, session: string) {
    const result = await this.pool.query<{ queued: boolean }>(
      "select aicafe_workforce.enqueue_session_event($1,$2,$3) as queued", [delivery, kind, session]);
    return result.rows[0].queued;
  }

  async claimSessionEvents(delivery?: string) {
    return (await this.pool.query<{ receipt: string; attempt: number; payload: { delivery: string; kind: string; session: string } }>(
      "select * from aicafe_workforce.claim_session_events($1)", [JSON.stringify({ delivery })])).rows;
  }

  async finishSessionEvent(receipt: string, delivery: string, retrySeconds: number) {
    await this.pool.query("select aicafe_workforce.finish_session_event($1,$2,$3)", [receipt, delivery, retrySeconds]);
  }

  /** When this input was first sent, or null when it may not be sent now: an old key, or a key another input has. */
  async admitInput(keyHash: string, binding: string, retry: boolean) {
    return (await this.pool.query<{ first: Date | null }>(
      "select aicafe_workforce.admit_input($1,$2,$3) as first", [keyHash, binding, retry])).rows[0].first;
  }

  async claimMembershipRevocations(businessId: string | null = null) {
    return (await this.pool.query<{ receipt: string; business_id: string; owner_id: string }>(
      "select * from aicafe_workforce.claim_membership_revocations($1)", [businessId],
    )).rows;
  }

  async acknowledgeMembershipRevocation(owner: Owner, receipt: string) {
    await this.pool.query("select aicafe_workforce.acknowledge_membership_revocation($1, $2, $3)",
      [receipt, owner.businessId, owner.userId]);
  }

  /** Internal lifecycle only. Discovery grants no authority to perform a move. */
  async standingAssignments(businessId?: string) {
    return (await this.pool.query<{ id: string; business_id: string; authorized_by: string; work_session_id: string; row_version: string }>(
      `select id, business_id, authorized_by, work_session_id, created_at::text || ':' || authority_version::text as row_version
       from aicafe_workforce.employees where ($1::uuid is null or business_id = $1) and state = 'active' and autonomous and agent_id is not null
       and work_session_id is not null and aicafe_workforce.owner_authorized(business_id, authorized_by)
       order by id`, [businessId ?? null],
    )).rows;
  }

  async ownerOfNativeEmployee(agentId: string, businessId: string, employeeId: string) {
    return (await this.pool.query<Owner>(
      `select business_id as "businessId", authorized_by as "userId"
       from aicafe_workforce.employees where agent_id = $1 and business_id = $2 and id = $3`,
      [agentId, businessId, employeeId],
    )).rows[0];
  }

  async authorizedEmployee(owner: Owner, id: string, connection = this.pool as Pool | PoolClient) {
    return (await connection.query<Employee>(
      `select * from aicafe_workforce.employees
       where business_id = $1 and authorized_by = $2 and id = $3 and state = 'active'
         and aicafe_workforce.owner_authorized(business_id, authorized_by)`,
      [owner.businessId, owner.userId, id],
    )).rows[0];
  }

  async grant(id: string, digest: string, connection = this.pool as Pool | PoolClient) {
    return (await connection.query<GrantedEmployee>(
      `select e.*, e.created_at::text || ':' || e.authority_version::text || '/' || membership.version as authorization_version
       from aicafe_workforce.employees e
       cross join lateral (select aicafe_workforce.owner_authorization_version(e.business_id,e.authorized_by) as version) membership
       where e.id = $1 and e.grant_digest = $2 and e.state = 'active'
         and membership.version is not null
       for share of e`,
      [id, digest],
    )).rows[0];
  }

  /** Claim at most one migration marker. A cold miss is safe, so a lost
   * worker falls back to the ordinary login path without a retry storm. */
  async claimCatalogWarmup() {
    return (await this.pool.query<Owner>(
      `with pending as (
         select native_id from aicafe_workforce.work_requests
         where idle_reading='' and aicafe_workforce.owner_authorized(business_id,requester_id)
         order by business_id,requester_id limit 1 for update skip locked
       )
       update aicafe_workforce.work_requests r set idle_reading=null
       from pending where r.native_id=pending.native_id
       returning r.business_id as "businessId", r.requester_id as "userId"`)).rows[0];
  }

  /** A disposable hint on an existing authorized session receipt. Never
   * reconstruct a catalog from receipts or use one to authorize a session. */
  async idleReadings(owner: Owner, connection: WorkforceConnection) {
    return (await connection.query<{ proof: string }>(
      `select idle_reading as proof from aicafe_workforce.work_requests
       where business_id=$1 and requester_id=$2 and kind in ('conversation','work')
       and native_id is not null and idle_reading <> ''`, [owner.businessId, owner.userId])).rows;
  }

  async saveIdleReadings(owner: Owner, connection: WorkforceConnection, readings: Map<string,string>) {
    if (!readings.size) return;
    await connection.query(
      `update aicafe_workforce.work_requests r set idle_reading=p.proof
       from unnest($3::text[], $4::text[]) as p(id,proof)
       where r.business_id=$1 and r.requester_id=$2 and r.native_id=p.id
         and r.kind in ('conversation','work')`,
      [owner.businessId, owner.userId, [...readings.keys()], [...readings.values()]]);
  }

  async workspaceRevision(connection: WorkforceConnection, owner: Owner) {
    const result = await connection.query<{ revision: string; previous_revision: string | null; changed_session: string | null }>(
      "select revision, previous_revision, changed_session from aicafe_workforce.workspace_activity where business_id=$1 and owner_id=$2",
      [owner.businessId, owner.userId]);
    return result.rows[0];
  }

  async signalActivity(connection: WorkforceConnection, owner: Owner, delivery?: string, session?: string) {
    await connection.query("select aicafe_workforce.signal_activity($1,$2,$3,$4)",
      [owner.businessId, owner.userId, delivery ?? null, session ?? null]);
  }

  async ownerAuthorizationVersion(connection: WorkforceConnection, owner: Owner) {
    const { rows: [row] } = await connection.query<{ version: string | null }>(
      "select aicafe_workforce.owner_authorization_version($1,$2) as version",
      [owner.businessId, owner.userId]);
    return row.version;
  }

  async ownerAuthorized(connection: WorkforceConnection, owner: Owner) {
    const result = await connection.query<{ allowed: boolean }>(
      "select aicafe_workforce.owner_authorized($1, $2) as allowed",
      [owner.businessId, owner.userId],
    );
    return result.rows[0].allowed;
  }

  async withConnection<T>(run: (connection: PoolClient) => Promise<T>) {
    const connection = await this.pool.connect();
    try {
      const result = await run(connection);
      connection.release();
      return result;
    } catch (error) {
      connection.release(true);
      throw error;
    }
  }

  withGrant<T>(id: string, digest: string, run: (employee: GrantedEmployee | undefined, connection: PoolClient) => Promise<T>) {
    return this.withConnection((connection) =>
      this.transaction(connection, async () => run(await this.grant(id, digest, connection), connection)));
  }

  async transaction<T>(connection: WorkforceConnection, run: () => Promise<T>) {
    await connection.query("begin");
    try {
      const result = await run();
      await connection.query("commit");
      return result;
    } catch (error) {
      await connection.query("rollback");
      throw error;
    }
  }

  async reserve(connection: PoolClient, owner: Owner, id: string, profile: EmployeeProfile, digest: string) {
    await connection.query(
      `insert into aicafe_workforce.employees
       (id, business_id, authorized_by, name, role, objectives, autonomous, grant_digest)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (id) do nothing`,
      [id, owner.businessId, owner.userId, profile.name, profile.role, profile.objectives, profile.autonomous, digest],
    );
    return this.employee(owner, id, connection);
  }

  async providerReference(connection: PoolClient, employee: Employee, field: "agent_id" | "work_session_id", value: string) {
    const updated = await connection.query<VersionedEmployee>(
      `update aicafe_workforce.employees
       set ${field} = $1
       where id = $2 and business_id = $3
       returning *, created_at::text || ':' || authority_version::text as row_version`,
      [value, employee.id, employee.business_id],
    );
    if (!updated.rows[0]) throw new Error("Employee update did not match a record.");
    return updated.rows[0];
  }

  async setState(connection: PoolClient, employee: Employee, state: Employee["state"]) {
    const updated = await connection.query<VersionedEmployee>(
      `update aicafe_workforce.employees set state = $1
       where id = $2 and business_id = $3
       returning *, created_at::text || ':' || authority_version::text as row_version`,
      [state, employee.id, employee.business_id],
    );
    if (!updated.rows[0]) throw new Error("Employee update did not match a record.");
    return updated.rows[0];
  }

  async setAppearance(owner: Owner, id: string, appearance: Appearance, connection: Pool | PoolClient = this.pool) {
    const updated = await connection.query<Employee>(
      `update aicafe_workforce.employees set appearance = $1
       where business_id = $2 and authorized_by = $3 and id = $4 and state <> 'removed' returning *`,
      [appearance, owner.businessId, owner.userId, id],
    );
    return updated.rows[0];
  }

  async edit(connection: PoolClient, employee: Employee, changes: Pick<EmployeeProfile, "name" | "role" | "objectives">) {
    await connection.query(
      `update aicafe_workforce.employees set name = $1, role = $2, objectives = $3
       where id = $4 and business_id = $5`,
      [changes.name, changes.role, changes.objectives, employee.id, employee.business_id],
    );
    return { ...employee, ...changes };
  }

  /** Retry only a missed try-lock. A thrown callback or ambiguous commit is never
   * retried here. lock() releases all acquired locks before each backoff. */
  async admitLock<T>(ids: LockKey | readonly LockKey[], run: (connection: PoolClient) => Promise<T>) {
    for (const delay of [0, 40, 100, 250, 500, 1000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay + Math.random() * delay / 2));
      const acquired = await this.lock(ids, async connection => ({ value: await run(connection) }));
      if (acquired) return acquired.value;
    }
  }

  admitMessage<T>(ids: readonly string[], run: (connection: PoolClient) => Promise<T>) {
    return this.admitLock(ids, connection => this.transaction(connection, () => run(connection)));
  }

  /** Receipt and native queue admission are atomic. No transcript copy survives confirmed delivery. */
  async reserveColleagueMessage(connection: PoolClient, message: ColleagueMessage, depth = 0, replyTo?: string, bodyDigest?: string) {
    const inserted = await connection.query(
      `insert into aicafe_workforce.work_requests
       (business_id,kind,requester_id,request_id,recipient_id,input_digest,message_source_session_id,message_target_session_id,message_status,message_depth,message_reply_to,message_body_digest)
       values ($1,'message',$2,$3,$4,$5,$6,$7,'queued',$8,$9,$10) on conflict do nothing`,
      [message.businessId,message.senderId,message.requestId,message.recipientId,message.digest,message.sourceSessionId,message.targetSessionId,depth,replyTo,bodyDigest]);
    if (inserted.rowCount !== 1) return false;
    await connection.query("select aicafe_workforce.enqueue_colleague_message($1::jsonb)",[JSON.stringify(message)]);
    return true;
  }

  /** A reply must name the original request. Another task between the same two people is independent. */
  async sinceLastMessage(connection: PoolClient, businessId: string, senderId: string, recipientId: string,
    bodyDigest?: string, replyTo?: string) {
    return (await connection.query<{ last: Date; answered: boolean }>(
      `select coalesce(m.message_first_attempt_at,now()) as last,
         exists(select 1 from aicafe_workforce.work_requests w where w.business_id=$1 and w.kind='message'
           and w.requester_id=$3 and w.recipient_id=$2 and w.message_reply_to=m.request_id
           and w.message_status in ('submitted','delivered')) as answered
       from aicafe_workforce.work_requests m
       where m.business_id=$1 and m.kind='message' and m.requester_id=$2 and m.recipient_id=$3 and m.message_status <> 'rejected'
         and ($4::text is null or (m.message_body_digest=$4 and m.message_reply_to is not distinct from $5::uuid))
       order by coalesce(m.message_first_attempt_at,now()) desc limit 1`,
      [businessId, senderId, recipientId, bodyDigest, replyTo])).rows[0] ?? { last: null, answered: false };
  }

  async claimColleagueMessages(filter: Partial<Pick<ColleagueMessage,"businessId"|"senderId"|"requestId"|"targetSessionId">> = {}) {
    return (await this.pool.query<{receipt:string;payload:ColleagueMessage}>(
      "select * from aicafe_workforce.claim_colleague_messages($1::jsonb)",[JSON.stringify(filter)])).rows;
  }

  async finishColleagueMessage(connection: PoolClient, receipt: string, defer: boolean) {
    await connection.query("select aicafe_workforce.finish_colleague_message($1,$2)",[receipt,defer]);
  }

  async recordColleagueMessage(connection: PoolClient, request: WorkRequest, status: MessageStatus, nativeItemId?: string, destination?: string) {
    const { rows } = await connection.query<{ first: Date | null }>(`update aicafe_workforce.work_requests set message_status=$5,
       dispatched=dispatched or $5='submitted' or $5='delivered',
       message_target_session_id=case when $5='submitted' and message_first_attempt_at is null
         then coalesce($7,message_target_session_id) else message_target_session_id end,
       message_first_attempt_at=case when $5='submitted' then coalesce(message_first_attempt_at,now()) else message_first_attempt_at end,
       native_id=coalesce($6,native_id)
       where business_id=$1 and kind='message' and requester_id=$3 and request_id=$4 and kind=$2
       returning message_first_attempt_at as first`,
      [...requestKeys(request),status,nativeItemId??null,destination??null]);
    return rows[0]?.first ?? undefined;
  }

  async reserveRequest(connection: PoolClient, request: WorkRequest, recipientId: string, digest: string) {
    const inserted = await connection.query(
      `insert into aicafe_workforce.work_requests
       (business_id, kind, requester_id, request_id, recipient_id, input_digest)
       values ($1, $2, $3, $4, $5, $6) on conflict do nothing`,
      [...requestKeys(request), recipientId, digest],
    );
    return inserted.rowCount === 1;
  }

  /** Read-only presentation join over the existing colleague delivery receipts (#60).
   * Scope both employees to the owner; an owner-entered lookalike cannot match the native item ID. */
  async colleagueReceipts(owner:Owner,employeeId:string,sessionId:string,outgoing:string[],incoming:string[],connection:WorkforceConnection) {
    if (!outgoing.length && !incoming.length) return [];
    return (await connection.query<ColleagueReceipt>(
      `select r.request_id::text as "messageId",r.requester_id::text as "senderId",sender.name as "senderName",
        r.recipient_id::text as "recipientId",recipient.name as "recipientName",r.native_id as "nativeItemId",
        case when r.message_source_session_id=$4 and r.requester_id=$3 then 'outgoing' else 'incoming' end as direction,
        r.message_status as status
       from aicafe_workforce.work_requests r
       left join aicafe_workforce.employees sender on sender.id=r.requester_id and sender.business_id=r.business_id and sender.authorized_by=$2
       join aicafe_workforce.employees recipient on recipient.id=r.recipient_id and recipient.business_id=r.business_id and recipient.authorized_by=$2
       where r.business_id=$1 and r.kind='message' and (sender.id is not null or r.message_source_session_id like 'staff:%') and
         ((r.requester_id=$3 and r.message_source_session_id=$4 and r.request_id::text=any($5::text[]))
           or (r.recipient_id=$3 and r.message_target_session_id=$4 and r.message_status='delivered' and r.native_id=any($6::text[])))`,
      [owner.businessId,owner.userId,employeeId,sessionId,outgoing,incoming])).rows;
  }

  async workRequest(connection: PoolClient, request: WorkRequest) {
    return (await connection.query<WorkReceipt>(
      `select * from aicafe_workforce.work_requests
       where business_id = $1 and kind = $2 and requester_id = $3 and request_id = $4`,
      requestKeys(request),
    )).rows[0];
  }

  async dispatchRequest(connection: PoolClient, request: WorkRequest, pendingNativeId?: string) {
    if (pendingNativeId !== undefined && request.kind !== "credential") throw new Error("Only a pending credential reference may be dispatched with a native ID.");
    const result = await connection.query(
      `update aicafe_workforce.work_requests set dispatched = true
       where business_id = $1 and kind = $2 and requester_id = $3 and request_id = $4 and not dispatched and native_id is not distinct from $5`,
      [...requestKeys(request), pendingNativeId ?? null],
    );
    return result.rowCount === 1;
  }

  async employeeRequests(connection: PoolClient | undefined, employee: Employee) {
    return (await (connection ?? this.pool).query<WorkReceipt>(
      `select * from aicafe_workforce.work_requests where business_id = $1 and recipient_id = $2 and kind <> 'job'`,
      [employee.business_id, employee.id],
    )).rows;
  }

  // OpenAI owns session history and pagination. Only confirmed native IDs
  // which have never been positively observed in its index need reconciliation.
  async pendingConversationReceipts(owner: Owner, connection: WorkforceConnection, limit?: number) {
    return (await connection.query<WorkReceipt>(
      `select r.* from aicafe_workforce.work_requests r
       join aicafe_workforce.employees e on e.business_id=r.business_id and e.id=r.recipient_id
       where r.business_id=$1 and r.requester_id=$2 and r.kind='conversation'
         and r.native_id is not null and r.native_indexed_at is null
         and e.authorized_by=$2 and e.state<>'removed'
       order by r.native_confirmed_at desc nulls last,r.request_id
       limit $3`, [owner.businessId,owner.userId,limit ?? null])).rows;
  }

  async observeIndexedConversations(owner: Owner, connection: WorkforceConnection, nativeIds: readonly string[]) {
    if (!nativeIds.length) return;
    await connection.query(
      `update aicafe_workforce.work_requests set native_indexed_at=now()
       where business_id=$1 and requester_id=$2 and kind='conversation'
         and native_id=any($3::text[]) and native_indexed_at is null`,
      [owner.businessId,owner.userId,nativeIds]);
  }

  /** Takes back a request that was turned away before anything was done. The job it was for stays, and keeps that it was. */
  async releaseRequest(connection: PoolClient, request: WorkRequest) {
    await connection.query(
      `with released as (delete from aicafe_workforce.work_requests
         where business_id = $1 and kind = $2 and requester_id = $3 and request_id = $4 and native_id is null and kind <> 'job'
         returning business_id, job_id, kind)
       update aicafe_workforce.work_requests j set job = jsonb_set(j.job, '{attempts}', (j.job->'attempts') ||
           jsonb_build_object('at', floor(extract(epoch from clock_timestamp())*1000), 'status', 'refused', 'request', r.kind, 'why', 'A ' || r.kind || ' request was turned away.'))
       from released r where j.business_id = r.business_id and j.kind = 'job' and j.request_id = r.job_id`,
      requestKeys(request),
    );
  }

  /** The owner's jobs, newest first: the open ones, and with a time also every one since then. */
  async jobs(owner: Owner, connection: WorkforceConnection, { employeeId, since, ids, methods, asking, refusedIn, doneIn }: { employeeId?: string; since?: number; doneIn?: string; ids?: readonly string[]; methods?: readonly string[]; asking?: { session: string; calls: readonly string[] }; refusedIn?: string } = {}) {
    return (await connection.query<{ id: string; employeeId: string; status: JobStatus; at: Date; settledAt: Date | null; work: JobWork }>(
      `select request_id as id, recipient_id as "employeeId", job_status as status, job_at as at, job_settled_at as "settledAt", job as work
       from aicafe_workforce.work_requests where business_id=$1 and requester_id=$2 and kind='job' and ($3::uuid is null or recipient_id=$3)
         and case when $5::uuid[] is not null then request_id=any($5) when $6::text[] is not null then job#>>'{method,id}'=any($6)
           when $8::text[] is not null then exists (select from unnest($8) as call where job @> jsonb_build_object('asked',jsonb_build_object('questions',jsonb_build_array(jsonb_build_object('session',$7::text,'call',call)))))
           when $9::text is not null then job_status='refused' and job @> jsonb_build_object('attempts',jsonb_build_array(jsonb_build_object('session',$9::text)))
           when $10::text is not null then job @> jsonb_build_object('done',jsonb_build_array(jsonb_build_object('session',$10::text)))
           else job_settled_at is null or job_at >= to_timestamp($4::float8/1000) end
       order by job_at desc, request_id limit case when $10::text is not null then 5 end`, [owner.businessId, owner.userId, employeeId ?? null, since ?? null, ids ?? null, methods ?? null, asking?.session ?? null, asking?.calls ?? null, refusedIn ?? null, doneIn ?? null])).rows
      .map((row): Job => ({ ...row, at: row.at.getTime(), settledAt: row.settledAt?.getTime() ?? null }));
  }

  /** An employee's own finished jobs that share words with this text, closest first, however long ago they were. A word that
   * many of them have counts little, and one common word is not enough. */
  async likeJobs(owner: Owner, employeeId: string, words: string, connection: WorkforceConnection, limit = 3) {
    if (!words.trim()) return [];
    const found = (await connection.query<{ id: string }>(
      `with finished as (select request_id as id, job_at, (job->>'title') || ' ' || coalesce(job->>'result','') || ' ' || coalesce(job->>'why','') || ' ' || coalesce(jsonb_path_query_array(job,'$.about[*].name')::text,'') as document
         from aicafe_workforce.work_requests where business_id=$1 and requester_id=$2 and kind='job' and recipient_id=$3 and job_settled_at is not null and not job ?| array['into','nothing']
           and job_status in ('completed','failed','declined','unknown') and (job ? 'result' or job ? 'why') order by job_at desc limit 2000), ${sharedWords("finished", 4, 5)}
       select id from (select id, job_at, cardinality(shared_words) as shared, ${sharedScore} as score from worded) s where shared>1 order by score desc, job_at desc limit $6`,
      [owner.businessId, owner.userId, employeeId, words, null, limit])).rows.map(row => row.id);
    return found.length ? this.jobs(owner, connection, { ids: found }) : [];
  }

  /** Which of these finished jobs left something that was put right since: by the owner, by later work, or taken back. */
  async changedSince(businessId: string, jobs: readonly string[], connection: WorkforceConnection) {
    if (!jobs.length) return new Map<string, NonNullable<Job["changed"]>>();
    await this.knowledgeScope(businessId, connection);
    const changed = new Map<string, NonNullable<Job["changed"]>>();
    for (const { job, counted, subject, holds } of (await connection.query<{ job: string; counted: boolean; subject: string | null; holds: boolean }>(
      `with learned as materialized (
         select distinct on (id, job) id, job, counted, lesson from aicafe_workforce.cafe_knowledge
           cross join lateral (select jsonb_array_elements_text(evidence#>'{proof,jobs}') as job, false as counted union all select evidence#>>'{work,job}', true) as its
         where business_id=$1 and evidence ?| array['proof','work'] and job=any($2::text[]) order by id, job, revision desc)
       select distinct on (e.job, e.counted) e.job, e.counted, case when k.role is null and not k.retired then k.subject end as subject, not (k.retired or k.status='contradicted' or k.author='owner') as holds
       from learned e
       cross join lateral (select * from aicafe_workforce.cafe_knowledge where business_id=$1 and id=e.id order by revision desc limit 1) k
       where k.retired or k.status='contradicted' or (k.lesson<>e.lesson and not coalesce(case when e.counted then k.evidence#>>'{work,job}'=e.job else k.evidence#>'{proof,jobs}' ? e.job end,false))
       order by e.job, e.counted, holds, k.recorded_at desc`, [businessId, jobs])).rows)
      changed.set(job, counted ? { holds: true, ...changed.get(job), counted: true } : { ...(subject ? { subject } : {}), holds, ...(changed.get(job)?.counted ? { counted: true } : {}) });
    return changed;
  }

  /** What was asked for in one job goes on in an earlier one: its requests serve that one from now on. */
  async joinJob(owner: Owner, from: string, into: string, connection: WorkforceConnection) {
    await connection.query(`update aicafe_workforce.work_requests set job_id=$4 where business_id=$1 and job_id=$3 and kind <> 'job'
       and recipient_id in (select id from aicafe_workforce.employees where business_id=$1 and authorized_by=$2)`, [owner.businessId, owner.userId, from, into]);
  }

  /** The open jobs of employees who are no longer on the team, which nobody will finish. */
  async endLeftJobs(why: string) {
    return this.withConnection(async connection => (await connection.query<{ business_id: string; requester_id: string }>(
      `update aicafe_workforce.work_requests w set job_status=case when job ? 'review' then 'completed' else 'no_longer_needed' end, job_settled_at=now(),
         job=(job - 'wait' - 'form') || jsonb_build_object('turns','[]'::jsonb,'said','app') || case when job ? 'review' then '{}'::jsonb else jsonb_build_object('why',$1::text) end
       from aicafe_workforce.employees e where w.kind='job' and w.job_settled_at is null and e.id=w.recipient_id and e.business_id=w.business_id and e.state='removed'
       returning w.business_id, w.requester_id`, [why])).rows);
  }

  /** The owner deleted a chat: a job begun in it no longer carries the words it was asked in. */
  async forgetChat(owner: Owner, session: string, title: string, connection: WorkforceConnection) {
    await connection.query(
      `update aicafe_workforce.work_requests set job=jsonb_set(job,'{title}',to_jsonb($4::text)) where business_id=$1 and requester_id=$2 and kind='job' and not job ? 'occurrence' and not job ? 'plan'
         and (job @> jsonb_build_object('attempts',jsonb_build_array(jsonb_build_object('session',$3::text))) or job @> jsonb_build_object('turns',jsonb_build_array(jsonb_build_object('session',$3::text))))`,
      [owner.businessId, owner.userId, session, title]);
  }

  /** Saves a job as it is now. False when another delivery changed it since `prior` was read, or already made it. */
  async saveJob(owner: Owner, prior: Job | undefined, next: Pick<Job, "id" | "employeeId" | "status" | "at" | "work">, connection: WorkforceConnection) {
    const values = [owner.businessId, owner.userId, next.id, next.employeeId, next.status, JSON.stringify(next.work), new Date(next.at), settledJob(next.status)];
    return (await (prior ? connection.query(
      `update aicafe_workforce.work_requests set job_status=$5, job=$6::jsonb, job_at=$7, job_settled_at=case when $8 then coalesce(job_settled_at,now()) end
       where business_id=$1 and requester_id=$2 and kind='job' and request_id=$3 and recipient_id=$4 and job_status=$9 and job=$10::jsonb`,
      [...values, prior.status, JSON.stringify(prior.work)])
      : connection.query(
        `insert into aicafe_workforce.work_requests (business_id,requester_id,kind,request_id,recipient_id,input_digest,job_status,job,job_at,job_settled_at)
         values ($1,$2,'job',$3,$4,'',$5,$6::jsonb,$7,case when $8 then now() end) on conflict do nothing`, values))).rowCount === 1;
  }

  /** What is left of repeating work goes with its latest occurrence: earlier ones that never ran or are still open end there. */
  async carryJobs(owner: Owner, into: Job, why: string, connection: WorkforceConnection) {
    await connection.query(
      `update aicafe_workforce.work_requests set job_status='no_longer_needed', job_settled_at=coalesce(job_settled_at,now()),
         job=(job - 'wait' - 'turns') || jsonb_build_object('turns','[]'::jsonb,'into',$5::text,'why',$6::text)
       where business_id=$1 and requester_id=$2 and kind='job' and recipient_id=$3 and job#>>'{occurrence,key}'=$4 and job_at < $7
         and not job ? 'into' and not job ? 'review' and job_status in ('scheduled','in_progress','waiting','blocked','refused','not_started','failed')`,
      [owner.businessId, owner.userId, into.employeeId, into.work.occurrence?.key, into.id, why, new Date(into.at)]);
  }

  /** The owner took a responsibility back: its open work ends, and work that only waited for its result to be counted stays done. */
  async endResponsibility(owner: Owner, employeeId: string, key: string, why: string, connection: WorkforceConnection) {
    await connection.query(
      `update aicafe_workforce.work_requests set job_status=case when job ? 'review' then 'completed' else 'no_longer_needed' end, job_settled_at=now(),
         job=(job - 'wait' - 'form') || jsonb_build_object('turns','[]'::jsonb,'why',$5::text)
       where business_id=$1 and requester_id=$2 and kind='job' and recipient_id=$3 and job#>>'{occurrence,key}'=$4 and job_settled_at is null`,
      [owner.businessId, owner.userId, employeeId, key, why]);
  }

  /** Requests made for a job name it. One that already serves a job keeps it. */
  async linkRequests(owner: Owner, jobId: string, requests: readonly string[], connection: WorkforceConnection) {
    if (requests.length) await connection.query(
      `update aicafe_workforce.work_requests set job_id=$2 where business_id=$1 and kind <> 'job' and request_id=any($3::uuid[]) and job_id is null
         and recipient_id in (select id from aicafe_workforce.employees where business_id=$1 and authorized_by=$4)`,
      [owner.businessId, jobId, requests, owner.userId]);
  }

  /** The job each of these messages serves, by the message's ID: its own, or that of the message it answers. A staff member's
   * answer names the text it answers, which only the job that sent it knows. */
  async jobsOfMessages(owner: Owner, messages: readonly string[], connection: WorkforceConnection) {
    if (!messages.length) return new Map<string, string>();
    return new Map((await connection.query<{ id: string; job: string }>(
      `select m.request_id as id, coalesce(m.job_id, o.job_id, j.request_id) as job from aicafe_workforce.work_requests m
       left join aicafe_workforce.work_requests o on o.business_id=m.business_id and o.kind='message' and o.request_id=m.message_reply_to and o.requester_id=m.recipient_id
       left join aicafe_workforce.work_requests j on o.request_id is null and j.business_id=m.business_id and j.kind='job' and j.requester_id=$2
         and j.job#>'{asked,messages}' ? m.message_reply_to::text
       where m.business_id=$1 and m.kind='message' and m.request_id=any($3::uuid[]) and coalesce(m.job_id, o.job_id, j.request_id) is not null`,
      [owner.businessId, owner.userId, messages])).rows.map(row => [row.id, row.job]));
  }

  /** Whether one of these messages between employees was sent since then. */
  async sentSince(owner: Owner, messages: readonly string[], since: number, connection: WorkforceConnection) {
    return !!messages.length && !!(await connection.query(
      `select 1 from aicafe_workforce.work_requests where business_id=$1 and kind='message' and request_id=any($2::uuid[]) and message_first_attempt_at>=to_timestamp($3::float8/1000)
         and requester_id in (select id from aicafe_workforce.employees where business_id=$1 and authorized_by=$4) limit 1`, [owner.businessId, messages, since, owner.userId])).rowCount;
  }

  /** What these jobs still wait for in the app's own records. */
  async jobFacts(owner: Owner, jobs: readonly Job[], connection: WorkforceConnection): Promise<Map<string, JobFacts>> {
    const facts = new Map(jobs.map((job): [string, JobFacts] => [job.id, { questions: [], staff: [], messages: [] }]));
    if (!jobs.length) return facts;
    await connection.query("select set_config('aicafe.staff_business',$1,true)", [owner.businessId]);
    const asked = jobs.flatMap(job => (job.work.asked?.questions ?? []).map(q => ({ job: job.id, session: q.session, call: "question:" + q.call })));
    if (asked.length) for (const { job, title, at } of (await connection.query<{ job: string; title: string | null; at: number }>(
      `select q.job, w.interaction#>>'{payload,title}' as title, (w.interaction#>>'{payload,askedAt}')::float8 as at
       from unnest($3::text[],$4::text[],$5::text[]) q(job,session,call) join aicafe_workforce.widget_interactions w
         on w.business_id=$1 and w.owner_id=$2 and w.session_id=q.session and w.tool_call_id=q.call
       where w.interaction#>>'{payload,settledAt}' is null
         and not exists (select 1 from aicafe_workforce.widget_interactions s where s.business_id=$1 and s.owner_id=$2 and s.tool_call_id like 'question:%'
           and s.interaction#>>'{payload,key}'=w.interaction#>>'{payload,key}' and s.employee_id=w.employee_id
           and (s.interaction#>>'{payload,settledAt}')::float8 > (w.interaction#>>'{payload,askedAt}')::float8)`,
      [owner.businessId, owner.userId, asked.map(q => q.job), asked.map(q => q.session), asked.map(q => q.call)])).rows)
      facts.get(job)!.questions.push({ title: title ?? "", at: Number(at) });
    const texts = jobs.flatMap(job => (job.work.asked?.messages ?? []).map(id => ({ job: job.id, id })));
    if (texts.length) for (const { job, who, at } of (await connection.query<{ job: string; who: string | null; at: Date }>(
      `select t.job, s.name as who, m.created_at as at from unnest($2::text[],$3::uuid[]) t(job,id)
       join aicafe_workforce.staff_messages m on m.business_id=$1 and m.id=t.id and m.author='manager' and m.request
       left join aicafe_workforce.staff_members($1) s on s.user_id=m.staff_user_id
       where not exists (select 1 from aicafe_workforce.staff_messages r where r.business_id=$1 and r.staff_user_id=m.staff_user_id and r.reply_to=m.id)`,
      [owner.businessId, texts.map(t => t.job), texts.map(t => t.id)])).rows) facts.get(job)!.staff.push({ ...(who ? { who } : {}), at: at.getTime() });
    // Only a message that answers none is a request. A reply of any kind, from whichever session, ends the wait for it.
    for (const { job, who, at } of (await connection.query<{ job: string; who: string | null; at: Date }>(
      `select m.job_id as job, e.name as who, coalesce(m.message_first_attempt_at,now()) as at from aicafe_workforce.work_requests m
       left join aicafe_workforce.employees e on e.business_id=m.business_id and e.id=m.recipient_id
       where m.business_id=$1 and m.kind='message' and m.job_id=any($2::uuid[]) and m.message_reply_to is null and m.message_status in ('queued','submitted','delivered')
         and not exists (select 1 from aicafe_workforce.work_requests r where r.business_id=$1 and r.kind='message' and r.requester_id=m.recipient_id
           and r.recipient_id=m.requester_id and r.message_reply_to=m.request_id and r.message_status <> 'rejected')`,
      [owner.businessId, jobs.map(job => job.id)])).rows) facts.get(job)!.messages.push({ ...(who ? { who } : {}), at: at.getTime() });
    const plans = jobs.flatMap(job => job.work.plan ? [{ job: job.id, id: job.work.plan }] : []);
    if (plans.length) {
      await this.knowledgeScope(owner.businessId, connection);
      for (const { job, ...plan } of (await connection.query<{ job: string; retired: boolean; author: string; status: string; at: Date; choice: { accepted: boolean; note?: string } | null; due: number | null; outcome: { result: string; comparison: string } | null }>(
        `select p.job, k.retired, k.author, k.status, k.recorded_at as at, k.evidence->'choice' as choice, (k.evidence#>>'{review,due}')::float8 as due,
           (select o.evidence->'outcome' from aicafe_workforce.cafe_knowledge o where o.business_id=$1 and o.evidence#>>'{outcome,decision,id}'=k.id::text
              and (o.evidence#>>'{outcome,decision,revision}')::int=k.revision and not o.retired
              and not exists (select 1 from aicafe_workforce.cafe_knowledge n where n.business_id=$1 and n.id=o.id and n.revision>o.revision) order by o.recorded_at desc limit 1) as outcome
         from unnest($2::text[],$3::uuid[]) p(job,id) join lateral (select * from aicafe_workforce.cafe_knowledge k where k.business_id=$1 and k.id=p.id order by k.revision desc limit 1) k on true`,
        [owner.businessId, plans.map(p => p.job), plans.map(p => p.id)])).rows)
        facts.get(job)!.plan = { asked: plan.at.getTime(), ...(plan.retired || plan.status === "contradicted" ? { withdrawn: true } : {}),
          ...(plan.choice ? { accepted: plan.choice.accepted, ...(plan.choice.note ? { note: plan.choice.note } : {}) } : {}),
          ...(plan.due ? { due: Number(plan.due) * 1000 } : {}), ...(plan.outcome ? { outcome: plan.outcome as NonNullable<JobFacts["plan"]>["outcome"] } : {}) };
    }
    return facts;
  }

  /** Days whose work has not been seen to start by this time, or to end hours after it, in every café and for everyone who still works there. */
  async overdueDays(key: string, before: number) {
    return (await this.pool.query<{ business_id: string; authorized_by: string; id: string; employee_id: string }>(
      `select r.business_id, r.requester_id as authorized_by, r.request_id as id, r.recipient_id as employee_id from aicafe_workforce.work_requests r
       join aicafe_workforce.employees e on e.business_id=r.business_id and e.id=r.recipient_id and e.state<>'removed' and aicafe_workforce.owner_authorized(e.business_id,e.authorized_by)
       where r.kind='job' and r.job_settled_at is null and r.job#>>'{occurrence,key}'=$1
         and r.job_at < to_timestamp($2::float8/1000) - case r.job_status when 'scheduled' then interval '0' else interval '3 hours' end
         and r.job_status in ('scheduled','in_progress') order by r.job_at`, [key, before])).rows;
  }

  /** Only retire a confirmed native resource reference after the owning provider
   * positively confirms deletion. Never erase an uncertain dispatch receipt. */
  async retireVaultReceipt(connection: PoolClient, request: WorkRequest, nativeId: string) {
    if (request.kind !== "vault") throw new Error("Only a retired native Vault receipt is removable.");
    return this.retireNativeReceipt(connection,request,nativeId);
  }

  /** Provider deletion/revocation must be confirmed by the caller. */
  async retireNativeReceipt(connection: PoolClient, request: WorkRequest, nativeId: string) {
    if (request.kind !== "vault" && request.kind !== "credential") throw new Error("Only a retired native credential reference is removable.");
    return (await connection.query(
      `delete from aicafe_workforce.work_requests where business_id=$1 and kind=$2
        and requester_id=$3 and request_id=$4 and native_id=$5 and (dispatched or kind=\'credential\')`,
      [...requestKeys(request), nativeId],
    )).rowCount === 1;
  }

  /** Persist provider-issued reference before the single-use OAuth verifier is redeemed. */
  async recordPendingCredential(connection: PoolClient, request: WorkRequest, nativeId: string) {
    if (request.kind !== "credential") throw new Error("Only a credential can hold a pending provider reference.");
    return (await connection.query(
      `update aicafe_workforce.work_requests set native_id=$5 where business_id=$1 and kind=$2 and requester_id=$3
        and request_id=$4 and not dispatched and native_id is null`,
      [...requestKeys(request),nativeId])).rowCount === 1;
  }

  /** A standing routine moves to the employee's next work session; its confirmed receipt follows it under the new key. */
  async moveRoutineReceipt(connection: PoolClient, request: WorkRequest, nextRequestId: string) {
    if (request.kind !== "routine") throw new Error("Only a routine receipt follows its routine.");
    return (await connection.query(
      `update aicafe_workforce.work_requests set request_id = $5
       where business_id = $1 and kind = $2 and requester_id = $3 and request_id = $4 and dispatched and native_id is not null`,
      [...requestKeys(request), nextRequestId],
    )).rowCount === 1;
  }

  /** `again` is when a request that was turned away runs once more: the job it is for goes on, and waits for that. */
  async recordRequest(connection: PoolClient, request: WorkRequest, nativeId: string, again?: number) {
    await connection.query(
      `update aicafe_workforce.work_requests set native_id = $5, dispatched = true,
         native_confirmed_at = case when kind='conversation' and (native_id is distinct from $5 or native_confirmed_at is null) then now() else native_confirmed_at end,
         native_indexed_at = case when native_id is distinct from $5 then null else native_indexed_at end
       where business_id = $1 and kind = $2 and requester_id = $3 and request_id = $4`,
      [...requestKeys(request), nativeId],
    );
    if (again) await connection.query(
      `update aicafe_workforce.work_requests j set job_status='waiting', job_settled_at=null, job=jsonb_set(jsonb_set(j.job,'{attempts}',(j.job->'attempts') ||
           jsonb_build_object('at',floor(extract(epoch from clock_timestamp())*1000),'status','refused','request',r.kind)),'{asked}',
           coalesce(j.job->'asked','{}') || jsonb_build_object('steps',coalesce(j.job#>'{asked,steps}','[]') || jsonb_build_array(jsonb_build_object('at',$5::float8,'id',$6::text)))) || jsonb_build_object('wait',jsonb_build_object('on','later','until',$5::float8))
       from aicafe_workforce.work_requests r where r.business_id=$1 and r.kind=$2 and r.requester_id=$3 and r.request_id=$4
         and j.business_id=r.business_id and j.kind='job' and j.request_id=r.job_id and not j.job ? 'into'`, [...requestKeys(request), again, nativeId]);
  }

  async ownsPeerSession(requester: Employee, sessionId: string, connection: Pool | PoolClient = this.pool) {
    return (await connection.query(
      `select 1 from aicafe_workforce.work_requests r
       join aicafe_workforce.employees recipient on recipient.business_id = r.business_id and recipient.id = r.recipient_id
       where r.business_id = $1 and r.kind = 'peer' and r.requester_id = $2 and r.native_id = $3
         and recipient.authorized_by = $4 and recipient.state <> 'removed'
       for share of recipient`,
      [requester.business_id, requester.id, sessionId, requester.authorized_by],
    )).rowCount === 1;
  }

  /** Native lexical discovery within the existing private employee boundary.
   * Omitted search preserves the original complete recall contract. */
  async lessons(employee: Employee, connection: Pool | PoolClient = this.pool, search?: string) {
    return (await connection.query<Lesson>(
      `select id, topic, lesson, source, revision, author, updated_at
       from aicafe_workforce.lessons
       where business_id = $1 and employee_id = $2 and revoked_at is null
         and ($3::text is null or
           to_tsvector('simple', topic || ' ' || lesson || ' ' || source)
           @@ websearch_to_tsquery('simple', $3))
       order by case when $3::text is not null then
         ts_rank(to_tsvector('simple', topic || ' ' || lesson || ' ' || source),
                 websearch_to_tsquery('simple', $3)) end desc nulls last,
         updated_at, id`,
      [employee.business_id, employee.id, search ?? null],
    )).rows;
  }

  async remember(employee: Employee, id: string, learning: Learning, connection: Pool | PoolClient = this.pool) {
    const result = await connection.query<Lesson>(
      `insert into aicafe_workforce.lessons (business_id, employee_id, id, topic, lesson, source, author)
       values ($1, $2, $3, $4, $5, $6, 'employee')
       on conflict (business_id, employee_id, id) do nothing
       returning id, topic, lesson, source, revision, author, updated_at`,
      [employee.business_id, employee.id, id, learning.topic, learning.lesson, learning.source],
    );
    return result.rows[0];
  }

  async reviseLesson(employee: Employee, id: string, revision: number, author: Lesson["author"], learning?: Learning,
    connection: Pool | PoolClient = this.pool) {
    const scope = [employee.business_id, employee.id, id, revision, author];
    const result = learning
      ? await connection.query<Lesson>(
        `update aicafe_workforce.lessons
         set topic = $6, lesson = $7, source = $8, author = $5,
             revision = revision + 1, updated_at = now()
         where business_id = $1 and employee_id = $2 and id = $3 and revision = $4
           and revoked_at is null and ($5 = 'owner' or author = 'employee')
         returning id, topic, lesson, source, revision, author, updated_at`,
        [...scope, learning.topic, learning.lesson, learning.source],
      )
      : await connection.query<Lesson>(
        `update aicafe_workforce.lessons
         set revoked_at = now(), author = $5, revision = revision + 1, updated_at = now()
         where business_id = $1 and employee_id = $2 and id = $3 and revision = $4
           and revoked_at is null and ($5 = 'owner' or author = 'employee')
         returning id, topic, lesson, source, revision, author, updated_at`,
        scope,
      );
    return result.rows[0];
  }

  // Only call inside an existing current-grant or current-owner transaction.
  private async knowledgeScope(businessId: string, connection: WorkforceConnection) {
    await connection.query("select set_config('aicafe.knowledge_business',$1,true)", [businessId]);
  }

  /** The same ranking for texts kept outside the database. Returns their positions, closest first. */
  async relatedTexts(texts: string[], search: string, otherNames: string[] | undefined, connection: WorkforceConnection,
    pageSize = relatedLimit, offset = 0) {
    return (await connection.query<{ position: number }>(
      `with corpus as (
        select (position-1)::integer as id, document from unnest($1::text[]) with ordinality as t(document,position)
      ), ${sharedWords("corpus", 2, 3)}
      select id as position from worded where cardinality(shared_words)>0 order by ${sharedScore} desc,id limit $4 offset $5`,
      [texts, search, otherNames?.join(" ") ?? null, pageSize, offset])).rows.map(row => row.position);
  }

  /** Saved entries whose meaning is not stored yet, newest first and no more than one request to the provider can hold.
   * Entries kept between the app and one owner are left out: a search by meaning never ranks them. */
  async entriesWithoutMeaning(businessId: string, connection: WorkforceConnection) {
    await this.knowledgeScope(businessId, connection);
    const rows = (await connection.query<{ id: string; revision: number; text: string }>(
      `select id,revision,left(subject || '. ' || topic || '. ' || lesson,8000) as text from aicafe_workforce.cafe_knowledge k
       where business_id=$1 and not coalesce(evidence ?| array['handoff','daily'],false)
         and not exists (select from aicafe_workforce.cafe_knowledge_meaning m
           where m.business_id=k.business_id and m.id=k.id and m.revision=k.revision)
       order by recorded_at desc,id limit 1000`, [businessId])).rows;
    let size = 0;
    return rows.filter(row => (size += Buffer.byteLength(row.text)) <= 200_000);
  }

  async saveMeanings(businessId: string, entries: { id: string; revision: number; meaning: number[] }[], connection: WorkforceConnection) {
    await this.knowledgeScope(businessId, connection);
    await connection.query(
      `insert into aicafe_workforce.cafe_knowledge_meaning (business_id,id,revision,embedding)
       select $1,id,revision,embedding::extensions.vector from unnest($2::uuid[],$3::integer[],$4::text[]) as t(id,revision,embedding)
       on conflict do nothing`,
      [businessId, entries.map(e => e.id), entries.map(e => e.revision), entries.map(e => JSON.stringify(e.meaning))]);
  }

  /** With `meaning` (see WorkforceService.searchMeaning) entries matching every word come first, then the closest in
   * meaning. Without it, entries sharing some words are used when none matches every word. */
  /** Decisions that were withdrawn: their latest version says so. The lists above and below leave them out. */
  async withdrawnDecisions(businessId: string, connection: WorkforceConnection) {
    return (await connection.query<{ id: string }>(`select id from (select distinct on (id) id, kind, retired from aicafe_workforce.cafe_knowledge
      where business_id=$1 order by id, revision desc) latest where retired and kind='decision'`, [businessId])).rows.map(row => row.id);
  }
  /** What the café's employees noted for themselves in the last week and the owner was never asked about: decisions they saved that
   * nobody has to say yes to. The latest version speaks for each. */
  async chores(businessId: string, connection: WorkforceConnection) {
    return (await connection.query<{ id: string; employeeId: string; title: string; at: Date }>(
      `select id, contributor_id as "employeeId", subject as title, recorded_at as at from (
         select distinct on (id) * from aicafe_workforce.cafe_knowledge where business_id=$1 order by id, revision desc) latest
       where kind='decision' and author='employee' and status='proposed' and role is null and not retired
         and (effective_until is null or effective_until > transaction_timestamp()) and recorded_at > transaction_timestamp() - interval '7 days'
         and not coalesce(evidence ?| array['review','choice','outcome','handoff','daily'],false)
         -- One a question puts to the owner is theirs to answer.
         and not exists (select from aicafe_workforce.widget_interactions w where w.business_id=$1 and w.tool_call_id like 'question:%'
           and (w.interaction#>>'{payload,plan,id}'=latest.id::text or w.interaction#>'{payload,plans}' ? latest.id::text))
       order by recorded_at desc, id`, [businessId])).rows;
  }
  async cafeKnowledge(businessId: string, query: CafeKnowledgeQuery, connection: WorkforceConnection,
    reader?: Pick<Employee, "role">, opening = false, labels?: Readonly<Record<string, string>>, meaning?: number[]) {
    const { terms, period, words } = knowledgeSearch(query.search, opening);
    await this.knowledgeScope(businessId, connection);
    const snapshot = (await connection.query<CafeKnowledge & { competing_evidence: boolean; owner_evidence: boolean }>(
      `with recursive applicable as (
        -- The revision in effect now. Without an explicit asOf, an entry not yet in effect (an announced
        -- change) is returned as its latest upcoming revision, effective_from in the future, so it can be
        -- planned for; an upcoming revision never displaces the one in effect.
        select distinct on (id) * from aicafe_workforce.cafe_knowledge
        where business_id=$1 and ($2::timestamptz is null or effective_from <= $2::timestamptz)
        order by id,(effective_from <= coalesce($2::timestamptz,transaction_timestamp())) desc,revision desc
      ), traceable as (
        select *, (effective_until is null or effective_until >
          coalesce($2::timestamptz,transaction_timestamp()) or $17::boolean) as in_period,
          subject || ' ' || topic || ' ' || lesson || ' ' || source || ' ' || array_to_string(concept_ids,' ') ||
          ' ' || jsonb_path_query_array(links, '$[*].relation')::text || ' ' ||
          jsonb_path_query_array(links, '$[*].from.id')::text || ' ' ||
          jsonb_path_query_array(links, '$[*].to.id')::text ||
          case when $13::jsonb is null or cardinality(concept_ids)=0 then '' else
            ' ' || array_to_string(array(select $13::jsonb->>concept from unnest(concept_ids) concept),' ') end as document
        from applicable where
          -- A targeted lookup also returns matching retirements, so a retired proposition reads as
          -- retired rather than unknown and is not re-learned from older conversations.
          (not retired or $3::text is not null or $4::text is not null or $7::jsonb is not null or $8::text is not null) and
          ($10::text is null or role is null or lower(role)=lower($10)) and
          (not coalesce(evidence ? 'handoff',false) or
            ($10::text is null and $15::boolean and evidence->'handoff'->>'owner'=$16::text)) and
          (not coalesce(evidence ? 'daily',false) or
            ($10::text is null and $15::boolean and evidence->'daily'->>'owner'=$16::text)) and
          -- Retain the accepted choice in the dependency graph. A
          -- completed review remains historical evidence after expiry.
          -- Only active records participate in search and authorization.
          (effective_until is null or effective_until > coalesce($2::timestamptz,transaction_timestamp()) or $17::boolean
            or (kind='decision' and author='owner' and status='confirmed' and evidence->'choice'->>'accepted'='true'))
      ), active as (
        select * from traceable where in_period
      ), dependencies as (
        select a.id, b.id as input, b.revision,
          a.evidence ?| array['outcome','projection','implementation','delivery','report','work'] as historical,
          -- What happened with a plan is about the exact version the owner approved. What that version rested on may
          -- change afterwards, often because the plan was carried out, and that does not undo what happened.
          -- A later version of the plan itself, and any other changed input, still counts.
          -- The same holds for the counted result of a job: a way of working that is worded better later leaves it as it was.
          a.evidence ?| array['report','work'] or coalesce(coalesce(a.evidence->'outcome',a.evidence->'implementation',a.evidence->'delivery')->'decision'
            @> jsonb_build_object('id',b.id,'revision',b.revision),false) as happened
        from traceable a
        cross join lateral jsonb_to_recordset(a.evidence->'basis') as b(id uuid,revision integer)
      ), changed(id) as (
        select a.id from active flag join traceable a
          on a.id=(flag.evidence->'changedSource'->>'id')::uuid
          and a.revision=(flag.evidence->'changedSource'->>'revision')::integer
        where not flag.retired and flag.evidence ? 'changedSource'
        union
        select d.id from dependencies d where not exists (
          select from traceable a where (a.in_period or d.historical) and a.id=d.input and (a.revision=d.revision or ${onlyProof("a", "d.revision")}) and not a.retired
          and a.status <> 'contradicted' and a.effective_from <= coalesce($2::timestamptz,transaction_timestamp()))
        union
        select d.id from dependencies d join changed c on c.id=d.input where not d.happened
      ), ${meaning ? "" : sharedWords("active", 9, 18) + ","} candidates as (
        select subject,topic,
          -- A reporting day named in prose cannot outweigh a verified
          -- calculation which actually covers that day at this location.
          ($8::text is not null and evidence is not null and evidence ? 'calculation' and evidence ? 'projection'
            and not retired and status <> 'contradicted' and id not in (select id from changed)
            and exists(select from jsonb_array_elements(evidence->'windows') w
              where w->>'complete'='true' and to_tsvector('simple',w->'query'->>'businessDate')
                @@ websearch_to_tsquery('simple',$8))) as observed_day,
          ($4::text is null or id::text=lower($12) or to_tsvector('simple',document) @@ websearch_to_tsquery('simple',$4)
                            or to_tsvector('english',document) @@ websearch_to_tsquery('english',$4)) as precise,
          case when id::text=lower($12) then 'infinity'::real when $4::text is null then 0::real
            when $9::text is not null then ${meaning ? "coalesce(1-(embedding operator(extensions.<=>) $18::extensions.vector),-1)::real" : sharedScore} else 0::real end as relevance,
          -- Full matches share every word, so their shared score ties; how well the text matches orders them.
          -- An opening is a whole message, ranked by the shared score alone; a search by meaning needs no tie-breaker.
          ${opening || meaning ? "0::real" : `case when $4::text is null then 0::real else
            greatest(ts_rank(to_tsvector('simple',document),websearch_to_tsquery('simple',$4)),
                     ts_rank(to_tsvector('english',document),websearch_to_tsquery('english',$4))) end`} as closeness,
          ($4::text is not null${meaning ? "" : " and cardinality(shared_words)>0"}) as related,
          ($8::text is not null and to_tsvector('simple',subject) @@ websearch_to_tsquery('simple',$8)) as dated
        from ${meaning ? "active left join aicafe_workforce.cafe_knowledge_meaning using (business_id,id,revision)" : "worded"}
        where ($3::text is null or subject=$3) and
          ($7::jsonb is null or links @> jsonb_build_array(jsonb_build_object('from',$7::jsonb))
                            or links @> jsonb_build_array(jsonb_build_object('to',$7::jsonb))) and
          -- Prefer the reporting label to incidental dates in a comparison.
          -- Legacy undated subjects can still be found by the evidence body.
          ($8::text is null or to_tsvector('simple',case
            when evidence ? 'projection' then evidence->'measurement'->>'period'
            when subject ~* $11 then subject else document end)
             @@ websearch_to_tsquery('simple',$8))
      ), matches as (
        -- A comparison in the body cannot displace the day's own subject.
        -- A partial match is discovery only, never a verified observation.
        select * from candidates where precise or (related and $3 is null
          ${meaning ? "" : "and (observed_day or not exists (select from candidates where precise))"})
      ), relevant as (
        select subject,topic,bool_or(observed_day) as observed_day,bool_or(dated) as dated,max(relevance) as relevance,
          max(closeness) as closeness,bool_or(precise) as precise from matches group by subject,topic
        -- Full matches are complete. Subjects that only share some words are a short list to look through.
        order by observed_day desc nulls last,precise desc,dated desc,relevance desc,closeness desc,subject,topic
        limit ${meaning
          ? `case when $19::bigint is not null then greatest($19::bigint,
              (select count(distinct (subject,topic)) from candidates where precise or (related and observed_day))) end`
          : "case when exists(select from candidates where precise) then null else $19::bigint end"}
      )
      select ${knowledgeFields}, case when not relevant.precise then 'related' end as match, id in (select id from changed) as basis_changed,
        count(*) filter (where not retired) over (partition by subject,topic) > 1 as competing_evidence,
        coalesce(bool_or(author='owner') filter (where not retired) over (partition by subject,topic),false) as owner_evidence
      from active join relevant using(subject,topic)
      where ($14::uuid[] is null or id=any($14))
        and (not $15::boolean or evidence ?| array['daily','handoff','mail','report','review','choice','outcome','implementation','delivery','projection','work'])
      order by observed_day desc nulls last,relevant.precise desc,dated desc,relevance desc,closeness desc,retired,subject,topic,(author='owner') desc,id
      limit $5::bigint offset $6::bigint`,
      [businessId, query.asOf ?? null, query.subject ?? null, terms ?? null,
        query.relatedTo || query.pageSize === undefined ? null : query.pageSize + 1, query.relatedTo ? 0 : query.offset ?? 0,
        query.reference === undefined ? null : JSON.stringify(query.reference), period ?? null, words ?? null, reader?.role ?? null, subjectDate, query.search?.trim() ?? null, labels ? JSON.stringify(labels) : null, query.ids ?? null,query.brief ?? false,query.forOwner ?? null,query.reviewHistory ?? false,meaning ? JSON.stringify(meaning) : query.otherNames?.join(" ") ?? null,
        query.pageSize === undefined ? relatedLimit : null],
    )).rows;
    for (const row of snapshot) {
      if (!row.match) delete row.match;
      if (!row.evidence) delete row.evidence;
      if (!row.basis_changed) delete row.basis_changed;
      else if (row.status === "confirmed") row.status = "proposed";
    }
    // Resolve against the same effective revisions before paging. Paginating
    // the input instead would drop the anchor and its neighbors on later pages.
    const rows = query.relatedTo
      ? evidenceNeighbors(snapshot, businessId)(query.relatedTo.toLowerCase()).slice(query.offset ?? 0)
      : snapshot;
    // Explicit opt-in pages preserve the legacy array for existing consumers. Window
    // evidence flags are evaluated before LIMIT; no hidden row cap or extra query.
    if (query.pageSize === undefined) return rows;
    return {
      knowledge: rows.slice(0,query.pageSize),
      nextOffset: rows.length > query.pageSize ? (query.offset ?? 0) + query.pageSize : null,
    };
  }

  /** Serialize the first contribution for a shared observation in the existing
   * grant transaction. Only the café knowledge revision is durable. */
  async collectEvidence(employee: Employee, id: string, value: CafeKnowledgeInput, connection: WorkforceConnection) {
    const normalize = (s: string) => {
      for (const label of calendarLabels(s)) s = s.replace(label.literal, label.iso);
      return s.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
    };
    // Preserve case-sensitive provider identities and relationship direction.
    // Repeating an identical link or concept does not create another location.
    const scope = (links: KnowledgeLink[], concepts: string[]) => {
      return JSON.stringify([[...new Set(links.map(linkKey))].sort(), [...new Set(concepts)].sort()]);
    };
    const requested = scope(value.links ?? [], value.conceptIds ?? []);
    const subject = normalize(value.subject), topic = normalize(value.topic), since = Date.parse(value.effectiveFrom ?? "");
    if (value.role !== undefined || !subject || !topic || !value.effectiveUntil || !Number.isFinite(since)
      || since > Date.now() || !(Date.parse(value.effectiveUntil) > Date.now())) return;
    const business = employee.business_id;
    await connection.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify([business,subject,topic,requested])]);
    const now = new Date();
    if (Date.parse(value.effectiveUntil) <= now.getTime()) return;
    const found = await this.cafeKnowledge(business, { asOf: now.toISOString() }, connection, employee);
    const records = (Array.isArray(found) ? found : found.knowledge).filter(r => !r.retired && normalize(r.subject) === subject && normalize(r.topic) === topic
      && !r.role && scope(r.links, r.concept_ids) === requested);
    const verified = records.filter(r => r.status === "confirmed" && r.kind === "fact"
      && new Date(r.effective_from).getTime() >= since);
    if (verified.length) return { status: records.length === 1 ? "verified" : "competing", evidence: records };
    const collection = "Pending evidence collection: ";
    for (const r of records) {
      if (r.author !== "employee" || r.author_id !== r.contributor_id || !r.source.startsWith(collection)
        || r.kind !== "decision" || r.status !== "proposed" || !r.effective_until || r.contributor_kind !== "employee") continue;
      const collector = await this.authorizedEmployee({ businessId: business, userId: employee.authorized_by }, r.contributor_id, connection);
      if (collector) return { status: collector.id === employee.id ? "assigned" : "covered", collector: collector.name, record: r };
    }
    const record = await this.rememberCafeKnowledge(business, { id: employee.id, kind: "employee" }, id,
      { ...value, subject, topic, source: collection + value.source, kind: "decision", status: "proposed" }, connection);
    if (record) return { status: "assigned", collector: employee.name, record };
  }

  /** Exact historical lookup, including expired decisions. A later role
   * restriction or withdrawal cannot be bypassed with an old revision. */
  async knowledgeVersion(business: string, ref: KnowledgeVersion, connection: WorkforceConnection, reader?: Pick<Employee,"role">, forOwner?:string) {
    await this.knowledgeScope(business,connection);
    return (await connection.query<CafeKnowledge>(
      `select ${knowledgeFields} from aicafe_workforce.cafe_knowledge k
        where business_id=$1 and id=$2 and revision=$3 and not retired
          and (not coalesce(k.evidence ? 'handoff',false) or
            ($4::text is null and k.evidence->'handoff'->>'owner'=$5::text))
          and (not coalesce(k.evidence ? 'daily',false) or
            ($4::text is null and k.evidence->'daily'->>'owner'=$5::text))
          and ($4::text is null or not exists (
            select from aicafe_workforce.cafe_knowledge v where v.business_id=k.business_id and v.id=k.id
            and v.revision>=k.revision and (v.retired or lower(v.role)<>lower($4))))`,
      [business,ref.id,ref.revision,reader?.role ?? null,forOwner ?? null])).rows[0];
  }

  async lockOutcome(business: string, decision: KnowledgeVersion, connection: WorkforceConnection) {
    await this.knowledgeScope(business, connection);
    await connection.query("select pg_advisory_xact_lock(hashtextextended($1, 0))",
      [JSON.stringify([business,"review",decision.id,decision.revision])]);
  }

  async rememberCafeKnowledge(businessId: string, actor: KnowledgeActor, id: string, value: CafeKnowledgeInput, connection: WorkforceConnection) {
    await this.knowledgeScope(businessId, connection);
    if (value.evidence?.outcome) {
      const claimed = await connection.query(
        `select 1 from aicafe_workforce.cafe_knowledge where business_id=$1 and id<>$2
         and evidence->'outcome'->'decision'=$3::jsonb limit 1`,
        [businessId,id,JSON.stringify(value.evidence.outcome.decision)]);
      if (claimed.rowCount) return;
    }
    const args = [businessId,id,actor.id,actor.kind,...knowledgeVersion(actor,value)];
    const inserted = await connection.query<CafeKnowledge>(
      `insert into aicafe_workforce.cafe_knowledge
       (business_id,id,revision,contributor_id,contributor_kind,author_id,author,subject,topic,lesson,source,concept_ids,effective_from,effective_until,links,kind,status,role,evidence)
       values ($1,$2,1,$3,$4,$3,$4,$5,$6,$7,$8,$9,coalesce($10::timestamptz,transaction_timestamp()),$11,$12::jsonb,$13,$14,$15,$16::jsonb)
       on conflict (business_id,id,revision) do nothing returning ${knowledgeFields}`, args);
    if (inserted.rows[0]) return inserted.rows[0];
    // Exact retry only; a changed or retired identity must never be resurrected.
    return (await connection.query<CafeKnowledge>(
      `select ${knowledgeFields} from aicafe_workforce.cafe_knowledge k
       where business_id=$1 and id=$2 and (revision=1 or ${onlyProof("k", "1")}) and contributor_id=$3 and contributor_kind=$4
         and subject=$5 and topic=$6 and lesson=$7 and source=$8 and concept_ids=$9::text[]
         and ($10::timestamptz is null or effective_from=$10::timestamptz) and effective_until is not distinct from $11::timestamptz
         and links=$12::jsonb and kind=$13 and role is not distinct from $15 and ${sameEvidence("$14", "$16")}
         and not exists (select 1 from aicafe_workforce.cafe_knowledge newer
           where newer.business_id=k.business_id and newer.id=k.id and newer.revision>k.revision)`, args)).rows[0];
  }

  /** A replacement is a complete new version under the same rules as a first contribution, except that the links and concepts
   * it does not name stay as they are: a lesson put in better words is still about the same things. Retirement copies the
   * current version. Prior revisions stay as immutable evidence. */
  async reviseCafeKnowledge(businessId: string, actor: KnowledgeActor, id: string, revision: number,
    value: CafeKnowledgeInput | undefined, connection: WorkforceConnection) {
    await this.knowledgeScope(businessId, connection);
    const version = value
      ? "$6,$7,$8,$9,coalesce($10::text[],concept_ids),coalesce($11::timestamptz,transaction_timestamp()),$12::timestamptz,false,coalesce($13::jsonb,links),$14,$15,$16,$17::jsonb"
      : "subject,topic,lesson,source,concept_ids,transaction_timestamp(),null,true,links,kind,status,role,evidence";
    // Immutable evidence revisions; the unique revision key resolves concurrent CAS writes.
    const args = [businessId,id,actor.id,actor.kind,revision,...(value ? knowledgeVersion(actor,value) : [])];
    if (value && !value.conceptIds) args[9] = null;
    if (value && !value.links) args[12] = null;
    const inserted = (await connection.query<CafeKnowledge>(
      `insert into aicafe_workforce.cafe_knowledge
       (business_id,id,revision,contributor_id,contributor_kind,author_id,author,subject,topic,lesson,source,concept_ids,effective_from,effective_until,retired,links,kind,status,role,evidence)
       select business_id,id,revision+1,contributor_id,contributor_kind,$3,$4,${version}
       from aicafe_workforce.cafe_knowledge k
       where business_id=$1 and id=$2 and revision=$5 and not retired
         and (not coalesce(k.evidence ? 'daily',false) or
           ($4='owner' and k.evidence->'daily'->>'owner'=($3::uuid)::text))
         and (not coalesce(k.evidence ? 'handoff',false) or
           ($4='owner' and k.evidence->'handoff'->>'owner'=($3::uuid)::text))
         and ($4='owner' or (author='employee' and contributor_kind='employee' and contributor_id=$3))
         and not exists (select 1 from aicafe_workforce.cafe_knowledge newer
           where newer.business_id=k.business_id and newer.id=k.id and newer.revision>k.revision)
       on conflict (business_id,id,revision) do nothing returning ${knowledgeFields}`,
      args,
    )).rows[0];
    if (inserted || !value?.evidence || actor.kind !== "employee") return inserted;
    // A lost correction response can be recovered only while the exact
    // replacement is still the latest revision from the original contributor.
    return (await connection.query<CafeKnowledge>(
      `select ${knowledgeFields} from aicafe_workforce.cafe_knowledge k
       where business_id=$1 and id=$2 and (revision=$5::int+1 or ${onlyProof("k", "($5::int+1)")}) and not retired
       and author_id=$3 and author=$4 and contributor_id=$3 and contributor_kind=$4
       and subject=$6 and topic=$7 and lesson=$8 and source=$9 and ($10::text[] is null or concept_ids=$10::text[])
       and ($11::timestamptz is null or effective_from=$11::timestamptz) and effective_until is not distinct from $12::timestamptz
       and ($13::jsonb is null or links=$13::jsonb) and kind=$14 and role is not distinct from $16 and ${sameEvidence("$15", "$17")}
       and not exists (select from aicafe_workforce.cafe_knowledge newer
           where newer.business_id=k.business_id and newer.id=k.id and newer.revision>k.revision)`,args)).rows[0];
  }

  /** The version an employee changes when it names this one: the app may since have added its proof, which the employee need
   * not know of. */
  async latestVersion(businessId: string, { id, revision }: KnowledgeVersion, connection: WorkforceConnection) {
    await this.knowledgeScope(businessId, connection);
    return (await connection.query(`select 1 from aicafe_workforce.cafe_knowledge k where business_id=$1 and id=$2 and ${onlyProof("k", "$3::int")}`,
      [businessId, id, revision])).rowCount ? revision + 1 : revision;
  }

  /** A day's result that rests on a read takes the place of the employees' earlier ones for the same day, whoever wrote them,
   * so the next reader finds one. The earlier ones stay as history and name what replaced them. Left as they are: what the
   * owner wrote, a confirmed result when this one is not confirmed, a measurement of something else or one this entry does not measure at all, a complete measurement when this
   * one is not, and an entry something else still rests on. */
  async replaceDayResult(employee: Employee, record: CafeKnowledge, labels: Readonly<Record<string, string>>, connection: WorkforceConnection) {
    const result = record.evidence?.proof?.reads.length ? dayResult(record, labels) : undefined;
    // With more than one location, two results for one day can both be right.
    if (!result || ((await this.cafeProfile(employee.business_id, connection))?.locations.length ?? 0) > 1) return;
    const found = await this.cafeKnowledge(employee.business_id, {}, connection), rows = Array.isArray(found) ? found : found.knowledge;
    const used = new Set(rows.flatMap(row => row.evidence?.basis.map(ref => ref.id) ?? []));
    const whole = record.evidence!.measurement?.coverage === "complete", at = (row: CafeKnowledge) => new Date(row.evidence?.proof?.at ?? row.recorded_at).getTime();
    const earlier = rows.filter(row => {
      if (row.id === record.id || row.author !== "employee" || row.retired || used.has(row.id) || at(row) > at(record)) return false;
      const other = dayResult(row, labels);
      return other?.result === result.result && (!other.measured || other.measured === result.measured)
        && (record.status === "confirmed" || row.status !== "confirmed") && (whole || row.evidence?.measurement?.coverage !== "complete");
    });
    if (!earlier.length) return;
    await connection.query(
      `insert into aicafe_workforce.cafe_knowledge
       (business_id,id,revision,contributor_id,contributor_kind,author_id,author,subject,topic,lesson,source,concept_ids,effective_from,effective_until,retired,links,kind,status,role,evidence)
       select business_id,id,revision+1,contributor_id,contributor_kind,$2,'employee',subject,topic,lesson,source,concept_ids,transaction_timestamp(),null,true,links,kind,status,role,
         coalesce(evidence,'{"basis":[]}') || jsonb_build_object('replacedBy',$5::jsonb)
       from aicafe_workforce.cafe_knowledge k join unnest($3::uuid[],$4::integer[]) as old(old_id,old_revision) on k.id=old_id and k.revision=old_revision
       where business_id=$1 and not retired and author='employee'
         and not exists (select from aicafe_workforce.cafe_knowledge newer where newer.business_id=k.business_id and newer.id=k.id and newer.revision>k.revision)
       on conflict (business_id,id,revision) do nothing`,
      [employee.business_id, employee.id, earlier.map(row => row.id), earlier.map(row => row.revision), JSON.stringify({ id: record.id, revision: record.revision })]);
  }

  /** A staff member's café and the owner their messages are delegated to (supabase/migrations/20261214000000_staff_screen.sql). */
  async staffDelegate(userId: string, connection: Pool | PoolClient = this.pool) {
    return (await connection.query<{ business_id: string; owner_id: string }>(
      `select business_id, owner_id from aicafe_workforce.staff_delegate($1) d
       where exists (select 1 from aicafe_workforce.staff_members(d.business_id) s where s.user_id=$1)`, [userId])).rows[0];
  }

  /** The café's staff and their names (supabase/migrations/20261215000000_staff_messages.sql). */
  async staffMembers(businessId: string, connection: Pool | PoolClient = this.pool) {
    return (await connection.query<{ user_id: string; name: string }>(
      "select user_id, name from aicafe_workforce.staff_members($1)", [businessId])).rows;
  }

  /** One staff member's plain-text chat with the general manager, oldest first. */
  async staffMessages(businessId: string, staffUserId: string) {
    return this.withConnection(connection => this.transaction(connection, async () => {
      await connection.query("select set_config('aicafe.staff_business',$1,true)", [businessId]);
      return (await connection.query<StaffMessage>(
        `select id, author, body, employee_session_id, created_at, reply_to, image_id,
          request and not exists (select 1 from aicafe_workforce.staff_messages r
            where r.business_id=$1 and r.staff_user_id=$2 and r.reply_to=recent.id) as awaiting
         from (select * from aicafe_workforce.staff_messages
         where business_id=$1 and staff_user_id=$2 order by created_at desc limit 200) recent order by created_at`,
        [businessId, staffUserId])).rows;
    }));
  }

  /** A request sent to a staff member and the reply to it, if any. */
  async staffAssignment(businessId:string,member:string,request:string,connection:WorkforceConnection){
    await connection.query("select set_config('aicafe.staff_business',$1,true)",[businessId]);
    const rows=await connection.query<{reply:string|null;words:string|null}>(
      `select r.id as reply, r.body as words from aicafe_workforce.staff_messages m
         join aicafe_workforce.staff_members($1) s on s.user_id=m.staff_user_id
         left join aicafe_workforce.staff_messages r on r.business_id=m.business_id
           and r.staff_user_id=m.staff_user_id and r.author='staff' and r.reply_to=m.id
       where m.business_id=$1 and m.staff_user_id=$2 and m.author='manager' and m.request and m.id=$3`,
      [businessId,member,request]);
    return rows.rowCount===1?rows.rows[0]:undefined;
  }

  /** The picture sent to this staff member with one of their messages: no other picture of the café is theirs to open. */
  async staffPicture(businessId: string, staffUserId: string, messageId: string) {
    const sent = await this.withConnection(connection => this.transaction(connection, async () => {
      await connection.query("select set_config('aicafe.staff_business',$1,true)", [businessId]);
      return (await connection.query<{ image_id: string }>(
        "select image_id from aicafe_workforce.staff_messages where business_id=$1 and staff_user_id=$2 and id=$3 and image_id is not null", [businessId, staffUserId, messageId])).rows[0];
    }));
    return sent && this.cafeImage(businessId, sent.image_id);
  }

  async pendingStaff(businessId: string, connection: WorkforceConnection, since = 0, staffId?: string) {
    await connection.query("select set_config('aicafe.staff_business',$1,true)", [businessId]);
    return (await connection.query<{ id: string; staff_user_id: string; employee_session_id: string | null; body: string; created_at: Date }>(
      `select m.id, m.staff_user_id, m.employee_session_id, m.body, m.created_at
       from aicafe_workforce.staff_messages m join aicafe_workforce.staff_members($1) s on s.user_id=m.staff_user_id
       where m.business_id=$1 and m.request and m.created_at >= to_timestamp($2::float8/1000)
         and ($3::uuid is null or m.staff_user_id=$3)
         and not exists (select 1 from aicafe_workforce.staff_messages r where r.business_id=$1
           and r.staff_user_id=m.staff_user_id and r.reply_to=m.id)
       order by m.created_at desc`, [businessId, since, staffId])).rows;
  }

  async staffWaiting(businessId: string) {
    return this.withConnection(c => this.transaction(c, () => this.pendingStaff(businessId, c)));
  }

  /** Record a staff chat message once per id; false when that id already holds a different message. */
  async addStaffMessage(businessId: string, staffUserId: string, message: Pick<StaffMessage, "id" | "author" | "body" | "employee_session_id" | "reply_to" | "image_id">, connection?: WorkforceConnection): Promise<boolean> {
    if (!connection) return this.withConnection(c => this.transaction(c, () => this.addStaffMessage(businessId, staffUserId, message, c)));
    await connection.query("select set_config('aicafe.staff_business',$1,true)", [businessId]);
    await connection.query(
      `insert into aicafe_workforce.staff_messages (business_id,staff_user_id,id,author,body,employee_session_id,reply_to,request,image_id)
       values ($1,$2,$3,$4,$5,$6,$7,$4='manager',$8) on conflict do nothing`,
      [businessId, staffUserId, message.id, message.author, message.body, message.employee_session_id, message.reply_to, message.image_id ?? null]);
    const saved = (await connection.query<StaffMessage>(
      "select author, body, reply_to, employee_session_id from aicafe_workforce.staff_messages where business_id=$1 and staff_user_id=$2 and id=$3",
      [businessId, staffUserId, message.id])).rows[0];
    return saved?.author === message.author && saved.body === message.body && saved.reply_to === (message.reply_to ?? null) && saved.employee_session_id === message.employee_session_id;
  }

  async meetingClock(connection: WorkforceConnection, owner: Owner,
    operation: "usage" | "join" | "renew" | "leave" | "check", callId?: string) {
    const result = await connection.query<{ remaining_ms: number; lease_ms: number; busy: boolean }>(
      "select * from aicafe_workforce.meeting_clock($1,$2,$3,$4)",
      [owner.businessId, owner.userId, operation, callId]);
    return result.rows[0];
  }

  /** Whether the café may use its employees now (supabase/migrations/20261227010000_cafe_approval.sql). */
  async cafeAccess(businessId: string) {
    return (await this.pool.query<CafeAccess>(`select state, until::text, package_cents as "packageCents", price_cents as "priceCents",
        coalesce((select c.used from aicafe_workforce.cafe_spend($1) c), 0) as used
      from aicafe_workforce.cafe_access($1)`, [businessId])).rows[0];
  }

  /** Employees to stop because their café's access ended, or to start because it returned. */
  async accessChanges() {
    return (await this.pool.query<{ business_id: string; owner_id: string; employee_id: string; state: "paused" | "active" }>(
      "select * from aicafe_workforce.access_changes()")).rows;
  }

  /** OpenAI confirmed that this employee's work stopped after access ended, or started again after it returned. */
  async confirmAccessChange(businessId: string, employeeId: string, state: "paused" | "active") {
    await this.pool.query(`update aicafe_workforce.employees set access_pause = case state when 'paused' then 'stopped' end
      where business_id = $1 and id = $2 and state = $3 and access_pause = case $3 when 'paused' then 'stopping' else 'starting' end`,
    [businessId, employeeId, state]);
  }

  /** Adds a cost, in millionths of a dollar, to the café's week and returns what is `left` of it. With a meter the
   * amount is its running `total`, null while that is unknown, read again after `recheckSeconds`. `newest` is false
   * when a `reading` begun later was recorded first
   * (supabase/migrations/20261228000000_weekly_ai_limits.sql). */
  async recordSpend(businessId: string, kind: SpendKind, micros: number | null,
    meter?: { id: string; started: Date; recheckSeconds: number | null; reading?: string }) {
    const row = (await this.pool.query<{ left_micros: string; total_micros: string | null; newest: boolean }>(
      "select * from aicafe_workforce.record_spend($1,$2,$3,$4,$5,make_interval(secs => $6),$7)",
      [businessId, kind, micros, meter?.id ?? null, meter?.started ?? null, meter?.recheckSeconds ?? null, meter?.reading ?? null])).rows[0];
    return { left: Number(row.left_micros), total: row.total_micros === null ? null : Number(row.total_micros), newest: row.newest };
  }

  /** What is left of the café's week, in millionths of a dollar. */
  async spendLeft(businessId: string) {
    return Number((await this.pool.query<{ left_micros: string }>(
      "select limit_cents * 10000::bigint - micros as left_micros from aicafe_workforce.cafe_spend($1)", [businessId])).rows[0]?.left_micros ?? 0);
  }

  /** Numbers a reading of a session. Taken before the session is read, so the highest number has seen the latest state. */
  async beginReading() {
    return (await this.pool.query<{ reading: string }>("select nextval('aicafe_workforce.ai_readings') as reading")).rows[0].reading;
  }

  /** Notes what a session may still spend, null when it is gone. Once `done`, it is not read again until it runs or needs room. */
  async finishReading(meter: string, reading: string, headroom: number | null, done: boolean) {
    await this.pool.query("select aicafe_workforce.finish_reading($1,$2,$3,$4)", [meter, reading, headroom, done]);
  }

  async metersDue() {
    return (await this.pool.query<{ meter: string; business_id: string; kind: "openai" | "computer" }>("select * from aicafe_workforce.meters_due()")).rows;
  }

  async forgetMeter(meter: string) {
    await this.pool.query("select aicafe_workforce.forget_meter($1)", [meter]);
  }

  /** The café's own name, time zone, currency, and where and when it is open (supabase/migrations/20261227000000_owner_sign_up.sql). */
  async cafeProfile(businessId: string, connection?: WorkforceConnection) {
    const read = (c: WorkforceConnection) => c.query<{ name: string; timezone: string | null; currency: string | null;
      locations: { name: string; city?: string; region?: string; open_hours?: Record<string, [string, string][]> }[] }>(
      "select name, timezone, currency, locations from aicafe_workforce.cafe_profile($1)", [businessId]).then(result => result.rows[0] ?? null);
    return connection ? read(connection) : this.withConnection(read);
  }

  /** Keep an image an employee made (supabase/migrations/20261216000000_cafe_images.sql). */
  async addCafeImage(businessId: string, image: CafeImage, connection?: WorkforceConnection): Promise<void> {
    if (!connection) return this.withConnection(c => this.transaction(c, () => this.addCafeImage(businessId, image, c)));
    await connection.query("select set_config('aicafe.image_business',$1,true)", [businessId]);
    await connection.query(
      `insert into aicafe_workforce.cafe_images (business_id,id,employee_id,revises,description,content_type,data,piece,size)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [businessId, image.id, image.employee_id, image.revises, image.description, image.content_type, image.data, image.piece ?? null, image.size ?? null]);
  }

  /** The signs and other pieces the café keeps in one shape, newest first (supabase/migrations/20261230000000_cafe_pieces.sql). */
  async cafePieces(businessId: string, size: string) {
    return this.withConnection(connection => this.transaction(connection, async () => {
      await connection.query("select set_config('aicafe.image_business',$1,true)", [businessId]);
      return (await connection.query<{ id: string; piece: string; description: string }>(
        "select id, piece, description from aicafe_workforce.cafe_images where business_id=$1 and piece is not null and size=$2 order by created_at desc", [businessId, size])).rows;
    }));
  }

  /** The kind of picture this is, when the café has it. */
  async cafeImageType(businessId: string, id: string, connection: WorkforceConnection) {
    await connection.query("select set_config('aicafe.image_business',$1,true)", [businessId]);
    return (await connection.query<{ content_type: string }>("select content_type from aicafe_workforce.cafe_images where business_id=$1 and id=$2", [businessId, id])).rows[0]?.content_type;
  }

  async cafeImage(businessId: string, id: string) {
    return this.withConnection(connection => this.transaction(connection, async () => {
      await connection.query("select set_config('aicafe.image_business',$1,true)", [businessId]);
      return (await connection.query<CafeImage>(
        "select id, employee_id, revises, description, content_type, data, piece from aicafe_workforce.cafe_images where business_id=$1 and id=$2",
        [businessId, id])).rows[0];
    }));
  }

  /** The owner's encrypted Google send grant (supabase/migrations/20261213000000_google_send_grants.sql). */
  private async sendScope(businessId: string, connection: WorkforceConnection) {
    await connection.query("select set_config('aicafe.send_business',$1,true)", [businessId]);
  }

  /** The owner's saved website logins (supabase/migrations/20270104000000_site_logins.sql). `site` finds the one for that
   * website, or the one whose sign-in starts there. */
  async siteLogins(owner: Owner, connection: WorkforceConnection, site: string | null = null) {
    await this.sendScope(owner.businessId, connection);
    return (await connection.query<SiteLogin>(
      `select ${siteLoginColumns} from aicafe_workforce.site_logins where business_id=$1 and owner_id=$2
         and ($3::text is null or site=$3 or starts_with(page,$3||'/')) order by site is distinct from $3, site`,
      [owner.businessId, owner.userId, site])).rows;
  }

  /** Saves a login that was just used, with how that went: one that still needs a code has not signed anyone in. */
  async saveSiteLogin(owner: Owner, login: { id: string; site: string; page: string; loginEnc: string }, call: string, outcome: string, connection: WorkforceConnection) {
    await this.sendScope(owner.businessId, connection);
    await connection.query(
      `insert into aicafe_workforce.site_logins (id,business_id,owner_id,site,page,login_enc,tried_call,tried_at,outcome) values ($1,$2,$3,$4,$5,$6,$7,now(),$8)
       on conflict (business_id,owner_id,site) do update set page=excluded.page,login_enc=excluded.login_enc,tried_call=excluded.tried_call,tried_at=now(),outcome=excluded.outcome`,
      [login.id, owner.businessId, owner.userId, login.site, login.page, login.loginEnc, call, outcome]);
  }

  async replaceSiteLogin(owner: Owner, id: string, loginEnc: string, connection: WorkforceConnection) {
    await this.sendScope(owner.businessId, connection);
    return !!(await connection.query(
      "update aicafe_workforce.site_logins set login_enc=$4,tried_call=null,tried_at=null,outcome=null where business_id=$1 and owner_id=$2 and id=$3",
      [owner.businessId, owner.userId, id, loginEnc])).rowCount;
  }

  async deleteSiteLogin(owner: Owner, id: string, connection: WorkforceConnection) {
    await this.sendScope(owner.businessId, connection);
    await connection.query("delete from aicafe_workforce.site_logins where business_id=$1 and owner_id=$2 and id=$3", [owner.businessId, owner.userId, id]);
  }

  /** Takes a saved login for one request. The app does so once by itself, however often that request is delivered; the owner may ask for it again. */
  async claimSiteLogin(owner: Owner, id: string, call: string, asked: boolean, connection: WorkforceConnection) {
    await this.sendScope(owner.businessId, connection);
    return (await connection.query<SiteLogin>(
      `update aicafe_workforce.site_logins set tried_call=$4,tried_at=now(),outcome=null
       where business_id=$1 and owner_id=$2 and id=$3 and ($5 or (tried_call is distinct from $4 and ${canTry})) returning ${siteLoginColumns}`,
      [owner.businessId, owner.userId, id, call, asked])).rows[0];
  }

  /** How using it went. Without an outcome it was not used after all, and can be taken again. */
  async settleSiteLogin(owner: Owner, id: string, call: string, outcome: string | null, connection: WorkforceConnection) {
    await this.sendScope(owner.businessId, connection);
    await connection.query(
      `update aicafe_workforce.site_logins set outcome=$5,tried_call=case when $5::text is null then null else tried_call end,tried_at=case when $5::text is null then null else now() end
       where business_id=$1 and owner_id=$2 and id=$3 and tried_call=$4`,
      [owner.businessId, owner.userId, id, call, outcome]);
  }

  async googleSendGrant(businessId: string, userId: string, connection: WorkforceConnection) {
    await this.sendScope(businessId, connection);
    return (await connection.query<{ google_sub: string; email: string; refresh_token_enc: string }>(
      `select google_sub,email,refresh_token_enc from aicafe_workforce.google_send_grants where business_id=$1 and user_id=$2`,
      [businessId, userId])).rows[0];
  }

  async saveGoogleSendGrant(businessId: string, userId: string, grant: { googleSub: string; email: string; refreshTokenEnc: string }, connection: WorkforceConnection) {
    await this.sendScope(businessId, connection);
    await connection.query(
      `insert into aicafe_workforce.google_send_grants (business_id,user_id,google_sub,email,refresh_token_enc) values ($1,$2,$3,$4,$5)
       on conflict (business_id,user_id) do update set google_sub=excluded.google_sub,email=excluded.email,
         refresh_token_enc=excluded.refresh_token_enc,recorded_at=now()`,
      [businessId, userId, grant.googleSub, grant.email, grant.refreshTokenEnc]);
  }

  async deleteGoogleSendGrant(businessId: string, userId: string, connection: WorkforceConnection) {
    await this.sendScope(businessId, connection);
    return (await connection.query<{ refresh_token_enc: string }>(
      `delete from aicafe_workforce.google_send_grants where business_id=$1 and user_id=$2 returning refresh_token_enc`,
      [businessId, userId])).rows[0];
  }
}
