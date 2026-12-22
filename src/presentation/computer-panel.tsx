"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Tabs } from "radix-ui";
import { Download, FolderOpen, Monitor, Terminal } from "lucide-react";
import type { EmployeeSummary } from "../application/workspace-contract";
import { TerminalBlock } from "./assistant-ui/elements/terminal-block";
import type { NativeTraceItem, WorkspaceFile, WorkspaceFileList } from "../application/conversation-contract";
import type { ManagedConversation } from "./managed-conversation-adapter";
import { useAuiState, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { ApprovalCard } from "./assistant-ui/elements/approval-card";
import { BrowserControl } from "./live-browser";
import { fileBase64 } from "./document-attachment";

/** Sign-in records saved by OpenAI's retired hosted browser are credential-free history: read-only, never answered. */
export function BrowserApprovalHistory({history,turnId}: { history: ManagedConversation["history"]; turnId:string }) {
  const items = history.items.filter((item): item is NativeTraceItem => item.turn_id === turnId &&
    (item.type === "computer_use_approval_request" || item.type === "computer_use_approval_request_result"));
  const ids = [...new Set(items.flatMap(item => typeof item.request_id === "string" ? [item.request_id] : []))];
  return <>{ids.map(id=>{
    const request=items.find(item=>item.type==="computer_use_approval_request"&&item.request_id===id);
    const result=items.findLast(item=>item.type==="computer_use_approval_request_result"&&item.request_id===id);
    const action=result?.approvalAction;
    const reason=typeof request?.approvalReason==="string"?request.approvalReason:undefined;
    return <div className="aui-kit" key={id}><ApprovalCard
      title="Website sign-in" subtitle={typeof request?.approvalOrigin==="string"?request.approvalOrigin:"Website authentication"}
      description={action==="submit"||action==="cancel"?reason:[reason,"Sign-in request status not confirmed."].filter(Boolean).join(" ")}
      icon={<Monitor size={16}/>} state={action==="cancel"?"denied":action==="submit"?"done":"request"}
      statusLabel={action==="submit"?"Sign-in details received. Access not yet confirmed.":action==="cancel"?"Sign-in cancelled.":undefined}
    /></div>;
  })}</>;
}

type ShellCall = NativeTraceItem & { name: "shell"; command?: string; cwd?: string; output?: string; exit_code?: number; duration_ms?: number };
/** The employee's commands on the café computer, as saved with the conversation. */
export const shellCalls = (history: ManagedConversation["history"]) => history.items.filter((item): item is ShellCall =>
  item.type === "mcp_call" && (item as { server_label?: string }).server_label === "aicafe" && (item as { name?: string }).name === "shell");

/** One command and its output, collapsed by default, copyable (TerminalBlock). */
export function ShellRun({ item }: { item: ShellCall }) {
  const lines = typeof item.output === "string" ? item.output.split("\n") : [];
  return <TerminalBlock className="max-w-none" command={item.command ?? "Command"} lines={lines} visibleCount={lines.length}
    done={item.status !== "in_progress"} exitCode={item.exit_code} cwd={item.cwd} durationMs={item.duration_ms} maxCollapsedLines={12} />;
}

/** A command in chat: the same terminal step the panel's Terminal tab shows, kept after the task ends. */
export const ShellPart: ToolCallMessagePartComponent = ({ toolCallId }) => {
  const managed = useAuiState(s => s.thread.extras) as ManagedConversation | undefined;
  const item = managed ? shellCalls(managed.history).find(call => ((call as { call_id?: string }).call_id ?? call.id) === toolCallId) : undefined;
  return item ? <ShellRun item={item} /> : null;
};

/** The Computer panel: the one café computer, as Screen (live, with Take control), Terminal (the employee's commands)
 * and Files (its workspace). take, from a request's Take control in chat, asks for control as the panel opens. */
export function ComputerWorkspace({ managed, employee, take }: { managed?: ManagedConversation; employee: EmployeeSummary; take?: number }) {
  if (!managed) return <div className="panel-body" role="status">Opening the café computer…</div>;
  const { history } = managed;
  const handoff = history.approvals?.find(a => a.id.startsWith("desktop:"));
  const callId = handoff?.id.slice("desktop:".length);
  const call = callId ? history.items.find(item => item.type === "function_call" && item.call_id === callId) : undefined;
  const args = call && "arguments" in call && call.arguments && typeof call.arguments === "object" ? call.arguments as { url?: unknown } : undefined;
  const commands = shellCalls(history);
  const paused = !managed.connected || employee.state !== "active";
  return <div className="panel-body aui-kit computer-body">
    <Tabs.Root defaultValue="screen">
      <Tabs.List className="seg computer-tabs" aria-label="Computer views">
        <Tabs.Trigger value="screen"><Monitor size={16} /> Screen</Tabs.Trigger>
        <Tabs.Trigger value="terminal"><Terminal size={16} /> Terminal</Tabs.Trigger>
        <Tabs.Trigger value="files"><FolderOpen size={16} /> Files</Tabs.Trigger>
      </Tabs.List>
      {/* The screen holds the owner's private control and its check-ins, so it stays mounted while another tab shows. */}
      <Tabs.Content value="screen" className="computer-tab-content" forceMount>
        {paused ? <p role="status">Computer access paused.</p>
          : <BrowserControl key={callId ?? "computer"} managed={managed} employee={employee.name} callId={callId} reason={handoff?.message}
              restart={typeof args?.url === "string" ? args.url : undefined} take={take} />}
      </Tabs.Content>
      <Tabs.Content value="terminal" className="computer-tab-content">
        {commands.length ? commands.map(item => <ShellRun key={item.id} item={item} />)
          : <div className="computer-empty">Commands {employee.name} runs on the café computer, and their output, appear here.</div>}
      </Tabs.Content>
      <Tabs.Content value="files" className="computer-tab-content">
        <WorkspaceFiles managed={managed} active={!paused} />
      </Tabs.Content>
    </Tabs.Root>
  </div>;
}

const size = (bytes: number) => bytes < 1024 ? bytes + " B" : bytes < 1048576 ? (bytes / 1024).toFixed(1) + " KB" : (bytes / 1048576).toFixed(1) + " MB";

/** The café computer's workspace folder: what the employee's commands made, chat attachments (uploads/), and the
 * owner's uploads. Listing never starts the computer; uploading does. */
export function WorkspaceFiles({ managed, active }: { managed: ManagedConversation; active: boolean }) {
  const [list, setList] = useState<WorkspaceFileList>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const reader = useRef(managed); reader.current = managed;
  async function refresh(signal?: AbortSignal) {
    setBusy("list"); setError("");
    try {
      const result = await reader.current.desktop({ type: "files" }, undefined, signal) as WorkspaceFileList;
      if (!signal?.aborted) setList(result);
    } catch { if (!signal?.aborted) setError("The café computer's files are not available right now."); }
    finally { if (!signal?.aborted) setBusy(undefined); }
  }
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [active, managed.id]); // eslint-disable-line react-hooks/exhaustive-deps
  async function download(file: WorkspaceFile) {
    setBusy(file.path); setError("");
    try {
      const result = await reader.current.desktop({ type: "download", path: file.path }) as { data?: string };
      if (typeof result.data !== "string") throw Error();
      const bytes = Uint8Array.from(atob(result.data), c => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes]));
      const link = document.createElement("a");
      link.href = url; link.download = file.path.split("/").at(-1) || "file";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch { setError("That file couldn't be downloaded. Files over 3 MB stay on the café computer."); }
    finally { setBusy(undefined); }
  }
  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("file");
    if (!(file instanceof File) || !file.name || !active || busy) return;
    if (file.size > 3_000_000) { setError("Upload a file of 3 MB or less."); return; }
    setBusy("upload"); setError("");
    try {
      const result = await reader.current.desktop({ type: "upload", path: "uploads/" + file.name, data: await fileBase64(file) }) as { path?: string };
      if (!result.path) throw Error();
      form.reset();
      await refresh();
    } catch { setError("Upload not confirmed. Refresh the files before retrying."); setBusy(undefined); }
  }
  const files = list && "files" in list ? list.files : [];
  return <section aria-label="Café computer files">
    <div className="btnrow"><button type="button" className="btn" disabled={!!busy || !active} onClick={() => void refresh()}>{busy === "list" ? "Refreshing…" : "Refresh files"}</button></div>
    {list && "expired" in list && <p role="status" className="foot">The café computer is off. Its files are kept; they show here once it's on.</p>}
    {list && "starting" in list && <p role="status" className="foot">The café computer is starting. Refresh in a moment.</p>}
    {list && "files" in list && (files.length ? <ul className="workspace-files">
      {files.map(file => <li key={file.path}>
        <button type="button" className="chip-btn" disabled={!!busy} onClick={() => void download(file)} aria-label={"Download " + file.path}>
          <Download size={14} aria-hidden /><span>{file.path}</span><small>{size(file.size)}</small></button>
      </li>)}
    </ul> : <p className="foot">No files yet.</p>)}
    {list && "truncated" in list && list.truncated && <p className="foot">Showing the newest 1,000 files.</p>}
    <form onSubmit={upload}>
      <label>Upload to the café computer (uploads folder; replaces a file with the same name)<input type="file" name="file" required disabled={!active || !!busy} /></label>
      <button type="submit" className="btn" disabled={!active || !!busy}>{busy === "upload" ? "Uploading…" : "Upload file"}</button>
    </form>
    {error && <p role="alert">{error}</p>}
  </section>;
}
