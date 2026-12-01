"use client";

import { useState, type FormEvent } from "react";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import type { BrowserAuthenticationResponse, ConversationApproval, ConversationHistory, WorkspaceFilePage } from "../application/conversation-contract";
import { useAccount } from "./workspace-data";
import { conversationEndpoint } from "./managed-conversation-adapter";
import { ComputerUse } from "./assistant-ui/elements/computer-use";
import { TerminalBlock } from "./assistant-ui/elements/terminal-block";
import { PermissionGrant } from "./assistant-ui/elements/permission-grant";
import { ApprovalCard } from "./assistant-ui/elements/approval-card";
import { FileTree, type FileTreeNode } from "./assistant-ui/elements/file-tree";
import { ToolFallback } from "./assistant-ui/elements/tool-fallback.aui";

/** Bind native observations to upstream Elements. The API does not supply cursor coordinates or a live desktop URL. */
export function HostedToolActivity(props: ToolCallMessagePartProps) {
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  const args = (props.args ?? {}) as Record<string, unknown>;
  if (props.toolName === "computer_use_call") {
    const output = props.result as { type?: string; image_url?: string } | undefined;
    const screenshot = output?.type === "computer_screenshot" && typeof output.image_url === "string" && output.image_url.startsWith("data:image/jpeg;base64,") ? output.image_url : undefined;
    return <ComputerUse url="OpenAI hosted browser" steps={[]} activeIndex={-1}>
      {screenshot ? <img src={screenshot} alt="Agent browser activity" style={{ width: "100%", display: "block" }} /> : <p className="foot" style={{ padding: 12 }}>No screenshot was supplied for this operation.</p>}
      <p className="foot" style={{ padding: 12 }}>{typeof args.title === "string" ? args.title : "Browser operation"} · {props.status?.type === "running" ? "In progress" : props.status?.type === "incomplete" ? "Incomplete" : "Activity recorded"}</p>
    </ComputerUse>;
  }
  if (props.toolName === "command_execution" && typeof args.command === "string") {
    const lines = typeof props.result === "string" ? props.result.split("\n") : [];
    const exit = typeof args.exit_code === "number" ? args.exit_code : undefined;
    return <TerminalBlock command={args.command} cwd={typeof args.cwd === "string" ? args.cwd : undefined} lines={lines}
      visibleCount={lines.length} done={exit !== undefined} interrupted={exit === undefined && props.status?.type !== "running"}
      exitCode={exit} durationMs={typeof args.duration_ms === "number" ? args.duration_ms : undefined} maxCollapsedLines={12} />;
  }
  if (props.toolName === "browser_origin_access" && props.approval) {
    const approval = props.approval;
    const pending = approval.approved === undefined;
    return <div>
      <PermissionGrant capability="Website access" requester="Hosted browser" reach={[String(args.origin ?? approval.prompt ?? "Requested website")]}
        scope={pending ? "pending" : approval.approved ? "session" : "denied"} allowAlways={false}
        onGrant={pending && !sending && props.respondToApproval ? scope => {
          if (scope === "always") return;
          setSending(true); setError(undefined);
          Promise.resolve(props.respondToApproval?.({ approved: scope === "session" })).catch(() => setError("The website permission was not confirmed.")).finally(() => setSending(false));
        } : undefined} />
      {error && <p role="alert" className="foot">{error}</p>}
    </div>;
  }
  return <ToolFallback {...props} />;
}

