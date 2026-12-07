"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TaskTray } from "./assistant-ui/elements/agent-status.aui";
import { ConnectionState } from "./assistant-ui/elements/connection-state";
import { DropdownMenu } from "radix-ui";
import { Monitor } from "lucide-react";
import { createPortal } from "react-dom";
import {
  SelectionToolbarPrimitive, defaultDirectiveFormatter,
  unstable_useSlashCommandAdapter, useAuiState, type TriggerAdapter, type Unstable_SlashCommand,
} from "@assistant-ui/react";
import type { ConversationHistory } from "../application/conversation-contract";
import { type ConversationSummary, type EmployeeSummary } from "../application/workspace-contract";
import { useConversationRuntime, useManagedConversationView } from "./conversation-runtime";
import type { ManagedConversation } from "./managed-conversation-adapter";
import { Icon } from "./icons";
import { ArtifactCard } from "./assistant-ui/elements/artifact-card";
import { ToolFallback } from "./assistant-ui/elements/tool-fallback.aui";
import { toolLabel } from "./tool-labels";
import { ComposerTriggerPopover } from "./assistant-ui/elements/composer-trigger-popover.aui";
import { DirectiveText } from "./assistant-ui/elements/directive-text.aui";
import { TaskCard, TaskGroup } from "./assistant-ui/elements/task-card.aui";
import { useWorkspace } from "./workspace-data";
import { EmployeeMark, useNav } from "./ui";
import { Home } from "./home";

/** Product-only adapters into the maintained registry composer. */
function ConversationTriggers() {
  const { employee } = useConversationRuntime();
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

  return <>
    <ComposerTriggerPopover char="/" adapter={slash.adapter} action={{ ...slash.action, removeOnExecute: true }} />
    <ComposerTriggerPopover char="@" adapter={mentions} directive={{ formatter: defaultDirectiveFormatter }} />
  </>;
}
function EmployeePicker() {
  const {employee:selected,chooseEmployee}=useConversationRuntime();
  const data=useWorkspace();
  const draft=useAuiState(s=>s.threadListItem.status==="new");
  if(!draft||!selected) return null;
  return (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type="button" className="chip-btn" aria-label={"Ask " + selected.name + ". Choose who to ask"}>
                <EmployeeMark employee={selected} size={22} />{selected.name}<Icon n="down" sm />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu-pop" side="top" align="start" sideOffset={8} aria-label="Choose who to ask">
                <DropdownMenu.RadioGroup value={selected.id} onValueChange={chooseEmployee}>
                  {data.employees.filter((e) => e.state === "active").map((e) => (
                    <DropdownMenu.RadioItem key={e.id} value={e.id} className="menu-item">
                      <EmployeeMark employee={e} size={28} /><span><b style={{ fontWeight: 550 }}>{e.name}</b><small>{e.role}</small></span>
                      <DropdownMenu.ItemIndicator className="menu-check"><Icon n="check" sm /></DropdownMenu.ItemIndicator>
                    </DropdownMenu.RadioItem>
                  ))}
                </DropdownMenu.RadioGroup>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>

  );
}
function ProactiveHeader() {
  const {employee}=useConversationRuntime();
  const proactive=useAuiState(s=>s.message.metadata.custom.proactive===true);
  return employee&&proactive?<div className="meta-line"><EmployeeMark employee={employee} size={22}/><span><b>{employee.name}</b> · Started on their own</span></div>:null;
}
const NativeToolFallback: import("@assistant-ui/react").ToolCallMessagePartComponent = props => props.messages!==undefined
  ? <TaskCard part={props}/>
  : <ToolFallback {...props} toolName={toolLabel(props.toolName)} result={props.artifact==="native_result_unavailable"?undefined:props.result}/>;
const conversationComponents = { TaskGroup, ToolFallback: NativeToolFallback, ComposerExtra: EmployeePicker, ComposerTriggers: ConversationTriggers, MessageHeader: ProactiveHeader, UserText: DirectiveText };

