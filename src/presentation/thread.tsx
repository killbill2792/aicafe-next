"use client";

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  ActionBarPrimitive, AttachmentPrimitive, ChainOfThoughtPrimitive, ComposerPrimitive, ErrorPrimitive, MessagePrimitive,
  SelectionToolbarPrimitive, ThreadPrimitive, unstable_useComposerInputHistory, unstable_useMessageStallDetection, useAui,
  useAuiState, type ToolCallMessagePartProps,
} from "@assistant-ui/react";
import type { ConversationHistory } from "../application/conversation-contract";
import type { ConversationSummary, EmployeeSummary } from "../application/workspace-contract";
import { parseOwnerInteraction } from "./managed-conversation-adapter";
import { useConversationRuntime } from "./conversation-runtime";
import { resolveLook } from "./avatar";
import { Icon } from "./icons";
import { FallbackCard, MessageMarkdown, PresentationHostContext, presentationComponents, type PresentationHost } from "./rich";
import { answeredInteractions, useWorkspace } from "./workspace-data";
import { EmployeeMark, useNav } from "./ui";

/** How each business tool reads as a working step, while it runs and once done. */
const toolSteps: Record<string, [string, string]> = {
  query_business: ["Checking business records", "Checked business records"],
  employee_profile: ["Reading their brief", "Read their brief"],
  employee_lessons: ["Reviewing what they've learned", "Reviewed what they've learned"],
  remember_lesson: ["Saving a lesson", "Saved a lesson"],
  revise_lesson: ["Updating a lesson", "Updated a lesson"],
  list_coworkers: ["Looking up colleagues", "Looked up colleagues"],
  ask_coworker: ["Asking a colleague", "Asked a colleague"],
  coworker_result: ["Waiting on a colleague", "Heard back from a colleague"],
};

function stepLabel({ toolName, args, status }: Pick<ToolCallMessagePartProps, "toolName" | "args" | "status">) {
  const done = status.type !== "running" && status.type !== "requires-action";
  const detail = typeof (args as { detail?: unknown })?.detail === "string" ? (args as { detail: string }).detail : "";
  if (toolName === "search") return (done ? "Searched " : "Searching ") + (detail || "the web");
  if (toolName === "command") return (done ? "Ran " : "Running ") + (detail || "a command");
  if (toolName === "colleague") return done ? "Worked with a colleague" : "Working with a colleague";
  const known = toolSteps[toolName];
  return known ? known[done ? 1 : 0] : (done ? "Used " : "Using ") + toolName.replace(/_/g, " ");
}

const waitingApproval = (part: { type: string; approval?: { approved?: boolean; resolution?: string } }) =>
  part.type === "tool-call" && !!part.approval && part.approval.approved === undefined && !part.approval.resolution;

