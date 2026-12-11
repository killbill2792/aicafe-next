"use client";

import { TextMessagePartProvider, defineToolkit, unstable_interactableTool, useAuiState } from "@assistant-ui/react";
import { Component, type ReactNode } from "react";
import { Chart } from "diagrammatic/spec";
import { CalendarClock, Mail, Monitor } from "lucide-react";
import { ApprovalCard } from "./assistant-ui/elements/approval-card";
import { MarkdownText } from "./assistant-ui/elements/markdown-text";
import { ToolFallback } from "./assistant-ui/elements/tool-fallback.aui";
import { toolLabel } from "./tool-labels";
import { styledGenerativeUILibrary } from "./assistant-ui/elements/generative-ui";
import { CollapsibleRoot, CollapsibleTrigger, CollapsibleContent } from "./assistant-ui/elements/collapsible-root";
import { toSpecCatalog } from "@assistant-ui/generative-ui/spec";
import { createWidgetToolkit } from "generative-frame/assistant-ui";
import { createSpecToolkit } from "generative-frame/spec/assistant-ui";
import {
  JSONGenerativeUI, defaultGenerativeUILibrary, type ActionRegistry, type GenerativeUILibrary,
} from "@assistant-ui/generative-ui/react";
import { checkedChart, chartTool, documentComponent, documentDraftTool } from "../application/generative-ui";
import { Icon } from "./icons";
import { useNav } from "./ui";
import { describeSchedule } from "./workspace-data";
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
const NativeChart = defaultGenerativeUILibrary.Chart!;
const ChartGraphic = NativeChart.render;

// Do not let an incomplete native chart silently become a different chart type.
// Keep the supplied values readable without inventing a visualization or schema.
function NativeChartSurface(props: React.ComponentProps<typeof ChartGraphic>) {
  if (NativeChart.properties.safeParse(props).success) return <ChartGraphic {...props}/>;
  const data = props as unknown as Record<string, unknown>;
  const pointRows = (input: unknown): ReactNode => Array.isArray(input) ? input.map((point, index) => {
    if (!point || typeof point !== "object") return null;
    const p = point as Record<string, unknown>;
    return typeof p.value === "number" || typeof p.value === "string"
      ? <li key={index}>{typeof p.label === "string" ? `${p.label}: ` : ""}{p.value}</li> : null;
  }) : null;
  return <div><p role="status">Chart specification is incomplete or invalid. Supplied values:</p>
    <ul>{pointRows(data.data)}</ul>
    {Array.isArray(data.series) && data.series.map((entry, index) => {
      if (!entry || typeof entry !== "object") return null;
      const series = entry as Record<string, unknown>;
      return <div key={index}>{typeof series.name === "string" && <b>{series.name}</b>}<ul>{pointRows(series.data)}</ul></div>;
    })}
  </div>;
}

export const ownerComponentLibrary = {
  ...defaultGenerativeUILibrary,
  Chart: { ...NativeChart, render: NativeChartSurface },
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

/** A `present` UI creates no tool result, so its actions return nothing to anyone. */
export const ownerAnswers: ActionRegistry = { dispatch: (action) => action, has: () => true };

const generative = new JSONGenerativeUI({ library: ownerComponentLibrary, actions: ownerAnswers, imageOrigins: [] });


/** Whatever waits on the owner is a card in the conversation itself, never a step inside the
 * working-steps group: the owner should not have to open a tool to see a question, an approval
 * or what they answered (docs/owner-requests.md). It stays in place, answered, after the turn. */
export function OwnerRequestCard({ title, children }: { title: string; children: ReactNode }) {
  return <section className="owner-request" aria-label={title}>
    <header className="owner-request-head"><span>{title}</span></header>
    {children}
  </section>;
}

/** Any native approval or question uses Assistant UI's own approval controls, on a card. While it waits it is the
 * owner's to answer, even as the employee keeps working, so its controls stay live (docs/owner-requests.md). */
export function OwnerApproval(props: React.ComponentProps<import("@assistant-ui/react").ToolCallMessagePartComponent> & { title?: string; children?: ReactNode }) {
  const label = toolLabel(props.toolName);
  const waiting = !!props.approval && props.approval.approved === undefined && props.approval.resolution === undefined;
  return <OwnerRequestCard title={props.title ?? (label === toolLabel(undefined) ? toolLabel("approval") : label)}>
    {props.children}
    <ToolFallback.Approval addResult={props.addResult} resume={props.resume} interrupt={props.interrupt}
      approval={props.approval} respondToApproval={props.respondToApproval}
      status={waiting ? { type: "requires-action", reason: "tool-calls" } : props.status} />
  </OwnerRequestCard>;
}

/** An employee's question: Assistant UI's question card (each question, its choices, a typed answer, Send and
 * Dismiss), and once settled its receipt with what the owner answered. */
const OwnerQuestion: import("@assistant-ui/react").ToolCallMessagePartComponent = (props) =>
  <OwnerApproval {...props} title="Question for you" />;

/** The routine's schedule in words, with its time zone, such as "Mondays at 8:00 AM PST". */
function routineSchedule(expression?: string, timezone?: string) {
  const when = expression ? describeSchedule({ type: "periodic", expression }) : "";
  let zone = "";
  try {
    zone = timezone ? new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "short" }).formatToParts(new Date())
      .find(part => part.type === "timeZoneName")?.value ?? timezone : "";
  } catch { zone = timezone ?? ""; }
  return [when, zone].filter(Boolean).join(" ");
}

