"use client";

import { TextMessagePartProvider, defineToolkit, unstable_interactableTool, unstable_useInteractableState, useAuiState, type Unstable_InteractableToolRenderProps } from "@assistant-ui/react";
import { cloneElement, Component, isValidElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Chart } from "diagrammatic/spec";
import { CoworkerCard, CoworkerExchange, type CoworkerReceipt } from "./assistant-ui/elements/coworker-card";
import { cafeWords, dateTime, isZone, zoneName } from "../application/cafe-clock";
import { BrowserControl, ComputerPart, type ComputerAccess, type View } from "./live-browser";
import type { ManagedConversation } from "./managed-conversation-adapter";
import { asQuestion, DecisionCard, DecisionControls, declined, readYesNo, sentTo, useAsker, useReaction, yesNo, type OwnerResponse, type Said, type Settled } from "./decision-card";
import { SignInForm, signInWords, useSavedSignIn } from "./sign-in";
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
import { signInPage, type SignInOutcome, ownerSaid, onlyPlan, planChoice, promptContext, promptControls, promptQuestions } from "../application/conversation-contract";
import { actionKnown, actionOutcome, actionProblem, actionTools, actionView, actionWords, nativeAction, readAction, serviceNames, services, type ActionAnswer, type ActionPlace, type ActionView, yesWaitsFor } from "../application/owner-actions";
import { Icon } from "./icons";
import { useNav, type Panel } from "./ui";
import { namesPlan, planRows, workspaceEndpoints, type ReviewEntry } from "../application/workspace-contract";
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
function CafePicture({ imageId, alt, onShown }: { imageId: string; alt: string;
  /** Given where the picture is part of a decision: it says once the owner can see it, and offers no download. */
  onShown?: (imageId: string) => void }) {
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
    {src ? <img src={src} alt={alt} onLoad={() => onShown?.(imageId)}/> : failed
      ? <p className="p-3" role="alert">This picture could not be loaded.{" "}
          <button type="button" className="chip-btn" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>
      : <p className="p-3" role="status">Loading the picture…</p>}
    {src && !onShown && <figcaption><a href={src} download={"cafe-" + imageId + (type === "image/png" ? ".png" : ".jpg")}>Download</a></figcaption>}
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

/** A schedule in words, with its time zone, such as "Mondays at 8:00 AM PST". */
function routineSchedule({ expression, timezone }: { expression: string; timezone: string }) {
  const when = expression ? describeSchedule({ type: "periodic", expression }) : "";
  return [when, timezone && (isZone(timezone) ? zoneName(Date.now(), timezone, "short") : timezone)].filter(Boolean).join(" ");
}

type RequestProps = Pick<ToolPart, "args" | "result" | "approval"> & { respondToApproval: Respond };
/** What the app did with a request the owner decided, from the call's saved result. */
const requestOutput = (result: unknown) => (typeof result === "string" ? (() => { try { return JSON.parse(result); } catch { return undefined; } })() : result) as
  { status?: string; reason?: string; site?: string; places?: Record<string, { status?: string } | undefined> } | null | undefined;
const isWaiting = (approval: ToolPart["approval"]) => !!approval && approval.approved === undefined && approval.resolution === undefined;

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
  if (waiting) return <ActionPart {...props}/>;
  if (!receipt && (props.isError || status.type==="incomplete")) return <ToolFallback {...props}/>;
  // A message to a staff member has no colleague receipt: the tool's own result says it was saved in their chat.
  const sent = toolOutput<{ status?: string }>(props.result)?.status;
  const state = status.type === "running" ? "Sending…" : sent === "delivered" ? "Sent" : sent ? "Not sent" : "Delivery unconfirmed";
  return <>{approval && <ActionPart {...props}/>}
    {receipt ? <CoworkerExchange receipt={receipt}/> : typeof args.message === "string"
      ? <CoworkerCard title="Message to a colleague" status={state}>{args.message}</CoworkerCard>
      : <span role="status">{state}</span>}
  </>;
}

/** The employee asks for the owner's help on the café computer (sign in, send what was held). A website that needs the owner's
 * login asks for it here, or on the computer's screen. The card holds that screen, live; Take over opens it large in the
 * Computer panel. The request waits until the website is signed in, or the owner says they are done, allows it or declines. */
