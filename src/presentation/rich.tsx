"use client";

import { TextMessagePartProvider, defineToolkit, unstable_interactableTool, useAuiState } from "@assistant-ui/react";
import { Component, useCallback, useRef, useState, type ReactNode } from "react";
import { Chart } from "diagrammatic/spec";
import { Monitor } from "lucide-react";
import { MarkdownText } from "./assistant-ui/elements/markdown-text";
import { styledGenerativeUILibrary } from "./assistant-ui/elements/generative-ui";
import { CollapsibleRoot, CollapsibleTrigger, CollapsibleContent } from "./assistant-ui/elements/collapsible-root";
import { toSpecCatalog } from "@assistant-ui/generative-ui/spec";
import { createWidgetToolkit } from "generative-frame/assistant-ui";
import { createSpecToolkit } from "generative-frame/spec/assistant-ui";
import {
  JSONGenerativeUI, defaultGenerativeUILibrary, renderGenerativeUI, type ActionRegistry, type GenerativeUILibrary,
} from "@assistant-ui/generative-ui/react";
import { checkedChart, chartTool, documentComponent, documentDraftTool } from "../application/generative-ui";
import { Icon } from "./icons";
import { useNav } from "./ui";
import { useWorkspace } from "./workspace-data";
import type { ManagedConversation } from "./managed-conversation-adapter";
import { DocumentWorkspace } from "./documents";

/** Use the same maintained Markdown renderer inside and outside conversations. */
export function Markdown({text}:{text:string}) {
  return <TextMessagePartProvider text={text}><MarkdownText smooth={false}/></TextMessagePartProvider>;
}

function DocumentLink({ title, byline, markdown }: { title?: string; byline?: string; markdown?: string }) {
  const nav = useNav();
  const name = title || "Document";
  return (
    <button className="artifact-chip" onClick={() => nav.openPanel({ kind: "document", title: name, byline, markdown: markdown ?? "" })}>
      <span className="ic"><Icon n="doc" /></span>
      <span style={{ minWidth: 0 }}><b>{name}</b><small>Document{byline ? " · " + byline : ""}</small></span>
      <span className="go">Open</span>
    </button>
  );
}

/**
 * The vocabulary the owner's client renders: Assistant UI's default generative UI library, plus `Document`, which
 * opens beside the conversation. The names and schemas are the ones employees are given (`generative-ui.ts`).
 */
const NativeMap = styledGenerativeUILibrary.Map!;
const MapSummary = defaultGenerativeUILibrary.Map!.render;
const MapGraphic = NativeMap.render;

export const ownerComponentLibrary = {
  ...defaultGenerativeUILibrary,
  Diagram: styledGenerativeUILibrary.Diagram!,
  Map: { ...NativeMap, render: (props: React.ComponentProps<typeof MapGraphic>) => (
    <CollapsibleRoot>
      <MapSummary {...props}/>
      <CollapsibleTrigger className="chip-btn">Load map from OpenStreetMap</CollapsibleTrigger>
      <CollapsibleContent><MapGraphic {...props}/></CollapsibleContent>
    </CollapsibleRoot>
  ) },
  Document: { ...documentComponent, render: (props: { title?: string; byline?: string; markdown?: string }) => <DocumentLink {...props} /> },
} satisfies GenerativeUILibrary;

/**
 * A `prompt_user` action is the owner's answer, returned through Assistant UI's native human-tool result.
 * `present` actions use the separate owner-authorized routine bridge below; they never become tool results.
 */
export const promptAnswers: ActionRegistry = { dispatch: (action) => action, has: () => true };

const generative = new JSONGenerativeUI({ library: ownerComponentLibrary, actions: promptAnswers, imageOrigins: [] });

const promptUser = generative.promptUser();
const RenderPrompt = promptUser.render;

