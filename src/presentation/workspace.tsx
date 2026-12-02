"use client";

import "./design/index.css";
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { AlertDialog, Dialog, DropdownMenu, Toast, VisuallyHidden } from "radix-ui";
import { AvatarDefs, avatarFamilies, type AvatarFamily } from "./avatar";
import { Icon } from "./icons";
import { Markdown } from "./rich";
import { DocumentWorkspace } from "./documents";
import { ThreadView } from "./thread";
import { Maximize2, Minimize2 } from "lucide-react";
import { HostedComputerWorkspace } from "./hosted-computer";
import { Home } from "./home";
import { RoutineDetail, Work } from "./work";
import { Profile, Team, employeeActivity } from "./team";
import { WorkspaceProvider, useAccount, useWorkspace, type Account } from "./workspace-data";
import { ThreadListItemPrimitive, ThreadListPrimitive, useAui, useAuiState } from "@assistant-ui/react";
import { clearUnconfirmedConversationInputs, conversationEndpoint } from "./managed-conversation-adapter";
import { ConversationRuntimeProvider, useConversationRuntime } from "./conversation-runtime";
import type { ConversationSummary } from "../application/workspace-contract";
import { Ambient, EmployeeMark, NavContext, hashToView, timeGroup, useNav, viewToHash, type Nav, type Panel, type View } from "./ui";

export type { Account } from "./workspace-data";
export type OwnerSession =
  | { status: "loading" }
  | { status: "unconfigured" }
  | { status: "signed-out" }
  | { status: "recovery" }
  | { status: "signed-in"; account: Account };
export type AuthActions = {
  signIn: (email: string, password: string) => Promise<string | null>;
  requestReset: (email: string) => Promise<string | null>;
  completeRecovery: (password: string) => Promise<string | null>;
};

type Theme = "system" | "light" | "dark";
function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => {
    try { const saved = localStorage.getItem("aicafe:theme"); if (saved === "light" || saved === "dark") setTheme(saved); } catch { /* default */ }
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", theme);
    try { localStorage.setItem("aicafe:theme", theme); } catch { /* convenience only */ }
  }, [theme]);
  return [theme, setTheme];
}

/** The owner experience: sign-in, then the conversational workspace. */
export function Workspace({ session, auth }: { session: OwnerSession; auth: AuthActions }) {
  useTheme();
  if (session.status === "signed-in") return <WorkspaceProvider account={session.account}><Shell /></WorkspaceProvider>;
  return <SignIn session={session} auth={auth} />;
}

function SignIn({ session, auth }: { session: OwnerSession; auth: AuthActions }) {
  const [mode, setMode] = useState<"sign-in" | "reset">("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const recovery = session.status === "recovery";
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setFailure(null); setNote(null);
    const error = recovery ? await auth.completeRecovery(password)
      : mode === "reset" ? await auth.requestReset(email) : await auth.signIn(email, password);
    setBusy(false);
    if (error) setFailure(error);
    else if (mode === "reset" && !recovery) setNote("Check your email for a link to choose a new password.");
  }
  return (
    <main className="auth-screen">
      <AvatarDefs />
      <Ambient />
      <div className="auth-card">
        <span className="biz-mark" style={{ width: 40, height: 40, borderRadius: 12, fontSize: 15 }} aria-hidden="true">AI</span>
        <h1 className="greet">{recovery ? "Choose a new password" : mode === "reset" ? "Reset your password" : "Welcome back"}</h1>
        <p>{recovery ? "Enter a new password for your AI Cafe account." : mode === "reset" ? "We'll email you a link to choose a new password." : "Sign in to your AI Cafe workspace."}</p>
        {session.status === "loading" ? <div className="skeleton" style={{ height: 140 }} /> : session.status === "unconfigured"
          ? <div className="banner bad" role="alert"><Icon n="alert" /><span>Sign-in isn&apos;t configured for this deployment yet.</span></div>
          : (
            <form onSubmit={submit}>
              {!recovery && <div className="field"><label htmlFor="email">Email</label><input id="email" className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>}
              {(mode === "sign-in" || recovery) && <div className="field"><label htmlFor="password">{recovery ? "New password" : "Password"}</label><input id="password" className="input" type="password" autoComplete={recovery ? "new-password" : "current-password"} required minLength={recovery ? 8 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} /></div>}
              {failure && <p className="form-error" role="alert">{failure}</p>}
              {note && <p className="form-note" role="status">{note}</p>}
              <button className="btn primary" disabled={busy}>{busy ? "Please wait…" : recovery ? "Save password" : mode === "reset" ? "Send reset link" : "Sign in"}</button>
              {!recovery && <button type="button" className="link" onClick={() => { setMode(mode === "reset" ? "sign-in" : "reset"); setFailure(null); setNote(null); }}>{mode === "reset" ? "Back to sign in" : "Forgot password?"}</button>}
            </form>
          )}
      </div>
    </main>
  );
}

