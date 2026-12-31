/**
 * Response shapes of the owner application endpoints. The presentation block
 * depends on these types only, never on application internals.
 */
import type { Due, Measures } from "../../lib/luna/workforce/responsibility-library";
import type { CafeAccess, SpendKind } from "../business/workforce-store";
import type { ConversationHistory, OwnerPrompt } from "./conversation-contract";

// Only aggregate observations are offered for sharing. Provider identities,
// addressees and staff names stay on their original private surfaces.
export type FollowUp={kind:string;title:string;assignment?:boolean;fields:{
  key:string;label:string;type:"number"|"text";required:boolean;initial?:string|number;
}[]};
export type Report={kind:string;values:Record<string,string|number>;date:string;source:string;
  revision:number;summary:string;id:string;basis:{id:string;revision:number};stale?:boolean};

/** `reply` sends the owner's words about a plan to its employee and decides nothing. */
export type PlanAction = "reply" | "accept" | "decline" | "retry" | "observed" | "unimplemented";
/** What the owner may change before accepting. The app works out when it is checked from the last day. */
export type ReviewGoal = {target:number; direction:"at_least"|"at_most"; period:{from:string;through:string}};
export type ReviewEntry = {
  /** The problem it answers, its goal, what the café does, and what happens next or came of it, in the owner's words. How a figure was read, where
   * and under which record stays with the employees. */
  /** A sign or other printed piece it needs, while the plan waits for a yes: an employee can design it. */
  material?:string;
  /** The picture of that piece once it is made. */
  image?:string;
  problem?:string; goalWords?:string; doing:string; next?:string; happened?:string; result?:string;
  /** The number the card shows first: the goal of a plan to approve, or what was found of one that was checked. */
  figure?: {value:string; note:string};
  /** What a staff member was asked, and their answer once they gave one. */
  thread?: {name:string; said?:string};
  /** What the owner wrote when they said yes or no. */
  note?:string;
  /** Checked, and nobody has said whether it was put in place: the owner is asked. */
  ask?:boolean;
  linkable?:boolean;needsSource?:boolean;
  /** The target as numbers, for a proposal the owner can still change. */
  goal?: {target:number; unit:string};
  /** Who carries it out. */
  who?: {name:string; kind?:"employee"|"owner"|"staff"};
  /** The revision an open question may still name: the app has since added only the measure or what stood behind it. */
  of?: number;
  followUps?:FollowUp[]; revision: number; actions: PlanAction[]; direction?: "at_least" | "at_most";
  deliveries: {post?:boolean;metrics?:string;followUps?:FollowUp[];revision?:number;channel?:string;state: "sent" | "discarded" | "unknown"; id: string; receipt?: string}[];
  /** The version of the owner's own report of whether it was done, which a new answer replaces. */
  reported?:number;
  id:string; employeeId:string; day:string; due:string; state:string; adoption:string; period?:ReviewGoal["period"];
};

/** Something an employee noted to do on its own. The owner sees it and is not asked about it. `at` is when it last changed. */
export type Chore = { id: string; employeeId: string; title: string; at: string };

/** A piece of an employee's work as the owner reads it. `words` say where it stands, and `result` what came of it. `sessions` are the
 * chats and runs it was done in, and `responsibility` the ID of what it was done for, when it is done again and again. */
export type JobEntry = { id: string; employeeId: string; title: string; state: "open" | "missed" | "over"; words: string; result?: string; at: string; day: string; sessions: string[]; responsibility?: string };
/** Three questions that are never mixed, each as [how many, of how many]: could the work run, did the employee finish what it could
 * act on, and did it do the business good. */
export type WorkMeasures = { employeeId: string; ran: readonly [number, number]; finished: readonly [number, number]; worked: readonly [number, number] };
/** A saved way of working and how sure it is, from its results alone. */
export type MethodEntry = { id: string; employeeId: string; title: string; level: "untested" | "observed" | "mixed"; met: number; missed: number };

/** Whether a question names this plan as it is now: the version the owner sees, or the same one before the app added its measure. */
export const namesPlan = (plan: Pick<ReviewEntry, "id" | "revision" | "of">, ref: { id: string; revision: number }) =>
  plan.id === ref.id && [plan.revision, plan.of].includes(ref.revision);