/** The secure browser sign-in form must not send credentials as a general tool result or chat message. */
function BrowserSignIn({ approval, answer }: { approval: ConversationApproval; answer: (response: BrowserAuthenticationResponse) => Promise<void> }) {
  const request = approval.browserAuthentication!;
  const [selected, setSelected] = useState(request.options.length === 1 ? request.options[0].id : "");
  const [busy, setBusy] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [error, setError] = useState<string>();
  const method = request.options.find(option => option.id === selected);
  const fields = request.fields.filter(field => request.options.length === 0 || method?.field_ids.includes(field.id));
  async function send(response: BrowserAuthenticationResponse) {
    setBusy(true); setError(undefined);
    try { await answer(response); setAnswered(true); }
    catch { setError("OpenAI did not confirm the sign-in response. Enter the details again if the request is still pending."); }
    finally { setBusy(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const response: BrowserAuthenticationResponse = { type: "browser_authentication", action: "submit",
      ...(method ? { selected_option: method.id } : {}),
      fields: fields.map(field => ({ field_id: field.id, value: String(values.get(field.id) ?? "") })),
    };
    form.reset();
    void send(response);
  }
  return <div className="aui-kit" style={{ marginBlock: 12 }}>
    <ApprovalCard title="Secure website sign-in" subtitle={request.credentialOrigin ?? approval.server}
      description={approval.message} state={answered ? "done" : busy ? "running" : "request"}
      statusLabel={answered ? "Response accepted; waiting for browser" : undefined} />
    {!answered && <form onSubmit={submit} autoComplete="off">
      <fieldset disabled={busy} className="closed-prompt">
        {request.options.length > 0 && <label>Sign-in method <select value={selected} onChange={event => setSelected(event.target.value)} required>
          <option value="">Choose a method</option>{request.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select></label>}
        {fields.map(field => <label key={field.id} style={{ display: "block", marginBlock: 8 }}>{field.label}
          <input className="composer-input" name={field.id} type="password" autoComplete="off" required={field.required} maxLength={16384} />
        </label>)}
        <div className="btnrow"><button className="btn" type="button" onClick={event => { event.currentTarget.form?.reset(); void send({ type: "browser_authentication", action: "cancel" }); }}>Cancel sign-in</button>
          <button className="btn" type="submit" disabled={request.options.length > 0 && !method}>Submit securely</button></div>
      </fieldset>
    </form>}
    {error && <p role="alert" className="foot">{error}</p>}
  </div>;
}

function fileNodes(files: WorkspaceFilePage["files"]): FileTreeNode[] {
  const nodes = new Map<string, FileTreeNode>();
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    parts.forEach((name, index) => {
      const path = "/" + parts.slice(0, index + 1).join("/");
      if (!nodes.has(path)) nodes.set(path, { path, name, depth: index, kind: index === parts.length - 1 ? "file" : "folder" });
    });
  }
  return [...nodes.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** Use the session-owned environment Files API, not a second filesystem or storage service. */
export function HostedWorkspace({ conversationId, history, enabled }: { conversationId: string; history: ConversationHistory; enabled: boolean }) {
  const account = useAccount();
  const endpoint = conversationEndpoint(conversationId);
  const [page, setPage] = useState<WorkspaceFilePage>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  async function refresh(cursor?: string) {
    setLoading(true); setError(undefined);
    try {
      const response = await account.fetch(endpoint + "/workspace-files" + (cursor ? "?page=" + encodeURIComponent(cursor) : ""));
      if (!response.ok) throw new Error();
      const next = await response.json() as WorkspaceFilePage;
      setPage(old => cursor && old ? { ...next, files: [...old.files, ...next.files] } : next);
    } catch { setError("Workspace files could not be confirmed."); setPage(undefined); }
    finally { setLoading(false); }
  }
  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setLoading(true); setError(undefined);
    try {
      const response = await account.fetch(endpoint + "/workspace-files", { method: "POST", body: new FormData(form) });
      if (!response.ok) throw new Error();
      form.reset();
      await refresh();
    } catch { setError("Upload was not confirmed. Refresh files before retrying."); }
    finally { setLoading(false); }
  }
  const nodes = fileNodes(page?.files ?? []);
  const signIns = history.approvals?.filter(approval => approval.browserAuthentication) ?? [];
  return <section className="aui-kit" aria-label="Hosted computer">
    {signIns.length > 0 && !enabled && <p role="status">Reconnect or resume the employee before signing in.</p>}
    {enabled && signIns.map(approval => <BrowserSignIn key={approval.id} approval={approval}
      answer={async response => {
        const result = await account.fetch(endpoint + "/browser-authentication", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: approval.id, response }) });
        if (!result.ok) throw new Error();
      }} />)}
    <details style={{ marginBlock: 12 }}>
      <summary>Computer workspace{history.computer?.status ? " · " + history.computer.status : ""}</summary>
      <p className="foot">OpenAI hosted sandbox · {history.computer?.desktop ? "browser and terminal" : "terminal"}. Computer usage is metered. Published outputs stay in Files below.</p>
      <div className="btnrow"><button className="btn" disabled={!enabled || loading} onClick={() => void refresh()}>Refresh workspace files</button></div>
      {page && enabled && <><p className="foot">Last confirmed listing · {page.status}. Refresh after work changes the files.</p>
        {page.status === "connected" && <FileTree nodes={nodes} visibleCount={nodes.length} totalAdditions={0} totalDeletions={0} workspace />}
        {page.next && <button className="btn" disabled={loading} onClick={() => void refresh(page.next ?? undefined)}>Load more files</button>}</>}
      <form onSubmit={upload}>
        <fieldset className="closed-prompt" disabled={!enabled || loading || history.status !== "idle"}>
          <label>Upload to workspace (up to 4 MiB; same name replaces file) <input type="file" name="file" required /></label>
          <button className="btn" type="submit">Upload</button>
        </fieldset>
      </form>
      <p className="foot">Ask the employee to publish any file you need to download under /workspace/outputs. Do not delete the conversation until needed outputs are saved.</p>
      {error && <p role="alert" className="foot">{error}</p>}
    </details>
  </section>;
}
