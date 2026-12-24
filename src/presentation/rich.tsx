"use client";

import { TextMessagePartProvider, defineToolkit, unstable_interactableTool, useAuiState } from "@assistant-ui/react";
import { Component, useEffect, useState, type ReactNode } from "react";
import { Chart } from "diagrammatic/spec";
import { Camera, ShieldCheck, CalendarClock, CheckIcon, ChevronDownIcon, Mail, MinusIcon, XIcon } from "lucide-react";
import { CoworkerCard, CoworkerExchange, type CoworkerReceipt } from "./assistant-ui/elements/coworker-card";
import { ApprovalCard } from "./assistant-ui/elements/approval-card";
import { ComputerPart, DesktopHandoff } from "./live-browser";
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
import { emailPurpose, approvedText, ownerSaid, onlyPlan, planChoice, promptContext, promptQuestions } from "../application/conversation-contract";
import { Icon } from "./icons";
import { useNav } from "./ui";
import { namesPlan, planRows, workspaceEndpoints, type GoogleConnectionSummary, type ReviewEntry } from "../application/workspace-contract";
import { describeSchedule, useAccount, useWorkspace } from "./workspace-data";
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
  // The library prints Markdown source as-is unless the app supplies a renderer; use the conversation's own.
  Markdown: { ...defaultGenerativeUILibrary.Markdown!, render: ({ value }: { value?: unknown }) =>
    <div data-aui="markdown"><Markdown text={typeof value === "string" ? value : ""}/></div> },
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

