/**
 * Response shapes of the owner application endpoints. The presentation block
 * depends on these types only, never on application internals.
 */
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
  status?: "idle" | "in_progress" | "requires_action" | "failed" | "budget_reached";
  createdAt?: number;
  lastActiveAt?: number;
};

export type RoutineSummary = {
  id: string;
  name: string;
  type: "periodic" | "once";
  status: "active" | "paused";
  expression?: string;
  timezone?: string;
  run_at?: number;
  created_at: number;
  created_by?: { type: string };
  pause_reason?: string | null;
  instructions?: string;
};

export type LessonSummary = {
  id: string;
  topic: string;
  lesson: string;
  source: string;
  revision: number;
  author: "employee" | "owner";
  updated_at: string;
};

export type EmployeeTemplate = { name: string; role: string; objectives: string };

export type WorkspaceSummary = {
  business: { name: string | null; timezone: string | null; currency: string | null } | null;
};

/** An official provider app the owner can connect. `needs_setup` means the deployment lacks an OAuth client the vendor
 * requires; the owner cannot fix that from here. */
export type AppSummary = {
  id: string;
  name: string;
  category: "pos" | "social" | "ads" | "email" | "files" | "knowledge";
  summary: string;
  status: "connected" | "available" | "needs_setup";
  connectedAt?: string;
};

export const workspaceEndpoints = {
  workspace: "/api/workspace",
  employees: "/api/workforce",
  templates: "/api/workforce/templates",
  initialize: "/api/workforce/initialize",
  conversations: "/api/managed-conversations",
  employee: (id: string) => "/api/workforce/" + encodeURIComponent(id),
  apps: "/api/apps",
  app: (id: string) => "/api/apps/" + encodeURIComponent(id),
  connectApp: (id: string) => "/api/apps/" + encodeURIComponent(id) + "/connect",
} as const;