/** The app's own question about a checked plan: whether it was put in place. One plan has one such question. */
export const planAsk = ({ id, revision }: { id: string; revision: number }) => "plan:" + id + "/" + revision;

/** The two answers a staff member can tap on a plan sent to them. */
export const staffDone = "Done", staffNotDone = "Couldn't do it";

/** A plan as its card lists it, the same on every page. */
export function planRows(plan: ReviewEntry): [string, string][] {
  const who = plan.who && (plan.who.kind === "owner" ? "You" : plan.who.name);
  return ([["The problem", plan.problem], ["What the café does", plan.doing],
    ["Who does it", who], ["Goal", plan.goalWords],
    ["Need a " + plan.material + "?", plan.material && "If you don't have one, say so in the note and I'll design it"],
    ["Your note", plan.note], ["What I'll do", plan.next], ["What happened", plan.happened], ["Result", plan.result]] as [string, string | undefined][])
    .flatMap(([label, value]) => value ? [[label, value] as [string, string]] : []);
}

export type EmployeeAppearance = { kind?: string; color?: string | null };

export type Responsibility = { id: string; label: string; summary: string };

export type { Due };
/** A card from AI Cafe's responsibilities library, as the owner reads it. The employee's instructions are never sent. */
export type LibraryCardView = {
  id: string; group: string; title: string; line: string; gives: string; shows: string;
  start: "ready" | "sign-in" | "needs"; needs?: string; outcome: "guests" | "money" | "time" | "rules";
  steps: [string, string, string]; active: boolean; changedAt: string | null;
  /** For a card that posts: where it does so now, and where it could once connected. */
  posts?: { on: string[]; connect: string[] };
  due: Due;
  /** What it looks at, and the figure it is meant to move. */
  measures?: Measures;
};
/** A responsibility the owner wrote for an employee ("Add your own"). Without `due` it is done when it comes up. */
export type OwnResponsibility = { id: string; title: string; instructions: string; due?: Due; active: boolean; changedAt: string };
export type ResponsibilityLibrary = { cards: LibraryCardView[]; own: OwnResponsibility[] };

/** The part of a café knowledge record the responsibility log reads. */
export type ResponsibilityEntry = {
  id: string; revision: number; kind: string; status: string; lesson: string; concept_ids: string[];
  effective_from: string; retired: boolean; basis_changed?: boolean;
};

export type EmployeeSummary = {
  id: string;
  name: string;
  role: string;
  /** Set by AI Cafe for the starter roles: what the employee does, never how. */
  responsibilities?: Responsibility[];
  /** Only for an employee the owner described themselves. */
  objectives?: string;
  state: "provisioning" | "active" | "paused" | "removed";
  autonomous: boolean;
  conversationId: string | null;
  appearance: EmployeeAppearance;
};

export type ConversationSummary = {
  id: string;
  title?: string;
  employee: { id: string; name: string; role: string };
  kind: "work" | "conversation";
  /** Linked native execution session, scoped by the existing owner catalog. */
  status?: "idle" | "in_progress" | "requires_action" | "failed" | "budget_reached";
  /** What waits for the owner: native platform approvals from the authorized session listing, and open
   * owner requests read from the tail of saved history (docs/owner-requests.md). */
  ownerActions?: Pick<ConversationHistory, "approvals"> & { requests?: OwnerPrompt[] };
  createdAt?: number;
  lastActiveAt?: number;
};

export type RoutineSummary = {
  id: string;
  name: string;
  type: "periodic" | "once";
  status: "active" | "paused" | "completed";
  expression?: string;
  timezone?: string;
  run_at?: number;
  created_at: number;
  created_by?: { type: string };
  /** Created by the employee as a follow-up, or proposed by it and approved by the owner. */
  set_up_by_employee?: boolean;
  pause_reason?: string | null;
  instructions?: string;
};

/** Provider delivery receipt, not an agent-turn or business-outcome status. */
export type RoutineDelivery = {
  id: string;
  sessionId: string | null;
  status: "queued" | "completed" | "failed" | "skipped";
  createdAt: number;
  scheduledAt: number | null;
  source: "manual" | "automation";
  /** The AI service turned the run away before it did anything, and whether the job is still to run again by itself. */
  refused?: { again: boolean };
};
export type RoutineDetailSummary = RoutineSummary & { latestDelivery: RoutineDelivery | null };