/** One of the café's own pictures, opened with the owner's sign-in. */
function CafePicture({ imageId, alt }: { imageId: string; alt: string }) {
  const account = useAccount();
  const [src, setSrc] = useState<string>();
  const [type, setType] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    setFailed(false);
    account.fetch("/api/workforce/images/" + encodeURIComponent(imageId), { signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error(); return response.blob(); })
      .then(blob => { url = URL.createObjectURL(blob); setType(blob.type); setSrc(url); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [account, imageId, attempt]);
  return <figure className="rich cafe-image">
    {src ? <img src={src} alt={alt}/> : failed
      ? <p className="p-3" role="alert">This picture could not be loaded.{" "}
          <button type="button" className="chip-btn" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>
      : <p className="p-3" role="status">Loading the picture…</p>}
    {src && <figcaption><a href={src} download={"cafe-" + imageId + (type === "image/png" ? ".png" : ".jpg")}>Download</a></figcaption>}
  </figure>;
}

/** One plan in the owner's words, the same in a conversation, on Home and in Work: its goal, what the café does, and what
 * the employee does next or found. */
export function PlanFacts({ plan }: { plan: ReviewEntry }) {
  return <>
    <dl className="owner-details plan-facts">
      {planRows(plan).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    {plan.image && <div className="plan-picture"><CafePicture imageId={plan.image} alt="The picture for this plan"/></div>}
  </>;
}

/** The saved plans a question's choices accept, read as the Work page reads them, so the owner sees what they accept
 * whatever words the employee used. The answer controls wait for them. */
function SavedPlans({ refs, children }: { refs: { id: string; revision: number }[]; children: ReactNode }) {
  const { request } = useWorkspace();
  const [read, setRead] = useState<{ plans: ReviewEntry[]; timeZone: string } | "failed">();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setRead(undefined);
    request<{ plans: ReviewEntry[]; timeZone: string }>(workspaceEndpoints.reviewBrief + refs.map(ref => "&plan=" + ref.id).join(""), { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setRead(data); })
      .catch(() => { if (!controller.signal.aborted) setRead("failed"); });
    return () => controller.abort();
  // The refs are this card's own and its key.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, attempt]);
  if (!read) return <p role="status" className="foot">Loading the saved plan…</p>;
  if (read === "failed") return <p role="alert" className="owner-error">The saved plan could not be loaded.{" "}
    <button type="button" className="chip-btn" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>;
  return <>
    {refs.map(ref => {
      const plan = read.plans.find(entry => namesPlan(entry, ref));
      if (!plan) return <p key={ref.id} role="alert" className="owner-error">This plan has changed since you were asked, so it can no longer be accepted here.</p>;
      if (plan.state === "Dates have passed") return <p key={ref.id} role="alert" className="owner-error">The dates of this plan have passed. Choose new dates in Work.</p>;
      return <PlanFacts key={ref.id} plan={plan} />;
    })}
    {children}
  </>;
}

/** What a question is about and the facts to decide it, as label and value rows, then its answer controls. */
export function PromptContext({ args, settled, children }: { args: unknown; settled?: boolean; children: ReactNode }) {
  const { title, details } = promptContext(args);
  // A yes and a no can name the same plan.
  const refs = settled ? [] : [...new Map(promptQuestions(args).flatMap(question => (question.options ?? []).flatMap(({ proposal }) =>
    proposal ? [[proposal.id + proposal.revision, { id: proposal.id, revision: proposal.revision }] as const] : []))).values()];
  // A saved plan says what is being agreed to, so the employee's own summary of it is left out only when nothing else is asked.
  return <>
    {title && <p className="owner-title">{title}</p>}
    {(settled || !onlyPlan(args)) && details.length > 0 && <dl className="owner-details">
      {details.map((row, index) => <div key={row.label + index}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
    </dl>}
    {refs.length ? <SavedPlans key={JSON.stringify(refs)} refs={refs}>{children}</SavedPlans> : children}
  </>;
}

/** An approval card inside an owner card is that card's content, not a second card (Tailwind utilities, merged by `cn`). */
const inCard = "max-w-none gap-2 rounded-none border-0 bg-transparent p-0 dark:bg-transparent";

/** An owner response in flight: its controls lock while it is sent, and a failed send says so and unlocks them. */
function useOwnerResponse(respondToApproval: ToolPart["respondToApproval"]) {
  const [sending, setSending] = useState<boolean>();
  const [failed, setFailed] = useState<string>();
  const respond = (approved: boolean, reason?:string) => {
    setSending(approved); setFailed(undefined);
    respondToApproval({ approved, ...(reason ? {reason} : {}) }).then(() => undefined, (reason: unknown) => {
      setSending(undefined); setFailed(reason instanceof Error && reason.message ? reason.message : "That wasn't sent. Try again.");
    });
  };
  return { sending, respond, error: failed ? <p role="alert" className="owner-error">{failed}</p> : null };
}

/** The one-line record of a settled native approval or question. */
function approvalSettled(approval: ToolPart["approval"], subject: string, answer?: string, declined = false): Settled | undefined {
  if (!approval || (approval.approved === undefined && approval.resolution === undefined)) return undefined;
  if (approval.resolution !== undefined) return { outcome: "closed", line: "Closed without an answer · " + subject };
  if (!approval.approved) return { outcome: "refused", line: "Dismissed · " + subject };
  return { outcome: declined ? "refused" : "done", line: [subject, answer].filter(Boolean).join(" · ") };
}

/** Any native approval uses Assistant UI's own approval controls, on an owner card. While it waits it is the
 * owner's to answer, even as the employee keeps working, so its controls stay live (docs/owner-requests.md). */
export function OwnerApproval(props: ToolPart & { children?: ReactNode }) {
  const label = toolLabel(props.toolName);
  const subject = label === toolLabel(undefined) ? toolLabel("approval") : label;
  const waiting = !!props.approval && props.approval.approved === undefined && props.approval.resolution === undefined;
  const settled = approvalSettled(props.approval, subject, props.approval?.approved ? "Approved" : undefined);
  const {sending,respond,error} = useOwnerResponse(props.respondToApproval);
  if (props.approval && !props.approval.questions?.length && !props.approval.options?.length &&
      !props.approval.allowFreeform && !props.interrupt) {
    return <OwnerCard ask="needs your approval" settled={settled}>
      {props.children}
      <div className="aui-kit">
        <ApprovalCard className={inCard} icon={<ShieldCheck size={16}/>} title={subject} subtitle="One-time permission"
          description={props.approval.prompt} allowOnceLabel="Allow" denyLabel="Deny"
          state={settled ? props.approval.approved ? "done" : "denied" : sending === undefined ? "request" : "running"}
          statusLabel={settled?.line ?? "Saving decision…"}
          onAllowOnce={() => respond(true)} onDeny={() => respond(false)} />
      </div>
      {error}
    </OwnerCard>;
  }
  return <OwnerCard ask="needs your approval" settled={settled}>
    <p className="owner-title">{subject}</p>
    {props.children}
    <ToolFallback.Approval addResult={props.addResult} resume={props.resume} interrupt={props.interrupt}
      approval={props.approval} respondToApproval={props.respondToApproval}
      status={waiting ? { type: "requires-action", reason: "tool-calls" } : props.status} />
  </OwnerCard>;
}

/** An employee's question: its title and facts, then Assistant UI's own answer controls (`promptControls`): one tap for a
 * plan or a choice, with an optional note, or a form when it asks several things. Answered, it folds to the question and what the owner said. */
const OwnerQuestion: import("@assistant-ui/react").ToolCallMessagePartComponent = (props) => {
  const questions = promptQuestions(props.args);
  const subject = promptContext(props.args).title ?? questions[0]?.prompt ?? "A question";
  const answers = props.approval?.answers;
  const said = questions.flatMap(question => ownerSaid(question, answers?.[question.id] as never)).join(", ");
  const declined = questions.some(question => answers?.[question.id]?.optionIds?.some(id => planChoice(question, id)?.accept === false));
  const waiting = !!props.approval && props.approval.approved === undefined && props.approval.resolution === undefined;
  return <OwnerCard ask="needs your answer" settled={approvalSettled(props.approval, subject, said || "Answered", declined)}>
    <PromptContext args={props.args} settled={!waiting}>
      <ToolFallback.Approval addResult={props.addResult} resume={props.resume} interrupt={props.interrupt}
        approval={props.approval} respondToApproval={props.respondToApproval}
        status={waiting ? { type: "requires-action", reason: "tool-calls" } : props.status} />
    </PromptContext>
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
    { status?: string; reason?: string; receipt?: string } | null | undefined;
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

/** What an AI Cafe tool returned, whether its result arrives as it is or inside the MCP envelope. */
function toolOutput<T extends object>(result: unknown): T | undefined {
  const parsed = (value: unknown): unknown => { if (typeof value !== "string") return value; try { return JSON.parse(value); } catch { return undefined; } };
  const output = parsed(result) as { content?: { text?: string }[] } | undefined;
  return (Array.isArray(output?.content) ? parsed(output.content[0]?.text) : output) as T | undefined;
}

function CoworkerMessageReceipt(props:PresentProps) {
  const {args,artifact,status,approval}=props;
  const receipt=artifact&&typeof artifact==="object"&&"colleague" in artifact
    ? artifact.colleague as CoworkerReceipt : undefined;
  // A named toolkit renderer takes precedence over Assistant UI's fallback.
  // Never replace its native approval controls with a delivery receipt.
  const waiting=status.type==="requires-action" || (!!approval && approval.approved===undefined && approval.resolution===undefined);
  // While it waits on the owner it is the owner's card, with the message to be sent; a failed call stays a step.
  if (waiting) return <OwnerApproval {...props}>{typeof args.message==="string"&&<p className="whitespace-pre-wrap wrap-break-word">{args.message}</p>}</OwnerApproval>;
  if (!receipt && (props.isError || status.type==="incomplete")) return <ToolFallback {...props}/>;
  // A message to a staff member has no colleague receipt: the tool's own result says it was saved in their chat.
  const sent = toolOutput<{ status?: string }>(props.result)?.status;
  const state = status.type === "running" ? "Sending…" : sent === "delivered" ? "Sent" : sent ? "Not sent" : "Delivery unconfirmed";
  return <>{approval && <OwnerApproval {...props}/>}
    {receipt ? <CoworkerExchange receipt={receipt}/> : typeof args.message === "string"
      ? <CoworkerCard title="Message to a colleague" status={state}>{args.message}</CoworkerCard>
      : <span role="status">{state}</span>}
  </>;
}

/** The employee asks for the owner's help on the café computer (sign in, send what was held). Waiting, it is an
 * owner card holding the live computer with Take control; settled, one line saying what happened. */
const DesktopHandoffRequest: import("@assistant-ui/react").ToolCallMessagePartComponent = ({ args, result, approval }) => {
  const waiting = !!approval && approval.approved === undefined && approval.resolution === undefined;
  const reason = typeof (args as { reason?: unknown })?.reason === "string" ? (args as { reason: string }).reason : approval?.prompt;
  const output = typeof result === "string" ? (() => { try { return JSON.parse(result) as { status?: string }; } catch { return undefined; } })() : result as { status?: string } | undefined;
  const settled: Settled | undefined = waiting ? undefined : output?.status === "control_returned" ? { outcome: "done", line: "You gave the computer back" }
    : output?.status === "allowed" ? { outcome: "done", line: "You allowed it" }
    : { outcome: "closed", line: "Computer request closed" };
  return <OwnerCard ask="needs your help on the computer" settled={settled}>
    {waiting && approval ? <DesktopHandoff callId={approval.id.slice("desktop:".length)} reason={reason} /> : reason ? <p>{reason}</p> : null}
  </OwnerCard>;
};

/** An email the employee proposes, sent from the owner's Gmail only by their Send (docs/owner-requests.md).
 * Shown with the upstream approval card; settled, it folds to one line with what happened to it. */
/** A picture an employee made with create_image, or a screenshot they shared; the employee only knows its imageId, the
 * owner sees it here. */
const CafeImageCard: import("@assistant-ui/react").ToolCallMessagePartComponent = (props) => {
  const { args, result, status } = props;
  const imageId = toolOutput<{ imageId?: string }>(result)?.imageId;
  const description = typeof (args as { description?: unknown })?.description === "string" ? String((args as { description: string }).description) : "";
  if (!imageId) return status.type === "running" ? <div className="rich p-3" role="status">Creating the picture…</div> : <ToolFallback {...props}/>;
  return <CafePicture imageId={imageId} alt={description || (props.toolName === "shared_browser_screenshot" ? "Screenshot shared by your employee" : "Picture for the café")}/>;
};

// A standalone action stays standalone unless the owner explicitly
// selects an accepted revision. Never infer a link from similar wording.
function usePlanLink(id:string|undefined,active:boolean) {
  type Option={id:string;revision:number;doing:string;linkable?:boolean};
  const {request}=useWorkspace();
  const [options,setOptions]=useState<Option[]>();
  const [selected,setSelected]=useState<{approval:string;plan:Option}>();
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    if(!active || !id)return;
    const controller=new AbortController();
    setFailed(false);
    setOptions(undefined);
    request<{entries:Option[]}>(workspaceEndpoints.reviewBrief,{signal:controller.signal}).then(data=>{
      if(!controller.signal.aborted)setOptions(data.entries.filter(e=>e.linkable));
    }).catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[active,id,request,retry]);
  const plan=active && selected?.approval===id ? selected?.plan : undefined;
  const control=!active || (!failed && !options?.length)?null:<div className="work-report approval-link">
    {!options ? <button type="button" className="chip-btn" onClick={()=>setRetry(n=>n+1)}>Retry loading plans</button> :
    options.length ? <label>Follow up on<select value={plan?.id??""} onChange={e=>{
      const option=options.find(o=>o.id===e.target.value);
      setSelected(option && id ? {approval:id,plan:option}:undefined);
    }}><option value="">Standalone action</option>
    {options.map(o=><option key={o.id} value={o.id}>{o.doing}</option>)}</select></label> :
    <span>No open accepted plans</span>}
      </div>;
  return {control,plan,bind:(sendBinding?:string)=>plan && sendBinding ?
    JSON.stringify({sendBinding,linkedPlan:{id:plan.id,revision:plan.revision}}):sendBinding};
}

const InstagramRequest: import("@assistant-ui/react").ToolCallMessagePartComponent = ({args,result,approval,respondToApproval})=>{
  const {request}=useWorkspace();
  const account=useAccount();
  const {sending,respond,error}=useOwnerResponse(respondToApproval);
  const waiting=!!approval && approval.approved===undefined && approval.resolution===undefined;
  const draft=(args??{}) as {validFrom?:string;expiresAt?:string;decision?:{revision:number};
    content?:{type?:string;imageId?:string;commentId?:string;caption?:string;message?:string}};
  const link=usePlanLink(approval?.id,waiting && !draft.decision);
  const imageId=draft.content?.imageId;
  const reply=draft.content?.type==="reply";
  const body=JSON.stringify(args);
  type Preview={binding:string;account:{id:string;username:string};original?:string;src?:string;body:string};
  const [preview,setPreview]=useState<Preview>();
  const [failed,setFailed]=useState(false);
  const [retry,reload]=useState(0);
  useEffect(()=>{
    if(!waiting)return;
    const controller=new AbortController();
    const {signal}=controller;
    let src:string|undefined;
    setFailed(false);
    setPreview(undefined);
    void (async()=>{
      const value=await request<Preview>(workspaceEndpoints.publicationPreview,{method:"POST",json:JSON.parse(body),signal});
      if(imageId) {
        const response=await account.fetch("/api/workforce/images/"+encodeURIComponent(imageId),{signal});
        if(!response.ok)throw new Error();
        const blob=await response.blob();
        if(signal.aborted)return;
        src=URL.createObjectURL(blob);
        const picture=new Image();
        picture.src=src;
        await picture.decode();
      }
      if(!signal.aborted)setPreview({...value,src,body});
    })().catch(()=>{if(!signal.aborted)setFailed(true);});
    return ()=>{controller.abort();if(src)URL.revokeObjectURL(src);};
  },[waiting,body,imageId,request,account,retry]);
  const checked=preview?.body===body ? preview : undefined;
  const output=(()=>{try{return (typeof result==="string"?JSON.parse(result):result) as {status?:string;receipt?:string}|undefined;}catch{return undefined;}})();
  const settled:Settled|undefined=waiting?undefined:output?.status==="sent"
    ? {outcome:"done",line:"Instagram "+(reply?"reply":"post")+" confirmed · "+output.receipt}
    : output?.status==="discarded"||approval?.approved===false ? {outcome:"refused",line:"Instagram draft discarded"}
    : approval?.approved ? undefined : {outcome:"closed",line:"Instagram draft closed"};
  const time=(value?:string)=>value && Number.isFinite(Date.parse(value))?
    new Date(value).toLocaleString(undefined,{month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit",timeZoneName:"short"}):"Missing";
  const details=[{label:"Opens",value:time(draft.validFrom)},{label:"Closes",value:time(draft.expiresAt)}];
  const [now,setNow]=useState(()=>Date.now());
  const start=Date.parse(draft.validFrom??""),end=Date.parse(draft.expiresAt??"");
  useEffect(()=>{
    if(!waiting)return;
    const next=now<start?start:end;
    if(!(now<next))return;
    const timer=setTimeout(()=>setNow(Date.now()),Math.min(next-now,2147483647));
    return ()=>clearTimeout(timer);
  },[waiting,start,end,now]);
  const open=now>=start && now<end;
  if(draft.decision)details.push({label:"Plan",value:"Revision "+draft.decision.revision});
  if(reply)details.push({label:"Comment",value:(checked?.original??"Unavailable")+" · "+draft.content?.commentId});
  return <OwnerCard ask={reply?"wants to reply publicly":"wants to publish on Instagram"} settled={settled}>
    <div className="aui-kit email-draft expanded-labels">
      {link.control}
      {checked?.src && <figure className="rich cafe-image"><img src={checked.src} alt="Picture to publish on Instagram"/></figure>}
      <ApprovalCard className={inCard} icon={<Camera size={16}/>} title={reply?"Public reply":"Instagram post"}
        subtitle={checked?"@"+checked.account.username+" · "+checked.account.id:failed?"Preview unavailable":"Checking account…"}
        state={waiting && sending===undefined?"request":!settled?"running":settled.outcome==="done"?"done":"denied"}
        details={details} description={reply?draft.content?.message:draft.content?.caption}
        allowOnceLabel={reply?"Reply now":"Publish now"} denyLabel="Discard"
        onAllowOnce={waiting && open && checked?()=>respond(true,link.bind(checked.binding)):undefined}
        onDeny={waiting?()=>respond(false):undefined}/>
      {waiting && !open && checked && <p role="status">{now<start?"The approval window hasn’t opened yet.":"The draft expired. Request a new draft."}</p>}
      {failed && waiting && <button className="btn" onClick={()=>reload(n=>n+1)}>Retry preview</button>}
    </div>
    {error}
  </OwnerCard>;
};

const EmailRequest: import("@assistant-ui/react").ToolCallMessagePartComponent = ({ args, result, approval, respondToApproval }) => {
  const email = (args ?? {}) as {purpose?:unknown; to?: string[]; cc?: string[]; subject?: string; body?: string; decision?: {revision:number} };
  const output = (typeof result === "string" ? (() => { try { return JSON.parse(result); } catch { return undefined; } })() : result) as
    { status?: string; reason?: string; receipt?: string } | null | undefined;
  const { sending, respond, error } = useOwnerResponse(respondToApproval);
  const list = (value?: string[]) => (Array.isArray(value) ? value : []).join(", ");
  const [confirmed,confirm]=useState<string>();
  const purpose=emailPurpose.safeParse(email.purpose).data;
  const message=approvedText(typeof email.body==="string"?email.body:"",purpose);
  const subject = email.subject || "(no subject)";
  const details = [["To", list(email.to)], ["Cc", list(email.cc)]].filter(([, value]) => value).map(([label, value]) => ({ label: label!, value: value! }));
  if(purpose && purpose.type!=="order")details.push({label:"Source",value:purpose.source+" · "+purpose.asOf},
    {label:"Reason",value:purpose.reason},{label:"History",value:purpose.previousContact});
  if (output?.status === "sent" && output.receipt) details.push({label:"ID",value:output.receipt});
  const waiting = !!approval && approval.approved === undefined && approval.resolution === undefined;
  const {request} = useWorkspace();
  const [sender,setSender] = useState<GoogleConnectionSummary | null>();
  useEffect(()=>{
    if (!waiting) return;
    const controller = new AbortController();
    request<GoogleConnectionSummary>(workspaceEndpoints.google,{signal:controller.signal})
      .then(value=>{ if (!controller.signal.aborted) setSender(value); })
      .catch(()=>{ if (!controller.signal.aborted) setSender(null); });
    return ()=>controller.abort();
  },[waiting,request,approval?.id]);
  const from = waiting && sender?.sends ? sender.account : undefined;
  const senderLine = waiting && sender === undefined ? "Checking sender…" : from ? "From "+from : "From your Gmail";
  const settled: Settled | undefined = waiting ? undefined
    : output?.status === "sent" ? { outcome: "done", line: `Email sent · ${subject} · ${list(email.to)}` }
    : output?.status === "discarded" || approval?.approved === false ? { outcome: "refused", line: "Email discarded · " + subject }
    : output?.status === "rejected" ? { outcome: "refused", line: "Email not sent · " + subject + (output.reason ? " · " + output.reason : "") }
    : approval?.approved ? undefined
    : { outcome: "closed", line: "Email closed without a decision · " + subject };
  const state = waiting && sending === undefined ? "request" : !settled ? "running" : settled.outcome === "done" ? "done" : "denied";
  const link=usePlanLink(approval?.id,waiting && !email.decision);
  const eligible=!!message && (email.purpose===undefined || !!purpose && !!(email.decision??link.plan) && email.to?.length===1 && !email.cc?.length);
  const checked=link.bind(approval?.id+"|"+sender?.sendBinding)!;
  return <OwnerCard ask="wants to send an email" settled={settled}>
    <div className={purpose?"aui-kit email-draft expanded-labels":"aui-kit email-draft"}>
      {link.control}
      {waiting && !eligible && <p role="alert">Check the recipient, linked plan and terms before sending.</p>}
      {waiting && purpose && eligible && <label className="mail-authorization">
        <input type="checkbox" checked={confirmed===checked} onChange={e=>confirm(e.target.checked?checked:undefined)}/>
        {purpose.type==="order"?"I verified the supplier and authorize this purchase at the stated maximum.":
          purpose.type==="event"?"I checked the lead, prior contact and permission to send.":"I selected this recipient and verified marketing permission."}
      </label>}
      <ApprovalCard className={inCard} state={state} title={subject} subtitle={senderLine + (email.decision ? " · Plan revision "+email.decision.revision : "")} details={details}
        description={message} icon={<Mail size={16} />} allowOnceLabel={purpose?.type==="order"?"Place order":"Send"} denyLabel="Discard"
        statusLabel={settled ? settled.line.split(" · ")[0] : sending === false ? "Discarding" : "Sending"}
        onAllowOnce={waiting && eligible && sender !== undefined && (!purpose || confirmed===checked && sender?.sendBinding) ? () => respond(true,purpose?checked:link.bind(sender?.sendBinding)) : undefined} onDeny={waiting ? () => respond(false) : undefined} />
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
  shell: { type: "backend", display: "standalone", render: ComputerPart },
  computer: { type: "backend", display: "standalone", render: ComputerPart },
  request_desktop_handoff: { type: "backend", display: "standalone", render: DesktopHandoffRequest },
  shared_browser_screenshot: { type: "backend", display: "standalone", render: (props) => {
    const { result } = props;
    if (result && typeof result === "object" && "imageId" in result) return <CafeImageCard {...props}/>;
    const src = result && typeof result === "object" && "screenshot" in result ? result.screenshot : undefined;
    return typeof src === "string" && /^data:image\/(png|jpeg);base64,/.test(src)
      ? <a href={src} download="computer-screen.png" aria-label="Download screenshot">
          <img className="computer-frame" alt="Screenshot shared by your employee" src={src} />
        </a> : <p role="status">The browser screenshot is unavailable.</p>;
  } },
  message_coworker: {type:"backend",display:"standalone",render:CoworkerMessageReceipt},
  render_chart: chartEntry,
  present: presentEntry,
  prompt_user: { type: "backend", display: "standalone", render: OwnerQuestion },
  request_routine: { type: "backend", display: "standalone", render: RoutineRequest },
  request_instagram: { type: "backend", display: "standalone", render: InstagramRequest },
  send_email: { type: "backend", display: "standalone", render: EmailRequest },
  create_image: { type: "backend", display: "standalone", render: CafeImageCard },
});