function initials(name: string | null | undefined) {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "AI").slice(0, 2)).toUpperCase();
}

/** A conversation in the sidebar: a native thread-list item, marked unread when it changed since last seen. */
function ConversationItem() {
  const data = useWorkspace();
  const nav = useNav();
  const aui = useAui();
  const id = useAuiState((s) => s.threadListItem.remoteId);
  const title = useAuiState((s) => s.threadListItem.title);
  const archived = useAuiState((s) => s.threadListItem.status === "archived");
  const custom = useAuiState((s) => s.threadListItem.custom);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState("");
  const conversation = data.conversations.find((c) => c.id === id);
  const employee = data.employees.find((e) => e.id === custom?.employeeId);
  const kind = custom?.kind;
  const open = nav.view.name === "thread" && nav.view.id === id;
  const lastActiveAt = useAuiState(s => { const date = s.threadListItem.lastMessageAt; return date ? date.getTime() / 1000 : undefined; });
  const unread = !!id && !!lastActiveAt && (data.seen[id] ?? 0) < lastActiveAt && !open;
  if (!id) return null;
  return (
    <ThreadListItemPrimitive.Root className="conv-row">
      <ThreadListItemPrimitive.Trigger className={"conv-item" + (unread ? " unread" : "")} aria-current={open ? "page" : undefined}>
        {employee ? <EmployeeMark employee={employee} size={24} /> : <span />}
        <span className="t">{kind === "work" && conversation ? data.titleOf(conversation) : <ThreadListItemPrimitive.Title fallback="Conversation" />}</span>
        {unread && <span className="dot" aria-label="unread" />}
      </ThreadListItemPrimitive.Trigger>
      {kind === "conversation" && <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild><button className="icon-btn conv-actions" aria-label={"Actions for " + (title ?? "conversation")}><Icon n="more" sm /></button></DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu-pop" align="end" sideOffset={6} aria-label="Conversation actions">
            <DropdownMenu.Item className="menu-item" onSelect={() => { setName(title ?? ""); setRenaming(true); }}>Rename</DropdownMenu.Item>
            {archived
              ? <DropdownMenu.Item className="menu-item" onSelect={() => aui.threadListItem.unarchive()}>Unarchive</DropdownMenu.Item>
              : <DropdownMenu.Item className="menu-item" onSelect={() => aui.threadListItem.archive()}>Archive</DropdownMenu.Item>}
            <DropdownMenu.Item className="menu-item danger" onSelect={() => setDeleting(true)}>Delete</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>}
      <Dialog.Root open={renaming} onOpenChange={setRenaming}>
        <Dialog.Portal>
          <Dialog.Overlay className="scrim" />
          <Dialog.Content className="modal small" aria-describedby={undefined}>
            <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) { aui.threadListItem.rename(name.trim()); setRenaming(false); } }}>
              <Dialog.Title className="h">Rename conversation</Dialog.Title>
              <input className="field-input" aria-label="Conversation name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} autoFocus />
              <div className="btnrow"><Dialog.Close asChild><button type="button" className="btn">Cancel</button></Dialog.Close><button className="btn primary" disabled={!name.trim()}>Save</button></div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <AlertDialog.Root open={deleting} onOpenChange={setDeleting}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="scrim" />
          <AlertDialog.Content className="modal small">
            <AlertDialog.Title className="h">Delete this conversation?</AlertDialog.Title>
            <AlertDialog.Description>It is removed for good, for you and for {employee?.name ?? "the employee"}.</AlertDialog.Description>
            <div className="btnrow">
              <AlertDialog.Cancel asChild><button className="btn">Cancel</button></AlertDialog.Cancel>
              <AlertDialog.Action asChild><button className="btn danger" onClick={() => aui.threadListItem.delete()}>Delete</button></AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </ThreadListItemPrimitive.Root>
  );
}

