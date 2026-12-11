"use client";

import { TextMessagePartProvider, defineToolkit, unstable_interactableTool, useAuiState } from "@assistant-ui/react";
import { Component, useState, type ReactNode } from "react";
import { Chart } from "diagrammatic/spec";
import { CalendarClock, CheckIcon, ChevronDownIcon, Mail, MinusIcon, Monitor, XIcon } from "lucide-react";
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
import { promptContext, promptQuestions } from "../application/conversation-contract";
import { Icon } from "./icons";
import { useNav } from "./ui";
import { describeSchedule } from "./workspace-data";
import { DocumentWorkspace } from "./documents";
import { useConversationEmployee } from "./conversation-runtime";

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


type ToolPart = React.ComponentProps<import("@assistant-ui/react").ToolCallMessagePartComponent>;
type Settled = { outcome: "done" | "refused" | "closed"; line: string };
const settledIcon = { done: CheckIcon, refused: XIcon, closed: MinusIcon };

/** Whatever waits on the owner is one card in the conversation itself, never a step inside the working-steps
 * group (docs/owner-requests.md). Open, it reads top to bottom: who is asking, then the request. Settled, it folds
 * to one line saying what happened, which opens to the full card; `after` (a next step) stays in view. */
export function OwnerCard({ ask, settled, after, children }: { ask: string; settled?: Settled | undefined; after?: ReactNode; children: ReactNode }) {
  const employee = useConversationEmployee();
  if (!settled) return <section className="owner-request" aria-label={ask}>
    <p className="owner-ask">{employee ? employee.name + " " + ask : ask[0]!.toUpperCase() + ask.slice(1)}</p>
    {children}
  </section>;
  const Mark = settledIcon[settled.outcome];
  return <><CollapsibleRoot className="owner-request owner-settled" data-outcome={settled.outcome}>
    <CollapsibleTrigger className="owner-line">
      <Mark aria-hidden size={14} className="owner-line-mark" /><span className="owner-line-text">{settled.line}</span>
      <ChevronDownIcon aria-hidden size={14} className="owner-line-chevron" />
    </CollapsibleTrigger>
    <CollapsibleContent className="owner-settled-body">{children}</CollapsibleContent>
  </CollapsibleRoot>{after}</>;
}

