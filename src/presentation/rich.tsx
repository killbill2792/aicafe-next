"use client";

import { TextMessagePartProvider, defineToolkit, unstable_interactableTool, unstable_useInteractableState, useAuiState, type Unstable_InteractableToolRenderProps } from "@assistant-ui/react";
import { cloneElement, Component, isValidElement, useEffect, useState, type ReactNode } from "react";
import { Chart } from "diagrammatic/spec";
import { CoworkerCard, CoworkerExchange, type CoworkerReceipt } from "./assistant-ui/elements/coworker-card";
import { BrowserControl, ComputerPart, type ComputerAccess, type View } from "./live-browser";
import type { ManagedConversation } from "./managed-conversation-adapter";
import { asQuestion, DecisionCard, DecisionControls, declined, readYesNo, sentTo, useAsker, useReaction, yesNo, type OwnerResponse, type Said, type Settled } from "./decision-card";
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
import { checkedChart, chartTool, documentComponent, documentDraftTool, verdictComponent } from "../application/generative-ui";
import { emailPurpose, approvedText, ownerSaid, onlyPlan, planChoice, promptContext, promptControls, promptQuestions } from "../application/conversation-contract";
import { Icon } from "./icons";
import { useNav, type Panel } from "./ui";
import { namesPlan, planRows, workspaceEndpoints, type GoogleConnectionSummary, type ReviewEntry } from "../application/workspace-contract";
import { describeSchedule, useAccount, useWorkspace } from "./workspace-data";
import { DocumentWorkspace } from "./documents";
import { useConversationEmployee } from "./conversation-runtime";
import { Verdict } from "./verdict";

/** Use the same maintained Markdown renderer inside and outside conversations. */
export function Markdown({text}:{text:string}) {
  return <TextMessagePartProvider text={text}><MarkdownText smooth={false}/></TextMessagePartProvider>;
}

function DocumentLink({ title, byline, markdown, open }: { title?: string; byline?: string; markdown?: string; open?: () => void }) {
  const nav = useNav();
  const name = title || "Document";
  return (
    <button className="artifact-chip" onClick={open ?? (() => nav.openPanel({ kind: "document", title: name, byline, markdown: markdown ?? "" }))}>
      <span className="ic"><Icon n="doc" /></span>
      <span style={{ minWidth: 0 }}><b>{name}</b><small>Document{byline ? " · " + byline : ""}</small></span>
      <span className="go">Open</span>
    </button>
  );
}

type DocumentDraft = { title: string; byline?: string; markdown: string };

/** A draft both sides revise: a link in the conversation, opened beside it like any other document. */
function DraftDocument({ id, state, version }: Unstable_InteractableToolRenderProps<DocumentDraft>) {
  const nav = useNav();
  // An older version opens as it was written; anything else opens the draft itself, which stays current.
  const older = version && !version.isLatest ? version : undefined;
  const shown = older?.state ?? state;
  const title = shown.title || "Document";
  return <>
    <DocumentLink title={title} byline={shown.byline} open={() => nav.openPanel(older
      ? { kind: "document", title, byline: shown.byline, markdown: shown.markdown ?? "", readOnly: true } : { kind: "draft", id, title, byline: shown.byline })} />
    {older && <button className="chip-btn" onClick={older.restore}>Restore this version</button>}
  </>;
}