function ConversationList() {
  const aui = useAui();
  const items = useAuiState((s) => s.threads.threadItems);
  const threadIds = useAuiState(s => s.threads.threadIds);
  const archived = useAuiState((s) => s.threads.archivedThreadIds);
  const hasMore = useAuiState((s) => s.threads.hasMore);
  const loadError = useAuiState((s) => s.threads.loadError);
  const groups = useMemo(() => {
    const itemsById = new Map(items.map(item => [item.id, item]));
    const grouped = new Map<string, number[]>(["Today", "Yesterday", "Previous 7 days", "Earlier"].map(label => [label, []]));
    threadIds.forEach((id, index) => {
      const item = itemsById.get(id);
      if (item?.status !== "regular" || !item.remoteId) return;
      const date = item.lastMessageAt;
      grouped.get(timeGroup(date ? date.getTime() / 1000 : undefined))?.push(index);
    });
    return [...grouped];
  }, [threadIds, items]);
  // A visible tab can discover sessions created elsewhere or while it was closed.
  useEffect(() => {
    const wake = () => { if (document.visibilityState === "visible") void aui.threads.reload(); };
    document.addEventListener("visibilitychange", wake);
    return () => document.removeEventListener("visibilitychange", wake);
  }, [aui]);
  return <ThreadListPrimitive.Root aria-label="Conversations">
    {groups.map(([g, indices]) => indices.length > 0 && (
      <div key={g}>
        <div className="sect"><span>{g}</span></div>
        {indices.map(index => <ThreadListPrimitive.ItemByIndex key={threadIds[index]} index={index} components={{ ThreadListItem: ConversationItem }} />)}
      </div>
    ))}
    {archived.length > 0 && <div><div className="sect"><span>Archived</span></div><ThreadListPrimitive.Items archived>{() => <ConversationItem />}</ThreadListPrimitive.Items></div>}
    {hasMore && <ThreadListPrimitive.LoadMore className="nav-item">Load more conversations</ThreadListPrimitive.LoadMore>}
    {loadError != null && <button className="nav-item" onClick={() => void aui.threads.reload()}>Retry conversation list</button>}
  </ThreadListPrimitive.Root>;
}