/** A routine request: one compact card with the routine's name and schedule, and Add or Dismiss. Answered, the
 * same card says what happened to it. Its instructions are the employee's, not the owner's to read here. */
const RoutineRequest: import("@assistant-ui/react").ToolCallMessagePartComponent = ({ args, result, approval, respondToApproval }) => {
  const input = (args ?? {}) as { schedule?: Record<string, unknown> } & Record<string, unknown>;
  const schedule = (input.schedule ?? input) as { name?: unknown; expression?: unknown; timezone?: unknown };
  const output = (typeof result === "string" ? (() => { try { return JSON.parse(result); } catch { return undefined; } })() : result) as
    { status?: string; reason?: string } | null | undefined;
  const waiting = !!approval && approval.approved === undefined && approval.resolution === undefined;
  const [state, label] = waiting ? ["request", undefined] as const
    : output?.status === "created" ? ["done", "Added"] as const
    : output?.status === "declined" || approval?.approved === false ? ["denied", "Dismissed"] as const
    : output?.status === "rejected" ? ["denied", "Not added" + (output.reason ? ": " + output.reason : "")] as const
    : approval?.approved ? ["running", "Adding"] as const
    : ["denied", "Closed"] as const;
  return <div className="aui-kit owner-routine">
    <ApprovalCard state={state} title={typeof schedule.name === "string" ? schedule.name : "Routine"}
      subtitle={routineSchedule(typeof schedule.expression === "string" ? schedule.expression : undefined,
        typeof schedule.timezone === "string" ? schedule.timezone : undefined) || "Recurring routine"}
      icon={<CalendarClock size={16} />} allowOnceLabel="Add routine" denyLabel="Dismiss" statusLabel={label}
      onAllowOnce={waiting ? () => void respondToApproval({ approved: true }) : undefined}
      onDeny={waiting ? () => void respondToApproval({ approved: false }) : undefined} />
  </div>;
};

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
const presentEntry = generative.present({ display: "standalone" });
type PresentProps = React.ComponentProps<NonNullable<typeof presentEntry.render>>;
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

function CoworkerMessageReceipt(props:PresentProps) {
  const {args,artifact,status,approval}=props;
  const receipt=artifact&&typeof artifact==="object"&&"colleague" in artifact
    ? artifact.colleague as {senderName:string;recipientName:string;message:string;status:string;replyTo?:string} : undefined;
  // A named toolkit renderer takes precedence over Assistant UI's fallback.
  // Never replace its native approval controls with a delivery receipt.
  const waiting=status.type==="requires-action" || (!!approval && approval.approved===undefined && approval.resolution===undefined);
  // While it waits on the owner it is the owner's card, with the message to be sent; a failed call stays a step.
  if (waiting) return <OwnerApproval {...props}>{typeof args.message==="string"&&<p className="whitespace-pre-wrap wrap-break-word">{args.message}</p>}</OwnerApproval>;
  if (!receipt && (props.isError || status.type==="incomplete")) return <ToolFallback {...props}/>;
  const labels:Record<string,string>={queued:"Queued · not sent",submitted:"Submitted · delivery not confirmed",delivered:"Delivered",rejected:"Not delivered",uncertain:"Delivery unconfirmed",replied:"Reply received"};
  return <>{approval && <OwnerApproval {...props}/>}<div className="rich p-3" aria-label="Colleague communication">
    <p className="text-sm font-medium">{receipt?receipt.senderName+" to "+receipt.recipientName:"Message to a colleague"}</p>
    <p className="text-muted-foreground text-xs" role="status">{receipt?labels[receipt.status]??"Delivery unconfirmed":status.type==="running"?"Sending…":"Delivery unconfirmed"}{receipt?.replyTo?" · Reply":""}</p>
    {typeof (receipt?.message??args.message)==="string"&&<p className="whitespace-pre-wrap wrap-break-word">{String(receipt?.message??args.message)}</p>}
  </div></>;
}

function ComputerActivityLink() {
  const id = useAuiState(s => s.threadListItem.remoteId);
  const { openPanel } = useNav();
  return <button type="button" className="chip-btn" disabled={!id} onClick={() => { if (id) openPanel({ kind: "computer", conversationId: id }); }}><Monitor size={16} />View computer activity</button>;
}