/** What a question is about and the facts to decide it, as label and value rows. */
export function PromptContext({ args }: { args: unknown }) {
  const { title, details } = promptContext(args);
  return <>
    {title && <p className="owner-title">{title}</p>}
    {details.length > 0 && <dl className="owner-details">
      {details.map((row, index) => <div key={row.label + index}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
    </dl>}
  </>;
}

/** An approval card inside an owner card is that card's content, not a second card (Tailwind utilities, merged by `cn`). */
const inCard = "max-w-none gap-2 rounded-none border-0 bg-transparent p-0 dark:bg-transparent";

/** An owner response in flight: its controls lock while it is sent, and a failed send says so and unlocks them. */
function useOwnerResponse(respondToApproval: ToolPart["respondToApproval"]) {
  const [sending, setSending] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  const respond = (approved: boolean) => {
    setSending(approved); setFailed(false);
    respondToApproval({ approved }).then(() => undefined, () => { setSending(undefined); setFailed(true); });
  };
  return { sending, respond, error: failed ? <p role="alert" className="owner-error">That wasn&apos;t sent. Try again.</p> : null };
}

/** The one-line record of a settled native approval or question. */
function approvalSettled(approval: ToolPart["approval"], subject: string, answer?: string): Settled | undefined {
  if (!approval || (approval.approved === undefined && approval.resolution === undefined)) return undefined;
  if (approval.resolution !== undefined) return { outcome: "closed", line: "Closed without an answer · " + subject };
  if (!approval.approved) return { outcome: "refused", line: "Dismissed · " + subject };
  return { outcome: "done", line: [subject, answer].filter(Boolean).join(" · ") };
}

/** Any native approval uses Assistant UI's own approval controls, on an owner card. While it waits it is the
 * owner's to answer, even as the employee keeps working, so its controls stay live (docs/owner-requests.md). */
export function OwnerApproval(props: ToolPart & { children?: ReactNode }) {
  const label = toolLabel(props.toolName);
  const subject = label === toolLabel(undefined) ? toolLabel("approval") : label;
  const waiting = !!props.approval && props.approval.approved === undefined && props.approval.resolution === undefined;
  const settled = approvalSettled(props.approval, subject, props.approval?.approved ? "Approved" : undefined);
  return <OwnerCard ask="needs your approval" settled={settled}>
    <p className="owner-title">{subject}</p>
    {props.children}
    <ToolFallback.Approval addResult={props.addResult} resume={props.resume} interrupt={props.interrupt}
      approval={props.approval} respondToApproval={props.respondToApproval}
      status={waiting ? { type: "requires-action", reason: "tool-calls" } : props.status} />
  </OwnerCard>;
}

/** An employee's question: its title and facts, then Assistant UI's question card (each question, its choices,
 * one typed answer, Send and Dismiss). Answered, it folds to the question and what the owner said. */
const OwnerQuestion: import("@assistant-ui/react").ToolCallMessagePartComponent = (props) => {
  const questions = promptQuestions(props.args);
  const subject = promptContext(props.args).title ?? questions[0]?.prompt ?? "A question";
  const said = questions.flatMap(question => {
    const answer = props.approval?.answers?.[question.id];
    return [...(answer?.optionIds ?? []).map(id => question.options?.find(option => option.id === id)?.label ?? id),
      ...(answer?.text?.trim() ? [answer.text.trim()] : [])];
  }).join(", ");
  const waiting = !!props.approval && props.approval.approved === undefined && props.approval.resolution === undefined;
  return <OwnerCard ask="needs your answer" settled={approvalSettled(props.approval, subject, said || "Answered")}>
    <PromptContext args={props.args} />
    <ToolFallback.Approval addResult={props.addResult} resume={props.resume} interrupt={props.interrupt}
      approval={props.approval} respondToApproval={props.respondToApproval}
      status={waiting ? { type: "requires-action", reason: "tool-calls" } : props.status} />
  </OwnerCard>;
};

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

/** A routine request: the routine's name and schedule, and Add or Dismiss. Settled, it folds to one line with
 * what happened to it. Its instructions are the employee's, not the owner's to read here. */
const RoutineRequest: import("@assistant-ui/react").ToolCallMessagePartComponent = ({ args, result, approval, respondToApproval }) => {
  const input = (args ?? {}) as { schedule?: Record<string, unknown> } & Record<string, unknown>;
  const schedule = (input.schedule ?? input) as { name?: unknown; expression?: unknown; timezone?: unknown };
  const output = (typeof result === "string" ? (() => { try { return JSON.parse(result); } catch { return undefined; } })() : result) as
    { status?: string; reason?: string } | null | undefined;
  const { sending, respond, error } = useOwnerResponse(respondToApproval);
  const name = typeof schedule.name === "string" ? schedule.name : "Routine";
  const when = routineSchedule(typeof schedule.expression === "string" ? schedule.expression : undefined,
    typeof schedule.timezone === "string" ? schedule.timezone : undefined) || "Recurring routine";
  const waiting = !!approval && approval.approved === undefined && approval.resolution === undefined;
  const settled: Settled | undefined = waiting ? undefined
    : output?.status === "created" ? { outcome: "done", line: `Routine added · ${name} · ${when}` }
    : output?.status === "declined" || approval?.approved === false ? { outcome: "refused", line: "Routine dismissed · " + name }
    : output?.status === "rejected" ? { outcome: "refused", line: "Routine not added · " + name + (output.reason ? " · " + output.reason : "") }
    : approval?.approved ? undefined
    : { outcome: "closed", line: "Routine closed without a decision · " + name };
  const state = waiting && sending === undefined ? "request" : !settled ? "running" : settled.outcome === "done" ? "done" : "denied";
  return <OwnerCard ask="wants to add a routine" settled={settled}>
    <div className="aui-kit owner-routine">
      <ApprovalCard className={inCard} state={state} title={name} subtitle={when} icon={<CalendarClock size={16} />}
        allowOnceLabel="Add routine" denyLabel="Dismiss"
        statusLabel={settled ? settled.line.split(" · ")[0] : sending === false ? "Dismissing" : "Adding"}
        onAllowOnce={waiting ? () => respond(true) : undefined} onDeny={waiting ? () => respond(false) : undefined} />
    </div>
    {error}
  </OwnerCard>;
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
  const { sending, respond, error } = useOwnerResponse(respondToApproval);
  const list = (value?: string[]) => (value ?? []).join(", ");
  const body = draft.body || (draft.htmlBody ? htmlText(draft.htmlBody) : undefined);
  const files = (draft.attachments ?? []).map(file => file.filename ?? "file").join(", ");
  const fields = [["To", list(draft.to)], ["Cc", list(draft.cc)], ["Bcc", list(draft.bcc)]] as [string, string][];
  const details = [...(update && draft.subject ? [["Subject", draft.subject]] : []), ...fields,
    ["Attached", update && !files ? "Existing attachments are removed" : files],
    ...(update ? [["Unchanged", [...(draft.subject ? [] : ["Subject"]), ...fields.filter(([, value]) => !value).map(([label]) => label),
      ...(body ? [] : ["Message"])].join(", ")]] : [])]
    .filter(([, value]) => value).map(([label, value]) => ({ label: label!, value: value! }));
  const title = update ? "Changes to a Gmail draft" : draft.subject || "(no subject)";
  const confirmed = !!(saved?.id || saved?.viewUrl);
  // Finished without Google's saved draft: nothing confirms it was saved.
  const unconfirmed = !waiting && !isError && approval?.approved !== false && !confirmed
    && (result !== undefined || artifact === "native_result_unavailable");
  const settled: Settled | undefined = waiting || (result === undefined && !unconfirmed && approval?.approved !== false && !isError) ? undefined
    : approval?.approved === false ? { outcome: "refused", line: "Gmail draft discarded · " + title }
    : isError ? { outcome: "refused", line: "Not saved to Gmail · " + title }
    // Saved history may drop Gmail's reply, and with it a Gmail-side failure: say so rather than claim it saved.
    : unconfirmed ? { outcome: "closed", line: "Gmail draft · " + title + " · check your Gmail drafts" }
    : { outcome: "done", line: "Saved to Gmail drafts · " + title };
  const state = waiting && sending === undefined ? "request" : !settled ? "running"
    : settled.outcome === "done" ? "done" : settled.outcome === "closed" ? "request" : "denied";
  // Sending is the owner's next step, so it stays in view when the card folds.
  const open = saved?.viewUrl?.startsWith("https://mail.google.com/") ? saved.viewUrl
    : unconfirmed ? "https://mail.google.com/mail/u/0/#drafts" : undefined;
  return <OwnerCard ask={waiting ? "wants to save an email draft" : "drafted an email"} settled={settled}
    after={open && <a className="chip-btn email-open" href={open} target="_blank" rel="noreferrer">{unconfirmed ? "Check Gmail drafts" : "Open in Gmail to send"}</a>}>
    <div className="aui-kit email-draft">
      <ApprovalCard className={inCard} state={state} title={title}
        subtitle={update ? `Draft ${draft.draftId ?? "(not named)"}` : "Email draft"} details={details}
        description={body} icon={<Mail size={16} />}
        allowOnceLabel={update ? "Save changes to the draft" : "Save to Gmail drafts"} denyLabel="Discard"
        statusLabel={settled ? settled.line.split(" · ")[0] : sending === false ? "Discarding" : "Saving"}
        onAllowOnce={waiting ? () => respond(true) : undefined} onDeny={waiting ? () => respond(false) : undefined} />
    </div>
    {error}
  </OwnerCard>;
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