function Shell() {
  const account = useAccount();
  const [view, setView] = useState<View>(() => typeof location === "undefined" ? { name: "home" } : hashToView(location.hash));
  const [panel, setPanel] = useState<Panel | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [settings, setSettings] = useState(false);
  const [search, setSearch] = useState(false);
  const [toastMessage, setToast] = useState<{ id: number; text: string } | null>(null);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const family: AvatarFamily = account.preferences.avatarFamily ?? "pantry";

  const toast = useCallback((message: string) => setToast((last) => ({ id: (last?.id ?? 0) + 1, text: message })), []);
  const go = useCallback((next: View) => {
    const hash = viewToHash(next);
    if (location.hash.slice(1) !== hash) history.pushState(null, "", "#" + hash);
    setView(next);
    setDrawer(false);
    setPanel((p) => (next.name === "work" && p?.kind === "routine") || (next.name === "connections" && p?.kind === "connection") ? p : null);
  }, []);
  useEffect(() => {
    const sync = () => setView(hashToView(location.hash));
    addEventListener("popstate", sync); addEventListener("hashchange", sync);
    return () => { removeEventListener("popstate", sync); removeEventListener("hashchange", sync); };
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearch(true); }
      // Radix dialogs close themselves on Escape.
      if (e.key === "Escape" && !search && !settings) {
        if (drawer) setDrawer(false); else if (panel) setPanel(null);
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [search, settings, drawer, panel]);

  const nav: Nav = useMemo(() => ({ view, go, panel, openPanel: setPanel, toast, openSettings: () => setSettings(true), openSearch: () => setSearch(true), family }), [view, go, panel, toast, family]);

  return <NavContext.Provider value={nav}><Toast.Provider swipeDirection="down">
    <ConversationRuntimeProvider>
      <ShellContent {...{ drawer, setDrawer, collapsed, setCollapsed, settings, setSettings, search, setSearch, toastMessage, setToast, headerSlot, setHeaderSlot }} />
    </ConversationRuntimeProvider>
  </Toast.Provider></NavContext.Provider>;
}

function ShellContent({ drawer, setDrawer, collapsed, setCollapsed, settings, setSettings, search, setSearch, toastMessage, setToast, headerSlot, setHeaderSlot }: {
  drawer: boolean; setDrawer: Dispatch<SetStateAction<boolean>>;
  collapsed: boolean; setCollapsed: Dispatch<SetStateAction<boolean>>;
  settings: boolean; setSettings: Dispatch<SetStateAction<boolean>>;
  search: boolean; setSearch: Dispatch<SetStateAction<boolean>>;
  toastMessage: { id: number; text: string } | null; setToast: Dispatch<SetStateAction<{ id: number; text: string } | null>>;
  headerSlot: HTMLElement | null; setHeaderSlot: Dispatch<SetStateAction<HTMLElement | null>>;
}) {
  const data = useWorkspace();
  const account = useAccount();
  const { view, go, panel, openPanel: setPanel, toast, family } = useNav();
  const nativeThread = useAuiState((s) => s.threadListItem);
  const aui = useAui();
  const loadError = useAuiState((s) => s.threads.loadError);
  const { employee: selectedEmployee } = useConversationRuntime();
  const pending = useAuiState(s => !!s.composer.submission || (s.composer.inTransit?.length ?? 0) > 0 || s.thread.messages.some(message => message.role === "user" && message.metadata.isOptimistic));
  const draft = view.name === "home" && pending && !!selectedEmployee;
  const threadEmployee = draft ? selectedEmployee : data.employees.find((e) => e.id === nativeThread.custom?.employeeId);
  const conversation: ConversationSummary | undefined = view.name === "thread" && nativeThread.remoteId === view.id && threadEmployee
    ? { id: view.id, title: nativeThread.title, employee: threadEmployee,
        kind: nativeThread.custom?.kind === "work" ? "work" : "conversation",
        lastActiveAt: nativeThread.lastMessageAt ? nativeThread.lastMessageAt.getTime() / 1000 : undefined }
    : draft && threadEmployee ? { id: nativeThread.remoteId ?? nativeThread.id, title: "New conversation", employee: threadEmployee, kind: "conversation" } : undefined;
  const unread = data.conversations.filter((c) => c.lastActiveAt && (data.seen[c.id] ?? 0) < c.lastActiveAt && c.id !== conversation?.id).length;
  const needsCount = data.pending.length;
  const isThread = (view.name === "thread" || draft) && !!conversation && !!threadEmployee;
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const update = () => {
      if (viewport.scale !== 1) return;
      root.style.setProperty("--owner-viewport-height", viewport.height + "px");
      root.style.setProperty("--owner-viewport-top", viewport.offsetTop + "px");
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      root.style.removeProperty("--owner-viewport-height");
      root.style.removeProperty("--owner-viewport-top");
    };
  }, []);
  return <>
      <AvatarDefs />
      <div className={"app" + (collapsed ? " collapsed" : "") + (drawer ? " drawer" : "")}>
        {drawer && <div className="scrim only-mobile" style={{ zIndex: 54 }} onClick={() => setDrawer(false)} />}
        <aside className="rail" aria-label="Navigation">
          <div className="rail-top">
            <button className="biz" onClick={() => go({ name: "home" })}><span className="biz-mark">{initials(data.business?.name)}</span><span style={{ minWidth: 0 }}><b>{data.business?.name ?? "Your business"}</b><small>AI Cafe</small></span></button>
            <button className="icon-btn only-desktop" aria-label="Collapse sidebar" onClick={() => setCollapsed(true)}><Icon n="panel" /></button>
            <button className="icon-btn only-mobile" aria-label="Close menu" onClick={() => setDrawer(false)}><Icon n="x" /></button>
          </div>
          <div className="rail-scroll">
            <nav className="nav" aria-label="Main">
              <ThreadListPrimitive.New className="nav-item" aria-current={view.name === "home" ? "page" : undefined}><Icon n="compose" />New conversation</ThreadListPrimitive.New>
              <button className="nav-item" onClick={() => { setSearch(true); setDrawer(false); }}><Icon n="search" />Search<span className="kbd only-desktop">⌘K</span></button>
              <button className="nav-item" onClick={() => go({ name: "work" })} aria-current={view.name === "work" ? "page" : undefined}><Icon n="work" />Work{needsCount > 0 && <span className="count attn">{needsCount}</span>}</button>
              <button className="nav-item" onClick={() => go({ name: "connections" })} aria-current={view.name === "connections" ? "page" : undefined}><Icon n="plug" />Connections</button>
            </nav>
            <div className="sect"><span>Team</span><button aria-label="Manage team" onClick={() => go({ name: "team" })}><Icon n="more" sm /></button></div>
            {!data.loaded && <div className="skeleton" style={{ height: 120, margin: "4px 10px" }} />}
            {data.employees.map((e) => (
              <button key={e.id} className="emp-item" onClick={() => go({ name: "employee", id: e.id })} aria-current={(view.name === "employee" && view.id === e.id) || threadEmployee?.id === e.id ? "page" : undefined}>
                <EmployeeMark employee={e} size={34} status state={data.employeeMood(e)} /><span className="meta"><b>{e.name}</b><small>{employeeActivity(data, e)}</small></span>
              </button>
            ))}
            <ConversationList />
          </div>
          <div className="rail-foot"><button className="me" onClick={() => { setSettings(true); setDrawer(false); }}><span className="av-me">{initials(account.email?.split("@")[0])}</span><span style={{ minWidth: 0 }}><b>{account.email ?? "Owner"}</b><small>Settings and account</small></span></button></div>
        </aside>

        <main className={"main" + (view.name === "home" && !draft ? " home-view" : "")}>
          {view.name === "home" && !draft && account.preferences.ambient !== false && <Ambient />}
          <header className={"topbar" + (view.name !== "home" && !isThread ? " lined" : "") + (isThread ? " float" : "") + (panel ? " narrow" : "")}>
            <button className={"icon-btn only-mobile" + (isThread ? " round" : "")} aria-label={"Open menu" + (unread ? `, ${unread} unread` : "")} onClick={() => setDrawer(true)}>
              <Icon n={isThread ? "left" : "menu"} />{isThread && unread ? <span className="badge">{unread}</span> : null}
            </button>
            {collapsed && <button className="icon-btn only-desktop" aria-label="Expand sidebar" onClick={() => setCollapsed(false)}><Icon n="panel" /></button>}
            {view.name === "employee" && <button className="icon-btn round" aria-label="Back to team" onClick={() => go({ name: "team" })}><Icon n="left" /></button>}
            {isThread && threadEmployee
              ? <button className="title-pill" onClick={() => go({ name: "employee", id: threadEmployee.id })} aria-label={`${threadEmployee.name}, ${threadEmployee.role}. Open profile`}><EmployeeMark employee={threadEmployee} size={34} /><b>{threadEmployee.name}</b></button>
              : <div className="title" />}
            <span ref={setHeaderSlot} style={{ marginLeft: "auto", display: "contents" }} />
            {view.name === "home" && !draft && <button className="icon-btn only-mobile" aria-label="New conversation" onClick={() => go({ name: "home" })}><Icon n="compose" /></button>}
          </header>
          {view.name === "home" && !draft && <Home preselect={view.employee} />}
          {isThread && conversation && threadEmployee && <ThreadView key={nativeThread.id} conversation={conversation} employee={threadEmployee} headerSlot={headerSlot} draft={draft} />}
          {view.name === "thread" && !isThread && (
            <div className="scroll"><div className="col mgmt">{loadError != null
              ? <div className="empty"><b>This conversation couldn&apos;t be loaded</b><div className="btnrow" style={{ justifyContent: "center", marginTop: 12 }}><button className="btn" onClick={() => void aui.threads.reload()}>Try again</button><button className="btn" onClick={() => go({ name: "home" })}>Back to home</button></div></div>
              : <div role="status">Opening conversation…<div className="skeleton" style={{ height: 240, marginTop: 40 }} /></div>}</div></div>
          )}
          {view.name === "work" && <Work />}
          {view.name === "team" && <Team />}
          {view.name === "employee" && <Profile id={view.id} />}
          {view.name === "connections" && <Connections />}
        </main>

        {panel && (!(panel.kind === "computer" || panel.kind === "generated") || (isThread && conversation?.id === panel.conversationId)) && (
          <aside className={"panel" + (panel.kind === "computer" || panel.kind === "generated" || panel.kind === "document" ? " computer-panel" + (panel.expanded ? " computer-expanded" : "") : "")} aria-label={panel.kind === "computer" ? "Computer" : panel.kind === "generated" ? "Generated content" : panel.kind === "document" || panel.kind === "file" ? "Document" : "Details"}>
            <div className="panel-h">
              <button className="icon-btn only-mobile" aria-label="Back" onClick={() => setPanel(null)}><Icon n="arrowleft" /></button>
              <div className="t"><b>{panel.kind === "document" || panel.kind === "generated" ? panel.title : panel.kind === "file" ? panel.name : panel.kind === "routine" ? "Routine" : panel.kind === "computer" ? "Computer" : "Connection"}</b>{panel.kind === "document" && panel.byline && <small>{panel.byline}</small>}</div>
              {(panel.kind === "computer" || panel.kind === "generated" || panel.kind === "document") && <button className="icon-btn only-desktop" aria-label={panel.kind === "computer" ? panel.expanded ? "Restore computer pane" : "Expand computer pane" : panel.expanded ? "Restore content pane" : "Expand content pane"} onClick={() => setPanel({ ...panel, expanded: !panel.expanded })}>{panel.expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}</button>}
              <button className="icon-btn only-desktop" aria-label="Close" onClick={() => setPanel(null)}><Icon n="x" /></button>
            </div>
            {panel.kind === "document" && <DocumentWorkspace key={panel.title + panel.markdown} title={panel.title} byline={panel.byline} markdown={panel.markdown} plainText={panel.plainText} />}
            {panel.kind === "generated" && <div id="generated-content-panel" className="panel-body aui-kit" />}
            {panel.kind === "file" && <FilePanel conversationId={panel.conversationId} artifactId={panel.artifactId} name={panel.name} />}
            {panel.kind === "routine" && <RoutineDetail key={panel.routineId} employeeId={panel.employeeId} routineId={panel.routineId} />}
            {panel.kind === "connection" && <ConnectionDetail />}
            {panel.kind === "computer" && threadEmployee && <HostedComputerWorkspace key={panel.conversationId} conversationId={panel.conversationId} employee={threadEmployee} />}
          </aside>
        )}

        {settings && <Settings close={() => setSettings(false)} />}
        {search && <Search close={() => setSearch(false)} />}
        {toastMessage && (
          <Toast.Root key={toastMessage.id} className="toast" duration={2800} onOpenChange={(open) => { if (!open) setToast(null); }}>
            <Toast.Description>{toastMessage.text}</Toast.Description>
          </Toast.Root>
        )}
        <Toast.Viewport className="toast-viewport" label="Notifications" />
      </div>
  </>;
}