export function ComputerRequest({ args, result, approval, access }: Pick<RequestProps, "args" | "result" | "approval"> & { access?: ComputerAccess | undefined }) {
  const asker = useAsker(), nav = useNav();
  const [view, setView] = useState<View>();
  const held = !!view?.held?.length;
  const waiting = isWaiting(approval), callId = approval?.id.slice("desktop:".length);
  const given = args as { reason?: unknown; url?: unknown; signIn?: unknown } | undefined, start = given?.url ?? given?.signIn;
  const reason = typeof given?.reason === "string" ? given.reason : approval?.prompt;
  const output = requestOutput(result);
  const settled: Settled | undefined = waiting ? undefined : output?.status === "control_returned" ? { outcome: "done", line: "You gave the computer back" }
    : output?.status === "signed_in" ? { outcome: "done", line: "Signed in · " + (output.site ?? "the website") }
    : output?.status === "allowed" ? { outcome: "done", line: "You allowed it" }
    : output?.status === "done" ? { outcome: "done", line: "You said it’s done" }
    : { outcome: "closed", line: "Computer request closed" };
  const said = useReaction(settled);
  const beside = nav.panel?.kind === "computer";
  const ready = !!access && access.connected && asker?.state === "active";
  // While the owner holds private control, giving it back is the answer: any other would leave the computer locked to the
  // employee it went back to. The panel open beside the card is where control is held, and has every answer too.
  const inControl = beside || !!view?.locked;
  const page = waiting ? signInPage(args) : undefined;
  // Once the owner has gone to the screen, the card shows it, so that whatever is unfinished there is what they come back to.
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => { if (beside) setOnScreen(true); }, [beside]);
  const saved = useSavedSignIn(ready && page ? access : undefined, callId);
  const submit = useRef<(note?: string) => Promise<void>>(undefined), [tries, setTries] = useState(0);
  const [tried, setTried] = useState<{ signIn?: SignInOutcome; site?: string; problem?: string }>();
  const site = tried?.signIn === "elsewhere" && tried.site || page?.origin, asks = new URL(site ?? "https://website").host;
  const told = tried?.problem ?? (tried ? signInWords(tried.signIn, page?.host ?? asks) : saved.trying ? undefined : signInWords(saved.outcome, asks, true));
  const helper = asker?.name ?? "your team";
  /** Resolves to whether to keep what was typed: only when it was not tried, because the website sent it on to another. */
  const signIn = async (login: Record<string, unknown>) => {
    let result: { signIn?: SignInOutcome; site?: string; saved?: boolean; locked?: boolean } = {};
    try {
      await said.answer({ words: "Signed in", way: "yes", sending: "Signing in…" }, async () => {
        result = await access!.desktop({ type: "signin", ...login }, callId);
        if (result.signIn !== "signed_in") throw new Error(signInWords(result.signIn, page!.host) ?? "The sign-in wasn’t finished.");
        if (result.saved === false) nav.toast("Signed in, but the login couldn’t be saved. You’ll be asked for it again.");
        return { status: "signed_in" };
      });
      return false;
    } catch (error) {
      setTries(count => count + 1);
      setTried(result.signIn ? result : { problem: result.locked ? "You’re in control of the computer on another screen. Finish there, or take over here." : error instanceof Error ? error.message : "The sign-in wasn’t finished. Try again." });
      if (result.signIn === "more" || result.locked) setOnScreen(true);
      return result.signIn === "elsewhere" && !!result.site;
    }
  };
  const words = (response: OwnerResponse) => {
    const { choice, note } = readYesNo(response);
    return said.answer(choice === "words" ? sentTo(asker) : declined, () => access!.desktop({ type: "decline", ...(note ? { note } : {}) }, callId).then(() => undefined));
  };
  const typing = ready && !!page && !onScreen && !beside;
  const choices = yesNo(approval?.id ?? "", site === page?.origin ? "Sign in" : "Sign in at " + asks);
  if (typing) return <DecisionCard ask="needs you to sign in" question={reason ?? "Can you sign in to " + page.host + "?"} settled={settled} said={said}
    links={<>
      <button type="button" onClick={() => { setTried(undefined); setOnScreen(true); access.takeOver?.(); }}>Open the screen instead</button>
      {saved.username && !saved.trying && !tried && saved.outcome !== "refused" && <button type="button" onClick={() => void signIn({ saved: true })}>Use the login you saved</button>}
    </>}
    controls={<DecisionControls key={tries} placeholder={"Tell " + helper + " something"} approval={saved.trying ? { ...choices, options: choices.options!.filter(option => option.id !== "yes") } : choices}
      respond={response => { const { choice, note } = readYesNo(response); return choice === "yes" ? submit.current!(note) : words(response); }} />}>
    {saved.trying ? <p role="status">Signing in with the login you saved for {asks}…</p> : told && <p role="alert" className="sign-in-told">{told}</p>}
    {!saved.trying && <SignInForm site={site!} username={saved.username} keep submit={submit} note={helper + " never sees it."}
      onSubmit={login => signIn({ ...login, ...(site === page.origin ? {} : { site }) })} />}
  </DecisionCard>;
  return <DecisionCard ask="needs your help on the computer" question={reason ?? "I need your help on the café computer"} settled={settled} said={said}
    links={page && ready && !inControl && <button type="button" onClick={() => { setTried(undefined); setOnScreen(false); }}>Type the login here instead</button>}
    controls={waiting && ready && !beside && <>
      <button type="button" className={"btn decision-take" + (held || onScreen ? " later" : "")} onClick={access.takeOver}>Take over</button>
      {!inControl && <DecisionControls approval={{ ...yesNo(approval!.id, held ? "Allow sending" : "I’m done") }} placeholder={"Tell " + (asker?.name ?? "your team") + " something"} respond={response => {
        const { choice, note } = readYesNo(response);
        return said.answer(choice === "yes" ? { words: held ? "Allowed" : "Done", way: "yes" } : choice === "words" ? sentTo(asker) : declined,
          () => access.desktop({ type: choice !== "yes" ? "decline" : held ? "allow" : "done", ...(note ? { note } : {}) }, callId).then(() => undefined));
      }} />}
    </>}>
    {page && ready && !beside && told && <p role="alert" className="sign-in-told">{told}</p>}
    {waiting && (!ready ? <p role="status">Computer access paused.</p> : beside ? <p role="status" className="foot">The computer is open beside this. Finish there and press I’m done.</p>
      : <BrowserControl card managed={access} employee={asker!.name} callId={callId} restart={typeof start === "string" ? start : undefined} onSeen={setView} />)}
  </DecisionCard>;
}
const DesktopHandoffRequest: import("@assistant-ui/react").ToolCallMessagePartComponent = (props) => {
  const managed = useAuiState(s => s.thread.extras) as ManagedConversation | undefined;
  const id = useAuiState(s => s.threadListItem.remoteId), { openPanel } = useNav();
  // Asked in the same breath as the request that still waits: that one is the card.
  const card = managed?.history.approvals?.find(approval => approval.id.startsWith("desktop:"));
  if (card && !props.approval && props.result === undefined && managed!.history.items.some(item => item.type === "function_call" && item.call_id === props.toolCallId && item.turn_id === card.turnId)) return null;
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
  return {control,plan};
}