export type LessonSummary = {
  id: string;
  topic: string;
  lesson: string;
  source: string;
  revision: number;
  author: "employee" | "owner" | "native";
  scope?: "private" | "cafe";
  updated_at: string;
};

export type EmployeeTemplate = { name: string; role: string; objectives: string };

export type MeetingEvent =
  | { type: "speech"; id: string; text: string; complete: boolean; progress?: boolean }
  | { type: "done" | "managed" | "confirm" | "failed" | "revoked" };

/** What an owner says about a new café in the United States. Hours are the café's local clock; a day without hours is closed. */
export type CafeOpening = {
  name: string; address: string; suite: string; city: string; region: string; postalCode: string; timezone: string;
  openHours: Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", [string, string][]>;
};

/** What a café pays each month, in cents. The admin or a code can lower the price. */
export const packages = [34900, 49900, 69900] as const;
export type { CafeAccess };
export type AdminCafe = CafeAccess & { id: string; name: string | null; city: string | null; region: string | null; owner: string | null; openedAt: string;
  /** What this week cost so far and may cost, all together, and what each part of it cost. */
  week: { spentCents: number; limitCents: number; parts: Partial<Record<SpendKind, number>> } };
/** The most a café's three weekly limits may add up to. */
export const weekLimitCents = 1000;
export type AdminCode = { id: string; hint: string; note: string | null; trialDays: number; percentOff: number; maxCafes: number; used: number; active: boolean };
/** What one café's plan reached, in words that name no café. `how` is how it was measured, by the owner when
 * `byOwner`, otherwise by the employee. `found` are the figures and totals in the reads that equal the amount: they help a
 * person check, who alone says whether it is what was promised. `shared` is whether every café already has this one. */
export type LessonResult = { id: string; cafe: number; text: string; metric: string; atMost: boolean; target: string; amount: number; reached: number; met: boolean; how: string; byOwner: boolean; found: string[]; shared: boolean; day: string };
export type UniversalLesson = { id: string; text: string; names: string[]; results: LessonResult[] };
export type AdminLessons = { lessons: UniversalLesson[]; file: string; unread: number };
/** Confirmed results a lesson needs before it is offered for every café. */
export const enoughResults = 3;
/** What the results a person confirmed show together. The app decides nothing here: it cannot know that two wordings are
 * one idea, or that a figure which is equal is the figure that was meant. */
export function lessonTally(confirmed: readonly LessonResult[]) {
  const met = confirmed.filter(result => result.met).length, missed = confirmed.length - met;
  return { met, missed, cafes: new Set(confirmed.map(result => result.cafe)).size, shared: confirmed.some(result => result.shared), ready: confirmed.length >= enoughResults && met > missed };
}
/** The lesson as a row for every café's reference, made only from confirmed results and without any café's own figures. A
 * person checks the wording and adds it in a reviewed change. */
export function lessonRow(lesson: UniversalLesson, confirmed: readonly [LessonResult, ...LessonResult[]]) {
  const { met, missed, cafes } = lessonTally(confirmed), byHand = confirmed.filter(result => !result.found.length).length, [idea] = confirmed, text = idea.text, left = lesson.results.length - confirmed.length;
  const measures = new Map<string, number[]>();
  for (const { metric, atMost, reached } of confirmed) { const key = JSON.stringify([metric, atMost]); measures.set(key, [...measures.get(key) ?? [], reached]); }
  const expected = [...measures].map(([key, reached]) => { const [metric, atMost] = JSON.parse(key) as [string, boolean];
    return `${metric}: ${Math.min(...reached)}% to ${Math.max(...reached)}% of the ${atMost ? "limit" : "target"} that was set`; }).join("; ");
  return [idea.id, text.slice(0, 80), text, expected,
    (missed ? `${missed} of ${met + missed} checks missed the target.` : "None of the checks missed. Few checks so far.") + (left ? ` ${left} more that read alike ${left === 1 ? "was" : "were"} left out as another idea or not confirmed.` : ""),
    `${met} of ${met + missed} checks reached the target, ${cafes === 1 ? "one café" : "several cafés"}. ${byHand ? `${byHand} of the figures ${byHand === 1 ? "was" : "were"} not found in the saved reads and confirmed by a person. ` : ""}This does not show the idea caused it.`].map(cell => cell.replace(/\s+/g, " ").trim()).join("\t");
}
export type AdminOverview = { cafes: AdminCafe[]; codes: AdminCode[] };
export type AdminAction =
  | { action: "approve" | "pause"; cafe: string }
  | { action: "start"; cafe: string; packageCents: number; priceCents: number; trialDays: number }
  | { action: "limit"; cafe: string; weeklyCents: number }
  | { action: "create-code"; code?: string; trialDays: number; percentOff: number; maxCafes: number; note?: string }
  | { action: "stop-code"; code: string };

