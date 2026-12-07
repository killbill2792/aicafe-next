"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Tabs } from "radix-ui";
import { Monitor, Terminal } from "lucide-react";
import type { EmployeeSummary } from "../application/workspace-contract";
import { useManagedConversationView } from "./conversation-runtime";
import { ComputerUse } from "./assistant-ui/elements/computer-use";
import { TerminalBlock } from "./assistant-ui/elements/terminal-block";
import { ToolTimeline } from "./assistant-ui/elements/tool-timeline";
import type { ComputerApprovalResponse, ConversationApproval, NativeTraceItem, WorkspaceFile } from "../application/conversation-contract";
import { useManagedConversation, type ManagedConversation } from "./managed-conversation-adapter";
import { useAccount, useWorkspace } from "./workspace-data";
import { useAuiState } from "@assistant-ui/react";
import { ApprovalCard } from "./assistant-ui/elements/approval-card";
import { PermissionGrant } from "./assistant-ui/elements/permission-grant";
import { FileTree, type FileTreeNode } from "./assistant-ui/elements/file-tree";

function BrowserRequest({ approval, employee, enabled, answer }: {
  approval: ConversationApproval; employee: string; enabled: boolean;
  answer: (id: string, response: ComputerApprovalResponse) => Promise<void>;
}) {
  const request = approval.computerRequest!;
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState("");
  const [method, setMethod] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const canAnswer = enabled && !busy && !accepted;
  async function send(response: ComputerApprovalResponse) {
    if (!canAnswer) return;
    setBusy(true); setError("");
    try {
      await answer(approval.id, response);
      setAccepted(true);
    } catch {
      setError("Response not confirmed. Check the current provider request before retrying.");
    } finally {
      // Values never enter chat, runtime state, storage, or logs.
      form.current?.reset();
      setBusy(false);
    }
  }
  if (request.type === "browser_origin_access") return <div className="aui-kit">
    <PermissionGrant capability="Website access" requester={employee} reach={[request.origin, ...(request.reason ? [request.reason] : [])]}
      scope="pending" allowAlways={false} sessionLabel="Allow origin"
      onGrant={canAnswer ? scope => void send({ type: "browser_origin_access", decision: scope === "denied" ? "deny" : "approve" }) : undefined} />
    {accepted && <p role="status">Response accepted; waiting for OpenAI to continue.</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
  const option = request.options.find(o => o.id === method);
  const fields = request.options.length ? request.fields.filter(field => option?.field_ids.includes(field.id)) : request.fields;
  const ready = canAnswer && !!request.credential_origin && (!request.options.length || !!option);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready) return;
    const values = new FormData(event.currentTarget);
    const response: ComputerApprovalResponse = { type: "browser_authentication", action: "submit",
      ...(option ? { selected_option: option.id } : {}),
      fields: fields.map(field => ({ field_id: field.id, value: String(values.get(field.id) ?? "") })) };
    event.currentTarget.reset();
    void send(response);
  }
  return <div className="aui-kit">
    <ApprovalCard state={accepted ? "done" : "request"} title="Website sign-in" subtitle={request.credential_origin ?? "Unverified destination"}
      description={request.reason ?? "Enter credentials only for a website you recognize."}
      statusLabel="Response accepted; sign-in not yet confirmed"
      allowOnceLabel="Submit securely" denyLabel="Cancel sign-in"
      onAllowOnce={ready ? () => form.current?.requestSubmit() : undefined}
      onDeny={canAnswer ? () => void send({ type: "browser_authentication", action: "cancel" }) : undefined} />
    {!accepted && <form ref={form} onSubmit={submit} autoComplete="off">
      <fieldset disabled={!canAnswer || !request.credential_origin} className="closed-prompt">
        {request.options.length > 0 && <label>Sign-in method <select value={method} onChange={event => { const selected = event.currentTarget.value; form.current?.reset(); setMethod(selected); }}>
          <option value="">Choose a method</option>{request.options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select></label>}
        {fields.map(field => <label key={field.id} style={{ display: "block" }}>{field.label}
          <input type="password" name={field.id} required={field.required} autoComplete="off" aria-label={field.label} />
        </label>)}
      </fieldset>
    </form>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function workspaceNodes(files: readonly WorkspaceFile[]): FileTreeNode[] {
  const nodes = new Map<string, FileTreeNode>();
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const path = "/" + parts.slice(0, i + 1).join("/");
      nodes.set(path, { path, name: parts[i], depth: i, kind: i === parts.length - 1 ? "file" : "folder" });
    }
  }
  return [...nodes.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** Read the selected mounted native session; opening the pane does not provision another computer. */
export function HostedComputerWorkspace({ conversationId, employee }: { conversationId: string; employee: EmployeeSummary }) {
  const managed = useManagedConversationView(conversationId);
  const selected = useAuiState(s => s.threadListItem.remoteId ?? s.threadListItem.id);
  const data = useWorkspace();
  if (managed) return <HostedComputerContent managed={managed} employee={employee} />;
  if (data.conversations.some(c => c.id === conversationId && c.hostedParent === selected && c.employee.id === employee.id))
    return <DelegatedComputerWorkspace conversationId={conversationId} employee={employee} />;
  return <div className="panel-body" role="status">Opening computer workspace…</div>;
}

// The pinned native store exposes the selected main Thread only. Reuse the
// existing provider adapter for this separately authorized execution session,
// not another AssistantRuntimeProvider or a second message renderer.
function DelegatedComputerWorkspace({ conversationId, employee }: { conversationId: string; employee: EmployeeSummary }) {
  const account = useAccount(), data = useWorkspace();
  const { view } = useManagedConversation(conversationId, account.fetch, { active: true, disabled: employee.state !== "active" });
  useEffect(() => {
    if (view.connected) data.observeNativeHistory(conversationId, view.history);
  }, [conversationId, view.connected, view.history, data.observeNativeHistory]);
  useEffect(() => () => data.releaseNativeHistory(conversationId), [conversationId, data.releaseNativeHistory]);
  return <HostedComputerContent managed={view} employee={employee} />;
}

function HostedComputerContent({ managed, employee }: { managed: ManagedConversation; employee: EmployeeSummary }) {
  const [activityOpen, setActivityOpen] = useState(true);
  const { history } = managed;
  const actions = history.items.filter((item): item is NativeTraceItem => item.type === "computer_use_call" || item.type === "command_execution");
  const browser = actions.filter(item => item.type === "computer_use_call").at(-1);
  const frame = actions.filter(item => item.type === "computer_use_call" && typeof item.screenshot === "string").at(-1);
  const commands = actions.filter(item => item.type === "command_execution");
  const steps = actions.map(item => ({ id: item.id, verb: item.type === "computer_use_call" ? "Browser" : "Command", chip: String(item.type === "computer_use_call" ? item.title ?? "Browser activity" : item.command ?? "Terminal activity"), icon: item.type === "computer_use_call" ? Monitor : Terminal }));
  return <div className="panel-body aui-kit computer-body">
    {!history.environment ? <p role="status" className="foot">This conversation was created without a hosted computer. Start a new conversation to use a browser and terminal.</p> : <>
      <Tabs.Root defaultValue="screen">
        <Tabs.List className="seg computer-tabs" aria-label="Computer views">
          <Tabs.Trigger value="screen"><Monitor size={16} /> Screen</Tabs.Trigger>
          <Tabs.Trigger value="terminal"><Terminal size={16} /> Terminal</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="screen" className="computer-tab-content">
          <ComputerUse className="max-w-none" url={typeof browser?.title === "string" ? browser.title : employee.name + "'s computer"} steps={[]} activeIndex={-1}>
            {frame && typeof frame.screenshot === "string" ? <img src={frame.screenshot} alt="Agent browser activity" className="computer-frame" /> : <div className="computer-empty">{managed.connected ? "No browser screenshot received yet. It appears when the employee uses the browser." : "Reconnecting to the native session."}</div>}
          </ComputerUse>
          <p className="foot">{frame ? managed.connected ? "Latest received browser screenshot · read-only" : "Last received screenshot · reconnecting" : "Waiting for browser activity"}</p>
        </Tabs.Content>
        <Tabs.Content value="terminal" className="computer-tab-content">
          {commands.length ? commands.map(item => {
            const lines = typeof item.output === "string" ? item.output.split("\n") : [];
            return <TerminalBlock className="max-w-none" key={item.id} command={typeof item.command === "string" ? item.command : "Command"} lines={lines} visibleCount={lines.length} done={item.status !== "in_progress"} exitCode={typeof item.exit_code === "number" ? item.exit_code : undefined} cwd={typeof item.cwd === "string" ? item.cwd : undefined} durationMs={typeof item.duration_ms === "number" ? item.duration_ms : undefined} maxCollapsedLines={12} />;
          }) : <div className="computer-empty">Commands and their output appear here when the employee uses the terminal.</div>}
        </Tabs.Content>
      </Tabs.Root>
      <HostedComputerPanel managed={managed} employee={employee.name} active={employee.state === "active"} />
      <h3 className="computer-activity-heading">Activity</h3>
      {steps.length ? <ToolTimeline className="max-w-none" steps={steps} visibleSteps={steps.length} streaming={history.status === "in_progress"} open={activityOpen} onOpenChange={setActivityOpen} restingLabel={steps.length + " steps"} activeLabel="Working" stats={[]} /> : <p className="foot">Browser activity and terminal commands will appear here.</p>}
    </>}
  </div>;
}

/** Native environment and file metadata only. The browser does not enumerate a sandbox itself. */
export function HostedComputerPanel({ managed, employee, active }: { managed: ManagedConversation; employee: string; active: boolean }) {
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [next, setNext] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [listed, setListed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const history = managed.history;
  const nativeStatus = history.environment?.status;
  const reader = useRef(managed); reader.current = managed;
  const fileRead = useRef<AbortController | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    generation.current++;
    fileRead.current?.abort();
    setFiles([]); setNext(undefined); setListed(false);
    return () => { generation.current++; fileRead.current?.abort(); };
  }, [managed.connected, history.environment?.resetCount, history.environment?.status === "expired"]);
  useEffect(() => {
    if (!managed.connected) { setFiles([]); setNext(undefined); setListed(false); setStatus(undefined); return; }
    const controller = new AbortController();
    void reader.current.computerStatus(controller.signal).then(value => { if (!controller.signal.aborted) setStatus(value.status); }).catch(() => {});
    return () => controller.abort();
  }, [managed.connected]);
  async function refresh(page?: string) {
    fileRead.current?.abort();
    const controller = new AbortController();
    fileRead.current = controller;
    const currentGeneration = generation.current;
    setBusy(true); setError("");
    try {
      const result = await reader.current.listComputerFiles(page, controller.signal);
      if (controller.signal.aborted || generation.current !== currentGeneration) return;
      setFiles(current => page ? [...new Map([...current, ...result.files].map(file => [file.path, file])).values()] : result.files);
      setNext(result.next); setListed(true);
    } catch { if (!controller.signal.aborted) { setError("Workspace files are not currently available."); setListed(false); } }
    finally { if (fileRead.current === controller) setBusy(false); }
  }
  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("file");
    if (!(file instanceof File) || !file.name || !active || history.status !== "idle" || busy || !managed.connected) return;
    setBusy(true); setError("");
    try {
      await reader.current.uploadComputerFile(file);
      form.reset();
      await refresh();
    } catch { setError("Upload not confirmed. Refresh the workspace before retrying."); }
    finally { setBusy(false); }
  }
  const nodes = workspaceNodes(files);
  return <section className="aui-kit" aria-label="Hosted computer">
    <p className="foot" role="status">OpenAI hosted computer · {managed.connected ? nativeStatus ?? status ?? "status unavailable" : "reconnecting"}</p>
    {(history.approvals ?? []).filter(approval => approval.computerRequest).map(approval =>
      <BrowserRequest key={approval.id} approval={approval} employee={employee} enabled={managed.connected && active} answer={managed.answerComputerApproval} />)}
    {history.environment?.resetCount !== undefined && <p className="foot">OpenAI reset this environment. Previous live workspace files may be gone; published artifacts remain.</p>}
    <details>
      <summary>Workspace files</summary>
      <div className="btnrow"><button type="button" className="btn" disabled={busy || !managed.connected} onClick={() => void refresh()}>Refresh files</button></div>
      {managed.connected && history.environment?.status !== "expired" && listed && <FileTree nodes={nodes} visibleCount={nodes.length} totalAdditions={0} totalDeletions={0} workspace />}
      {managed.connected && next && <button type="button" className="btn" disabled={busy || !managed.connected} onClick={() => void refresh(next)}>Load more files</button>}
      <form onSubmit={upload}>
        <label>Upload to /workspace (replaces a file with the same name)<input type="file" name="file" required disabled={!active || history.status !== "idle" || busy || !managed.connected} /></label>
        <button type="submit" className="btn" disabled={!active || history.status !== "idle" || busy || !managed.connected}>Upload file</button>
      </form>
      <p className="foot">Published outputs are available as downloadable artifacts. Live workspace files depend on the environment's lifetime.</p>
      {error && <p role="alert">{error}</p>}
    </details>
  </section>;
}