function OwnerPrompt(props: React.ComponentProps<NonNullable<typeof RenderPrompt>>) {
  const disabled = useAuiState((state) => state.thread.isDisabled);
  const closed = props.artifact === "prompt_closed";
  if (!RenderPrompt) return null;
  // Assistant UI derives a result-less tool's status from its message. OpenAI
  // can finish this call's arguments while the surrounding turn is still running.
  const status = closed || props.artifact === "prompt_ready" ? { type: "complete" as const } : props.status;
  if (!closed && !disabled) return <>
    <RenderPrompt {...props} status={status} />
    {(props.artifact === "prompt_pending" || props.artifact === "prompt_ready") && (
      <button className="chip-btn prompt-recovery" type="button"
        onClick={() => props.addResult("I couldn't use the form. Please ask me again in plain text before taking any action.")}>
        Ask again in chat
      </button>
    )}
  </>;
  return <fieldset className="closed-prompt" disabled>
    <RenderPrompt {...props} status={status} />
    {closed && <p className="form-note">This question has closed.</p>}
  </fieldset>;
}

const { catalog, components } = toSpecCatalog(ownerComponentLibrary, { imageOrigins: [] });
const widgets = createWidgetToolkit({
  execution: "backend", display: "standalone", widgetId: false, renderReport: false,
  widget: { opaqueOrigin: true, csp: { cdnOrigins: [], connectOrigins: [], frameOrigins: [], allowEval: false }, maxHeight: 720 },
  spec: createSpecToolkit(catalog, { components, toolResults: true }),
  extraTools: { render_chart: chartTool },
});
// Import the native frontend preview executor only. All other entries keep
// their existing backend ownership; reuse the same native widget registry.
const { toolkit: previewToolkit } = createWidgetToolkit({
  registry: widgets.registry, execution: "frontend", previewScreenshot: false,
  widget: { opaqueOrigin: true, csp: { cdnOrigins: [], connectOrigins: [], frameOrigins: [], allowEval: false }, maxHeight: 720 },
});
const nativePresentEntry = generative.present({ display: "standalone" });
type PresentProps = React.ComponentProps<NonNullable<typeof nativePresentEntry.render>>;
type RoutineActionResult =
  | { status: "added"; name: string; routineId?: string }
  | { status: "dismissed"; name?: string };
type RoutineAction = { type: string; [key: string]: unknown };
type RoutineProposal =
  | { type: "periodic"; name: string; expression: string; timezone: string; instructions: string }
  | { type: "once"; name: string; run_at: number; instructions: string };
type RoutineRequest = (path: string, init: RequestInit & { json?: unknown }) => Promise<unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRoutineProposal(value: unknown): RoutineProposal | null {
  if (!isRecord(value)) return null;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const instructions = typeof value.instructions === "string" ? value.instructions.trim() : "";
  if (!name || !instructions) return null;
  if (value.type === "periodic") {
    const expression = typeof value.expression === "string" ? value.expression.trim() : "";
    const timezone = typeof value.timezone === "string" ? value.timezone.trim() : "";
    return expression && timezone ? { type: "periodic", name, expression, timezone, instructions } : null;
  }
  if (value.type === "once") {
    const run_at = value.run_at;
    return typeof run_at === "number" && Number.isSafeInteger(run_at) && run_at > 0
      ? { type: "once", name, run_at, instructions } : null;
  }
  return null;
}