function FilePanel({ conversationId, artifactId, name }: { conversationId: string; artifactId: string; name: string }) {
  const account = useAccount();
  const [text, setText] = useState<string | null>(null);
  const [failure, setFailure] = useState(false);
  useEffect(() => {
    let live = true;
    account.fetch(conversationEndpoint(conversationId) + "/artifacts/" + encodeURIComponent(artifactId))
      .then((r) => { if (!r.ok) throw new Error(); return r.text(); })
      .then((t) => { if (live) setText(t); }, () => { if (live) setFailure(true); });
    return () => { live = false; };
  }, [account, conversationId, artifactId]);
  return (
    <div className="panel-body">
      {failure ? <p className="empty">This file is unavailable right now.</p> : text === null ? <div className="skeleton" style={{ height: 200 }} />
        : /\.(md|markdown)$/i.test(name) ? <article className="doc"><Markdown text={text} /></article>
          : <pre style={{ whiteSpace: "pre-wrap", fontSize: 13.5, margin: 0 }}>{text}</pre>}
    </div>
  );
}

function Connections() {
  const data = useWorkspace();
  const nav = useNav();
  const using = data.employees.filter((e) => e.state === "active");
  return (
    <div className="scroll"><div className="col mgmt" style={{ maxWidth: 880 }}>
      <div className="mgmt-h"><h1>Connections</h1><p>The systems your team can read and act in. Access is checked every time an employee uses them.</p></div>
      <section aria-label="Connected">
        <div className="group-h">Connected<span className="n">1</span></div>
        <ul className="row-list"><li><button className="lrow conn" aria-current={nav.panel?.kind === "connection" ? "true" : undefined} onClick={() => nav.openPanel({ kind: "connection", id: "records" })}>
          <span className="conn-logo">{initials(data.business?.name)}</span>
          <span className="tt"><b>{data.business?.name ? `${data.business.name} records` : "Business records"}</b><small>Sales, items, labour, stock and costs · read only</small></span>
          <span className="side hide-sm"><span className="av-stack">{using.slice(0, 5).map((e) => <EmployeeMark key={e.id} employee={e} size={20} />)}</span></span>
          <span className="side"><span className="tag ok">Connected</span></span>
        </button></li></ul>
      </section>
      <div className="notice plain" style={{ marginTop: 18 }}><Icon n="plug" /><div>Accounts such as your point of sale, email and staff messaging are linked here once their connections are available for your workspace.</div></div>
    </div></div>
  );
}