export type WorkspaceSummary = {
  /** The café's activity just before this was read, as in the conversation list. */
  activity?: string;
  access?: CafeAccess;
  meeting?: boolean;
  recordedQuestions?: { employeeId: string; count: number }[];
  business: { name: string | null; timezone: string | null; currency: string | null } | null;
};

export type GoogleConnectionSummary = {
  state: "unavailable" | "disconnected" | "connecting" | "connected" | "disconnecting" | "needs-reconnect";
  account?: string;
  services: Array<"gmail" | "drive" | "calendar" | "sheets" | "docs">;
  /** Google granted sending and AI Cafe keeps the grant, so the owner's Send on an email card sends from Gmail. */
  sends?: boolean;
  /** Native account grant confirmed; an active turn may need to finish before its tool list changes. */
  sessionsPending?: boolean;
};

/** Instagram and Facebook. */
export type SocialConnectionSummary = { state: "unavailable" | "disconnected" | "connecting" | "linked" | "connected" | "needs-reconnect"; sessionsPending?: boolean };
/** Square's own MCP, read only. `sandbox` means the deployment is set to Square's test environment with fake shops. */
export type SquareConnectionSummary = { state: "unavailable" | "disconnected" | "connecting" | "connected" | "disconnecting" | "needs-reconnect";
  environment?: "production" | "sandbox"; sessionsPending?: boolean };

/** `unreachable`: Toast, or the app's own saved connection, did not answer just now, which says nothing about whether it is connected. */
export type ToastConnectionSummary = { state: "unavailable" | "disconnected" | "connected" | "needs-reconnect" | "unreachable";
  /** The café's locations, to say which Toast location each one is. */
  locations?: { id: string; name: string }[];
  /** Keys from before a disconnect are still kept, so it can be connected again without new ones. */
  saved?: boolean };
/** A website the café computer can sign in to with a login the owner saved. `refused`: the website did not take it the last time. */
export type SiteLoginSummary = { id: string; site: string; username: string; refused: boolean };
/** The keys the owner made in Toast, with the Toast location each of the café's own is. A café without a location of its own sends an empty one. */
export type ToastConnectionInput = { action: "reconnect" } | { action: "connect"; clientId: string; clientSecret: string; locations: { id: string; restaurantId: string }[] };

export const workspaceEndpoints = {
  workspace: "/api/workspace",
  access: "/api/workspace/access",
  admin: "/api/admin",
  adminLessons: "/api/admin?lessons=1",
  meeting: "/api/workspace/meeting",
  google: "/api/workspace/google",
  instagram: "/api/workspace/social/instagram",
  facebook: "/api/workspace/social/facebook",
  square: "/api/workspace/square",
  toast: "/api/workspace/toast",
  logins: "/api/workspace/logins",
  employees: "/api/workforce",
  /** Café knowledge that carries a program ID; every program ID starts with AICAFE. */
  responsibilityLog:"/api/workforce/cafe-knowledge?search=AICAFE",
  report:"/api/workforce/cafe-knowledge/report",
  plan: "/api/workforce/cafe-knowledge/decision",
  publicationMetrics:"/api/workforce/publication-metrics",
  actionPreview:"/api/workforce/action-preview",
  reviewBrief: "/api/workforce/cafe-knowledge?brief=1",
  templates: "/api/workforce/templates",
  initialize: "/api/workforce/initialize",
  conversations: "/api/managed-conversations",
  employee: (id: string) => "/api/workforce/" + encodeURIComponent(id),
  responsibilities: (id: string, cardId?: string) => "/api/workforce/" + encodeURIComponent(id) + "/responsibilities" + (cardId ? "/" + encodeURIComponent(cardId) : ""),
} as const;
