"use client";

import { StaffScreen, useStaffCheck } from "./staff";
import { AdminScreen } from "./admin";
import { CafeDetails, dayOf, dollars, OpenCafe, StartCafe, useCafeDetails } from "./cafe-opening";
import "./design/index.css";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type Dispatch, type SetStateAction } from "react";
import { CanvasSplit, CanvasSplitThread, CanvasSplitDocument } from "./assistant-ui/elements/canvas-split";
import { Dialog, DropdownMenu, Toast, VisuallyHidden } from "radix-ui";
import { AvatarDefs, avatarFamilies, type AvatarFamily } from "./avatar";
import { Icon } from "./icons";
import { DraftPanel, Markdown } from "./rich";
import { DocumentWorkspace } from "./documents";
import { ThreadView } from "./thread";
import { TeamMeeting } from "./meeting";
import { Maximize2, Minimize2 } from "lucide-react";
import { ComputerWorkspace } from "./computer-panel";
import { SignInForm } from "./sign-in";
import { RoutineDetail, Work } from "./work";
import { Profile, Team, employeeActivity } from "./team";
import { WorkspaceProvider, dueReminders, openPlanAsks, type ReminderClaim, useAccount, useWorkspace, type Account, type PendingItem } from "./workspace-data";
import type { OwnerQuestionRecord } from "../application/conversation-contract";
import { ThreadListPrimitive, useAui, useAuiState } from "@assistant-ui/react";
import { clearUnconfirmedConversationInputs, conversationOpening, conversationEndpoint } from "./managed-conversation-adapter";
import { ConversationRuntimeProvider, useConversationRuntime, useManagedConversationView } from "./conversation-runtime";
import { isSocial, type SocialService } from "../application/owner-actions";
import { workspaceEndpoints, type CafeOpening, type ConversationSummary, type GoogleConnectionSummary, type SiteLoginSummary, type SocialConnectionSummary, type SquareConnectionSummary, type ToastConnectionInput, type ToastConnectionSummary } from "../application/workspace-contract";
import { Ambient, AreYouSure, EmployeeMark, NavContext, hashToView, useNav, viewToHash, type Nav, type Panel, type ToastAction, type View } from "./ui";
import { CommandPalette, type PaletteCommand } from "./assistant-ui/elements/command-palette";
import { ThreadList, ThreadListItem, ThreadListNew } from "./assistant-ui/elements/thread-list.aui";

export type { Account } from "./workspace-data";
export type OwnerSession =
  | { status: "loading" }
  | { status: "unconfigured" }
  | { status: "signed-out" }
  | { status: "recovery" }
  | { status: "signed-in"; account: Account };
export type AuthActions = {
  signIn: (email: string, password: string) => Promise<string | null>;
  signUp: (email: string, password: string, cafe: CafeOpening) => Promise<string | null>;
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
  }, [theme]);
  return [theme, (next) => {
    setTheme(next);
    try { localStorage.setItem("aicafe:theme", next); } catch { /* convenience only */ }
  }];
}

/** The owner experience: sign-in, then the conversational workspace. */
export function Workspace({ session, auth, admin }: { session: OwnerSession; auth: AuthActions; admin?: boolean }) {
  const themeState = useTheme();
  if (session.status === "signed-in" && admin) return <AdminScreen account={session.account} />;
  if (session.status === "signed-in") return <SignedIn account={session.account} themeState={themeState} />;
  return <SignIn session={session} auth={auth} />;
}

/** Staff accounts get the staff screen; owners get the workspace. */
function SignedIn({ account, themeState }: { account: Account; themeState: ReturnType<typeof useTheme> }) {
  const staff = useStaffCheck(account);
  if (!staff.checked) return <main className="auth-screen"><div className="skeleton" style={{ height: 140, width: 320 }} /></main>;
  if (staff.chat) return <StaffScreen account={account} initial={staff.chat} />;
  return <WorkspaceProvider account={account}><OwnerWorkspace themeState={themeState} /></WorkspaceProvider>;
}

/** A new account opens its café first. */
function OwnerWorkspace({ themeState }: { themeState: ReturnType<typeof useTheme> }) {
  const { noCafe, access, employees } = useWorkspace();
  if (noCafe) return <OpenCafe />;
  // The café starts once an admin approved it and the owner chose a package.
  if (access && access.state !== "open" && !employees.length) return <StartCafe access={access} />;
  return <Shell themeState={themeState} />;
}

