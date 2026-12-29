"use client";

import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { TaskTray } from "./assistant-ui/elements/agent-status.aui";
import { clockWords, dateTime } from "../application/cafe-clock";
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
import { SourceHelp } from "./live-browser";
import { useConversationRuntime, useManagedConversationView } from "./conversation-runtime";
import type { ManagedConversation } from "./managed-conversation-adapter";
import { Icon } from "./icons";
import { ArtifactCard } from "./assistant-ui/elements/artifact-card";
import { ToolFallback } from "./assistant-ui/elements/tool-fallback.aui";
import { sourceLine, toolLabel } from "./tool-labels";
import { ActionPart } from "./rich";
import { ComposerTriggerPopover } from "./assistant-ui/elements/composer-trigger-popover.aui";
import { DirectiveText } from "./assistant-ui/elements/directive-text.aui";
import { TaskCard, TaskGroup } from "./assistant-ui/elements/task-card.aui";
import { useWorkspace } from "./workspace-data";
import { EmployeeMark, useNav } from "./ui";
import { Home } from "./home";
import { AccessBanner } from "./cafe-opening";
import { BrowserApprovalHistory } from "./computer-panel";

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

  // @-mentions of colleagues. The directive carries the colleague's ID, which `message_coworker` takes.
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
const BrowserViewContext = createContext<{view?:ManagedConversation}>({});
/** Sign-in records from OpenAI's retired hosted browser, on the turn that made them (read-only history). */
function MessageBrowserApprovals() {
  const {view}=useContext(BrowserViewContext);
  const runId=useAuiState(s=>s.message.role==="assistant"?s.message.metadata.runId:undefined);
  const lastForTurn=useAuiState(s=>s.message.role==="assistant"&&s.thread.messages.findLast(m=>m.role==="assistant"&&m.metadata.runId===runId)?.id===s.message.id);
  if(!view||!runId||!lastForTurn) return null;
  return <BrowserApprovalHistory history={view.history} turnId={runId}/>;
}
function MessageArtifacts() {
  const nav = useNav(), { business } = useWorkspace();
  const files = useAuiState(s => s.message.metadata.custom.artifacts) as ConversationHistory["artifacts"] | undefined;
  if (nav.view.name !== "thread" || !files?.length) return null;
  const conversationId = nav.view.id;
  return <div className="files" aria-label="Files from this response">
    {files.map(file => <button key={file.id} type="button" className="aui-kit"
      onClick={() => nav.openPanel({kind:"file", conversationId, artifactId:file.id, name:file.name})}
      aria-label={"Open or download " + file.name}>
      <ArtifactCard title={file.name} meta={"File · " + (file.size / 1024).toFixed(file.size < 10240 ? 1 : 0) + " KB" + (file.createdAt ? " · "+clockWords(file.createdAt*1000, business?.timezone, dateTime) : "") + (files.filter(other=>other.name===file.name).length>1?" · "+file.id.slice(-8):"")} />
    </button>)}
  </div>;
}
// A step shows what the employee is doing, never its raw call input or output: those
// are the employee's working material, and the employee reports the result in its reply.
// What waits on the owner is not a step: it is a card of its own in the conversation.
const NativeToolFallback: import("@assistant-ui/react").ToolCallMessagePartComponent = props => props.approval!=null
  ? <ActionPart {...props}/>
  : props.messages!==undefined
  ? <TaskCard part={{...props, argsText:"", result:undefined}}/>
  : <ToolFallback {...props} toolName={toolLabel(props.toolName)} argsText="" result={undefined}/>;
function MessageSources() {
  const line = useAuiState(s => sourceLine(s.message.metadata.custom.sources as string[] | undefined ?? []));
  return line ? <p className="answer-source">{line}</p> : null;
}
function MessageFooter(){return <><MessageSources/><MessageBrowserApprovals/><MessageArtifacts/></>}
// Progress and reasoning stay in the native history. Tool groups, owner
// actions, colleague cards and final messages have separate native slots.
const conversationComponents = { ReasoningGroup: () => null, TaskGroup, ToolFallback: NativeToolFallback, ComposerExtra: EmployeePicker, ComposerTriggers: ConversationTriggers, MessageHeader: ProactiveHeader, MessageFooter, UserText: DirectiveText };

// Employee availability is business state, not the conversation execution state.
export function EmployeeStatus({ employee }: { employee: EmployeeSummary }) {
  const { employeeStatePending, access } = useWorkspace();
  const pending = employeeStatePending[employee.id];
  const label = pending === "paused" ? "Pausing…" : pending === "active" ? "Resuming…"
    : employee.state === "paused" ? "Paused" : null;
  // The café's own pause is not the owner's: say why, and what starts the team again.
  if (label === "Paused" && access && access.state !== "open") return <AccessBanner />;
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
  const history: ConversationHistory | undefined = managed?.history;

  useEffect(() => { if (!draft && conversation) data.markSeen(conversation); }, [conversation?.id, conversation?.lastActiveAt, draft]); // eslint-disable-line react-hooks/exhaustive-deps

  // The café computer is available in every conversation and Ongoing work thread where its owner has one.
  const computerId = history?.ownerBrowser ? managed?.id : undefined;
  const threadReady = !showingHome && !!(managed && employee && conversation && history);
  return (
    <>
      {threadReady && conversation && computerId && headerSlot && createPortal(<><button type="button" className="icon-btn round" aria-label="Open computer" title="Computer" aria-pressed={nav.panel?.kind === "computer"} onClick={() => nav.openPanel(nav.panel?.kind === "computer" ? null : { kind: "computer", conversationId: computerId })}><Monitor size={21} /></button></>, headerSlot)}
      <BrowserViewContext.Provider value={{view:managed}}>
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
            {managed.widgetFailure && <div className="banner" role="status">{managed.widgetFailure}</div>}
            {managed.feedbackFailure && <div className="banner bad" role="status">{managed.feedbackFailure}</div>}
            {managed.earlierFailure && <div className="banner bad" role="status">{managed.earlierFailure}</div>}
            {managed.connected && managed.expiredInput && <div role="status" className="banner">An earlier send could not be confirmed. Check saved messages before sending again.</div>}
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
        {history.retired ? <p className="composer-note" role="status">This conversation used OpenAI's retired computer, so it's read-only now. Start a new conversation to continue on the café computer.</p>
          : <SourceHelp key={managed.id} managed={managed} employee={employee} />}
        <SelectionToolbarPrimitive.Root className="selection-toolbar">
          <SelectionToolbarPrimitive.Quote className="chip-btn"><Icon n="quote" sm />Quote</SelectionToolbarPrimitive.Quote>
        </SelectionToolbarPrimitive.Root>
        </> : null}
        threadStatus={managed && employee && history ? <><TaskTray/><EmployeeStatus employee={employee} /></> : null}
        threadNote={employee ? <div className="composer-note">{employee.name} keeps working after you leave. Updates arrive here.</div> : null}
      />
      </BrowserViewContext.Provider>
    </>
  );
}