/** A native MCP approval gate: the employee waits until the owner approves or declines this tool call. */
function ApprovalStep({ toolName, approval, respondToApproval, args, status }: ToolCallMessagePartProps) {
  const { employee } = useConversationRuntime();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = stepLabel({ toolName, args, status: { type: "running" } });
  if (!approval) return null;
  if (approval.approved !== undefined || approval.resolution) {
    return <li><Icon n={approval.approved ? "check" : "x"} sm /><span className="k">{approval.approved ? "You approved: " : approval.resolution ? "No longer needed: " : "You declined: "}{label}</span></li>;
  }
  const paused = employee?.state !== "active";
  async function answer(approved: boolean) {
    setBusy(true); setError(null);
    try {
      await respondToApproval({ approved });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The approval was not confirmed. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="approval" role="group" aria-label="Approval needed">
      <div className="rich">
        <b>{employee?.name ?? "Your employee"} needs your approval</b>
        <p>{approval.prompt || label}</p>
        <div className="btnrow">
          <button className="btn primary" disabled={busy || paused} onClick={() => void answer(true)}>Approve</button>
          <button className="btn" disabled={busy || paused} onClick={() => void answer(false)}>Decline</button>
        </div>
        {paused && <p className="form-note">Resume {employee?.name ?? "this employee"} to answer.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
    </li>
  );
}

function WorkStep(props: ToolCallMessagePartProps) {
  if (props.approval) return <ApprovalStep {...props} />;
  if (props.toolName === "required_action") {
    return <li className="run"><Icon n="alert" sm /><span className="k">Waiting on a step that can&apos;t be answered from here</span></li>;
  }
  const running = props.status.type === "running";
  return (
    <li className={running ? "run" : undefined}>
      <Icon n={props.isError ? "alert" : running ? "pulse" : "check"} sm />
      <span className={"k" + (running ? " shimmer" : "")}>{stepLabel(props)}{props.isError ? " (didn't finish)" : ""}</span>
    </li>
  );
}

function ReasoningStep({ text }: { text: string }) {
  return <li><Icon n="check" sm /><span className="k">{text}</span></li>;
}

/** Consecutive reasoning and tool calls, grouped natively as one collapsible chain of working steps.
 * It opens on its own while it holds an approval that waits for the owner. */
function WorkingSteps() {
  const aui = useAui();
  const collapsed = useAuiState((s) => s.chainOfThought.collapsed);
  const count = useAuiState((s) => s.chainOfThought.parts.length);
  const working = useAuiState((s) => s.chainOfThought.status.type === "running");
  const waiting = useAuiState((s) => s.chainOfThought.parts.some(waitingApproval));
  useEffect(() => { if (waiting && collapsed) aui.chainOfThought().setCollapsed(false); }, [aui, waiting, collapsed]);
  return (
    <ChainOfThoughtPrimitive.Root className="trace" data-open={!collapsed}>
      <ChainOfThoughtPrimitive.AccordionTrigger>
        <Icon n="right" sm />
        {waiting ? "Needs your approval" : working ? <span className="shimmer">Working</span> : count === 1 ? "1 step" : `${count} steps`}
      </ChainOfThoughtPrimitive.AccordionTrigger>
      {!collapsed && <ol><ChainOfThoughtPrimitive.Parts components={{ Reasoning: ReasoningStep, tools: { Fallback: WorkStep } }} /></ol>}
    </ChainOfThoughtPrimitive.Root>
  );
}

/** An attachment in a message or the composer: images show themselves, files show their name. */
function AttachmentTile({ removable }: { removable?: boolean }) {
  const attachment = useAuiState((s) => s.attachment);
  const image = attachment.type === "image"
    ? attachment.content?.find((part) => part.type === "image")?.image
      ?? (attachment.file ? URL.createObjectURL(attachment.file) : undefined)
    : undefined;
  return (
    <AttachmentPrimitive.Root className={"attachment" + (image ? " image" : "")}>
      {image ? <img src={image} alt={attachment.name} /> : <><Icon n="doc" sm /><AttachmentPrimitive.Name /></>}
      {removable && <AttachmentPrimitive.Remove className="icon-btn" aria-label={"Remove " + attachment.name}><Icon n="x" sm /></AttachmentPrimitive.Remove>}
    </AttachmentPrimitive.Root>
  );
}

function UserMessage() {
  const parts = useAuiState((s) => s.message.content);
  const interaction = parts.length === 1 && parts[0].type === "text" ? parseOwnerInteraction(parts[0].text) : null;
  if (interaction) {
    return (
      <MessagePrimitive.Root className="msg-user" aria-label="Your answer">
        <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}><Icon n="check" sm />{interaction.label ?? "Answered"}</span>
      </MessagePrimitive.Root>
    );
  }
  return (
    <MessagePrimitive.Root className="msg-user" aria-label="You">
      <MessagePrimitive.Quote>{({ text }) => <blockquote className="msg-quote">{text}</blockquote>}</MessagePrimitive.Quote>
      <div className="attachments"><MessagePrimitive.Attachments components={{ Attachment: () => <AttachmentTile /> }} /></div>
      <MessagePrimitive.Parts components={{ Text: ({ text }) => <>{text}</> }} />
    </MessagePrimitive.Root>
  );
}

function Pending({ status }: { status: { type: string } }) {
  return status.type === "running" ? <div className="typing" aria-label="Working"><i /><i /><i /></div> : null;
}

function AssistantMessage({ employee, proactiveIds }: { employee: EmployeeSummary; proactiveIds: Set<string> }) {
  const id = useAuiState((s) => s.message.id);
  const running = useAuiState((s) => s.message.status?.type === "running");
  const textual = useAuiState((s) => s.message.content.some((p) => p.type === "text"));
  const copied = useAuiState((s) => s.message.isCopied);
  const speaking = useAuiState((s) => !!s.message.speech);
  const speech = useAuiState((s) => s.thread.capabilities.speech);
  const { stalled } = unstable_useMessageStallDetection({ thresholdMs: 6000 });
  return (
    <MessagePrimitive.Root className="msg-ai" aria-label={employee.name}>
      {proactiveIds.has(id) && (
        <div className="meta-line"><EmployeeMark employee={employee} size={22} /><span><b>{employee.name}</b> · Started on their own</span></div>
      )}
      <MessagePrimitive.Parts components={{
        Empty: Pending,
        Text: () => <div className="bubble"><MessageMarkdown /></div>,
        Image: ({ image }) => <img src={image} alt="" style={{ maxWidth: "100%", borderRadius: 16 }} />,
        ChainOfThought: WorkingSteps,
        generativeUI: { components: presentationComponents, Fallback: ({ props }) => <FallbackCard props={props} /> },
      }} />
      {running && stalled && <div className="status-line" role="status"><i className="pulse" /><span>{employee.name} is still working</span></div>}
      <MessagePrimitive.Error>
        <ErrorPrimitive.Root className="banner bad" role="alert"><Icon n="alert" /><ErrorPrimitive.Message /></ErrorPrimitive.Root>
      </MessagePrimitive.Error>
      {textual && (
        <ActionBarPrimitive.Root className="actions" hideWhenRunning autohide="never">
          <ActionBarPrimitive.Copy className="icon-btn" aria-label={copied ? "Copied" : "Copy"}><Icon n={copied ? "check" : "copy"} /></ActionBarPrimitive.Copy>
          {speech && (speaking
            ? <ActionBarPrimitive.StopSpeaking className="icon-btn" aria-label="Stop reading aloud"><Icon n="stop" /></ActionBarPrimitive.StopSpeaking>
            : <ActionBarPrimitive.Speak className="icon-btn" aria-label="Read aloud"><Icon n="volume" /></ActionBarPrimitive.Speak>)}
          <ActionBarPrimitive.ExportMarkdown className="icon-btn" aria-label="Download as Markdown" filename={`${employee.name} reply.md`}><Icon n="download" /></ActionBarPrimitive.ExportMarkdown>
        </ActionBarPrimitive.Root>
      )}
    </MessagePrimitive.Root>
  );
}

type HomeChoice = {
  employees: EmployeeSummary[];
  selected: EmployeeSummary | undefined;
  onSelect: (id: string) => void;
  placeholder: string;
  autoFocus?: boolean;
};

/**
 * The native composer, for an open conversation or, on Home, the thread list's new thread. In a conversation it
 * takes images and text files (dropped, pasted or picked), a quote of selected reply text, and dictation.
 */
export function ConversationComposer({ home }: { home?: HomeChoice }) {
  const { employee } = useConversationRuntime();
  const running = useAuiState((s) => s.thread.isRunning);
  const dictation = useAuiState((s) => s.thread.capabilities.dictation);
  const history = unstable_useComposerInputHistory();
  const [pick, setPick] = useState(false);
  const paused = !home && employee?.state !== "active";
  const name = employee?.name ?? "your team";
  const placeholder = home?.placeholder ?? (paused ? `${name} is paused` : running ? `Steer ${name} while they work…` : `Ask ${name}`);
  const body = (
    <>
      <ComposerPrimitive.Quote className="composer-quote">
        <Icon n="quote" sm /><ComposerPrimitive.QuoteText />
        <ComposerPrimitive.QuoteDismiss className="icon-btn" aria-label="Remove quote"><Icon n="x" sm /></ComposerPrimitive.QuoteDismiss>
      </ComposerPrimitive.Quote>
      {!home && <div className="attachments"><ComposerPrimitive.Attachments components={{ Attachment: () => <AttachmentTile removable /> }} /></div>}
      <ComposerPrimitive.Input className="composer-input" rows={1} aria-label={"Message " + name} placeholder={placeholder}
        autoFocus={home?.autoFocus} {...history} />
      <ComposerPrimitive.If dictation><ComposerPrimitive.DictationTranscript className="dictation" /></ComposerPrimitive.If>
      <div className="bar">
        {home?.selected && (
          <button type="button" className="chip-btn" aria-haspopup="listbox" aria-expanded={pick} onClick={() => setPick(!pick)}>
            <EmployeeMark employee={home.selected} size={22} />{home.selected.name}<Icon n="down" sm />
          </button>
        )}
        {!home && <ComposerPrimitive.AddAttachment className="icon-btn" aria-label="Attach an image or text file"><Icon n="clip" /></ComposerPrimitive.AddAttachment>}
        {dictation && (
          <>
            <ComposerPrimitive.If dictation={false}><ComposerPrimitive.Dictate className="icon-btn" aria-label="Dictate"><Icon n="mic" /></ComposerPrimitive.Dictate></ComposerPrimitive.If>
            <ComposerPrimitive.If dictation><ComposerPrimitive.StopDictation className="icon-btn" aria-label="Stop dictating"><Icon n="stop" /></ComposerPrimitive.StopDictation></ComposerPrimitive.If>
          </>
        )}
        <span className="grow" />
        {running && !home
          ? <ComposerPrimitive.Cancel className="send" aria-label="Stop"><Icon n="stop" /></ComposerPrimitive.Cancel>
          : <ComposerPrimitive.Send className="send" aria-label="Send"><Icon n="up" /></ComposerPrimitive.Send>}
      </div>
      {home && pick && (
        <div className="menu-pop" role="listbox" aria-label="Choose who to ask" style={{ left: 44, bottom: 52 }}>
          {home.employees.filter((e) => e.state === "active").map((e) => (
            <button key={e.id} type="button" role="option" aria-selected={e.id === home.selected?.id} onClick={() => { home.onSelect(e.id); setPick(false); }}>
              <EmployeeMark employee={e} size={28} /><span><b style={{ fontWeight: 550 }}>{e.name}</b><small>{e.role}</small></span>
              {e.id === home.selected?.id && <span style={{ marginLeft: "auto" }}><Icon n="check" sm /></span>}
            </button>
          ))}
        </div>
      )}
    </>
  );
  return (
    <ComposerPrimitive.Root className={"composer" + (home ? "" : " compact") + (running && !home ? " live" : "")} style={{ position: "relative" }}>
      {home ? body : <ComposerPrimitive.AttachmentDropzone className="dropzone">{body}</ComposerPrimitive.AttachmentDropzone>}
    </ComposerPrimitive.Root>
  );
}

function WorkingPill({ employee }: { employee: EmployeeSummary }) {
  const running = useAuiState((s) => s.thread.isRunning);
  if (!running) return null;
  return (
    <span className="working-pill" role="status"><i className="pulse" /><span className="t">{employee.name} is working</span>
      <ComposerPrimitive.Cancel asChild><button>Stop</button></ComposerPrimitive.Cancel>
    </span>
  );
}

function proactiveMessages(history: ConversationHistory) {
  const userTurns = new Set(history.items.filter((i) => i.type === "message" && i.role === "user").map((i) => i.turn_id));
  const seenTurns = new Set<string>();
  const ids = new Set<string>();
  for (const item of history.items) {
    if (item.type === "message" && item.role === "user") continue;
    if (!userTurns.has(item.turn_id) && !seenTurns.has(item.turn_id)) ids.add(item.id);
    seenTurns.add(item.turn_id);
  }
  return ids;
}

export function ThreadView({ conversation, employee, headerSlot }: {
  conversation: ConversationSummary; employee: EmployeeSummary; headerSlot: HTMLElement | null;
}) {
  const data = useWorkspace();
  const nav = useNav();
  const { managed } = useConversationRuntime();
  const { history } = managed;
  const look = resolveLook(employee.id, employee.appearance, nav.family);
  const [downloading, setDownloading] = useState<string | null>(null);

  useEffect(() => { data.markSeen(conversation); }, [conversation.id, conversation.lastActiveAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const answered = useMemo(() => answeredInteractions(history), [history]);
  const host: PresentationHost = {
    employee: { id: employee.id, name: employee.name, appearance: employee.appearance, accent: look.accent },
    family: nav.family,
    inThread: true,
    paused: employee.state !== "active",
    answered: (id) => answered.get(id),
    respond: async (interaction) => {
      await managed.sendAction(interaction);
      data.flash(employee.id);
    },
    openDocument: (doc) => nav.openPanel({ kind: "document", ...doc }),
  };
  const proactiveIds = useMemo(() => proactiveMessages(history), [history]);

  async function openFile(artifactId: string, name: string) {
    if (/\.(md|markdown|txt|csv|json)$/i.test(name)) {
      nav.openPanel({ kind: "file", conversationId: conversation.id, artifactId, name });
      return;
    }
    setDownloading(artifactId);
    try {
      const blob = await managed.downloadArtifact(artifactId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch {
      nav.toast("That file is unavailable right now.");
    } finally {
      setDownloading(null);
    }
  }

  const style = { "--emp": look.accent } as CSSProperties;
  return (
    <PresentationHostContext.Provider value={host}>
      {headerSlot && createPortal(<WorkingPill employee={employee} />, headerSlot)}
      <ThreadPrimitive.Root className="thread-root" style={{ display: "contents" }}>
        <ThreadPrimitive.Viewport className="scroll" autoScroll>
          <div className="col thread" style={style} role="log" aria-label={"Conversation with " + employee.name} aria-live="polite">
            <ThreadPrimitive.Empty>
              <div className="intro"><EmployeeMark employee={employee} size={84} halo state={employee.state === "paused" ? "paused" : "idle"} />
                <h2>{employee.name}</h2><p>{employee.role}</p></div>
            </ThreadPrimitive.Empty>
            {managed.failure && (
              <div className={"banner" + (managed.failure.startsWith("Reconnecting") ? "" : " bad")} role="status"><Icon n="alert" /><span>{managed.failure}</span></div>
            )}
            {managed.connected && employee.state === "active" && managed.unconfirmed.length > 0 && (
              <div className="btnrow" aria-label="Unconfirmed submissions">
                {managed.unconfirmed.map((key, index) => (
                  <button className="btn" key={key} onClick={() => void managed.retryInput(key).catch(() => {})}>
                    {managed.unconfirmed.length === 1 ? "Retry unconfirmed submission" : `Retry submission ${index + 1}`}
                  </button>
                ))}
              </div>
            )}
            <ThreadPrimitive.Messages components={{
              UserMessage,
              AssistantMessage: () => <AssistantMessage employee={employee} proactiveIds={proactiveIds} />,
            }} />
            {history.artifacts.length > 0 && (
              <div className="files" aria-label="Files">
                {history.artifacts.map((file) => (
                  <button key={file.id} className="artifact-chip" onClick={() => openFile(file.id, file.name)} aria-busy={downloading === file.id}>
                    <span className="ic"><Icon n="doc" /></span>
                    <span style={{ minWidth: 0 }}><b>{file.name}</b><small>File · {(file.size / 1024).toFixed(file.size < 10240 ? 1 : 0)} KB</small></span>
                    <span className="go">{/\.(md|markdown|txt|csv|json)$/i.test(file.name) ? "Open" : "Download"}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </ThreadPrimitive.Viewport>
        <SelectionToolbarPrimitive.Root className="selection-toolbar">
          <SelectionToolbarPrimitive.Quote className="chip-btn"><Icon n="quote" sm />Quote</SelectionToolbarPrimitive.Quote>
        </SelectionToolbarPrimitive.Root>
        <div className="composer-wrap" style={style}>
          <div className="col">
            <ThreadPrimitive.ScrollToBottom className="scroll-down icon-btn" aria-label="Scroll to the latest"><Icon n="arrowdown" /></ThreadPrimitive.ScrollToBottom>
            <ConversationComposer />
            <div className="composer-note">{employee.name} keeps working after you leave. Updates arrive here.</div>
          </div>
        </div>
      </ThreadPrimitive.Root>
    </PresentationHostContext.Provider>
  );
}