type ActionProps = RequestProps & { toolName: string;
  /** The conversation that asked. */
  conversationId: string | undefined;
  /** Controls the approval brings of its own. */
  controls?: ReactNode };
const noPlaces: ActionPlace[] = [];

/** Whatever an employee wants to do in the owner's name, or a connected tool waits for, drawn from the request itself: the
 * action as one question, then exactly what goes out. One card for every service and every action (docs/owner-requests.md):
 * an action the app has no words for shows all of its details too, and only what is on the card can be approved. */
export function ActionCard({ toolName, conversationId, args, result, approval, respondToApproval, controls }: ActionProps) {
  const own = actionTools.includes(toolName), body = JSON.stringify(args ?? {}), id = approval?.id ?? toolName;
  const asker = useAsker(), nav = useNav(), { employees, request, business } = useWorkspace();
  const read = useMemo(() => own ? readAction(toolName, JSON.parse(body)) : nativeAction(toolName, JSON.parse(body)), [own, toolName, body]);
  const { known } = read, words = actionWords(read), waiting = isWaiting(approval);
  const view = useMemo(() => actionView(read, value => employees.find(employee => employee.id === value)?.name), [read, employees]);
  const { original, places = noPlaces, failed, reload } = useActionPlaces(own && waiting && !!known, conversationId, id, toolName, body);
  const link = usePlanLink(id, waiting && !!known?.spec.plan && !known.decision);
  const now = useClock(waiting && known ? [known.validFrom, known.expiresAt] : []);
  // Each picture reports once it is on the screen.
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const show = useCallback((picture: string) => setSeen(shown => new Set(shown).add(picture)), []);
  const open = places.filter(place => !place.state), checked = JSON.stringify([id, link.plan, open.map(place => place.binding)]);
  const [confirmed, confirm] = useState<string>();

  const label = toolLabel(toolName), subject = label === toolLabel(undefined) ? words.name : label;
  const output = requestOutput(result), outcome = actionOutcome(output?.status);
  const done = Object.entries(output?.places ?? {}).flatMap(([service, place]) => actionOutcome(place?.status) === "done" ? [service] : []);
  const settled: Settled | undefined = waiting ? undefined : !own ? approvalSettled(approval, subject, approval?.approved ? "Approved" : undefined)
    : outcome === "done" ? { outcome: "done", line: [words.name + " " + words.done, words.about, words.detail, words.schedule && routineSchedule(words.schedule)].filter(Boolean).join(" · ") }
    : outcome === "partly" ? { outcome: "done", line: `${words.name} ${words.done} on ${serviceNames(done)} only · ${words.about}` }
    : outcome === "unconfirmed" ? { outcome: "closed", line: `${words.name} not confirmed · ${words.about}` }
    : outcome === "rejected" ? { outcome: "refused", line: `${words.name} not ${words.done} · ${words.about}` + (output?.reason ? " · " + output.reason : "") }
    : outcome === "declined" || approval?.approved === false ? { outcome: "refused", line: `${words.name} declined · ${words.about}` }
    : approval?.approved ? undefined
    : { outcome: "closed", line: `${words.name} closed without a decision · ${words.about}` };
  const said = useReaction(settled);

  const incomplete = own && !known ? actionKnown(read.request.action) ? "Something is missing here, so I can’t do it as it is. Ask for a change." : "AI Cafe can’t do this for you yet." : undefined;
  const problem = known && actionProblem(known, { linked: !!link.plan, now });
  const blocked = open.filter(place => place.problem);
  // Nothing is left to do anywhere: a yes only tells the employee what became of it.
  const over = !!places.length && !open.length;
  const missing = () => yesWaitsFor({ places, problem, confirm: words.confirm }, { photos: view.pictures.every(picture => seen.has(picture)), ticked: confirmed === checked });
  const accounts = places.flatMap(place => place.account ?? []);
  const sub = words.schedule ? routineSchedule(words.schedule) || "Recurring routine"
    : words.open && waiting ? failed ? "The preview couldn’t be loaded" : !places.length ? "Checking the account…" : (accounts.length ? "On " + accounts.join(" and ") + ", everyone" : "Everyone") + " can see it" : undefined;
  const decide = (response: OwnerResponse) => {
    const { choice, note } = readYesNo(response), yes = choice === "yes", wait = yes && own ? missing() : undefined;
    if (wait) return Promise.reject(new Error(wait));
    const answer: ActionAnswer = { bindings: Object.fromEntries(open.map(place => [place.service, place.binding!])), confirmed: !!words.confirm,
      ...(link.plan && !over ? { linkedPlan: { id: link.plan.id, revision: link.plan.revision } } : {}) };
    const [saved, sending, unsent] = words.said;
    return said.answer(yes ? { words: saved, way: "yes", ...(own ? { sending, unsent } : {}) } : choice === "words" ? sentTo(asker) : declined,
      () => respondToApproval({ approved: yes, ...(yes && own ? { reason: JSON.stringify(answer) } : {}), ...(note ? { text: note } : {}) }));
  };
  const choices = yesNo(id, own ? words.yes : "Approve", own);
  return <DecisionCard ask={own ? "wants your yes" : "needs your approval"} question={!own && approval?.prompt ? asQuestion(approval.prompt) : words.question}
    sub={own ? sub : approval?.prompt ? subject : undefined} settled={settled} said={said}
    controls={controls ?? (waiting && <DecisionControls placeholder="Ask for a change" respond={decide}
      approval={incomplete ? { ...choices, options: choices.options!.filter(option => option.id !== "yes") } : choices}/>)}>
    <ActionContent view={view} original={original} reply={read.request.action === "reply" && !!known} from={known && !words.open && !words.schedule ? accounts[0] ?? (waiting && !failed ? "Checking…" : "Your " + serviceNames(known.services)) : undefined} onShown={waiting ? show : undefined}/>
    {!over && link.control}
    {incomplete ? <p role="status">{incomplete}</p> : waiting && known && <>
      {places.filter(place => place.state).map(place => <p key={place.service} role="status">{serviceNames([place.service])}: {place.state === "done" ? "already " + words.done + (over ? ". Say yes once more to finish." : ". A yes only does the rest.") : "not confirmed. Check it there before asking for another one."}</p>)}
      {blocked.map(place => <p key={place.service} role="status">{place.problem}{" "}{services[place.service].connection && <button type="button" className="chip-btn" onClick={() => nav.go({ name: "connections" })}>Open Connections</button>}</p>)}
      {over ? null : problem ? <p role="status">{problem}</p> : known.expiresAt && <p className="foot">Answer by {cafeWords(known.expiresAt, business?.timezone, { ...dateTime, timeZoneName: "short" })}</p>}
      {failed && <button type="button" className="btn" onClick={reload}>Try again</button>}
      {words.confirm && !problem && !blocked.length && !!open.length && <label className="mail-authorization">
        <input type="checkbox" checked={confirmed === checked} onChange={event => confirm(event.target.checked ? checked : undefined)}/>{words.confirm}</label>}
    </>}
  </DecisionCard>;
}

