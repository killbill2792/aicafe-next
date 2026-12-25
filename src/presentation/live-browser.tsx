"use client";

import { useEffect, useRef, useState } from "react";
import { useAuiState, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { LockKeyhole, Monitor } from "lucide-react";
import type { ManagedConversation } from "./managed-conversation-adapter";
import { useConversationEmployee } from "./conversation-runtime";
import { openOwnerRequests, sourceInterrupted } from "../application/conversation-contract";
import { workspaceEndpoints, type EmployeeSummary } from "../application/workspace-contract";
import { useNav } from "./ui";
import { useWorkspace } from "./workspace-data";
import { ComputerUse } from "./assistant-ui/elements/computer-use";

// A Screen Relay viewer pass for the café computer: watch while the employee works, control while the owner does.
type Viewer = { url: string; token: string; scope: "watch" | "control"; expiresAt: number };
export type View = { private?: boolean; locked?: boolean; expired?: boolean; starting?: boolean; restart?: string; viewer?: Viewer; lease?: string; held?: string[] };
type Item = ManagedConversation["history"]["items"][number];
/** What the viewer needs of a conversation: its computer, and whether it is connected. */
export type ComputerAccess = Pick<ManagedConversation, "desktop" | "connected"> & {
  history?: Pick<ManagedConversation["history"], "ownerBrowser" | "status">; takeOver?: () => void };
type ComputerCall = Item & { type: "mcp_call"; name: "computer"; turn_id?: string; call_id?: string; arguments?: unknown; output?: unknown };

// The owner chooses exactly what becomes team knowledge. Do not prefill
// the address, clipboard, browser text, a screen capture or an agent claim.
export function ShareSource({handoff,refresh}:{handoff?:{id:string;revision:number};refresh?:()=>void}={}) {
  const {request}=useWorkspace();
  const [busy,setBusy]=useState(false);
  const [saved,setSaved]=useState<{id:string;revision:number}>();
  const [error,setError]=useState(false);
  const attempt=useRef<{id:string;body:string} | undefined>(undefined);
  if(saved)return <div role="status">Shared with your team · Revision {saved.revision}
    {handoff && <button className="btn" disabled={busy} onClick={async()=>{
      setBusy(true);
      try {
        await request(workspaceEndpoints.resumeSource,{method:"POST",json:{ref:{id:handoff.id,revision:handoff.revision},answer:saved}});
        refresh?.();
      } catch {setError(true);setBusy(false);}
    }}>Resume with this fact</button>}
    {error && <p role="alert">Delivery unconfirmed. Check the original conversation before retrying.</p>}
  </div>;
  return <details className="work-report">
    <summary>Share a verified fact with the team</summary>
    <form onSubmit={async event=>{
      event.preventDefault();
      if(busy)return;
      const form=event.currentTarget;
      const fields=new FormData(form);
      const subject=String(fields.get("subject")).trim(),lesson=String(fields.get("lesson")).trim();
      const source=String(fields.get("source")).trim(),effectiveFrom=String(fields.get("date"));
      if(!subject || !lesson || !source || !effectiveFrom){setError(true);return;}
      const value={subject,topic:subject,lesson,source,effectiveFrom};
      const body=JSON.stringify(value);
      if(attempt.current?.body!==body)attempt.current={id:crypto.randomUUID(),body};
      const id=attempt.current.id;
      setBusy(true);
      setError(false);
      try{
        const result=await request<{id:string;revision:number}>(workspaceEndpoints.knowledge,{method:"POST",json:{id,...value}});
        if(result.id!==id || !result.revision)throw Error();
        form.reset();
        setSaved({id:result.id,revision:result.revision});
      }catch{setError(true);}
      finally{setBusy(false);}
    }}>
      <p>Everyone at this café can use this fact. Leave out names, private messages and sign-in details.</p>
      <label>Subject<input name="subject" required disabled={busy}/></label>
      <label>Verified fact<input name="lesson" required disabled={busy}/></label>
      <label>Source reference<input name="source" required disabled={busy}/></label>
      <label>Effective date<input name="date" type="date" required disabled={busy}/></label>
      <button className="btn primary" disabled={busy}>Share with team</button>
      {error && <p role="alert">Saving wasn’t confirmed. Check the fields and retry.</p>}
    </form>
  </details>;
}

const useManaged = () => useAuiState(s => s.thread.extras) as ManagedConversation | undefined;
const ownTool = (item: Item) => item.type === "mcp_call" && (item as { server_label?: string }).server_label === "aicafe"
  ? (item as { name?: string }).name : undefined;
const isComputer = (item: Item): item is ComputerCall => ownTool(item) === "computer";
/** Everything the employee does on the café computer: its screen and its commands. */
const onComputer = (item: Item): item is ComputerCall => isComputer(item) || ownTool(item) === "shell";
// A screenshot the employee shared is its own image part; it shows no computer controls.
const sharedShot = (item: ComputerCall) => {
  const args = item.arguments as { action?: string; share?: boolean } | undefined;
  return args?.action === "screenshot" && args.share === true;
};
/** The address in a computer result ("… Chrome shows www.google.com/maps."): periods inside it are kept, only the sentence-ending one is dropped. */
export const site = (value: unknown) => { const match = /Chrome shows (\S+?)\.(?=\s|\\|"|$)/.exec(typeof value === "string" ? value : JSON.stringify(value ?? "")); return match?.[1]; };

/** How often the screen holding private control checks in. The café computer gives control back to the employee when
 * that screen has not checked in for 30 seconds (OWNER_CHECK_IN in src/integration/desktop/browser.mjs): a closed tab. */
export const checkInEvery = 10_000;
/** How soon a computer that is still starting is checked again. */
export const startingCheck = 3_000;
/** How long a request's card shows the live screen before it asks whether to go on. */
export const cardShows = 10 * 60_000;
/** When to check the café computer again. The screen holding control checks in, and a screen that sees control on another
 * screen keeps checking, so it shows the computer again once control comes back. Otherwise a viewer pass is renewed
 * shortly before it runs out. Nothing more for a computer that is off. Every check keeps the computer on for another
 * five minutes (idleTime in src/integration/vercel-desktop.ts), so a tab nobody sees stops checking, except in control. */
export function nextCheck(view: View, holding: boolean, now = Date.now()) {
  if (view.expired) return undefined;
  // A computer that is still starting is checked again shortly; it answers once it is ready.
  if (view.starting) return startingCheck;
  const renew = view.viewer ? Math.max(5_000, view.viewer.expiresAt - now - 30_000) : undefined;
  return holding || view.locked ? Math.min(checkInEvery, renew ?? checkInEvery) : renew;
}

/** The employee's work on the café computer, screen and commands together, as one Assistant UI tool part per turn: the
 * last call of a turn says how many steps it took and opens the Computer panel. The computer is live there (one viewer,
 * not one per turn), and its Terminal tab holds the commands and their output: code never shows in the chat. */
export const ComputerPart: ToolCallMessagePartComponent = ({ toolCallId }) => {
  const managed = useManaged();
  const employee = useConversationEmployee();
  const id = useAuiState(s => s.threadListItem.remoteId);
  const { openPanel } = useNav();
  if (!managed || !employee) return null;
  const calls = managed.history.items.filter(onComputer);
  const mine = calls.find(item => (item.call_id ?? item.id) === toolCallId);
  const turn = calls.filter(item => item.turn_id === mine?.turn_id && !sharedShot(item));
  if (!mine || turn.at(-1) !== mine) return null;
  const url = turn.filter(isComputer).map(item => site(item.output)).filter(Boolean).at(-1);
  return <p className="computer-steps">
    <Monitor size={16} aria-hidden /><span>{turn.length === 1 ? "1 step" : turn.length + " steps"} on the café computer{url ? " · " + url : ""}</span>
    {id && managed.history.ownerBrowser && <button type="button" className="chip-btn" onClick={() => openPanel({ kind: "computer", conversationId: id })}>Open computer</button>}
  </p>;
};

/** What the conversation offers after its messages when it waits on nothing: help after a failed tool, sharing a
 * verified fact, and, in Work, a way to the employee's chat. The café computer itself is in the Computer panel. */
export function SourceHelp({ managed, employee }: { managed: ManagedConversation; employee?: EmployeeSummary }) {
  const { history } = managed;
  const nav = useNav();
  if (history.status !== "idle" || !managed.connected || employee?.state !== "active") return null;
  const failed = sourceInterrupted(history) && !openOwnerRequests(history).length;
  if (!failed && history.kind !== "conversation" && history.kind !== "work") return null;
  return <div className="source-help">
    {failed && <span>{employee.name} couldn’t reach some of the information. If you have it, you can share it here.</span>}
    {history.kind === "conversation" && <ShareSource />}
    {history.kind === "work" && <button type="button" className="chip-btn"
      onClick={() => nav.go({ name: "home", employee: employee.id })}>Check with {employee.name} in chat</button>}
  </div>;
}

/** What Take control on a request does once the panel knows the computer's state: start it again at the waiting
 * page when it is off, take control when it is running, and nothing yet while it starts or without a page to reopen. */
export function takeoverAction(view: View, restart?: string): { type: "take" | "reopen"; url?: string } | undefined {
  if (view.starting) return undefined;
  if (view.expired) return (view.restart ?? restart) ? { type: "reopen", url: view.restart ?? restart } : undefined;
  return { type: "take" };
}

/** The café computer, live, in the Computer panel: watch while the employee works, Take control, give it back,
 * turn it off, and answer a waiting request (callId). take asks for control as soon as the panel opens.
 * In a request's card it is the screen alone, for ten minutes at a time: a card left open never keeps the computer on. onHeld says whether something waits to be sent. */
export function BrowserControl({ managed, employee, callId, reason, url, restart: start, take, card, onHeld }: {
  managed: ComputerAccess; employee: string; callId?: string | undefined; reason?: string | undefined; url?: string | undefined;
  restart?: string | undefined; take?: number | undefined; card?: boolean; onHeld?: (held: boolean) => void;
}) {
  const [paused, setPaused] = useState(false);
  const shownSince = useRef(Date.now());
  const [lease, setLease] = useState<string>();
  const [view, setView] = useState<View>();
  // The action under way, for its label ("Turning off…"): the computer can take most of a minute to answer.
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const current = useRef(managed);
  current.current = managed;
  const control = !!lease && view?.private === true;
  const viewer = view?.viewer;

  // Authorize through the app for a short viewer pass, and renew it before it runs out.
  useEffect(() => {
    if (busy || paused) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>, unseen = false;
    const next = () => {
      unseen = !lease && document.visibilityState !== "visible";
      if (!unseen) void connect();
    };
    const seen = () => { if (unseen) next(); };
    const connect = async () => {
      try {
        const now: View = await current.current.desktop({ type: "view", lease }, callId, controller.signal);
        if (controller.signal.aborted) return;
        setError("");
        setView(now);
        // Control ended for this screen: another screen took it, it came back to the employee, or the computer is off.
        const holding = !!lease && now.private === true;
        if (lease && !holding) setLease(undefined);
        const wait = nextCheck(now, holding);
        if (card && Date.now() - shownSince.current > cardShows) setPaused(true);
        else if (wait !== undefined) timer = setTimeout(next, wait);
      } catch {
        if (controller.signal.aborted) return;
        setError("The connection to the café computer was lost.");
        // A screen holding control keeps checking in through a short outage, so it keeps control.
        if (lease) timer = setTimeout(next, checkInEvery);
      }
    };
    void connect();
    document.addEventListener("visibilitychange", seen);
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange", seen); };
  // Every Take control press in chat checks again, so one after a lost connection is not left waiting for a state.
  }, [busy, lease, callId, version, take, paused, card]);
  const holds = !!view?.held?.length;
  useEffect(() => { onHeld?.(holds); }, [holds]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(type: string, data?: Record<string, unknown>) {
    if (busy) return;
    setBusy(type);
    setError("");
    try {
      const result = await current.current.desktop({ type, lease, ...data }, callId);
      if (type === "take" || type === "reopen" || type === "start") {
        setView(undefined);
        setLease(result.lease);
      }
      if (result.allowed || result.done || result.released || result.stopped || result.declined || result.forgotten) {
        setView(result.stopped ? { expired: true } : undefined);
        setLease(undefined);
      }
    } catch {
      setError("That action could not be confirmed. Check the screen before trying again.");
    } finally { setBusy(undefined); }
  }
  // Take control pressed on the request in chat: ask once the panel has the computer's state.
  const asked = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!take || asked.current === take || busy || lease || !view) return;
    // The request counts as handled only once an action is sent: while the computer starts, it waits for the next view.
    const next = takeoverAction(view, start);
    if (!next) return;
    asked.current = take;
    void act(next.type, next.url ? { url: next.url } : undefined);
  }, [take, view, busy, lease]); // eslint-disable-line react-hooks/exhaustive-deps

  // A Google sign-in can use the café's existing Google connection instead of the computer.
  const google = callId && !lease && /(^|\.)google\.com$/.test(URL.parse(start ?? "")?.hostname ?? "");
  const held = callId && !lease && view?.held?.length ? view.held.map(h => h.replace(/^https?:\/\//, "")).join(", ") : "";
  const restart = callId && view?.expired ? view.restart ?? start : undefined;
  const src = viewer && "/api/desktop-viewer#" + new URLSearchParams({ token: viewer.token, scope: viewer.scope, relay: viewer.url, transport: "ws" });

  const notes = <>
    {google && <p>This is a Google sign-in. Connecting Google in Connections gives the café's employees Gmail, Calendar and Drive without using the computer. <a href="/#connections">Connect Google instead</a></p>}
    {held && <p>The page tried to send data to {held}. It was held until you allow it or send it yourself.</p>}
    {error && <p role="alert">{error}</p>}
  </>;
  if (card) return <div className="live-browser aui-kit" aria-label="Café computer">
    <ComputerUse className="max-w-none" url={employee + "'s computer"} steps={[]} activeIndex={-1}>
      {src && !paused ? <iframe key={viewer.token} className="desktop-viewer" src={src} title="Café computer, live" allow="fullscreen" />
        : <div className="computer-empty" role="status">{paused ? <button type="button" className="btn" onClick={() => { shownSince.current = Date.now(); setPaused(false); }}>Show the screen</button>
          : error ? <button type="button" className="btn" onClick={() => { setError(""); setVersion(v => v + 1); }}>Reconnect</button>
          : view?.starting ? "Starting the café computer…" : view?.expired ? "The café computer is off. Taking over starts it again."
          : view?.locked ? "You're in control on another screen." : "Connecting to the café computer…"}</div>}
    </ComputerUse>
    {notes}
  </div>;

  const label = (type: string, idle: string) => busy === type ? ({ take: "Taking control…", reopen: "Starting…", start: "Starting…",
    release: "Giving control back…", stop: "Turning off…", allow: "Allowing…", done: "Saving…", decline: "Declining…", forget: "Erasing…" } as Record<string, string>)[type] ?? idle : idle;
  return <div className="live-browser aui-kit" aria-label="Café computer" aria-busy={!!busy}>
    <div className="browser-heading" role="status">
      {control ? <LockKeyhole size={17}/> : <Monitor size={17}/>}
      <span>{busy === "stop" ? "Turning off the café computer…" : control ? "You're in control · " + employee + " can't see or act until you give it back" :
        view?.locked ? "You're in control on another screen" : employee + "'s computer"}</span>
    </div>
    {reason && !control && <p>{reason}</p>}
    <ComputerUse className="max-w-none" url={url ?? (control ? "Private control" : employee + "'s computer")} steps={[]} activeIndex={-1}>
      {src ? <iframe key={viewer.token} className={"desktop-viewer" + (control ? " control" : "")} src={src}
        title={control ? "Café computer, you're in control" : "Café computer, live"} allow="fullscreen; clipboard-read; clipboard-write" />
        : <div className="computer-empty" role="status">{error ? "Not connected." : view?.starting ? "Starting the café computer…" : view?.expired ? restart ? "The café computer is off. Taking control starts it again at " + restart.replace(/^https?:\/\//, "") + ", with its sign-ins."
          : "The café computer is off. Its sign-ins and files are kept." : view?.locked ? "Take control here to continue on this screen." : "Connecting to the café computer…"}</div>}
    </ComputerUse>
    {notes}
    {control && <p className="foot">Use it as your own computer: click, type and scroll on the screen. Check the site address before entering details. When you give control back, {employee} continues from this page with your sign-in. Only sign-ins carry over, so submit anything you typed first.</p>}
    <div className="btnrow">
      {error && <button className="btn" disabled={!!busy} onClick={() => {
        setError("");
        // A control pass serves one connection, so a screen holding control reclaims it for a fresh pass.
        if (lease) void act("take"); else setVersion(v => v + 1);
      }}>Reconnect</button>}
      {!callId && !lease && view?.expired && managed.history?.ownerBrowser && managed.history.status === "idle" && <form className="browser-entry" onSubmit={event => {
        event.preventDefault();
        const address = new FormData(event.currentTarget).get("site");
        if (typeof address === "string") void act("start", { url: address });
      }}>
        <input type="url" name="site" aria-label="Website address" autoComplete="off" required placeholder="https://" disabled={!!busy} />
        <button type="submit" className="btn primary" disabled={!!busy}>{label("start", "Start privately")}</button>
      </form>}
      {!lease && restart && <button className="btn primary" disabled={!!busy} onClick={() => void act("reopen", { url: restart })}>{label("reopen", "Take control")}</button>}
      {!lease && (viewer || view?.locked) && !view?.expired && <button className="btn primary" disabled={!!busy} onClick={() => void act("take")}>{label("take", "Take control")}</button>}
      {lease && <>
        <button className="btn primary" disabled={!!busy} onClick={() => void act("release")}>{label("release", "Give control back to " + employee)}</button>
        <button className="btn" disabled={!!busy} onClick={() => void act("stop")}>{label("stop", "Turn off computer")}</button>
      </>}
      {callId && !lease && <button className="btn primary" disabled={!!busy} onClick={() => void act(held ? "allow" : "done")}>{held ? label("allow", "Allow sending") : label("done", "I’m done")}</button>}
      {callId && !lease && <button className="btn" disabled={!!busy} onClick={() => void act("decline")}>{label("decline", "Decline")}</button>}
      {lease && <button className="btn" disabled={!!busy} onClick={() => {
        if (confirm("Erase the café computer? Its sign-ins and saved files are deleted.")) void act("forget");
      }}>Erase sign-ins</button>}
    </div>
  </div>;
}