function ConnectionDetail() {
  const data = useWorkspace();
  const nav = useNav();
  const using = data.employees.filter((e) => e.state === "active");
  return (
    <div className="panel-body">
      <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 14 }}><span className="conn-logo" style={{ width: 44, height: 44, fontSize: 15 }}>{initials(data.business?.name)}</span>
        <div><h2 style={{ fontSize: 20, margin: 0, letterSpacing: "-.015em" }}>{data.business?.name ? `${data.business.name} records` : "Business records"}</h2><span style={{ color: "var(--fg-3)", fontSize: 13.5 }}>Your continuously updated business data</span></div></div>
      <dl className="kv"><dt>Status</dt><dd><span className="tag ok">Connected</span></dd><dt>Access</dt><dd>Read only, scoped to your business</dd>
        {data.business?.timezone && <><dt>Time zone</dt><dd>{data.business.timezone}</dd></>}{data.business?.currency && <><dt>Currency</dt><dd>{data.business.currency}</dd></>}</dl>
      <div className="p-sect">Who can use it</div>
      {using.map((e) => <div className="toggle-row" key={e.id}><EmployeeMark employee={e} size={30} /><span className="tt"><b>{e.name}</b><small>{e.role}</small></span><span className="tag ok">While active</span></div>)}
      <p style={{ fontSize: 13, color: "var(--fg-3)" }}>Pausing or removing an employee ends their access immediately. <button style={{ color: "var(--accent)" }} onClick={() => nav.go({ name: "team" })}>Manage team</button></p>
    </div>
  );
}