/** Stable per native present call and proposal: a retry/reload reuses the existing routine receipt. */
async function routineRequestId(employeeId: string, toolCallId: string, proposal: RoutineProposal) {
  const material = JSON.stringify(["aicafe:routine-add:v1", employeeId, toolCallId, proposal]);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  const bytes = Array.from(new Uint8Array(digest).slice(0, 16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The only custom bridge: Add calls the existing owner-authorized native routine endpoint. */
export async function dispatchRoutineProposalAction(
  options: {
    employeeId: string;
    toolCallId: string;
    request: RoutineRequest;
    record: (action: RoutineAction) => Promise<void>;
    complete: (result: RoutineActionResult) => void;
  },
  action: RoutineAction,
) {
  if (action.type === "routine_dismiss") {
    const name = typeof action.routineName === "string" ? action.routineName : undefined;
    await options.record({ type: "routine_dismiss", ...(name ? { routineName: name } : {}), toolCallId: options.toolCallId });
    options.complete({ status: "dismissed", ...(name ? { name } : {}) });
    return;
  }
  if (action.type !== "routine_add") return;
  if (!options.employeeId || !options.toolCallId) throw new Error("This routine proposal is not attached to an active employee conversation.");
  const proposal = parseRoutineProposal(action.routine);
  if (!proposal) throw new Error("The routine proposal is incomplete. Ask me to show it again.");
  const requestId = await routineRequestId(options.employeeId, options.toolCallId, proposal);
  const { instructions, ...schedule } = proposal;
  const created = await options.request(`/api/workforce/${encodeURIComponent(options.employeeId)}/routines`, {
    method: "POST",
    json: { requestId, instructions, ...schedule },
  });
  const routineId = isRecord(created) && typeof created.id === "string" ? created.id : undefined;
  // Store only a small success receipt, not a second copy of the model's schedule/instructions.
  // A retry after a lost response derives the same request ID and reuses the native routine receipt.
  await options.record({ type: "routine_add", requestId, routineName: proposal.name, ...(routineId ? { routineId } : {}), toolCallId: options.toolCallId });
  options.complete({ status: "added", name: proposal.name, ...(routineId ? { routineId } : {}) });
}

function recordedRoutineAction(toolCallId: string, snapshots: ManagedConversation["widgetSnapshots"]): RoutineActionResult | null {
  const snapshot = snapshots?.find((item) => item.toolCallId === toolCallId);
  const payload = snapshot?.interaction.payload;
  if (payload?.type === "routine_add") {
    return { status: "added", name: typeof payload.routineName === "string" ? payload.routineName : "the routine",
      ...(typeof payload.routineId === "string" ? { routineId: payload.routineId } : {}) };
  }
  if (payload?.type === "routine_dismiss") {
    return { status: "dismissed", ...(typeof payload.routineName === "string" ? { name: payload.routineName } : {}) };
  }
  return null;
}

const NativePresent = nativePresentEntry.render!;

/** Inject the current authorized workspace transport into Assistant UI's native present dispatch context. */
function PresentWithOwnerActions(props: PresentProps) {
  const data = useWorkspace();
  const employeeId = useAuiState((state) => {
    const value = state.threadListItem.custom?.employeeId;
    return typeof value === "string" ? value : undefined;
  });
  const employee = data.employees.find((item) => item.id === employeeId);
  const managed = useAuiState((state) => state.thread.extras) as ManagedConversation | undefined;
  const recorded = recordedRoutineAction(props.toolCallId, managed?.widgetSnapshots ?? null);
  const [localHandled, setLocalHandled] = useState<RoutineActionResult | null>(null);
  const handled = recorded ?? localHandled;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const busyRef = useRef(false);
  const interactionRecorder = (props as unknown as {
    unstable_recordInteraction?: (interaction: { type: "action"; payload: unknown }) => Promise<void>;
  }).unstable_recordInteraction;
  const record = useCallback(async (action: RoutineAction) => {
    if (!interactionRecorder) throw new Error("The native interaction channel is unavailable. Reopen the conversation and retry.");
    await interactionRecorder({ type: "action", payload: { ...action, toolCallId: props.toolCallId } });
  }, [interactionRecorder, props.toolCallId]);
  const complete = useCallback((result: RoutineActionResult) => setLocalHandled(result), []);
  const dispatch = useCallback((action: RoutineAction) => {
    if (handled || busyRef.current || props.status.type !== "complete") return;
    if (action.type !== "routine_add" && action.type !== "routine_dismiss") return;
    if (action.type === "routine_add" && (!employeeId || !props.toolCallId)) {
      setFailure("This proposal is no longer attached to an employee conversation. Reopen it before adding.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    void dispatchRoutineProposalAction({
      employeeId: employeeId ?? "",
      toolCallId: props.toolCallId,
      request: data.request,
      record,
      complete,
    }, action).then(() => {
      if (action.type === "routine_add") void data.refresh().catch(() => {});
    }).catch((error: unknown) => {
      setFailure(error instanceof Error ? error.message : "The routine action could not be saved. Try again.");
    }).finally(() => {
      busyRef.current = false;
      setBusy(false);
    });
  }, [complete, data.refresh, data.request, employeeId, handled, props.status.type, props.toolCallId, record]);

  const artifact = props.artifact;
  if (props.toolCallId.startsWith("a2ui:") || (isRecord(artifact) && Array.isArray(artifact.a2ui))) {
    return <NativePresent {...props} />;
  }
  if (handled?.status === "dismissed") {
    return <div data-aui="root"><p role="status">Dismissed{handled.name ? ": " + handled.name : "."}</p></div>;
  }
  if (handled?.status === "added") {
    return <div data-aui="root"><p role="status">Added “{handled.name}” to {employee?.name ? employee.name + "'s" : "the employee's"} routines.</p></div>;
  }
  return (
    <div data-aui="root">
      {failure && <p role="alert">{failure}</p>}
      {busy && <p role="status">Saving…</p>}
      {renderGenerativeUI(props.args, ownerComponentLibrary, {
        status: props.status.type === "complete" ? "done" : "streaming",
        imageOrigins: [],
        ...(props.status.type === "complete" ? { dispatch } : {}),
      })}
    </div>
  );
}

const presentEntry = { ...nativePresentEntry, render: PresentWithOwnerActions };
class ChartBoundary extends Component<{children:ReactNode},{failed:boolean}> {
  state = {failed:false};
  static getDerivedStateFromError() { return {failed:true}; }
  render() { return this.state.failed ? <p role="status">This chart could not be drawn. The conversation and its data remain available.</p> : this.props.children; }
}

function ChartSurface({spec:input}:{spec:unknown}) {
  let spec;
  try { spec = checkedChart(input); } catch { return <p role="status">This chart specification is incomplete or invalid.</p>; }
  return <div className="diagrammatic-chart"><ChartBoundary key={JSON.stringify(spec)}><Chart spec={spec}/></ChartBoundary></div>;
}
const chartEntry = {
  ...widgets.toolkit.render_chart,
  display: "standalone" as const,
  render: (props: PresentProps) => <ChartSurface spec={props.args.spec}/>,
};

function ComputerActivityLink() {
  const id = useAuiState(s => s.threadListItem.remoteId);
  const { openPanel } = useNav();
  return <button type="button" className="chip-btn" disabled={!id} onClick={() => { if (id) openPanel({ kind: "computer", conversationId: id }); }}><Monitor size={16} />View computer activity</button>;
}

/** Assistant UI's backend and generative UI renderers, registered once by native tool name. */
export const generativeToolkit = defineToolkit({
  // Presented UI is an answer in its own right, so it renders on its own surface, not inside the working steps.
  ...widgets.toolkit,
  preview_widget: previewToolkit.preview_widget!,
  document_draft: unstable_interactableTool({
    description:documentDraftTool.description,
    stateSchema:documentComponent.properties,
    render:({state,setState,version,streaming}) => {
      const readOnly=streaming || (version ? !version.isLatest : false);
      const shown=readOnly && version ? version.state : state;
      return <div>
        <DocumentWorkspace title={shown.title??"Document"} byline={shown.byline} markdown={shown.markdown??""} readOnly={readOnly}
          {...(!readOnly ? {onDraftChange:(markdown:string)=>setState(previous=>({...previous,markdown}))} : {})}/>
        {version && !version.isLatest && <button className="chip-btn" onClick={version.restore}>Restore this version</button>}
      </div>;
    },
  }),
  computer_use_call: { type: "backend", render: ComputerActivityLink },
  render_chart: chartEntry,
  present: presentEntry,
  prompt_user: { ...promptUser, render: OwnerPrompt },
});