/** What goes out, whole: every picture, every fact and every text. */
function ActionContent({ view, original, reply, from, onShown }: { view: ActionView; original?: string | undefined; reply?: boolean; from?: string | undefined; onShown?: ((picture: string) => void) | undefined }) {
  const { title, pictures, rows, texts } = view, facts = [...(from ? [{ label: "From", value: from }] : []), ...rows];
  const words = (className: string) => texts.map(({ label, text }, i) => <p key={i} className={className}>{label && <small>{label}</small>}{text}</p>);
  return <>
    {pictures.length > 0 && <div className="action-pictures">
      {pictures.map((picture, i) => <CafePicture key={picture + i} imageId={picture} alt={pictures.length > 1 ? `Photo ${i + 1} of ${pictures.length}` : "The photo"} onShown={onShown ?? shownAnyway}/>)}</div>}
    {reply ? <div className="staff-thread" aria-label="The comment and the reply">
        {original !== undefined && <p><small>Customer</small>{original}</p>}{texts.map(({ text }, i) => <p key={i} className="theirs"><small>You</small>{text}</p>)}</div>
      : title || facts.length ? <div className="mail">{title && <h4>{title}</h4>}
          {facts.length > 0 && <dl>{facts.map(({ label, value }, i) => <div key={label + i}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}{words("mail-body")}</div>
      : words("decision-text")}
  </>;
}
const shownAnyway = () => {};

/** Where a waiting request goes: the account behind each place, the words a reply answers, and what stands in the way. */
function useActionPlaces(active: boolean, session: string | undefined, id: string, tool: string, body: string) {
  const { request } = useWorkspace(), of = id + body;
  const [found, setFound] = useState<{ of: string; places: ActionPlace[] }>();
  const [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active || !session) return;
    const controller = new AbortController();
    setFailed(false);
    request<{ places: ActionPlace[] }>(workspaceEndpoints.actionPreview, { method: "POST", json: { id, session, tool, arguments: JSON.parse(body) }, signal: controller.signal })
      .then(({ places }) => { if (!controller.signal.aborted) setFound({ of: id + body, places }); }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [active, session, id, tool, body, request, attempt]);
  const places = found?.of === of ? found.places : undefined;
  return { places, original: places?.find(place => place.original !== undefined)?.original, failed: failed && !places, reload: () => setAttempt(n => n + 1) };
}

/** The time, kept current past each of these moments. */
function useClock(moments: (string | undefined)[]) {
  const [now, setNow] = useState(() => Date.now());
  const next = Math.min(...moments.map(value => Date.parse(value ?? "")).filter(at => at > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - now, 2147483647));
    return () => clearTimeout(timer);
  }, [next, now]);
  return now;
}

/** The card in its conversation, where an answer goes through the conversation's own part. */
export const ActionPart: import("@assistant-ui/react").ToolCallMessagePartComponent = props => {
  const { approval, interrupt } = props, own = !!approval?.options?.length || !!approval?.questions?.length || !!interrupt;
  const conversationId = useAuiState(s => s.threadListItem.remoteId);
  return <ActionCard conversationId={conversationId} toolName={props.toolName} args={props.args} result={props.result} approval={approval} respondToApproval={response => props.respondToApproval(response as never)}
    controls={own ? <ToolFallback.Approval addResult={props.addResult} resume={props.resume} interrupt={interrupt} approval={approval}
      respondToApproval={props.respondToApproval} status={{ type: "requires-action", reason: "tool-calls" }} /> : undefined}/>;
};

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
  request_action: { type: "backend", display: "standalone", render: ActionPart },
  // Requests saved before there was one form (earlier-requests.ts).
  request_routine: { type: "backend", display: "standalone", render: ActionPart },
  request_instagram: { type: "backend", display: "standalone", render: ActionPart },
  send_email: { type: "backend", display: "standalone", render: ActionPart },
  create_image: { type: "backend", display: "standalone", render: CafeImageCard },
});