/** The open draft reads Assistant UI's own state for it, whichever message wrote the newest version. */
export function DraftPanel({ panel }: { panel: Extract<Panel, { kind: "draft" }> }) {
  const { openPanel } = useNav();
  const [saved, { setState }] = unstable_useInteractableState<DocumentDraft>(panel.id);
  // The state is registered once the draft is written; until then the call that creates it holds the text.
  const written = useAuiState(s => {
    for (const message of s.thread.messages) for (const part of message.content)
      if (part.type === "tool-call" && part.toolCallId === panel.id) return part.args;
    return undefined;
  }) as DocumentDraft | undefined;
  const shown = saved ?? written, title = shown?.title || "Document", byline = shown?.byline;
  useEffect(() => {
    // The draft belongs to its conversation, and closes with it.
    if (!shown) openPanel(null);
    else if (panel.title !== title || panel.byline !== byline) openPanel({ ...panel, title, byline });
  }, [shown, panel, title, byline, openPanel]);
  return shown ? <DocumentWorkspace title={title} byline={byline} markdown={shown.markdown ?? ""} readOnly={!saved}
    onDraftChange={markdown => setState(previous => ({ ...previous, markdown }))} /> : null;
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

const NativeFact = defaultGenerativeUILibrary.Fact!;
export const ownerComponentLibrary = {
  ...defaultGenerativeUILibrary,
  // The library colours a rise as good unless told otherwise. When nobody said, the change is shown without a colour.
  Fact: { ...NativeFact, render: (props: Parameters<typeof NativeFact.render>[0]) => {
    const fact = NativeFact.render(props);
    return props.upIsGood === undefined && isValidElement<Record<string, unknown>>(fact) ? cloneElement(fact, { "data-unjudged": "" }) : fact;
  } },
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
  Verdict: { ...verdictComponent, render: Verdict },
  // The library prints Markdown source as-is unless the app supplies a renderer; use the conversation's own.
  Markdown: { ...defaultGenerativeUILibrary.Markdown!, render: ({ value }: { value?: unknown }) =>
    <div data-aui="markdown"><Markdown text={typeof value === "string" ? value : ""}/></div> },
} satisfies GenerativeUILibrary;

/** A `present` UI creates no tool result, so its actions return nothing to anyone. */
export const ownerAnswers: ActionRegistry = { dispatch: (action) => action, has: () => true };

const generative = new JSONGenerativeUI({ library: ownerComponentLibrary, actions: ownerAnswers, imageOrigins: [] });


type ToolPart = React.ComponentProps<import("@assistant-ui/react").ToolCallMessagePartComponent>;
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

type Refs = { id: string; revision: number }[];
/** The saved plans a question's choices accept, read as the Work page reads them, so the owner sees what they accept
 * whatever words the employee used. The answer controls wait for them. */
function useSavedPlans(refs: Refs) {
  const { request } = useWorkspace();
  const [read, setRead] = useState<ReviewEntry[] | "failed">();
  const [attempt, setAttempt] = useState(0);
  const wanted = refs.map(ref => "&plan=" + ref.id).join("");
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    setRead(undefined);
    request<{ plans: ReviewEntry[] }>(workspaceEndpoints.reviewBrief + wanted, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setRead(data.plans); })
      .catch(() => { if (!controller.signal.aborted) setRead("failed"); });
    return () => controller.abort();
  }, [request, attempt, wanted]);
  const plans = Array.isArray(read) ? refs.map(ref => read.find(entry => namesPlan(entry, ref))) : [];
  const problem = !refs.length ? null : !read ? <p role="status" className="foot">Loading the saved plan…</p>
    : read === "failed" ? <p role="alert" className="owner-error">The saved plan could not be loaded.{" "}
      <button type="button" className="chip-btn" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>
    : plans.some(plan => !plan) ? <p role="alert" className="owner-error">This plan has changed since you were asked, so it can no longer be accepted here.</p>
    : plans.some(plan => plan!.state === "Dates have passed") ? <p role="alert" className="owner-error">The dates of this plan have passed. Choose new dates in Work.</p> : null;
  return { plans: plans.filter(plan => plan !== undefined), problem };
}

/** What a yes to a plan starts, in the employee's words: the goal, who does it, and what they do next. */
function PlanYes({ plan, asker }: { plan: ReviewEntry; asker?: string | undefined }) {
  const { who, next } = plan;
  const does = !who || who.name === asker ? "" : who.kind === "owner" ? "You do it. " : who.kind === "staff" ? "" : who.name + " does it. ";
  return <>{plan.goalWords && <p>{plan.goalWords}.</p>}<p>{does}{next && "I’ll " + next.charAt(0).toLowerCase() + next.slice(1) + "."}</p></>;
}
/** The employee and a staff member about one plan, as the short exchange it was. */
export function StaffThread({ plan, asker }: { plan: ReviewEntry; asker?: string | undefined }) {
  if (!plan.thread) return null;
  const { name, said } = plan.thread;
  return <div className="staff-thread" aria-label={"Messages with " + name}>
    <p><small>{asker ?? "Your team"} to {name}</small>{plan.doing}</p>
    {said ? <p className="theirs"><small>{name}</small>{said}</p> : <p className="foot">{name} hasn’t replied yet</p>}
  </div>;
}
/** A plan as its card asks it, the same in a conversation, on Home and in Work. */
export function planCard(plan: ReviewEntry, asker?: string) {
  return { question: asQuestion(plan.doing), sub: plan.problem, figure: plan.figure?.value, figureNote: plan.figure?.note, yes: <PlanYes plan={plan} asker={asker}/>,
    children: plan.image && <div className="plan-picture"><CafePicture imageId={plan.image} alt="The picture for this plan"/></div> };
}
/** The words an owner without the printed piece sends with one tap on the writing line. */
export const needPiece = (material: string) => `I don’t have a ${material}. Please design one.`;

