"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  ActionBarPrimitive, AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive, ThreadPrimitive, useAuiState,
} from "@assistant-ui/react";
import type { ConversationHistory } from "../application/conversation-contract";
import type { ConversationSummary, EmployeeSummary } from "../application/workspace-contract";
import { parseOwnerInteraction, useManagedConversation } from "./managed-conversation-adapter";
import { resolveLook } from "./avatar";
import { Icon } from "./icons";
import { FallbackCard, MessageMarkdown, PresentationHostContext, presentationComponents, type PresentationHost } from "./rich";
import { LiveReconciler, answeredInteractions, useAccount, useWorkspace } from "./workspace-data";
import { EmployeeMark, useNav } from "./ui";

function Reasoning({ text }: { text: string }) {
  return <div className="status-line"><Icon n="check" sm /><span>{text}</span></div>;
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
      <MessagePrimitive.Parts components={{ Text: ({ text }) => <>{text}</>, Image: ({ image }) => <img src={image} alt="" /> }} />
    </MessagePrimitive.Root>
  );
}

function AssistantMessage({ employee, proactiveIds }: { employee: EmployeeSummary; proactiveIds: Set<string> }) {
  const id = useAuiState((s) => s.message.id);
  const running = useAuiState((s) => s.message.status?.type === "running");
  const textual = useAuiState((s) => s.message.content.some((p) => p.type === "text"));
  const copied = useAuiState((s) => s.message.isCopied);
  // One action bar per reply: shown where the employee's turn ends.
  const endsReply = useAuiState((s) => {
    const index = s.thread.messages.findIndex((m) => m.id === s.message.id);
    const next = s.thread.messages[index + 1];
    return !next || next.role === "user";
  });
  return (
    <MessagePrimitive.Root className="msg-ai" aria-label={employee.name}>
      {proactiveIds.has(id) && (
        <div className="meta-line"><EmployeeMark employee={employee} size={22} /><span><b>{employee.name}</b> · Started on their own</span></div>
      )}
      <MessagePrimitive.Parts components={{
        Text: () => <div className="bubble"><MessageMarkdown /></div>,
        Reasoning: ({ text }) => <Reasoning text={text} />,
        Image: ({ image }) => <img src={image} alt="" style={{ maxWidth: "100%", borderRadius: 16 }} />,
        generativeUI: { components: presentationComponents, Fallback: ({ props }) => <FallbackCard props={props} /> },
      }} />
      {textual && endsReply && !running && (
        <div className="actions">
          <ActionBarPrimitive.Root>
            <ActionBarPrimitive.Copy className="icon-btn" aria-label={copied ? "Copied" : "Copy"}><Icon n={copied ? "check" : "copy"} /></ActionBarPrimitive.Copy>
          </ActionBarPrimitive.Root>
        </div>
      )}
    </MessagePrimitive.Root>
  );
}

function Typing() {
  const running = useAuiState((s) => s.thread.isRunning);
  const last = useAuiState((s) => s.thread.messages.at(-1)?.role);
  return running && last === "user" ? <div className="typing" aria-label="Working"><i /><i /><i /></div> : null;
}

function ThreadComposer({ employee }: { employee: EmployeeSummary }) {
  const running = useAuiState((s) => s.thread.isRunning);
  const paused = employee.state !== "active";
  return (
    <ComposerPrimitive.Root className={"composer compact" + (running ? " live" : "")}>
      <ComposerPrimitive.Input className="composer-input" rows={1} aria-label={"Message " + employee.name} disabled={paused}
        placeholder={paused ? `${employee.name} is paused` : running ? `Steer ${employee.name} while they work…` : `Ask ${employee.name}`} />
      <div className="bar">
        <span className="grow" />
        {running
          ? <ComposerPrimitive.Cancel className="send" aria-label="Stop"><Icon n="stop" /></ComposerPrimitive.Cancel>
          : <ComposerPrimitive.Send className="send" aria-label="Send"><Icon n="up" /></ComposerPrimitive.Send>}
      </div>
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
  const account = useAccount();
  const data = useWorkspace();
  const nav = useNav();
  const initial = data.histories[conversation.id]?.history;
  const managed = useManagedConversation(conversation.id, account.fetch, initial);
  const { history } = managed;
  const look = resolveLook(employee.id, employee.appearance, nav.family);
  const scroller = useRef<HTMLDivElement>(null);
  const [downloading, setDownloading] = useState<string | null>(null);

  useEffect(() => { data.markSeen(conversation); }, [conversation.id, conversation.lastActiveAt]); // eslint-disable-line react-hooks/exhaustive-deps
  // The live stream renders here; the workspace keeps only saved snapshots. Each authoritative snapshot the
  // stream connects with, and each settled change after it (an item completes or the session status changes),
  // supersedes the saved copy, so the workspace marks it as reconciling and re-reads it. The first snapshot is
  // never assumed to match the saved copy.
  const reconciler = useRef(new LiveReconciler());
  useEffect(() => {
    if (reconciler.current.observe(managed.connected, history)) data.invalidate(conversation.id);
  }, [history, managed.connected]); // eslint-disable-line react-hooks/exhaustive-deps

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
    <AssistantRuntimeProvider runtime={managed.runtime}>
      <PresentationHostContext.Provider value={host}>
        {headerSlot && createPortal(<WorkingPill employee={employee} />, headerSlot)}
        <ThreadPrimitive.Root className="thread-root" style={{ display: "contents" }}>
          <ThreadPrimitive.Viewport className="scroll" ref={scroller} autoScroll>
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
              <Typing />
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
          <div className="composer-wrap" style={style}>
            <div className="col">
              <ThreadComposer employee={employee} />
              <div className="composer-note">{employee.name} keeps working after you leave. Updates arrive here.</div>
            </div>
          </div>
        </ThreadPrimitive.Root>
      </PresentationHostContext.Provider>
    </AssistantRuntimeProvider>
  );
}
