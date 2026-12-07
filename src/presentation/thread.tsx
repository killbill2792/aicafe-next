"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { ThumbsUp, ThumbsDown, Monitor } from "lucide-react";
import { createPortal } from "react-dom";
import {
  ActionBarPrimitive, AttachmentPrimitive, ComposerPrimitive, ErrorPrimitive, MessagePartPrimitive, MessagePrimitive, SelectionToolbarPrimitive,
  ThreadPrimitive, defaultDirectiveFormatter, groupPartByType, unstable_useComposerInputHistory,
  unstable_useSlashCommandAdapter, useAui, useAuiState, type TriggerAdapter, type Unstable_SlashCommand,
} from "@assistant-ui/react";
import type { ConversationHistory } from "../application/conversation-contract";
import { type ConversationSummary, type EmployeeSummary } from "../application/workspace-contract";
import { useConversationRuntime, useManagedConversationView } from "./conversation-runtime";
import type { ManagedConversation } from "./managed-conversation-adapter";
import { resolveLook } from "./avatar";
import { Icon } from "./icons";
import { MessageMarkdown } from "./rich";
import { ArtifactCard } from "./assistant-ui/elements/artifact-card";
import { Reasoning, ReasoningContent, ReasoningRoot, ReasoningText, ReasoningTrigger } from "./assistant-ui/elements/reasoning.aui";
import { ToolFallback } from "./assistant-ui/elements/tool-fallback.aui";
import { toolLabel } from "./tool-labels";
import { ComposerTriggerPopover } from "./assistant-ui/elements/composer-trigger-popover.aui";
import { DirectiveText } from "./assistant-ui/elements/directive-text.aui";
import { ToolGroupContent, ToolGroupRoot, ToolGroupTrigger } from "./assistant-ui/elements/tool-group.aui";
import { useWorkspace } from "./workspace-data";
import { EmployeeMark, useNav } from "./ui";
import { Home } from "./home";

/** Reasoning and tool calls fold into Assistant UI's own working-steps groups. Generative UI calls (`present`,
 * `prompt_user`) are standalone, so they render on their own surface outside the groups. */
const stepGroupsBase = groupPartByType({
  reasoning: ["group-chainOfThought", "group-reasoning"],
  "tool-call": ["group-chainOfThought", "group-tool"],
  "standalone-tool-call": [],
});
const stepGroups: typeof stepGroupsBase = (part, context) =>
  part.type === "tool-call" && part.approval && part.approval.approved === undefined
    ? [] : stepGroupsBase(part, context);

