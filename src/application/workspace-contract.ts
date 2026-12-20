/**
 * Response shapes of the owner application endpoints. The presentation block
 * depends on these types only, never on application internals.
 */
import type { ConversationHistory, OwnerPrompt } from "./conversation-contract";

// Only aggregate observations are offered for sharing. Provider identities,
// addressees and staff names stay on their original private surfaces.
export const reportSources=["Physical count","Recipe or costing sheet","Ledger","Delivery record","Roster and time records","Booking records","Campaign records"] as const;
export const followUps = {
  inventory:{title:"Stock and recipe",fields:{
    unit:"Stock unit",low:"Minimum use per sold unit",high:"Maximum use per sold unit",
    opening:"Opening count",received:"Received",moves:"Net transfers in (+) or out (−)",closing:"Closing count including open stock",other:"Known non-sale use"}},
  supply:{title:"Replenishment estimate",fields:{
    unit:"Stock unit",usage:"Use per sold unit",buffer:"Extra allowance (%)",offset:"Verified available stock",pack:"Stock units per pack",
    price:"Price per pack",currency:"Currency code"}},
  margin:{title:"Period costs",fields:{adjustments:"Net adjustments including refunds (+ or −)",costs:"Recorded costs for this period"}},
  coverage:{title:"Shift coverage",fields:{required:"Required hours",assigned:"Assigned hours",accepted:"Hours confirmed by staff",worked:"Required hours actually covered"}},
  invoice:{title:"Delivery and invoice",fields:{delivered:"Packs received",invoice:"Invoiced total",shortage:"Hours out of stock"}},
  event:{title:"Catering outcome",fields:{replies:"Replies",quotes:"Quotes",bookings:"Bookings",realized:"Realized revenue",currency:"Currency code"}},
  outreach:{title:"Customer response",fields:{replies:"Replies",visits:"Verified return visits",realized:"Recorded spend",currency:"Currency code"}},
} as const;
export type FollowUp=keyof typeof followUps;
export type Report={kind:FollowUp;values:Record<string,string|number>;date:string;source:string;
  revision:number;summary:string;id:string;basis:{id:string;revision:number};stale?:boolean};

export type PlanAction = "accept" | "decline" | "retry" | "observed" | "unimplemented";
export type ReviewGoal = {due:number; target:number; direction:"at_least"|"at_most"};
export type BriefObservation = {
  followUps?:FollowUp[];canCompare?:boolean;variants?:{label:string;amount:number}[];
  id:string; revision:number; employeeId:string; day:string; label:string; period:string;
  amount:number; unit:string; status:string; detail:string; comparison?:string; previous?:{id:string;revision:number};
};
export type ReviewEntry = {
  needsSource?:boolean;
  suggested?: {unit:string; baseline:number};
  followUps?:FollowUp[]; revision: number; actions: PlanAction[]; direction?: "at_least" | "at_most";
  deliveries: {post?:boolean;metrics?:string;followUps?:FollowUp[];revision?:number;channel?:"Instagram";state: "sent" | "discarded" | "unknown"; id: string; receipt?: string}[];
  implementation?: string;
  id:string; employeeId:string; day:string; proposal:string; due:string; target:string; metric:string;
  method:string; state:string; actual?:string; adoption:string; finding?:string; comparison?:string;
  source:string; limitations?:string; basis:{id:string;revision:number}[];
};

export type EmployeeAppearance = { kind?: string; color?: string | null };

export type EmployeeSummary = {
  id: string;
  name: string;
  role: string;
  objectives: string;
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
  hostedParent?: string;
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

export type WorkspaceSummary = {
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
  meeting: "/api/workspace/meeting",
  google: "/api/workspace/google",
  instagram: "/api/workspace/instagram",
  employees: "/api/workforce",
  knowledge:"/api/workforce/cafe-knowledge",
  compare:"/api/workforce/cafe-knowledge/compare",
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