function SignIn({ session, auth }: { session: OwnerSession; auth: AuthActions }) {
  const [mode, setMode] = useState<"sign-in" | "sign-up" | "reset">("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [cafe, setCafe] = useCafeDetails();
  const recovery = session.status === "recovery";
  const signUp = mode === "sign-up" && !recovery;
  const change = (next: typeof mode) => { setMode(next); setFailure(null); setNote(null); };
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setFailure(null); setNote(null);
    const error = recovery ? await auth.completeRecovery(password)
      : mode === "reset" ? await auth.requestReset(email) : signUp ? await auth.signUp(email, password, cafe) : await auth.signIn(email, password);
    setBusy(false);
    if (error) setFailure(error);
    else if (signUp) setNote("Check your email for a link to confirm your address. Your café opens when you follow it.");
    else if (mode === "reset" && !recovery) setNote("Check your email for a link to choose a new password.");
  }
  return (
    <main className="auth-screen">
      <AvatarDefs />
      <Ambient />
      <div className="auth-card">
        <span className="biz-mark" style={{ width: 40, height: 40, borderRadius: 12, fontSize: 15 }} aria-hidden="true">AI</span>
        <h1 className="greet">{recovery ? "Choose a new password" : mode === "reset" ? "Reset your password" : signUp ? "Open your café" : "Welcome back"}</h1>
        <p>{recovery ? "Enter a new password for your AI Cafe account." : mode === "reset" ? "We'll email you a link to choose a new password." : signUp ? "Your team starts from these details." : "Sign in to your AI Cafe workspace."}</p>
        {session.status === "loading" ? <div className="skeleton" style={{ height: 140 }} /> : session.status === "unconfigured"
          ? <div className="banner bad" role="alert"><Icon n="alert" /><span>Sign-in isn&apos;t configured for this deployment yet.</span></div>
          : (
            <form onSubmit={submit}>
              {!recovery && <div className="field"><label htmlFor="email">Email</label><input id="email" className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>}
              {(mode !== "reset" || recovery) && <div className="field"><label htmlFor="password">{recovery ? "New password" : "Password"}</label><input id="password" className="input" type="password" minLength={recovery || signUp ? 8 : undefined} autoComplete={recovery || signUp ? "new-password" : "current-password"} required value={password} onChange={(e) => setPassword(e.target.value)} /></div>}
              {signUp && <CafeDetails cafe={cafe} onChange={setCafe} />}
              {failure && <p className="form-error" role="alert">{failure}</p>}
              {note && <p className="form-note" role="status">{note}</p>}
              <button className="btn primary" disabled={busy}>{busy ? "Please wait…" : recovery ? "Save password" : mode === "reset" ? "Send reset link" : signUp ? "Create account" : "Sign in"}</button>
              {!recovery && <button type="button" className="link" onClick={() => change(mode === "sign-in" ? "reset" : "sign-in")}>{mode === "sign-in" ? "Forgot password?" : "Back to sign in"}</button>}
              {!recovery && mode === "sign-in" && <button type="button" className="link" onClick={() => change("sign-up")}>New to AI Cafe? Open your café</button>}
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

/** Business identity and destructive-action confirmation plug into the maintained list row. */
function ConversationItem() {
  const data=useWorkspace();
  const nav=useNav();
  const aui=useAui();
  const item=useAuiState(s=>s.threadListItem);
  const [deleting,setDeleting]=useState(false);
  const id=item.remoteId;
  const employee=data.employees.find(e=>e.id===item.custom?.employeeId);
  const conversation=data.conversations.find(c=>c.id===id);
  const open=nav.view.name==="thread"&&nav.view.id===id;
  const lastActiveAt=item.lastMessageAt?.getTime();
  const unread=!!id&&!!lastActiveAt&&(data.seen[id]??0)<lastActiveAt/1000&&!open;
  if(!id)return null;
  return <>
    <ThreadListItem onSelectStart={open ? undefined : () => nav.prepareConversation?.(id)} leading={employee&&<EmployeeMark employee={employee} size={24}/>}
      titleContent={item.custom?.kind==="work"&&conversation?data.titleOf(conversation):undefined}
      trailing={unread&&<span className="dot" aria-label="unread"/>} active={open}
      canManage={item.custom?.kind==="conversation"} actionLabel={"Actions for "+(item.title??"conversation")} onDelete={()=>setDeleting(true)}/>
    <AreYouSure open={deleting} onOpenChange={setDeleting} question="Delete this conversation?" action="Delete" onYes={()=>aui.threadListItem.delete()}>It is removed for good, for you and for {employee?.name??"the employee"}.</AreYouSure>
  </>;
}
function useConversationRefresh() {
  const aui=useAui();
  const { recheck, selectedCheck } = useWorkspace();
  const lastCheck = useRef(recheck);
  useEffect(() => {
    if (lastCheck.current === recheck) return;
    lastCheck.current = recheck;
    void aui.threads.reload();
  }, [aui, recheck]);
  const lastSelectedCheck = useRef(selectedCheck);
  useEffect(() => {
    if (lastSelectedCheck.current === selectedCheck) return;
    lastSelectedCheck.current = selectedCheck;
    // Never take the fallback remount path during a selection change.
    if (aui.thread().getState().capabilities.refetchThread)
      void aui.threads.reloadMainThread().catch(() => {
        // The adapter reports access loss and interrupted observation in place.
      });
  }, [aui, selectedCheck]);
}

function ConversationList() {
  const aui = useAui();
  const archived=useAuiState(s=>s.threads.archivedThreadIds);
  const hasMore=useAuiState(s=>s.threads.hasMore);
  const loadError=useAuiState(s=>s.threads.loadError);
  return <ThreadList Item={ConversationItem} persistedOnly showNew={false} footer={<>
    {archived.length>0&&<div><div className="sect">Archived</div><ThreadListPrimitive.Items archived>{()=> <ConversationItem/>}</ThreadListPrimitive.Items></div>}
    {hasMore&&<ThreadListPrimitive.LoadMore className="nav-item">Load more conversations</ThreadListPrimitive.LoadMore>}
    {loadError!=null&&<button className="nav-item" onClick={()=>void aui.threads.reload()}>Retry conversation list</button>}
  </>}/>;
}

/** The app's own reminder for an unanswered owner question, shown as an in-app notification every 3 hours while the
 * app is open, with no model run. Each reminder is claimed on the owner's account, so it shows once across devices.
 * Answering it, or 12 hours passing, takes it off "Needs you" (docs/owner-requests.md). */
function useQuestionReminders(pending: PendingItem[], plans: readonly OwnerQuestionRecord[], remind: (calls: ReminderClaim[]) => Promise<number | undefined>,
  toast: Nav["toast"], go: Nav["go"]) {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const tick = setInterval(() => setClock(Date.now()), 60_000); return () => clearInterval(tick); }, []);
  const attempted = useRef(0);
  const confirmed = useRef(new Set<string>());
  useEffect(() => {
    if (attempted.current === clock || document.visibilityState !== "visible") return;
    const remaining = dueReminders(pending, clock, openPlanAsks(plans, clock)).filter(q => !confirmed.current.has(JSON.stringify(q)));
    // Rotate large sets so refused early claims cannot starve later requests.
    const start = Math.floor(clock / 60_000) % Math.max(1, Math.ceil(remaining.length / 200)) * 200;
    const batch = remaining.slice(start, start + 200);
    if (!batch.length) return;
    attempted.current = clock;
    void remind(batch).then(count => {
      if (count === undefined) return;
      // A partial count cannot identify the accepted rows. Retry next minute.
      // Atomic account claims protect the ones already shown on either device.
      if (count === batch.length) for (const q of batch) confirmed.current.add(JSON.stringify(q));
      if (count) toast(count === 1 ? "One question is waiting for your answer." : count + " questions are waiting for your answer.",
        { label: "Review", run: () => go({ name: "home" }) });
    });
  }, [pending, plans, remind, toast, go, clock]);
}

type ToastMessage = { id: number; text: string; action?: ToastAction };

function Shell({ themeState }: { themeState: ReturnType<typeof useTheme> }) {
  const account = useAccount();
  const [view, setView] = useState<View>(() => typeof location === "undefined" ? { name: "home" } : hashToView(location.hash));
  const [panel, setPanel] = useState<Panel | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [settings, setSettings] = useState(false);
  const [search, setSearch] = useState(false);
  const [toastMessage, setToast] = useState<ToastMessage | null>(null);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const family: AvatarFamily = account.preferences.avatarFamily ?? "pantry";

  const toast = useCallback((message: string, action?: ToastAction) => setToast((last) => ({ id: (last?.id ?? 0) + 1, text: message, action })), []);
  const opening = useMemo(() => conversationOpening(account.fetch), [account.fetch]);
  useEffect(() => opening.cancel, [opening]);
  // These are same-document fragments. Next's patched pushState schedules a
  // router restore that can overwrite a newer hash while a chat is opening.
  // Mark our own fragment before assigning it, since popstate can fire inline.
  const selectedHash = useRef(viewToHash(view));
  const go = useCallback((next: View) => {
    const hash = viewToHash(next);
    selectedHash.current = hash;
    if (location.hash.slice(1) !== hash) {
      opening.begin(next.name === "thread" ? next.id : undefined);
      location.hash = hash;
    }
    setView(next);
    setDrawer(false);
    setPanel((p) => (next.name === "work" && p?.kind === "routine") || (next.name === "connections" && p?.kind === "connection") ? p : null);
  }, [opening]);
  useEffect(() => {
    const sync = () => {
      const next = hashToView(location.hash);
      const hash = viewToHash(next);
      if (hash === selectedHash.current) return;
      selectedHash.current = hash;
      opening.cancel();
      setView(next);
    };
    addEventListener("popstate", sync); addEventListener("hashchange", sync);
    return () => { removeEventListener("popstate", sync); removeEventListener("hashchange", sync); };
  }, [opening]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearch(true); }
      // Radix dialogs close themselves on Escape.
      if (e.key === "Escape" && !search && !settings) {
        if (!drawer && panel) setPanel(null);
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [search, settings, drawer, panel]);

  const nav: Nav = useMemo(() => ({ view, go, prepareConversation: opening.begin, carryConversation: opening.carry, panel, openPanel: setPanel, toast, openSettings: () => setSettings(true), openSearch: () => setSearch(true), family }), [view, go, opening, panel, toast, family]);

  return <NavContext.Provider value={nav}><Toast.Provider swipeDirection="down">
    <ConversationRuntimeProvider opening={opening}>
      <ShellContent {...{ drawer, setDrawer, collapsed, setCollapsed, settings, setSettings, search, setSearch, toastMessage, setToast, headerSlot, setHeaderSlot, themeState }} />
    </ConversationRuntimeProvider>
  </Toast.Provider></NavContext.Provider>;
}

function ShellContent({ drawer, setDrawer, collapsed, setCollapsed, settings, setSettings, search, setSearch, toastMessage, setToast, headerSlot, setHeaderSlot, themeState }: {
  themeState: ReturnType<typeof useTheme>;
  drawer: boolean; setDrawer: Dispatch<SetStateAction<boolean>>;
  collapsed: boolean; setCollapsed: Dispatch<SetStateAction<boolean>>;
  settings: boolean; setSettings: Dispatch<SetStateAction<boolean>>;
  search: boolean; setSearch: Dispatch<SetStateAction<boolean>>;
  toastMessage: ToastMessage | null; setToast: Dispatch<SetStateAction<ToastMessage | null>>;
  headerSlot: HTMLElement | null; setHeaderSlot: Dispatch<SetStateAction<HTMLElement | null>>;
}) {
  const data = useWorkspace();
  const account = useAccount();
  const { view, go, panel, openPanel: setPanel, toast, family } = useNav();
  useQuestionReminders(data.pending, data.questions, data.remind, toast, go);
  const google = useExternalConnection("google", view.name === "connections");
  const instagram = useExternalConnection("instagram", view.name === "connections");
  const facebook = useExternalConnection("facebook", view.name === "connections");
  const square = useExternalConnection("square", view.name === "connections");
  const till = useExternalConnection("toast", view.name === "connections");
  const logins = useSiteLogins(view.name === "connections");
  // Keep the native Action alive when the settings dialog closes or reopens.
  const preferenceAction = useTransition();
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
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  useConversationRefresh();
  const [narrow, setNarrow] = useState(false);
  const isThread = (view.name === "thread" || draft) && !!conversation && !!threadEmployee;
  useEffect(() => {
    const mobile = matchMedia("(max-width: 860px)");
    const closeOnDesktop = () => {
      setNarrow(mobile.matches);
      if (!mobile.matches) setDrawer(false);
    };
    closeOnDesktop();
    mobile.addEventListener("change", closeOnDesktop);
    return () => mobile.removeEventListener("change", closeOnDesktop);
  }, [setDrawer]);
  const selectedView = useManagedConversationView(conversation?.id ?? "");
  const isDocument = panel?.kind === "document" || panel?.kind === "draft";
  // The one café computer, in the panel of the conversation or Ongoing work thread that is open.
  const computerView = selectedView?.history.ownerBrowser ? selectedView : undefined;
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
  const rail = <aside className="rail" aria-label="Navigation">
          {drawer && <Dialog.Title asChild><VisuallyHidden.Root>Navigation</VisuallyHidden.Root></Dialog.Title>}
          <div className="rail-top">
            <button className="biz" onClick={() => go({ name: "home" })}><span className="biz-mark">{initials(data.business?.name)}</span><span style={{ minWidth: 0 }}><b>{data.business?.name ?? "Your business"}</b><small>AI Cafe</small></span></button>
            <button className="icon-btn only-desktop" aria-label="Collapse sidebar" onClick={() => setCollapsed(true)}><Icon n="panel" /></button>
            {drawer && <Dialog.Close asChild><button className="icon-btn only-mobile" aria-label="Close menu"><Icon n="x" /></button></Dialog.Close>}
          </div>
          <div className="rail-scroll">
            <nav className="nav" aria-label="Main">
              <ThreadListNew className="nav-item" aria-current={view.name === "home" ? "page" : undefined}><Icon n="compose" />New conversation</ThreadListNew>
              <button ref={searchTrigger} className="nav-item" onClick={() => setSearch(true)}><Icon n="search" />Search<span className="kbd only-desktop">⌘K</span></button>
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
        </aside>;
  return <Dialog.Root open={drawer} onOpenChange={setDrawer}>
      <AvatarDefs />
      <div className={"app" + (collapsed ? " collapsed" : "") + (drawer ? " drawer" : "")}>
        {drawer && <Dialog.Overlay className="scrim only-mobile" style={{ zIndex: 54 }} />}
        {drawer ? <Dialog.Content asChild aria-describedby={undefined}>{rail}</Dialog.Content> : narrow ? null : rail}

        <CanvasSplit className="owner-canvas"><CanvasSplitThread className="owner-canvas-thread">
        <main className={"main" + (view.name === "home" && !draft ? " home-view" : "")}>
          {view.name === "home" && !draft && account.preferences.ambient !== false && <Ambient />}
          <header className={"topbar" + (view.name !== "home" && !isThread ? " lined" : "") + (isThread ? " float" : "") + (panel ? " narrow" : "")}>
            <Dialog.Trigger asChild><button ref={menuTrigger} className={"icon-btn only-mobile" + (isThread ? " round" : "")} aria-label={"Open menu" + (unread ? `, ${unread} unread` : "")} >
              <Icon n={isThread ? "left" : "menu"} />{isThread && unread ? <span className="badge">{unread}</span> : null}
            </button></Dialog.Trigger>
            {collapsed && <button className="icon-btn only-desktop" aria-label="Expand sidebar" onClick={() => setCollapsed(false)}><Icon n="panel" /></button>}
            {view.name === "employee" && <button className="icon-btn round" aria-label={"Back to " + (view.section?.startsWith("AICAFE:") ? "Responsibilities" : view.section ? data.employees.find((e) => e.id === view.id)?.name ?? "employee" : "team")}
              onClick={() => go(view.section?.startsWith("AICAFE:") ? { name: "employee", id: view.id, section: "responsibilities" } : view.section ? { name: "employee", id: view.id } : { name: "team" })}><Icon n="left" /></button>}
            {isThread && threadEmployee
              ? <button className="title-pill" onClick={() => go({ name: "employee", id: threadEmployee.id })} aria-label={`${threadEmployee.name}, ${threadEmployee.role}. Open profile`}><EmployeeMark employee={threadEmployee} size={34} /><b>{threadEmployee.name}</b></button>
              : <div className="title" />}
            <span ref={setHeaderSlot} style={{ marginLeft: "auto", display: "contents" }} />
            {data.meeting && <TeamMeeting key={account.email} />}
            {view.name === "home" && !draft && <button className="icon-btn only-mobile" aria-label="New conversation" onClick={() => go({ name: "home" })}><Icon n="compose" /></button>}
          </header>
          {(view.name === "home" || view.name === "thread") && (
            <ThreadView conversation={conversation} employee={threadEmployee} headerSlot={headerSlot} draft={draft}
              showingHome={view.name === "home" && !draft} preselect={view.name === "home" ? view.employee : undefined}
              fallback={loadError != null ? <div className="col mgmt"><div className="empty"><b>This conversation couldn&apos;t be loaded</b><div className="btnrow" style={{ justifyContent: "center", marginTop: 12 }}><button className="btn" onClick={() => void aui.threads.reload()}>Try again</button><button className="btn" onClick={() => go({ name: "home" })}>Back to home</button></div></div></div> : null}
            />
          )}
          {view.name === "work" && <Work />}
          {view.name === "team" && <Team />}
          {view.name === "employee" && <Profile key={view.id} id={view.id} section={view.section} />}
          {view.name === "connections" && <Connections google={google} instagram={instagram} facebook={facebook} square={square} toast={till} logins={logins} />}
        </main>
        </CanvasSplitThread>

        {panel && (panel.kind !== "computer" || (isThread && computerView?.id === panel.conversationId)) && (
          <CanvasSplitDocument className="owner-canvas-document"><aside className={"panel" + (panel.kind === "computer" || isDocument ? " computer-panel" + (panel.expanded ? " computer-expanded" : "") : "")} aria-label={panel.kind === "computer" ? "Computer" : isDocument || panel.kind === "file" ? "Document" : "Details"}>
            <div className="panel-h">
              <button className="icon-btn only-mobile" aria-label="Back" onClick={() => setPanel(null)}><Icon n="arrowleft" /></button>
              <div className="t"><b>{panel.kind === "document" || panel.kind === "draft" ? panel.title : panel.kind === "file" ? panel.name : panel.kind === "routine" ? data.routinesOf(panel.employeeId).routines.find((r) => r.id === panel.routineId)?.type === "once" ? "Chore" : "Routine" : panel.kind === "computer" ? "Computer" : "Connection"}</b>{(panel.kind === "document" || panel.kind === "draft") && panel.byline && <small>{panel.byline}</small>}</div>
              {(panel.kind === "computer" || panel.kind === "document" || panel.kind === "draft") && <button className="icon-btn only-desktop" aria-label={panel.kind === "computer" ? panel.expanded ? "Restore computer pane" : "Expand computer pane" : panel.expanded ? "Restore content pane" : "Expand content pane"} onClick={() => setPanel({ ...panel, expanded: !panel.expanded })}>{panel.expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}</button>}
              <button className="icon-btn only-desktop" aria-label="Close" onClick={() => setPanel(null)}><Icon n="x" /></button>
            </div>
            {panel.kind === "document" && <DocumentWorkspace key={panel.title + panel.markdown} title={panel.title} byline={panel.byline} markdown={panel.markdown} plainText={panel.plainText} readOnly={panel.readOnly} />}
            {panel.kind === "draft" && <DraftPanel key={panel.id} panel={panel} />}
            {panel.kind === "file" && <FilePanel key={panel.conversationId + ":" + panel.artifactId} conversationId={panel.conversationId} artifactId={panel.artifactId} name={panel.name} />}
            {panel.kind === "routine" && <RoutineDetail key={panel.routineId} employeeId={panel.employeeId} routineId={panel.routineId} />}
            {panel.kind === "connection" && (panel.id.startsWith(loginPanel) ? <LoginDetail id={panel.id.slice(loginPanel.length)} logins={logins} /> : <ConnectionDetail google={google} instagram={instagram} facebook={facebook} square={square} toast={till} />)}
            {panel.kind === "computer" && threadEmployee && <ComputerWorkspace key={panel.conversationId} managed={computerView} employee={threadEmployee} take={panel.take} />}
          </aside></CanvasSplitDocument>
        )}
        </CanvasSplit>

        {settings && <Settings close={() => setSettings(false)} themeState={themeState} preferenceAction={preferenceAction} />}
        {search && <Search close={() => setSearch(false)} restoreFocus={() => (matchMedia("(max-width: 860px)").matches && !drawer ? menuTrigger.current : searchTrigger.current)?.focus()} />}
        {toastMessage && (
          <Toast.Root key={toastMessage.id} className="toast" duration={toastMessage.action ? 12_000 : 2800} onOpenChange={(open) => { if (!open) setToast(null); }}>
            <Toast.Description>{toastMessage.text}</Toast.Description>
            {toastMessage.action && <Toast.Action className="link" altText={toastMessage.action.label} onClick={toastMessage.action.run}>{toastMessage.action.label}</Toast.Action>}
          </Toast.Root>
        )}
        <Toast.Viewport className="toast-viewport" label="Notifications" />
      </div>
  </Dialog.Root>;
}

function FilePanel({ conversationId, artifactId, name }: { conversationId: string; artifactId: string; name: string }) {
  const account = useAccount();
  const [file, setFile] = useState<{blob: Blob; text?: string} | null>(null);
  const [failure, setFailure] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setFile(null); setFailure(false);
    account.fetch(conversationEndpoint(conversationId) + "/artifacts/" + encodeURIComponent(artifactId), {signal:controller.signal})
      .then(async r => {
        if (!r.ok) throw new Error();
        const blob = await r.blob();
        return {blob, ...(/\.(md|markdown|txt|csv|json)$/i.test(name) ? {text:await blob.text()} : {})};
      })
      .then(value => { if (!controller.signal.aborted) setFile(value); }, () => { if (!controller.signal.aborted) setFailure(true); });
    return () => controller.abort();
  }, [account.fetch, conversationId, artifactId, name]);
  function download() {
    if (!file) return;
    const url = URL.createObjectURL(file.blob);
    const link = document.createElement("a");
    link.href = url; link.download = name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
  return <div className="panel-body">
    {failure ? <p className="empty">This file is unavailable right now.</p> : file === null ? <div className="skeleton" style={{ height: 200 }} />
      : <>
        <button type="button" className="btn" onClick={download}>Download {name}</button>
        {file.text === undefined ? <p className="foot">Download this file to open it in a compatible application.</p>
          : /\.(md|markdown)$/i.test(name) ? <article className="doc"><Markdown text={file.text} /></article>
            : <pre style={{ whiteSpace: "pre-wrap", fontSize: 13.5, margin: 0 }}>{file.text}</pre>}
      </>}
  </div>;
}

type ConnectionProvider = "google" | SocialService | "square" | "toast";
type ExternalSummary = GoogleConnectionSummary | SocialConnectionSummary | SquareConnectionSummary | ToastConnectionSummary;
const connectionNames = {google:"Google",instagram:"Instagram",facebook:"Facebook",square:"Square",toast:"Toast"} as const;
/** Systems without a picture here: their first letter stands for them. */
const connectionLetters:Partial<Record<ConnectionProvider,string>> = {facebook:"F",square:"S",toast:"T"};
const connectionDescriptions = {toast:"Sales, orders, menus, labor and stock · read only",google:"Gmail, Drive, Calendar, Sheets and Docs",instagram:"Posts, Reels, Stories, messages and insights",facebook:"Your Page’s posts, comments and insights",square:"Sales, orders, items, stock and customers · read only"} as const;
const squareSandbox = (connection:ExternalConnection) => !!connection.summary && "environment" in connection.summary && connection.summary.environment==="sandbox";

function useExternalConnection(provider: ConnectionProvider, enabled: boolean) {
  const {fetch: authorizedFetch} = useAccount();
  const [summary,setSummary] = useState<ExternalSummary | null>(null);
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState<string | null>(null);
  const returned = useRef(false);
  // Read before the first of them clears it from the address.
  const arrived = useRef(typeof window==="undefined" ? "" : window.location.hash);
  const endpoint = workspaceEndpoints[provider];
  const request = useCallback(async (method:"GET"|"POST"|"DELETE",body?:object) => {
    const response = await authorizedFetch(endpoint,{method,...(body ? {headers:{"Content-Type":"application/json"},body:JSON.stringify(body)} : {})});
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? "Connection could not be updated.");
    return value;
  },[authorizedFetch,endpoint]);
  const refresh = useCallback(async () => {setSummary(await request("GET"));},[request]);
  useEffect(() => {
    if (!enabled) {returned.current=false;return;}
    if (returned.current) return;
    returned.current=true;
    // One callback serves every social service: each asks for its own, and the server completes the one that was being connected.
    const prefix = isSocial(provider) ? "#social-consent?" : "#"+provider+"-consent?";
    const complete=arrived.current.startsWith(prefix);
    const params=complete ? new URLSearchParams(arrived.current.slice(prefix.length)) : null;
    arrived.current="";
    if (complete) window.history.replaceState(null,"","#connections");
    setBusy(true);setError(null);
    void (async () => {
      try {
        if ((provider==="google" || provider==="square") && params?.get("state")) {
          const code=params.get("code"),iss=params.get("iss");
          setSummary(await request("POST",{action:"complete",state:params.get("state"),...(code?{code}:{}),...(iss?{iss}:{})}));
        } else if (isSocial(provider) && params?.get("session_uri")) {
          setSummary(await request("POST",{action:"complete",sessionUri:params.get("session_uri")}));
        } else await refresh();
      } catch (failure) {
        setError(failure instanceof Error?failure.message:"Connection could not be checked.");
        await refresh().catch(()=>{});
      } finally {setBusy(false);}
    })();
  },[enabled,provider,request,refresh]);
  const change = async (disconnect:boolean, finish=false) => {
    setBusy(true);setError(null);
    try {
      if(disconnect) setSummary(await request("DELETE"));
      else if(finish && isSocial(provider))setSummary(await request("POST",{action:"complete"}));
      else {
        const result=await request("POST",{action:"start"});
        const url=new URL(result.url);
        const valid=provider==="google" ? url.origin==="https://accounts.google.com" :
          provider==="square" ? url.protocol==="https:" && (url.hostname==="squareup.com" || url.hostname.endsWith(".squareup.com") || url.hostname==="connect.squareupsandbox.com") :
          ["https://app.composio.dev","https://connect.composio.dev"].includes(url.origin) && url.pathname.startsWith("/link/");
        if(!valid) throw new Error("Authorization address was not confirmed.");
        window.location.assign(url.toString());return;
      }
    } catch(failure) {
      setError(failure instanceof Error?failure.message:"Connection could not be updated.");
      await refresh().catch(()=>{});
    } finally {setBusy(false);}
  };
  /** Toast has no sign-in page: its keys are entered here. Whether they were taken. */
  const enter = async (input:ToastConnectionInput) => {
    setBusy(true);setError(null);
    try { setSummary(await request("POST",input)); return true; }
    catch(failure) { setError(failure instanceof Error?failure.message:"Connection could not be updated."); return false; }
    finally {setBusy(false);}
  };
  const retry = async () => {
    setBusy(true);setError(null);
    try { await refresh(); } catch(failure) { setError(failure instanceof Error?failure.message:"Connection could not be checked."); }
    finally {setBusy(false);}
  };
  return {summary,busy,error,change,enter,retry};
}
type ExternalConnection = ReturnType<typeof useExternalConnection>;