function Settings({ close }: { close: () => void }) {
  const account = useAccount();
  const data = useWorkspace();
  const nav = useNav();
  const [theme, setTheme] = useTheme();
  const [tab, setTab] = useState<"general" | "business" | "account">("general");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const tabs: Array<[typeof tab, string, string]> = [["general", "General", "sliders"], ["business", "Business", "store"], ["account", "Account", "user"]];
  async function save(change: Parameters<Account["savePreferences"]>[0]) {
    try { await account.savePreferences(change); } catch { nav.toast("That setting wasn't saved. Try again."); }
  }
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Portal>
      <Dialog.Overlay className="scrim" />
      <Dialog.Content className="modal" aria-describedby={undefined}>
        <nav aria-label="Settings sections"><Dialog.Title className="h">Settings</Dialog.Title>
          {tabs.map(([k, l, ic], i) => <button key={k} className="nav-item" aria-current={tab === k ? "page" : undefined} onClick={() => setTab(k)}><Icon n={ic} />{l}</button>)}</nav>
        <div className="body"><Dialog.Close asChild><button className="icon-btn close" aria-label="Close settings"><Icon n="x" /></button></Dialog.Close>
          {tab === "general" && <>
            <h2>General</h2>
            <div className="toggle-row"><span className="tt"><b>Appearance</b><small>Follows your device unless you choose</small></span>
              <div className="seg" role="group" aria-label="Appearance">{(["system", "light", "dark"] as const).map((k) => <button key={k} aria-pressed={theme === k} onClick={() => setTheme(k)}>{k[0].toUpperCase() + k.slice(1)}</button>)}</div></div>
            <div className="toggle-row"><span className="tt"><b>Employee avatars</b><small>Applies to the whole team. Each employee can still be changed on their profile.</small></span>
              <div className="seg" role="group" aria-label="Employee avatars">{(Object.keys(avatarFamilies) as AvatarFamily[]).map((k) => <button key={k} aria-pressed={nav.family === k} onClick={() => save({ avatarFamily: k })}>{avatarFamilies[k]}</button>)}</div></div>
            <div className="toggle-row"><span className="tt"><b>Ambient light</b><small>Soft moving light on the home screen. Still when your device reduces motion.</small></span>
              <button className="switch" role="switch" aria-checked={account.preferences.ambient !== false} aria-label="Ambient light on the home screen" onClick={() => save({ ambient: account.preferences.ambient === false })} /></div>
          </>}
          {tab === "business" && <>
            <h2>Business</h2>
            <dl className="kv"><dt>Name</dt><dd>{data.business?.name ?? "—"}</dd><dt>Time zone</dt><dd>{data.business?.timezone ?? "—"}</dd><dt>Currency</dt><dd>{data.business?.currency ?? "—"}</dd></dl>
          </>}
          {tab === "account" && <>
            <h2>Account</h2>
            <dl className="kv"><dt>Signed in as</dt><dd>{account.email ?? "Owner"}</dd><dt>Role</dt><dd>Owner</dd></dl>
            <form className="field" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await account.updatePassword(password); setPassword(""); nav.toast("Password changed"); } catch (error) { nav.toast(error instanceof Error ? error.message : "The password wasn't changed."); } finally { setBusy(false); } }}>
              <label htmlFor="new-password">Change password</label>
              <div className="add-row" style={{ marginTop: 0 }}><input id="new-password" className="input" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} /><button className="btn" disabled={busy || password.length < 8}><Icon n="lock" sm />Save</button></div>
            </form>
            <div className="btnrow"><button className="btn" onClick={() => {
              clearUnconfirmedConversationInputs(window.sessionStorage);
              void account.signOut();
            }}><Icon n="logout" sm />Sign out</button></div>
          </>}
        </div>
      </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Search({ close }: { close: () => void }) {
  const data = useWorkspace();
  const nav = useNav();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  type Item = { g: string; label: string; sub?: string; run: () => void; employee?: (typeof data.employees)[number]; ic?: string };
  const items: Item[] = useMemo(() => {
    const all: Item[] = [
      ...data.conversations.map((c) => ({ g: "Conversations", label: data.titleOf(c), sub: c.employee.name, run: () => nav.go({ name: "thread", id: c.id }), ic: "compose" })),
      ...data.employees.map((e) => ({ g: "Team", label: e.name, sub: e.role, run: () => nav.go({ name: "employee", id: e.id }), employee: e })),
      { g: "Go to", label: "Work", run: () => nav.go({ name: "work" }), ic: "work" },
      { g: "Go to", label: "Team", run: () => nav.go({ name: "team" }), ic: "users" },
      { g: "Go to", label: "Connections", run: () => nav.go({ name: "connections" }), ic: "plug" },
      { g: "Go to", label: "Settings", run: () => nav.openSettings(), ic: "sliders" },
    ];
    const needle = q.toLowerCase();
    return all.filter((i) => (i.label + " " + (i.sub ?? "")).toLowerCase().includes(needle)).slice(0, 14);
  }, [q, data.conversations, data.employees, nav]);
  function key(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((x) => Math.min(x + 1, items.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((x) => Math.max(x - 1, 0)); }
    else if (e.key === "Enter" && items[sel]) { items[sel].run(); close(); }
  }
  let last: string | null = null;
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Portal>
      <Dialog.Overlay className="scrim" />
      <Dialog.Content className="palette" aria-describedby={undefined}>
        <Dialog.Title asChild><VisuallyHidden.Root>Search</VisuallyHidden.Root></Dialog.Title>
        <input id="palette-q" placeholder="Search conversations, people and pages" value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }} onKeyDown={key} role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={items[sel] ? "palette-" + sel : undefined} />
        <ul id="palette-list" role="listbox">
          {items.flatMap((it, i) => {
            const heading = it.g !== last ? [<li key={"g" + i} className="grp" role="presentation">{it.g}</li>] : [];
            last = it.g;
            return [...heading, (
              <li key={i} role="presentation">
                <button id={"palette-" + i} role="option" aria-selected={i === sel} onMouseEnter={() => setSel(i)} onClick={() => { it.run(); close(); }}>
                  {it.employee ? <EmployeeMark employee={it.employee} size={22} /> : <Icon n={it.ic ?? "compose"} sm />}{it.label}{it.sub && <small>{it.sub}</small>}
                </button>
              </li>
            )];
          })}
          {!items.length && <li className="grp">No matches for “{q}”</li>}
        </ul>
      </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