/** An attachment in a message or the composer: images show themselves, files show their name. */
function AttachmentTile({ removable }: { removable?: boolean }) {
  const attachment = useAuiState((s) => s.attachment);
  const nav = useNav();
  const extracted = attachment.type === "document" ? attachment.content?.find(part => part.type === "text") : undefined;
  const documentText = extracted?.type === "text" ? extracted.text.replace(/^<attachment name="[^"]*">\n/, "").replace(/\n<\/attachment>$/, "") : undefined;
  const mounted = documentText?.startsWith("Original file in the hosted workspace: ");
  const preview = mounted ? undefined : documentText;
  const file = attachment.type === "image" ? attachment.file : undefined;
  const [previewUrl, setPreviewUrl] = useState<string>();
  useEffect(() => {
    if (!file) { setPreviewUrl(undefined); return; }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const image = attachment.type === "image"
    ? attachment.content?.find((part) => part.type === "image")?.image ?? previewUrl
    : undefined;
  return (
    <AttachmentPrimitive.Root className={"attachment" + (image ? " image" : "")}>
      {image ? <img src={image} alt={attachment.name} /> : <><Icon n="doc" sm />{preview ? <button type="button" className="chip-btn" aria-label={"Preview " + attachment.name} onClick={()=>nav.openPanel({kind:"document", title:attachment.name, byline:"Extracted text · original file not retained in conversation history",markdown:preview,plainText:true})}><AttachmentPrimitive.Name /></button> : <AttachmentPrimitive.Name />}</>}
      {removable && <AttachmentPrimitive.Remove className="icon-btn" aria-label={"Remove " + attachment.name}><Icon n="x" sm /></AttachmentPrimitive.Remove>}
    </AttachmentPrimitive.Root>
  );
}

function ComposerAttachment() { return <AttachmentTile removable />; }

function UserMessage() {
  return (
    <MessagePrimitive.Root className="msg-user aui-kit" aria-label="You">
      <MessagePrimitive.Quote>{({ text }) => <blockquote className="msg-quote">{text}</blockquote>}</MessagePrimitive.Quote>
      <div className="attachments"><MessagePrimitive.Attachments components={{ Attachment: AttachmentTile }} /></div>
      <MessagePrimitive.Parts components={{ Text: DirectiveText }} />
    </MessagePrimitive.Root>
  );
}

// A module-level component keeps the same React identity through native deltas.
function AssistantMessage() {
  const { employee } = useConversationRuntime();
  const proactive = useAuiState((s) => s.message.metadata.custom.proactive === true);
  const textual = useAuiState((s) => s.message.content.some((p) => p.type === "text"));
  const copied = useAuiState((s) => s.message.isCopied);
  const rateable = useAuiState((s) => s.thread.capabilities.feedback && s.message.status?.type === "complete" && typeof s.message.metadata.custom.feedbackItemId === "string");
  const speaking = useAuiState((s) => !!s.message.speech);
  const speech = useAuiState((s) => s.thread.capabilities.speech);
  if (!employee) return null;
  return (
    <MessagePrimitive.Root className="msg-ai aui-kit" aria-label={employee.name}>
      {proactive && (
        <div className="meta-line"><EmployeeMark employee={employee} size={22} /><span><b>{employee.name}</b> · Started on their own</span></div>
      )}
      <MessagePrimitive.GroupedParts groupBy={stepGroups}>
        {({ part, children }) => {
          switch (part.type) {
            case "group-chainOfThought": return <div>{children}</div>;
            case "group-reasoning": {
              const working = part.status.type === "running";
              return (
                <ReasoningRoot streaming={working}>
                  <ReasoningTrigger active={working} />
                  <ReasoningContent aria-busy={working}><ReasoningText>{children}</ReasoningText></ReasoningContent>
                </ReasoningRoot>
              );
            }
            case "group-tool": {
              return (
                <ToolGroupRoot>
                  <ToolGroupTrigger count={part.indices.length} active={part.status.type === "running"} />
                  <ToolGroupContent>{children}</ToolGroupContent>
                </ToolGroupRoot>
              );
            }
            case "indicator": return null;
            case "data": return part.dataRendererUI;
            case "text": return <div className="bubble"><MessageMarkdown /></div>;
            case "reasoning": return <Reasoning {...part} />;
            case "image": return <img src={part.image} alt="" style={{ maxWidth: "100%", borderRadius: 16 }} />;
            case "tool-call": {
              return part.toolUI ?? <>
              <ToolFallback {...part} toolName={toolLabel(part.toolName)}
                result={part.artifact === "native_result_unavailable" ? undefined : part.result} />
              <MessagePartPrimitive.Messages>
                {({ message }) => message.role === "user" ? <UserMessage /> : (
                  <MessagePrimitive.Root className="msg-ai"><MessagePrimitive.Parts components={{ Text: MessageMarkdown }} /></MessagePrimitive.Root>
                )}
              </MessagePartPrimitive.Messages>
            </>;
            }
            default: return null;
          }
        }}
      </MessagePrimitive.GroupedParts>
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
          {rateable && <>
            <ActionBarPrimitive.FeedbackPositive className="icon-btn" aria-label="Good response"><ThumbsUp size={16} /></ActionBarPrimitive.FeedbackPositive>
            <ActionBarPrimitive.FeedbackNegative className="icon-btn" aria-label="Bad response"><ThumbsDown size={16} /></ActionBarPrimitive.FeedbackNegative>
          </>}
        </ActionBarPrimitive.Root>
      )}
    </MessagePrimitive.Root>
  );
}

export type HomeChoice = {
  employees: EmployeeSummary[];
  selected: EmployeeSummary | undefined;
  onSelect: (id: string) => void;
  placeholder: string;
  autoFocus?: boolean;
};

/**
 * The native composer, for an open conversation or, on Home, the thread list's new thread. Both take images and
 * text files (dropped, pasted or picked), a quote of selected reply text, and dictation.
 */