/** The one-line record of a settled native approval or question. */
function approvalSettled(approval: ToolPart["approval"], subject: string, answer?: string, refused = false, no = "Declined"): Settled | undefined {
  if (!approval || (approval.approved === undefined && approval.resolution === undefined)) return undefined;
  if (approval.resolution !== undefined) return { outcome: "closed", line: "Closed without an answer · " + subject };
  if (!approval.approved) return { outcome: "refused", line: no + " · " + subject };
  return { outcome: refused ? "refused" : "done", line: [subject, answer].filter(Boolean).join(" · ") };
}

type Respond = (response: OwnerResponse) => Promise<unknown> | void;

/** Any native approval that waits for a yes or a no (docs/owner-requests.md). It is the owner's to answer even as the
 * employee keeps working. The provider takes only the decision, so there is no line to write on. */
export function OwnerApproval(props: ToolPart & { children?: ReactNode }) {
  const label = toolLabel(props.toolName);
  const subject = label === toolLabel(undefined) ? toolLabel("approval") : label;
  const settled = approvalSettled(props.approval, subject, props.approval?.approved ? "Approved" : undefined);
  const said = useReaction(settled);
  const own = !!props.approval?.options?.length || !!props.approval?.questions?.length || !!props.interrupt;
  return <DecisionCard ask="needs your approval" question={asQuestion(props.approval?.prompt ?? subject)} sub={props.approval?.prompt ? subject : undefined} settled={settled} said={said}
    controls={own ? <ToolFallback.Approval addResult={props.addResult} resume={props.resume} interrupt={props.interrupt} approval={props.approval}
        respondToApproval={props.respondToApproval} status={{ type: "requires-action", reason: "tool-calls" }} />
      : <DecisionControls approval={yesNo(props.approval?.id ?? "approval", "Approve", false)} respond={response => {
          const yes = readYesNo(response).choice === "yes";
          return said.answer(yes ? { words: "Approved", way: "yes" } : declined, () => props.respondToApproval({ approved: yes }));
        }} />}>{props.children}</DecisionCard>;
}

/** An employee's question, in a conversation, on Home and in Work: the question, the facts to decide it, and Assistant UI's
 * own answer controls (`promptControls`). A yes or no to one saved plan is that plan's card. Colleagues who need the same
 * thing from the owner are listed with what each asked and why, since the one answer goes to them too. */