function ConversationStatus({ employee, history, submitting }: { employee: EmployeeSummary; history: ConversationHistory; submitting: boolean }) {
  const { employeeStatePending } = useWorkspace();
  const running = useAuiState(s => s.thread.isRunning);
  const preparing = useAuiState(s => !!s.composer.submission);
  const pending = employeeStatePending[employee.id];
  const label = pending === "paused" ? "Pausing…" : pending === "active" ? "Resuming…"
    : employee.state === "paused" ? "Paused"
    : history.status === "requires_action" && running ? "Waiting for your input"
    : !running && (preparing || submitting) ? "Sending…" : null;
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
  const [downloading, setDownloading] = useState<string | null>(null);

  useEffect(() => { if (!draft && conversation) data.markSeen(conversation); }, [conversation?.id, conversation?.lastActiveAt, draft]); // eslint-disable-line react-hooks/exhaustive-deps

  const hosted = conversation && data.conversations.find(c => c.hostedParent === conversation.id && c.employee.id === employee?.id);
  const computerId = history?.environment ? conversation?.id : hosted?.id;
  const computerHistory = history?.environment ? history : hosted ? data.histories[hosted.id]?.history : undefined;
  const computerApproval = computerHistory?.approvals?.some(approval => approval.computerRequest) === true;
  const openedFor = useRef<string | undefined>(undefined);
  // Follow native browser activity or approval, not ordinary shell commands.
  // The delegated session uses the same existing viewer and owner approval API.
  const computerTurn = computerHistory?.activeTurnId ?? computerHistory?.approvals?.find(approval => approval.computerRequest)?.turnId;
  const needsComputer = computerApproval || computerHistory?.items.some(item => item.turn_id === computerTurn && item.type === "computer_use_call");
  useEffect(() => {
    if (!managed?.connected || !computerId || !computerTurn || !needsComputer || openedFor.current === computerTurn) return;
    if (!nav.panel) {
      openedFor.current = computerTurn;
      nav.openPanel({ kind: "computer", conversationId: computerId });
    }
  }, [managed?.connected, computerId, computerTurn, needsComputer, nav.panel, nav.openPanel]);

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

  const threadReady = !showingHome && !!(managed && employee && conversation && history);
  return (
    <>
      {threadReady && conversation && computerId && headerSlot && createPortal(<><button type="button" className="icon-btn round" aria-label="Open computer" title="Computer" aria-pressed={nav.panel?.kind === "computer"} onClick={() => nav.openPanel(nav.panel?.kind === "computer" ? null : { kind: "computer", conversationId: computerId })}><Monitor size={21} /></button></>, headerSlot)}
      <Home preselect={preselect} showingHome={showingHome} components={conversationComponents}
        threadWelcome={employee && <div className="intro"><EmployeeMark employee={employee} size={84} halo state={employee.state === "paused" ? "paused" : "idle"} /><h2>{employee.name}</h2><p>{employee.role}</p></div>}
        beforeMessages={managed && employee && conversation && history ? <>
            {managed.failure && (
              <div className="banner bad" role="status"><Icon n="alert" /><span>{managed.failure}</span></div>
            )}
            {history.status === "failed" && employee.state === "active" && (
              <div className="banner bad" role="status"><Icon n="alert" /><span>This native session has ended. Review saved work and continue unfinished work in a new conversation.</span><button className="chip-btn" onClick={() => nav.go({ name: "home", employee: employee.id })}>New conversation</button></div>
            )}
            {managed.reconnecting && <div role="status"><ConnectionState phase="reconnecting" className="aui-kit" />{managed.connectionIssue && <p className="status-line">{managed.connectionIssue}</p>}</div>}
            {computerApproval && computerId && <div className="banner" role="status"><Icon n="alert" /><span>Computer needs your input.</span><button className="chip-btn" onClick={() => nav.openPanel({kind:"computer",conversationId:computerId})}>Open request</button></div>}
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
        </> : showingHome ? null : fallback}
        afterMessages={managed && conversation && history ? <>
            {history.artifacts.length > 0 && (
              <div className="files" aria-label="Files">
                {history.artifacts.map((file) => (
                  <button key={file.id} type="button" className="aui-kit" onClick={() => openFile(file.id, file.name)} aria-label={"Open or download " + file.name} aria-busy={downloading === file.id}>
                    <ArtifactCard title={file.name} meta={"File · " + (file.size / 1024).toFixed(file.size < 10240 ? 1 : 0) + " KB"} />
                  </button>
                ))}
              </div>
            )}
        <SelectionToolbarPrimitive.Root className="selection-toolbar">
          <SelectionToolbarPrimitive.Quote className="chip-btn"><Icon n="quote" sm />Quote</SelectionToolbarPrimitive.Quote>
        </SelectionToolbarPrimitive.Root>
        </> : null}
        threadStatus={managed && employee && history ? <><TaskTray/><ConversationStatus employee={employee} history={history} submitting={managed.submitting} /></> : null}
        threadNote={employee ? <div className="composer-note">{employee.name} keeps working after you leave. Updates arrive here.</div> : null}
      />
    </>
  );
}