export function ConversationComposer({ home }: { home?: HomeChoice }) {
  const { employee } = useConversationRuntime();
  const aui = useAui();
  const running = useAuiState((s) => s.thread.isRunning);
  const canSteer = useAuiState((s) => !s.thread.isDisabled && s.composer.canSend);
  const dictation = useAuiState((s) => s.thread.capabilities.dictation);
  const history = unstable_useComposerInputHistory();
  const nav = useNav();
  const data = useWorkspace();

  // Slash commands run existing owner operations for the employee in this composer.
  const commandsFor = employee;
  const commands = useMemo<Unstable_SlashCommand[]>(() => {
    const list: Unstable_SlashCommand[] = [
      { id: "new", description: "Start a new conversation", execute: () => nav.go({ name: "home" }) },
      { id: "work", description: "Open Work", execute: () => nav.go({ name: "work" }) },
    ];
    if (!commandsFor || data.employeeStatePending[commandsFor.id]) return list;
    const state = (next: "active" | "paused", message: string) => async () => {
      try {
        await data.changeEmployeeState(commandsFor.id, next);
        nav.toast(message);
      } catch {
        void data.refreshCatalog();
        nav.toast("That change wasn't confirmed. Try again.");
      }
    };
    return [
      commandsFor.state === "active"
        ? { id: "pause", description: `Pause ${commandsFor.name}. Routines and ongoing work are on hold.`, execute: state("paused", `${commandsFor.name} is paused.`) }
        : { id: "resume", description: `Resume ${commandsFor.name}`, execute: state("active", `${commandsFor.name} resumed.`) },
      { id: "profile", description: `Open ${commandsFor.name}'s profile, routines and lessons`, execute: () => nav.go({ name: "employee", id: commandsFor.id }) },
      ...list,
    ];
  }, [commandsFor, data, nav]);
  const slash = unstable_useSlashCommandAdapter({ commands });

  // @-mentions of colleagues. The directive carries the colleague's ID, which `ask_coworker` takes.
  const mentions = useMemo<TriggerAdapter>(() => {
    const items = data.employees
      .filter((colleague) => colleague.state === "active" && colleague.id !== employee?.id)
      .map((colleague) => ({ id: colleague.id, type: "coworker", label: colleague.name, description: colleague.role }));
    return {
      categories: () => [],
      categoryItems: () => [],
      search: (query: string) => items.filter((item) => item.label.toLowerCase().includes(query.toLowerCase())),
    };
  }, [data.employees, employee?.id]);
  const paused = !home && employee?.state !== "active";
  const name = employee?.name ?? "your team";
  const placeholder = home?.placeholder ?? (paused ? `${name} is paused` : running ? `Steer ${name} while they work…` : `Ask ${name}`);
  const body = (
    <>
      <ComposerPrimitive.Quote className="composer-quote">
        <Icon n="quote" sm /><ComposerPrimitive.QuoteText />
        <ComposerPrimitive.QuoteDismiss className="icon-btn" aria-label="Remove quote"><Icon n="x" sm /></ComposerPrimitive.QuoteDismiss>
      </ComposerPrimitive.Quote>
      <div className="attachments"><ComposerPrimitive.Attachments components={{ Attachment: ComposerAttachment }} /></div>
      <ComposerPrimitive.Input className="composer-input" rows={1} aria-label={"Message " + name} placeholder={placeholder}
        autoFocus={home?.autoFocus} {...history} />
      <ComposerPrimitive.If dictation><ComposerPrimitive.DictationTranscript className="dictation" /></ComposerPrimitive.If>
      <div className="bar">
        {home?.selected && (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type="button" className="chip-btn" aria-label={"Ask " + home.selected.name + ". Choose who to ask"}>
                <EmployeeMark employee={home.selected} size={22} />{home.selected.name}<Icon n="down" sm />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu-pop" side="top" align="start" sideOffset={8} aria-label="Choose who to ask">
                <DropdownMenu.RadioGroup value={home.selected.id} onValueChange={home.onSelect}>
                  {home.employees.filter((e) => e.state === "active").map((e) => (
                    <DropdownMenu.RadioItem key={e.id} value={e.id} className="menu-item">
                      <EmployeeMark employee={e} size={28} /><span><b style={{ fontWeight: 550 }}>{e.name}</b><small>{e.role}</small></span>
                      <DropdownMenu.ItemIndicator className="menu-check"><Icon n="check" sm /></DropdownMenu.ItemIndicator>
                    </DropdownMenu.RadioItem>
                  ))}
                </DropdownMenu.RadioGroup>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}

        <ComposerPrimitive.AddAttachment className="icon-btn" aria-label="Attach a file"><Icon n="clip" /></ComposerPrimitive.AddAttachment>
        {dictation && (
          <>
            <ComposerPrimitive.If dictation={false}><ComposerPrimitive.Dictate className="icon-btn" aria-label="Dictate"><Icon n="mic" /></ComposerPrimitive.Dictate></ComposerPrimitive.If>
            <ComposerPrimitive.If dictation><ComposerPrimitive.StopDictation className="icon-btn" aria-label="Stop dictating"><Icon n="stop" /></ComposerPrimitive.StopDictation></ComposerPrimitive.If>
          </>
        )}
        <span className="grow" />
        {running && !home
          ? <>
              <ComposerPrimitive.Cancel className="send" aria-label="Stop"><Icon n="stop" /></ComposerPrimitive.Cancel>
              <button type="button" className="send" aria-label="Send direction" disabled={!canSteer}
                onClick={() => aui.composer.send({ steer: true })}><Icon n="up" /></button>
            </>
          : <ComposerPrimitive.Send className="send" aria-label="Send"><Icon n="up" /></ComposerPrimitive.Send>}
      </div>
    </>
  );
  return (
    <ComposerPrimitive.TriggerPopoverRoot>
      <ComposerPrimitive.Root className={"composer aui-kit" + (home ? "" : " compact") + (running && !home ? " live" : "")} style={{ position: "relative" }}>
        <ComposerPrimitive.AttachmentDropzone className="dropzone">{body}</ComposerPrimitive.AttachmentDropzone>
        <ComposerTriggerPopover char="/" adapter={slash.adapter} action={{ ...slash.action, removeOnExecute: true }} />
        <ComposerTriggerPopover char="@" adapter={mentions} directive={{ formatter: defaultDirectiveFormatter }} />
      </ComposerPrimitive.Root>
    </ComposerPrimitive.TriggerPopoverRoot>
  );
}

function ConversationStatus({ employee, history, submitting }: { employee: EmployeeSummary; history: ConversationHistory; submitting: boolean }) {
  const { employeeStatePending } = useWorkspace();
  const running = useAuiState(s => s.thread.isRunning);
  const preparing = useAuiState(s => !!s.composer.submission);
  const pending = employeeStatePending[employee.id];
  const label = pending === "paused" ? "Pausing…" : pending === "active" ? "Resuming…"
    : employee.state === "paused" ? "Paused"
    : history.status === "requires_action" && running ? "Waiting for your input"
    : running ? "Working…" : preparing || submitting ? "Sending…" : null;
  // One stable status surface on desktop and mobile; Stop lives only in the composer.
  return label ? <div className="status-line working-pill" role="status">{label}</div> : null;
}

type ThreadViewProps = {
  conversation?: ConversationSummary; employee?: EmployeeSummary; headerSlot: HTMLElement | null; draft?: boolean;
  showingHome: boolean; preselect?: string; fallback?: ReactNode;
};

export function ThreadView(props: ThreadViewProps) {
  const managed = useManagedConversationView(props.conversation?.id ?? "");
  return <ThreadViewContent {...props} managed={managed} />;
}

function ThreadViewContent({ conversation, employee, headerSlot, managed, draft, showingHome, preselect, fallback }: ThreadViewProps & { managed?: ManagedConversation }) {
  const data = useWorkspace();
  const nav = useNav();
  const history = managed?.history;
  const look = employee ? resolveLook(employee.id, employee.appearance, nav.family) : undefined;
  const [downloading, setDownloading] = useState<string | null>(null);

  useEffect(() => { if (!draft && conversation) data.markSeen(conversation); }, [conversation?.id, conversation?.lastActiveAt, draft]); // eslint-disable-line react-hooks/exhaustive-deps

  const computerApproval = history?.approvals?.some(approval => approval.computerRequest) === true;
  const openedFor = useRef<string | undefined>(undefined);
  // Open once per native active turn; closing the pane does not cancel or restart execution.
  const computerTurn = history?.activeTurnId ?? history?.approvals?.find(approval => approval.computerRequest)?.turnId;
  const needsComputer = history?.approvals?.some(approval => approval.computerRequest) ||
    history?.items.some(item => item.turn_id === computerTurn && (item.type === "computer_use_call" || item.type === "command_execution"));
  useEffect(() => {
    if (!managed?.connected || !history?.environment || !conversation || !computerTurn || !needsComputer || openedFor.current === computerTurn) return;
    if (!nav.panel) {
      openedFor.current = computerTurn;
      nav.openPanel({ kind: "computer", conversationId: conversation.id });
    }
  }, [managed?.connected, history?.environment, computerTurn, needsComputer, nav.panel, nav.openPanel, conversation?.id]);

  async function openFile(artifactId: string, name: string) {
    if (!managed || !conversation) return;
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

  const style = look ? { "--emp": look.accent } as CSSProperties : undefined;
  const threadReady = !showingHome && !!(managed && employee && conversation && history);
  return (
    <>
      {threadReady && conversation && headerSlot && createPortal(<><button type="button" className="icon-btn round" aria-label="Open computer" title="Computer" aria-pressed={nav.panel?.kind === "computer"} onClick={() => nav.openPanel(nav.panel?.kind === "computer" ? null : { kind: "computer", conversationId: conversation.id })}><Monitor size={21} /></button></>, headerSlot)}
      <Home preselect={preselect} showingHome={showingHome} threadReady={threadReady} style={style}
        threadBody={managed && employee && conversation && history ? <>
          <div className="col thread" style={style} role="log" aria-label={"Conversation with " + employee.name} aria-live="polite">
            <ThreadPrimitive.Empty>
              <div className="intro"><EmployeeMark employee={employee} size={84} halo state={employee.state === "paused" ? "paused" : "idle"} />
                <h2>{employee.name}</h2><p>{employee.role}</p></div>
            </ThreadPrimitive.Empty>
            {managed.failure && (
              <div className="banner bad" role="status"><Icon n="alert" /><span>{managed.failure}</span></div>
            )}
            {history.status === "failed" && employee.state === "active" && (
              <div className="banner bad" role="status"><Icon n="alert" /><span>This native session has ended. Review saved work and continue unfinished work in a new conversation.</span><button className="chip-btn" onClick={() => nav.go({ name: "home", employee: employee.id })}>New conversation</button></div>
            )}
            {managed.reconnecting && <div className="status-line" role="status">{managed.connectionIssue ?? "Reconnecting… saved messages remain visible."}</div>}
            {computerApproval && <div className="banner" role="status"><Icon n="alert" /><span>Computer needs your input.</span><button className="chip-btn" onClick={() => nav.openPanel({kind:"computer",conversationId:conversation.id})}>Open request</button></div>}
            {managed.widgetFailure && <div className="banner" role="status">{managed.widgetFailure}</div>}
            {managed.feedbackFailure && <div className="banner bad" role="status">{managed.feedbackFailure}</div>}
            {managed.connected && employee.state === "active" && history.status !== "failed" && history.status !== "budget_reached" && managed.unconfirmed.length > 0 && (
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
              AssistantMessage,
            }} />
            {history.artifacts.length > 0 && (
              <div className="files" aria-label="Files">
                {history.artifacts.map((file) => (
                  <button key={file.id} type="button" className="aui-kit" onClick={() => openFile(file.id, file.name)} aria-label={"Open or download " + file.name} aria-busy={downloading === file.id}>
                    <ArtifactCard title={file.name} meta={"File · " + (file.size / 1024).toFixed(file.size < 10240 ? 1 : 0) + " KB"} />
                  </button>
                ))}
              </div>
            )}
          </div>
        <SelectionToolbarPrimitive.Root className="selection-toolbar">
          <SelectionToolbarPrimitive.Quote className="chip-btn"><Icon n="quote" sm />Quote</SelectionToolbarPrimitive.Quote>
        </SelectionToolbarPrimitive.Root>
        </> : fallback ?? <div role="status" className="col mgmt">Opening conversation…</div>}
        threadStatus={managed && employee && history ? <>
          <ThreadPrimitive.ScrollToBottom className="scroll-down icon-btn" aria-label="Scroll to the latest"><Icon n="arrowdown" /></ThreadPrimitive.ScrollToBottom>
          <ConversationStatus employee={employee} history={history} submitting={managed.submitting} />
        </> : null}
        threadNote={employee ? <div className="composer-note">{employee.name} keeps working after you leave. Updates arrive here.</div> : null}
        renderComposer={home => !showingHome && (history?.status === "failed" || history?.status === "budget_reached") ? null : <ConversationComposer home={home} />}
      />
    </>
  );
}
