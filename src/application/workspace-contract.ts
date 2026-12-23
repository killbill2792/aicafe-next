/**
 * Response shapes of the owner application endpoints. The presentation block
 * depends on these types only, never on application internals.
 */
import type { CafeAccess, SpendKind } from "../business/workforce-store";
import type { ConversationHistory, OwnerPrompt } from "./conversation-contract";

// Only aggregate observations are offered for sharing. Provider identities,
// addressees and staff names stay on their original private surfaces.
export type FollowUp={kind:string;title:string;assignment?:boolean;fields:{
  key:string;label:string;type:"number"|"text";required:boolean;initial?:string|number;
}[]};
export type Report={kind:string;values:Record<string,string|number>;date:string;source:string;
  revision:number;summary:string;id:string;basis:{id:string;revision:number};stale?:boolean};

export type PlanAction = "accept" | "decline" | "retry" | "observed" | "unimplemented";
/** What the owner may change before accepting. The app works out when it is checked from the last day. */
export type ReviewGoal = {target:number; direction:"at_least"|"at_most"; period:{from:string;through:string}};
export type ReviewEntry = {
  linkable?:boolean;needsSource?:boolean;
  /** The target as numbers, for a proposal the owner can still change. */
  goal?: {target:number; unit:string};
  /** Who carries it out, and for a staff member asked by the app, whether they answered. */
  who?: {name:string; kind?:"employee"|"owner"|"staff"; asked?:"waiting"|"replied"};
  /** The revision an open question may still name: the app has since added only the measure. */
  of?: number;
  followUps?:FollowUp[]; revision: number; actions: PlanAction[]; direction?: "at_least" | "at_most";
  deliveries: {post?:boolean;metrics?:string;followUps?:FollowUp[];revision?:number;channel?:"Instagram";state: "sent" | "discarded" | "unknown"; id: string; receipt?: string}[];
  implementation?: string;
  id:string; employeeId:string; day:string; proposal:string; due:string; target:string; metric:string;
  method:string; state:string; actual?:string; adoption:string; finding?:string; comparison?:string; period?:ReviewGoal["period"];
  source:string; limitations?:string; basis:{id:string;revision:number}[];
};

/** A plan's target in words, such as "At least 94 pairs". */
export function planTarget(entry: ReviewEntry) {
  return (entry.direction === "at_least" ? "At least " : entry.direction === "at_most" ? "At most " : "") + entry.target;
}

/** Who carries a plan out, and what an approval sends them. */
export function whoLine({name,kind,asked}: NonNullable<ReviewEntry["who"]>, pending = true) {
  const you = kind === "owner" ? "You" : name;
  if (pending) return you + (kind === "staff" ? " · gets this plan as a message when you approve" : kind === "employee" ? " · starts when you approve" : "");
  return you + (asked === "replied" ? " · replied" : asked ? " · asked, no reply yet" : "");
}

export type EmployeeAppearance = { kind?: string; color?: string | null };

export type Responsibility = { id: string; label: string; summary: string };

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
  sendBinding?: string;
  /** Native account grant confirmed; an active turn may need to finish before its tool list changes. */
  sessionsPending?: boolean;
};

export type InstagramConnectionSummary = { state: "unavailable" | "disconnected" | "connecting" | "linked" | "connected" | "needs-reconnect"; sessionsPending?: boolean };

export const workspaceEndpoints = {
  workspace: "/api/workspace",
  access: "/api/workspace/access",
  admin: "/api/admin",
  adminLessons: "/api/admin?lessons=1",
  meeting: "/api/workspace/meeting",
  google: "/api/workspace/google",
  instagram: "/api/workspace/instagram",
  employees: "/api/workforce",
  knowledge:"/api/workforce/cafe-knowledge",
  /** Café knowledge that carries a program ID; every program ID starts with AICAFE. */
  responsibilityLog:"/api/workforce/cafe-knowledge?search=AICAFE",
  resumeSource:"/api/workforce/cafe-knowledge/resume",
  report:"/api/workforce/cafe-knowledge/report",
  plan: "/api/workforce/cafe-knowledge/decision",
  publicationMetrics:"/api/workforce/publication-metrics",
  publicationPreview:"/api/workforce/publication-preview",
  reviewBrief: "/api/workforce/cafe-knowledge?brief=1",
  evidence: (input:ReviewEntry["basis"][number]) => "/api/workforce/cafe-knowledge?id="+encodeURIComponent(input.id)+"&revision="+input.revision,
  templates: "/api/workforce/templates",
  initialize: "/api/workforce/initialize",
  conversations: "/api/managed-conversations",
  employee: (id: string) => "/api/workforce/" + encodeURIComponent(id),
} as const;