function ConnectionRow({id,title,description,logo,mark,status,connected,busy,onClick,using}:{
  id:string;title:string;description:string;logo?:string;mark?:string;status:string;connected?:boolean;busy?:boolean;onClick:()=>void;using?:ReturnType<typeof useWorkspace>["employees"];
}) {
  const nav=useNav();
  return <li><button type="button" className="lrow conn" disabled={busy} aria-busy={busy} aria-label={connected ? title : status==="Connect" ? "Connect "+title : title+", "+status}
    aria-current={nav.panel?.kind==="connection" && nav.panel.id===id ? "true" : undefined} onClick={onClick}>
    <span className={"conn-logo"+(mark?" "+mark:"")} role={mark?"img":undefined} aria-label={mark?title+" logo":undefined}>{logo}</span>
    <span className="tt"><b>{title}</b><small>{description}</small></span>
    <span className="side hide-sm">{connected && using && <span className="av-stack">{using.slice(0,5).map(e=><EmployeeMark key={e.id} employee={e} size={20}/>)}</span>}</span>
    <span className="side"><span className={"tag "+(connected?"ok":status==="Connect"?"info":"mute")}>{status}</span></span>
  </button></li>;
}

/** The websites the café computer signs in to with a login the owner saved on a sign-in card. */
function useSiteLogins(enabled: boolean) {
  const { fetch: authorizedFetch } = useAccount();
  const [list, setList] = useState<SiteLoginSummary[]>(), [busy, setBusy] = useState(false), [error, setError] = useState<string>();
  /** Whether it was done. */
  const change = useCallback(async (method: "GET" | "POST" | "DELETE", body?: object) => {
    setBusy(true); setError(undefined);
    try {
      const response = await authorizedFetch(workspaceEndpoints.logins, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      const value = await response.json() as { logins?: SiteLoginSummary[]; error?: string };
      if (!response.ok || !value.logins) throw new Error(value.error);
      setList(value.logins);
      return true;
    } catch (failure) { setError((failure instanceof Error && failure.message) || "Your saved logins couldn’t be reached. Try again."); return false; }
    finally { setBusy(false); }
  }, [authorizedFetch]);
  useEffect(() => { if (enabled) void change("GET"); }, [enabled, change]);
  return { list, busy, error, change };
}
type SiteLogins = ReturnType<typeof useSiteLogins>;
const loginPanel = "login:", loginHost = (login: SiteLoginSummary) => URL.parse(login.site)?.host ?? login.site;

/** One saved website login: a new password for it, or deleting it. The password itself is never shown. */
function LoginDetail({ id, logins }: { id: string; logins: SiteLogins }) {
  const nav = useNav(), login = logins.list?.find(saved => saved.id === id);
  if (!login) return <div className="panel-body"><p role="status">{logins.list ? "This login is no longer saved." : "Loading…"}</p></div>;
  const host = loginHost(login);
  return <div className="panel-body"><div style={{display:"flex",gap:12,alignItems:"center",marginBottom:14}}><span className="conn-logo" style={{width:44,height:44}}>{host.charAt(0).toUpperCase()}</span><div style={{minWidth:0}}><h2 style={{fontSize:20,margin:0,overflowWrap:"anywhere"}}>{host}</h2><span style={{color:"var(--fg-3)",fontSize:13.5,overflowWrap:"anywhere"}}>{login.username}</span></div></div>
    <dl className="kv"><dt>Status</dt><dd><span className={"tag "+(login.refused?"mute":"ok")}>{login.refused?"Didn’t work last time":"Saved"}</span></dd><dt>Access</dt><dd>Your team can sign in to this website on the café computer. Nobody can see the password.</dd></dl>
    <div className="p-sect">Change the login</div>
    <SignInForm key={login.id+login.username} site={login.site} username={login.username} busy={logins.busy} action="Save" onSubmit={async ({username,password})=>{
      if (await logins.change("POST",{id,username,password})) nav.toast("Saved. It’s used the next time "+host+" asks.");
      return false;
    }}/>
    {logins.error&&<p role="alert">{logins.error}</p>}
    <div className="btnrow" style={{marginTop:18}}><AreYouSure question={"Delete the login for "+host+"?"} action="Delete" keep="Keep it" onYes={()=>{void logins.change("DELETE",{id}).then(done=>{if(done)nav.openPanel(null);});}}
      button={<button className="btn" disabled={logins.busy}>Delete login</button>}>You’ll be asked for it again the next time your team needs {host}. A sign-in that is already open on the café computer stays until the website ends it.</AreYouSure></div>
  </div>;
}

function externalDescription(provider:ConnectionProvider, connection:ExternalConnection) {
  const s=connection.summary;
  if(provider==="google" && s && "services" in s && s.services.length) {
    const names={gmail:"Gmail",drive:"Drive",calendar:"Calendar",sheets:"Sheets",docs:"Docs"};
    return (s.account?s.account+" · ":"")+s.services.map(name=>names[name]).join(", ");
  }
  return connectionDescriptions[provider]+(provider==="square"&&squareSandbox(connection)?" · test mode":"");
}

function Connections({google,instagram,facebook,square,toast,logins}:Record<ConnectionProvider,ExternalConnection>&{logins:SiteLogins}) {
  const data=useWorkspace(),nav=useNav();
  const using=data.employees.filter(e=>e.state==="active");
  // A till this deployment can't connect is not offered.
  const external=[...(toast.summary?.state==="unavailable"?[]:[{provider:"toast" as const,connection:toast}]),{provider:"google" as const,connection:google},{provider:"instagram" as const,connection:instagram},{provider:"facebook" as const,connection:facebook},
    ...(square.summary?.state==="unavailable"?[]:[{provider:"square" as const,connection:square}])];
  // One that can't be reached just now is no less connected than it was.
  const isLinked=(x:typeof external[number])=>x.connection.summary?.state==="connected"||x.connection.summary?.state==="unreachable";
  const linked=external.filter(isLinked), available=external.filter(x=>!isLinked(x));
  const row=({provider,connection}:typeof external[number])=>{
    const state=connection.summary?.state;
    const status=connection.busy?"Checking":state==="connected"?"Connected":state==="linked"?"Linked":state==="needs-reconnect"?"Reconnect":state==="unavailable"?"Not set up":state==="disconnecting"?"Disconnecting":state==="connecting"?(isSocial(provider)?"Continue":"Connect"):state==="disconnected"?"Connect":state==="unreachable"?"Can’t be reached":"Retry";
    return <ConnectionRow key={provider} id={provider} title={connectionNames[provider]} description={externalDescription(provider,connection)+(provider==="google"&&connection.summary&&"services" in connection.summary&&connection.summary.services.includes("gmail")
      ?(connection.summary.sends?" · reads email, sends what you approve":" · reads email · reconnect to send email"):"")}
      mark={connectionLetters[provider]?undefined:provider+"-mark"} logo={connectionLetters[provider]} status={status} connected={state==="connected"} busy={connection.busy} using={connection.summary && "sessionsPending" in connection.summary && connection.summary.sessionsPending?undefined:using}
      onClick={()=>status==="Connect"&&provider!=="toast"?void connection.change(false):nav.openPanel({kind:"connection",id:provider})}/>;
  };
  return <div className="scroll"><div className="col mgmt" style={{maxWidth:880}}>
    <div className="mgmt-h"><h1>Connections</h1><p>The systems your team can read and act in. Access is checked every time an employee uses them.</p></div>
    {linked.length>0&&<section aria-label="Connected"><div className="group-h">Connected<span className="n">{linked.length}</span></div><ul className="row-list">{linked.map(row)}</ul></section>}
    {available.length>0&&<section aria-label="Available connections"><div className="group-h">Available<span className="n">{available.length}</span></div><ul className="row-list">{available.map(row)}</ul></section>}
    {!!logins.list?.length&&<section aria-label="Website logins"><div className="group-h">Website logins<span className="n">{logins.list.length}</span></div><ul className="row-list">{logins.list.map(login=>
      <ConnectionRow key={login.id} id={loginPanel+login.id} title={loginHost(login)} description={[login.username,"used on the café computer"].filter(Boolean).join(" · ")} logo={loginHost(login).charAt(0).toUpperCase()} status={login.refused?"Didn’t work":"Saved"} connected={!login.refused}
        onClick={()=>nav.openPanel({kind:"connection",id:loginPanel+login.id})}/>)}</ul></section>}
    {logins.error&&<p role="alert">{logins.error}</p>}
    {external.map(({provider,connection})=>connection.summary && "sessionsPending" in connection.summary && connection.summary.sessionsPending && <p key={provider} role="status">{connectionNames[provider]} access will be updated when employees finish their current work.</p>)}
    {external.map(({provider,connection})=>connection.error&&<p key={provider} role="alert">{connectionNames[provider]}: {connection.error}</p>)}
    <div className="notice plain" style={{marginTop:18}}><Icon n="plug"/><div>Connect the accounts your team needs. You can manage access from each connection.</div></div>
  </div></div>;
}

/** Asked for every connection alike. */
function DisconnectButton({provider,connection}:{provider:ConnectionProvider;connection:ExternalConnection}) {
  const name=connectionNames[provider];
  return <AreYouSure question={"Are you sure you want to disconnect "+name+"?"} action="Disconnect" keep="Keep it connected" onYes={()=>void connection.change(true)}
    button={<button className="btn" disabled={connection.busy}>Disconnect {name}</button>}>Your employees can’t use {name} until you connect it again.{provider==="toast"?" AI Cafe keeps your Toast keys locked away so you can connect again without new ones. To end them for good, delete them in Toast.":""}</AreYouSure>;
}

const toastKeysGuide="https://doc.toasttab.com/doc/devguide/devApiAccessCredentials.html";
/** Connect a café's Toast with the read-only keys its owner makes in Toast. The secret leaves this page once and is never shown again. */
function ToastKeys({connection}:{connection:ExternalConnection}) {
  const summary=connection.summary as ToastConnectionSummary, places=summary.locations?.length?summary.locations:[{id:"",name:""}];
  const [clientId,setClientId]=useState(""), [clientSecret,setClientSecret]=useState(""), [guids,setGuids]=useState<Record<string,string>>({});
  const locations=places.flatMap(({id})=>guids[id]?.trim()?[{id,restaurantId:guids[id].trim()}]:[]);
  return <>
    {summary.saved&&<><p>Your Toast keys are still saved from before.</p><div className="btnrow"><button className="btn primary" disabled={connection.busy} aria-busy={connection.busy} onClick={()=>void connection.enter({action:"reconnect"})}>Connect again</button></div></>}
    <div className="p-sect">{summary.saved?"Or use new keys":"Connect with your Toast keys"}</div>
    <div className="prose"><ol>
      <li>In Toast Web, open <b>Integrations</b>, then <b>Toast API access</b>, then <b>Manage credentials</b>.</li>
      <li>Create new credentials of the type <b>Standard API</b>. Tick the scopes your team should read, with restaurants among them, and your location.</li>
      <li>Copy the client ID and the client secret. Toast emails you the location’s GUID.</li>
    </ol></div>
    <p style={{fontSize:13,color:"var(--fg-3)"}}>These keys only read. Toast offers them with Restaurant Management Suite Essentials or higher. <a href={toastKeysGuide} target="_blank" rel="noreferrer" style={{color:"var(--accent)"}}>Toast’s own guide</a></p>
    <form onSubmit={async event=>{event.preventDefault(); if(await connection.enter({action:"connect",clientId,clientSecret,locations}))setClientSecret("");}}>
      <div className="field"><label htmlFor="toast-client-id">Client ID</label><input id="toast-client-id" className="input" autoComplete="off" spellCheck={false} required value={clientId} onChange={event=>setClientId(event.target.value)}/></div>
      <div className="field"><label htmlFor="toast-client-secret">Client secret</label><input id="toast-client-secret" className="input" type="password" autoComplete="off" required value={clientSecret} onChange={event=>setClientSecret(event.target.value)}/></div>
      {places.map(({id,name})=><div className="field" key={id}><label htmlFor={"toast-location-"+id}>Location GUID{places.length>1?" for "+name:""}</label><input id={"toast-location-"+id} className="input" autoComplete="off" spellCheck={false} required={places.length===1} value={guids[id]??""} onChange={event=>setGuids({...guids,[id]:event.target.value})}/></div>)}
      <div className="btnrow"><button className={"btn"+(summary.saved?"":" primary")} disabled={connection.busy||!locations.length} aria-busy={connection.busy}>{connection.busy?"Checking with Toast":"Connect Toast"}</button></div>
    </form>
  </>;
}

function ConnectionDetail(connections:Record<ConnectionProvider,ExternalConnection>) {
  const data = useWorkspace();
  const nav = useNav();
  const using = data.employees.filter((e) => e.state === "active");
  const provider=nav.panel?.kind==="connection"&&Object.hasOwn(connectionNames,nav.panel.id)?nav.panel.id as ConnectionProvider:undefined;
  if(!provider) return null;
  const connection=connections[provider], state=connection.summary?.state, letter=connectionLetters[provider];
  const pending=connection.summary && "sessionsPending" in connection.summary && connection.summary.sessionsPending;
  const entering=provider==="toast"&&(state==="disconnected"||state==="needs-reconnect");
  return <div className="panel-body"><div style={{display:"flex",gap:12,alignItems:"center",marginBottom:14}}><span className={"conn-logo"+(letter?"":" "+provider+"-mark")} style={{width:44,height:44}}>{letter}</span><div><h2 style={{fontSize:20,margin:0}}>{connectionNames[provider]}</h2><span style={{color:"var(--fg-3)",fontSize:13.5}}>{externalDescription(provider,connection)}</span></div></div>
    <dl className="kv"><dt>Status</dt><dd><span className={"tag "+(state==="connected"?"ok":"mute")}>{state==="connected"?"Connected":state==="linked"?"Linked · employee access pending":state==="needs-reconnect"?"Reconnect required":state==="unavailable"?"Not set up":state==="disconnecting"?"Disconnecting":state==="unreachable"?"Can’t be reached":connection.busy&&!state?"Checking":"Not connected"}</span></dd><dt>Access</dt><dd>{provider==="google"?"Read only, scoped to your account":provider==="square"?"Read only, through Square's own MCP":provider==="toast"?"Read only, scoped to your café":"Managed by Composio"}</dd></dl>
    {provider==="square"&&squareSandbox(connection)&&<p role="status">Test mode: this connects a Square Sandbox test shop with sample data, not a real Square account.</p>}
    {isSocial(provider)&&state==="unavailable"&&<p role="status">{connectionNames[provider]} authorization is being configured by AI Cafe. No additional Meta application is required.</p>}
    {provider==="toast"&&state==="unreachable"&&<p role="status">Toast couldn’t be reached just now. This doesn’t mean it’s disconnected.</p>}
    {provider==="toast"&&state==="needs-reconnect"&&<p role="status">Toast doesn’t accept the saved keys for this location any more. Enter new ones from Toast.</p>}
    {pending&&<p role="status">Some employees are finishing their current work. Access will be updated when their sessions are idle.</p>}
    {state==="connected"&&!pending&&<><div className="p-sect">Who can use it</div>{using.map(e=><div className="toggle-row" key={e.id}><EmployeeMark employee={e} size={30}/><span className="tt"><b>{e.name}</b><small>{e.role}</small></span><span className="tag ok">While active</span></div>)}</>}
    {connection.error&&<p role="alert">{connection.error}</p>}
    {entering&&<ToastKeys connection={connection}/>}
    {provider!=="toast"&&state==="needs-reconnect"&&<p role="status">Disconnect it first, then connect it again.</p>}
    {!(entering&&state==="disconnected")&&<div className="btnrow">{isSocial(provider) && state==="linked" && <button className="btn" disabled={connection.busy} onClick={()=>void connection.change(false,true)}>Finish connection</button>}
      {state==="unreachable"&&<button className="btn" disabled={connection.busy} onClick={()=>void connection.retry()}>Check again</button>}
      {!state||state==="unavailable"?<button className="btn" disabled={connection.busy} onClick={()=>void connection.retry()}>Retry</button>
        :state==="disconnected"?<button className="btn primary" disabled={connection.busy} onClick={()=>void connection.change(false)}>Connect {connectionNames[provider]}</button>
        :<DisconnectButton provider={provider} connection={connection}/>}</div>}</div>;
}


function Settings({ close, themeState, preferenceAction }: { close: () => void; themeState: ReturnType<typeof useTheme>; preferenceAction: ReturnType<typeof useTransition> }) {
  const account = useAccount();
  const data = useWorkspace();
  const nav = useNav();
  const [theme, setTheme] = themeState;
  const [tab, setTab] = useState<"general" | "business" | "account">("general");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const tabs: Array<[typeof tab, string, string]> = [["general", "General", "sliders"], ["business", "Business", "store"], ["account", "Account", "user"]];
  const [savingPreferences, startPreferenceAction] = preferenceAction;
  function save(change: Parameters<Account["savePreferences"]>[0]) {
    startPreferenceAction(async () => {
      try { await account.savePreferences(change); } catch { nav.toast("That setting wasn't saved. Try again."); }
    });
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
              <div className="seg" role="group" aria-label="Employee avatars">{(Object.keys(avatarFamilies) as AvatarFamily[]).map((k) => <button key={k} aria-pressed={nav.family === k} disabled={savingPreferences} aria-busy={savingPreferences} onClick={() => save({ avatarFamily: k })}>{avatarFamilies[k]}</button>)}</div></div>
            <div className="toggle-row"><span className="tt"><b>Ambient light</b><small>Soft moving light on the home screen. Still when your device reduces motion.</small></span>
              <button className="switch" role="switch" aria-checked={account.preferences.ambient !== false} aria-label="Ambient light on the home screen" disabled={savingPreferences} aria-busy={savingPreferences} onClick={() => save({ ambient: account.preferences.ambient === false })} /></div>
          </>}
          {tab === "business" && <>
            <h2>Business</h2>
            <dl className="kv"><dt>Name</dt><dd>{data.business?.name ?? "—"}</dd><dt>Time zone</dt><dd>{data.business?.timezone ?? "—"}</dd><dt>Currency</dt><dd>{data.business?.currency ?? "—"}</dd>{data.access?.priceCents != null && <><dt>Package</dt><dd>{dollars(data.access.priceCents)} per month{data.access.state === "open" && data.access.until ? `, free until ${dayOf(data.access.until)}` : ""}</dd></>}
              {data.access && <><dt>Usage this week</dt><dd>{data.access.used}%, starts fresh on Monday</dd></>}</dl>
          </>}
          {tab === "account" && <>
            <h2>Account</h2>
            <dl className="kv"><dt>Signed in as</dt><dd>{account.email ?? "Owner"}</dd><dt>Role</dt><dd>Owner</dd></dl>
            <form className="field" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await account.updatePassword(password); setPassword(""); nav.toast("Password changed"); } catch (error) { nav.toast(error instanceof Error ? error.message : "The password wasn't changed."); } finally { setBusy(false); } }}>
              <label htmlFor="new-password">Change password</label>
              <div className="add-row" style={{ marginTop: 0 }}><input id="new-password" className="input" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} /><button className="btn" disabled={busy || password.length < 8}><Icon n="lock" sm />Save</button></div>
            </form>
            <div className="btnrow">{account.admin && <a className="btn" href="/killbill2792"><Icon n="store" sm />Manage cafés</a>}<button className="btn" onClick={() => {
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

function Search({ close, restoreFocus }: { close: () => void; restoreFocus: () => void }) {
  const data = useWorkspace();
  const nav = useNav();
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState("");
  // Product destinations only. The maintained registry owns filtering, active option and keyboard behavior.
  const commands: (PaletteCommand & { run: () => void })[] = [
    ...data.conversations.map(c => ({ id: "conversation:" + c.id, group: "Conversations", label: data.titleOf(c), description: c.employee.name, leading: <Icon n="compose" sm />, keys: [], run: () => nav.go({ name: "thread", id: c.id }) })),
    ...data.employees.map(e => ({ id: "employee:" + e.id, group: "Team", label: e.name, description: e.role, leading: <EmployeeMark employee={e} size={22} />, keys: [], run: () => nav.go({ name: "employee", id: e.id }) })),
    { id: "work", group: "Go to", label: "Work", leading: <Icon n="work" sm />, keys: [], run: () => nav.go({ name: "work" }) },
    { id: "team", group: "Go to", label: "Team", leading: <Icon n="users" sm />, keys: [], run: () => nav.go({ name: "team" }) },
    { id: "connections", group: "Go to", label: "Connections", leading: <Icon n="plug" sm />, keys: [], run: () => nav.go({ name: "connections" }) },
    { id: "settings", group: "Go to", label: "Settings", leading: <Icon n="sliders" sm />, keys: [], run: () => nav.openSettings() },
  ];
  return <Dialog.Root open onOpenChange={open => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="scrim" />
      <Dialog.Content className="palette aui-kit" aria-describedby={undefined} onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
        <Dialog.Title asChild><VisuallyHidden.Root>Search</VisuallyHidden.Root></Dialog.Title>
        <CommandPalette className="max-w-none border-0" commands={commands} query={query} activeId={activeId}
          onQueryChange={value => { setQuery(value); setActiveId(""); }} onActiveChange={setActiveId}
          onRun={id => { commands.find(command => command.id === id)?.run(); close(); }} />
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