/** A Gmail draft, shown with the upstream approval card. Google's Gmail server drafts but never sends, so the
 * card's next step is the owner's: open it in Gmail and send it there. */
/** An HTML-only draft read as text with the browser's own inert parser (nothing in it runs or renders);
 * the text is shown as React text. Block ends become line breaks. */
function htmlText(html: string) {
  if (typeof DOMParser === "undefined") return undefined;
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, template").forEach(node => node.remove());
  doc.querySelectorAll("br").forEach(node => node.replaceWith("\n"));
  doc.querySelectorAll("p, div, li, tr, h1, h2, h3, h4, h5, h6").forEach(node => node.append("\n"));
  return (doc.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

const EmailDraft: import("@assistant-ui/react").ToolCallMessagePartComponent = ({ toolName, args, result, artifact, approval, respondToApproval, isError }) => {
  const draft = (args ?? {}) as { draftId?: string; to?: string[]; cc?: string[]; bcc?: string[]; subject?: string; body?: string; htmlBody?: string; attachments?: { filename?: string | null }[] };
  // Google's update_draft merges: a non-empty field replaces the draft's, an omitted or empty one keeps it,
  // except attachments, which are replaced by what is sent. So an update shows only its changes to the named draft.
  const update = toolName.endsWith("/update_draft");
  // Only Google's saved draft confirms it: an accepted approval or a call without a result does not.
  // Saved history may not keep Gmail's reply, and with it any Gmail-side failure, so that stays unconfirmed.
  const saved = result && typeof result === "object" ? result as { id?: string; viewUrl?: string } : undefined;
  const waiting = !!approval && approval.approved === undefined && !approval.resolution;
  const list = (value?: string[]) => (value ?? []).join(", ");
  const body = draft.body || (draft.htmlBody ? htmlText(draft.htmlBody) : undefined);
  const files = (draft.attachments ?? []).map(file => file.filename ?? "file").join(", ");
  const fields = [["To", list(draft.to)], ["Cc", list(draft.cc)], ["Bcc", list(draft.bcc)]] as [string, string][];
  const details = [...(update && draft.subject ? [["Subject", draft.subject]] : []), ...fields,
    ["Attached", update && !files ? "Existing attachments are removed" : files],
    ...(update ? [["Unchanged", [...(draft.subject ? [] : ["Subject"]), ...fields.filter(([, value]) => !value).map(([label]) => label),
      ...(body ? [] : ["Message"])].join(", ")]] : [])]
    .filter(([, value]) => value).map(([label, value]) => ({ label: label!, value: value! }));
  const [state, outcome] = waiting ? ["request", "Waiting for you"] as const
    : approval?.approved === false ? ["denied", "Discarded"] as const
    : isError ? ["denied", "Not saved"] as const
    : saved?.id || saved?.viewUrl ? ["done", "Saved to Gmail drafts"] as const
    : result === undefined && artifact !== "native_result_unavailable" ? ["running", "Saving"] as const
    // Saved history did not keep Gmail's reply: the card states nothing it cannot know and offers the next step.
    : ["request", undefined] as const;
  return <><div className="aui-kit email-draft">
    <ApprovalCard state={state} title={update ? "Changes to a Gmail draft" : draft.subject || "(no subject)"}
      subtitle={update ? `Draft ${draft.draftId ?? "(not named)"}` : "Email draft"} details={details}
      description={body} icon={<Mail size={16} />}
      allowOnceLabel={update ? "Save changes to the draft" : "Save to Gmail drafts"} denyLabel="Discard" statusLabel={outcome && outcome + "."}
      onAllowOnce={waiting ? () => void respondToApproval({ approved: true }) : undefined}
      onDeny={waiting ? () => void respondToApproval({ approved: false }) : undefined} />
  </div>
  {/* Sending is the owner's next step, so it stays in view when the card folds. */}
  {saved?.viewUrl?.startsWith("https://mail.google.com/") &&
    <a className="chip-btn email-open" href={saved.viewUrl} target="_blank" rel="noreferrer">Open in Gmail to send</a>}
  {!saved && artifact === "native_result_unavailable" && !isError && approval?.approved !== false &&
    <a className="chip-btn email-open" href="https://mail.google.com/mail/u/0/#drafts" target="_blank" rel="noreferrer">Open in Gmail to send</a>}
  </>;
};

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
  message_coworker: {type:"backend",display:"standalone",render:CoworkerMessageReceipt},
  render_chart: chartEntry,
  present: presentEntry,
  prompt_user: { type: "backend", display: "standalone", render: OwnerQuestion },
  request_routine: { type: "backend", display: "standalone", render: RoutineRequest },
  "google_gmail/create_draft": { type: "backend", display: "standalone", render: EmailDraft },
  "google_gmail/update_draft": { type: "backend", display: "standalone", render: EmailDraft },
});