export function QuestionCard({ args, id, settled, respond, also = [] }: { args: unknown; id: string; settled?: Settled | undefined; respond: Respond; also?: { name: string; args: unknown }[] }) {
  const asker = useAsker(), said = useReaction(settled);
  const [draft, setDraft] = useState<string>();
  const questions = promptQuestions(args), { title, details } = promptContext(args), only = questions.length === 1 ? questions[0] : undefined;
  // A yes and a no can name the same plan.
  const refs = settled ? [] : [...new Map(questions.flatMap(question => (question.options ?? []).flatMap(({ proposal }) =>
    proposal ? [[proposal.id + proposal.revision, { id: proposal.id, revision: proposal.revision }] as const] : []))).values()];
  const { plans, problem } = useSavedPlans(refs);
  const plan = onlyPlan(args) && !problem ? plans[0] : undefined;
  const answer = (response: OwnerResponse) => {
    const choice = only && response.optionId !== undefined ? planChoice(only, response.optionId) : undefined;
    const words: Said = response.approved === false ? { words: "Skipped", way: "no" } : choice ? choice.accept ? { words: "Approved", way: "yes" } : declined : sentTo(asker);
    return said.answer(words, () => respond(response));
  };
  const { prompt: _asked, ...controls } = promptControls(args) as ReturnType<typeof promptControls> & { prompt?: string };
  const drawn = plan && planCard(plan, asker?.name);
  return <DecisionCard ask="needs your answer" settled={settled} said={said}
    question={drawn?.question ?? only?.prompt ?? title ?? "A few questions for you"} sub={drawn ? drawn.sub : only && title !== only.prompt ? title : undefined}
    figure={drawn?.figure} figureNote={drawn?.figureNote} yes={drawn?.yes}
    links={plan?.material && !plan.image && <button type="button" onClick={() => setDraft(needPiece(plan.material!))}>I need a {plan.material}</button>}
    controls={!problem && !settled && <DecisionControls approval={{ id, ...controls } as never} respond={answer} draft={draft}
      placeholder={plan ? "Add a note, or ask for a change" : only?.options?.length ? "Or write your own answer" : "Write your answer"} />}>
    {drawn?.children}
    {/* A saved plan says what is being agreed to, so the employee's own summary of it is left out. */}
    {!drawn && !(problem && onlyPlan(args)) && details.length > 0 && <dl className="owner-details">
      {details.map((row, index) => <div key={row.label + index}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
    </dl>}
    {!drawn && !problem && plans.map(entry => <PlanFacts key={entry.id} plan={entry} />)}
    {also.length > 0 && <dl className="owner-details" aria-label="Also asked by">
      {also.map((other, index) => <div key={other.name + index}><dt>{other.name} asked too</dt><dd>{promptQuestions(other.args).map(question => question.prompt).join(" ")}
        {promptContext(other.args).details.map((row, index) => <p key={row.label + index}>{row.label}: {row.value}</p>)}</dd></div>)}
    </dl>}
    {problem}
  </DecisionCard>;
}

const OwnerQuestion: import("@assistant-ui/react").ToolCallMessagePartComponent = (props) => {
  const questions = promptQuestions(props.args), { approval } = props;
  const subject = promptContext(props.args).title ?? questions[0]?.prompt ?? "A question";
  const said = questions.flatMap(question => ownerSaid(question, approval?.answers?.[question.id] as never)).join(", ");
  const refused = questions.some(question => approval?.answers?.[question.id]?.optionIds?.some(id => planChoice(question, id)?.accept === false));
  return <QuestionCard args={props.args} id={approval?.id ?? "prompt"} settled={approvalSettled(approval, subject, said || "Answered", refused, "Skipped")}
    respond={response => props.respondToApproval(response as never)} />;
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

type RequestProps = Pick<ToolPart, "args" | "result" | "approval"> & { respondToApproval: Respond };
/** What the app did with a request the owner decided, from the call's saved result. */
const requestOutput = (result: unknown) => (typeof result === "string" ? (() => { try { return JSON.parse(result); } catch { return undefined; } })() : result) as
  { status?: string; reason?: string; receipt?: string } | null | undefined;
const isWaiting = (approval: ToolPart["approval"]) => !!approval && approval.approved === undefined && approval.resolution === undefined;

/** A routine request: what repeats and when, and whether to add it. Its instructions are the employee's, not the owner's
 * to read here. */
export function RoutineRequest({ args, result, approval, respondToApproval }: RequestProps) {
  const input = (args ?? {}) as { schedule?: Record<string, unknown> } & Record<string, unknown>;
  const schedule = (input.schedule ?? input) as { name?: unknown; expression?: unknown; timezone?: unknown };
  const output = requestOutput(result), asker = useAsker();
  const name = typeof schedule.name === "string" ? schedule.name : "Routine";
  const when = routineSchedule(typeof schedule.expression === "string" ? schedule.expression : undefined,
    typeof schedule.timezone === "string" ? schedule.timezone : undefined) || "Recurring routine";
  const settled: Settled | undefined = isWaiting(approval) ? undefined
    : output?.status === "created" ? { outcome: "done", line: `Routine added · ${name} · ${when}` }
    : output?.status === "declined" || approval?.approved === false ? { outcome: "refused", line: "Routine declined · " + name }
    : output?.status === "rejected" ? { outcome: "refused", line: "Routine not added · " + name + (output.reason ? " · " + output.reason : "") }
    : approval?.approved ? undefined
    : { outcome: "closed", line: "Routine closed without a decision · " + name };
  const said = useReaction(settled);
  return <DecisionCard ask="wants to add a routine" question={<>Can I do this regularly: {name}?</>} sub={when} settled={settled} said={said}
    controls={<DecisionControls approval={yesNo(approval?.id ?? "routine", "Add it")} placeholder="Ask for a change" respond={response => {
      const { choice, note } = readYesNo(response);
      return said.answer(choice === "yes" ? { words: "Added", way: "yes", sending: "Adding…", unsent: "Not added" } : choice === "words" ? sentTo(asker) : declined,
        () => respondToApproval({ approved: choice === "yes", ...(note ? { text: note } : {}) }));
    }} />} />;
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

/** The employee asks for the owner's help on the café computer (sign in, send what was held). The card holds the computer's
 * own screen, live; Take over opens it large in the Computer panel, and giving it back answers the request. */
export function ComputerRequest({ args, result, approval, access }: Pick<RequestProps, "args" | "result" | "approval"> & { access?: ComputerAccess | undefined }) {
  const asker = useAsker(), nav = useNav();
  const [view, setView] = useState<View>();
  const held = !!view?.held?.length;
  const waiting = isWaiting(approval), callId = approval?.id.slice("desktop:".length);
  const given = args as { reason?: unknown; url?: unknown } | undefined;
  const reason = typeof given?.reason === "string" ? given.reason : approval?.prompt;
  const output = requestOutput(result);
  const settled: Settled | undefined = waiting ? undefined : output?.status === "control_returned" ? { outcome: "done", line: "You gave the computer back" }
    : output?.status === "allowed" ? { outcome: "done", line: "You allowed it" }
    : output?.status === "done" ? { outcome: "done", line: "You said it’s done" }
    : { outcome: "closed", line: "Computer request closed" };
  const said = useReaction(settled);
  const beside = nav.panel?.kind === "computer";
  const ready = !!access && access.connected && asker?.state === "active";
  // While the owner holds private control, giving it back is the answer: any other would leave the computer locked to the
  // employee it went back to. The panel open beside the card is where control is held, and has every answer too.
  const inControl = beside || !!view?.locked;
  return <DecisionCard ask="needs your help on the computer" question={reason ?? "I need your help on the café computer"} settled={settled} said={said}
    controls={waiting && ready && <>
      <button type="button" className="btn decision-take" onClick={access.takeOver}>Take over</button>
      {!inControl && <DecisionControls approval={{ ...yesNo(approval!.id, held ? "Allow sending" : "I’m done") }} placeholder={"Tell " + (asker?.name ?? "your team") + " something"} respond={response => {
        const { choice, note } = readYesNo(response);
        return said.answer(choice === "yes" ? { words: held ? "Allowed" : "Done", way: "yes" } : choice === "words" ? sentTo(asker) : declined,
          () => access.desktop({ type: choice !== "yes" ? "decline" : held ? "allow" : "done", ...(note ? { note } : {}) }, callId).then(() => undefined));
      }} />}
    </>}>
    {waiting && (!ready ? <p role="status">Computer access paused.</p> : beside ? <p role="status" className="foot">The computer is open beside this. Finish there and give it back.</p>
      : <BrowserControl card managed={access} employee={asker!.name} callId={callId} restart={typeof given?.url === "string" ? given.url : undefined} onSeen={setView} />)}
  </DecisionCard>;
}
const DesktopHandoffRequest: import("@assistant-ui/react").ToolCallMessagePartComponent = (props) => {
  const managed = useAuiState(s => s.thread.extras) as ManagedConversation | undefined;
  const id = useAuiState(s => s.threadListItem.remoteId), { openPanel } = useNav();
  return <ComputerRequest {...props} access={managed && id ? { desktop: managed.desktop, history: managed.history, connected: managed.connected,
    takeOver: () => openPanel({ kind: "computer", conversationId: id, take: Date.now() }) } : undefined} />;
};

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

export function InstagramRequest({args,result,approval,respondToApproval}:RequestProps) {
  const {request}=useWorkspace();
  const account=useAccount();
  const asker=useAsker();
  const waiting=isWaiting(approval);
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
  const output=requestOutput(result);
  const settled:Settled|undefined=waiting?undefined:output?.status==="sent"
    ? {outcome:"done",line:"Instagram "+(reply?"reply":"post")+" confirmed · "+output.receipt}
    : output?.status==="discarded"||approval?.approved===false ? {outcome:"refused",line:"Instagram draft declined"}
    : approval?.approved ? undefined : {outcome:"closed",line:"Instagram draft closed"};
  const said=useReaction(settled);
  const time=(value?:string)=>value && Number.isFinite(Date.parse(value))?
    new Date(value).toLocaleString(undefined,{month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"}):"an unknown time";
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
  const shown=!checked ? undefined : !open ? now<start ? "You can answer this from "+time(draft.validFrom)+"." : "The time for this draft has passed. Ask for a new one." : undefined;
  return <DecisionCard ask={reply?"wants to reply publicly":"wants to publish on Instagram"} settled={settled} said={said}
    question={reply?"Can I post this reply?":"Can I post this on Instagram?"}
    sub={checked?"On @"+checked.account.username+", everyone can see it":failed?"The preview couldn’t be loaded":waiting?"Checking your Instagram account…":undefined}
    controls={waiting && <DecisionControls approval={yesNo(approval!.id,reply?"Reply":"Publish")} placeholder="Ask for a change" respond={response=>{
      const {choice,note}=readYesNo(response);
      if(choice==="yes" && !(open && checked))return Promise.reject(new Error(shown ?? "Wait for the preview, so you can see exactly what will be posted."));
      return said.answer(choice==="yes"?{words:reply?"Replied":"Published",way:"yes",sending:reply?"Sending…":"Publishing…",unsent:"Not posted"}:choice==="words"?sentTo(asker):declined,
        ()=>respondToApproval({approved:choice==="yes",...(choice==="yes"?{reason:link.bind(checked!.binding)}:{}),...(note?{text:note}:{})}));
    }}/>}>
    {checked?.src && <figure className="rich cafe-image"><img src={checked.src} alt="Picture to publish on Instagram"/></figure>}
    {reply ? <div className="staff-thread" aria-label="Instagram comment and reply">
      <p><small>Customer</small>{checked?.original??(waiting?"Loading the comment…":"The comment")}</p><p className="theirs"><small>You</small>{draft.content?.message}</p>
    </div> : draft.content?.caption && <p className="decision-text">{draft.content.caption}</p>}
    {link.control}
    {waiting && (shown ? <p role="status">{shown}</p> : open && <p className="foot">Answer by {time(draft.expiresAt)}</p>)}
    {failed && waiting && <button className="btn" onClick={()=>reload(n=>n+1)}>Retry preview</button>}
  </DecisionCard>;
}

/** An email the employee proposes, sent from the owner's Gmail only by their Send (docs/owner-requests.md). */
export function EmailRequest({ args, result, approval, respondToApproval }: RequestProps) {
  const email = (args ?? {}) as {purpose?:unknown; to?: string[]; cc?: string[]; subject?: string; body?: string; decision?: {revision:number} };
  const output = requestOutput(result), asker = useAsker();
  const list = (value?: string[]) => (Array.isArray(value) ? value : []).join(", ");
  const [confirmed,confirm]=useState<string>();
  const purpose=emailPurpose.safeParse(email.purpose).data;
  const message=approvedText(typeof email.body==="string"?email.body:"",purpose);
  const subject = email.subject || "(no subject)";
  const details: { label: string; value: string }[] = [];
  if(purpose && purpose.type!=="order")details.push({label:"Source",value:purpose.source+" · "+purpose.asOf},
    {label:"Reason",value:purpose.reason},{label:"History",value:purpose.previousContact});
  const waiting = isWaiting(approval);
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
  const senderLine = waiting && sender === undefined ? "Checking…" : from ?? "Your Gmail";
  const settled: Settled | undefined = waiting ? undefined
    : output?.status === "sent" ? { outcome: "done", line: `Email sent · ${subject} · ${list(email.to)}` }
    : output?.status === "discarded" || approval?.approved === false ? { outcome: "refused", line: "Email declined · " + subject }
    : output?.status === "rejected" ? { outcome: "refused", line: "Email not sent · " + subject + (output.reason ? " · " + output.reason : "") }
    : approval?.approved ? undefined
    : { outcome: "closed", line: "Email closed without a decision · " + subject };
  const said = useReaction(settled);
  const link=usePlanLink(approval?.id,waiting && !email.decision);
  const eligible=!!message && (email.purpose===undefined || !!purpose && !!(email.decision??link.plan) && email.to?.length===1 && !email.cc?.length);
  const checked=link.bind(approval?.id+"|"+sender?.sendBinding)!;
  const rows = [["From", senderLine], ["To", list(email.to)], ["Cc", list(email.cc)]].filter(([, value]) => value);
  return <DecisionCard ask="wants to send an email" question={purpose?.type==="order" ? "Can I place this order?" : "Can I send this email?"} settled={settled} said={said}
    controls={waiting && <DecisionControls approval={yesNo(approval!.id, purpose?.type==="order" ? "Place order" : "Send")} placeholder="Ask for a change" respond={response => {
      const { choice, note } = readYesNo(response);
      if (choice === "yes") {
        const missing = !eligible ? "Check the recipient, linked plan and terms before sending." : sender === undefined ? "Wait a moment while your Gmail is checked."
          : purpose && confirmed !== checked ? "Tick the box above first." : purpose && !sender?.sendBinding ? "Connect Google in Connections to send email from your Gmail." : undefined;
        if (missing) return Promise.reject(new Error(missing));
      }
      return said.answer(choice === "yes" ? { words: "Sent", way: "yes", sending: "Sending…" } : choice === "words" ? sentTo(asker) : declined,
        () => respondToApproval({ approved: choice === "yes", ...(choice === "yes" ? { reason: purpose ? checked : link.bind(sender?.sendBinding) } : {}), ...(note ? { text: note } : {}) }));
    }} />}>
    <div className="mail">
      <h4>{subject}</h4>
      <dl>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <p className="mail-body">{message}</p>
    </div>
    {details.length > 0 && <dl className="owner-details">{details.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>}
    {link.control}
    {waiting && purpose && eligible && <label className="mail-authorization">
      <input type="checkbox" checked={confirmed===checked} onChange={e=>confirm(e.target.checked?checked:undefined)}/>
      {purpose.type==="order"?"I verified the supplier and authorize this purchase at the stated maximum.":
        purpose.type==="event"?"I checked the lead, prior contact and permission to send.":"I selected this recipient and verified marketing permission."}
    </label>}
  </DecisionCard>;
}

/** A shared card in its conversation: the answer goes through the conversation's own part. */
const inChat = (Card: (props: RequestProps) => ReactNode): import("@assistant-ui/react").ToolCallMessagePartComponent => props =>
  <Card {...props} respondToApproval={response => props.respondToApproval(response as never)} />;
const RoutineRequestPart = inChat(RoutineRequest), InstagramRequestPart = inChat(InstagramRequest), EmailRequestPart = inChat(EmailRequest);

/** Assistant UI's backend and generative UI renderers, registered once by native tool name. */
export const generativeToolkit = defineToolkit({
  // Presented UI is an answer in its own right, so it renders on its own surface, not inside the working steps.
  ...widgets.toolkit,
  preview_widget: previewToolkit.preview_widget!,
  document_draft: unstable_interactableTool({
    description:documentDraftTool.description,
    stateSchema:documentComponent.properties,
    render: props => <DraftDocument {...props} />,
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
  request_routine: { type: "backend", display: "standalone", render: RoutineRequestPart },
  request_instagram: { type: "backend", display: "standalone", render: InstagramRequestPart },
  send_email: { type: "backend", display: "standalone", render: EmailRequestPart },
  create_image: { type: "backend", display: "standalone", render: CafeImageCard },
});
