"use client";

import { useEffect, useRef, useState } from "react";
import { useAuiState, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { LockKeyhole, Maximize2, Minimize2, Monitor } from "lucide-react";
import type { ManagedConversation } from "./managed-conversation-adapter";
import { useConversationEmployee } from "./conversation-runtime";
import { openOwnerRequests, sourceInterrupted } from "../application/conversation-contract";
import { workspaceEndpoints, type EmployeeSummary } from "../application/workspace-contract";
import { useNav } from "./ui";
import { useWorkspace } from "./workspace-data";
import { ComputerUse } from "./assistant-ui/elements/computer-use";

// A Screen Relay viewer pass for the café computer: watch while the employee works, control while the owner does.
type Viewer = { url: string; token: string; scope: "watch" | "control"; expiresAt: number };
export type View = { private?: boolean; locked?: boolean; expired?: boolean; restart?: string; viewer?: Viewer; lease?: string; held?: string[] };
type Item = ManagedConversation["history"]["items"][number];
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
const isComputer = (item: Item): item is ComputerCall =>
  item.type === "mcp_call" && (item as { server_label?: string }).server_label === "aicafe" && (item as { name?: string }).name === "computer";
// A screenshot the employee shared is its own image part; it shows no computer controls.
const sharedShot = (item: ComputerCall) => {
  const args = item.arguments as { action?: string; share?: boolean } | undefined;
  return args?.action === "screenshot" && args.share === true;
};
/** Where the owner's computer controls go: on the latest turn with a computer step that renders them, or,
 * when no such step is among the loaded messages, after the messages (an older turn, or only shared screenshots). */
export function computerSurface(items: readonly Item[], browserTurnId?: string) {
  const steps = items.filter(isComputer).filter(item => !sharedShot(item));
  return { latestTurn: steps.at(-1)?.turn_id, fallback: !!browserTurnId && !steps.length };
}
/** The address in a computer result ("… Chrome shows www.google.com/maps."): periods inside it are kept, only the sentence-ending one is dropped. */
export const site = (value: unknown) => { const match = /Chrome shows (\S+?)\.(?=\s|\\|"|$)/.exec(typeof value === "string" ? value : JSON.stringify(value ?? "")); return match?.[1]; };

/** How often the screen holding private control checks in. The café computer gives control back to the employee when
 * that screen has not checked in for 30 seconds (OWNER_CHECK_IN in src/integration/desktop/browser.mjs): a closed tab. */
export const checkInEvery = 10_000;
/** When to check the café computer again. The screen holding control checks in, and a screen that sees control on another
 * screen keeps checking, so it shows the computer again once control comes back. Otherwise a viewer pass is renewed
 * shortly before it runs out. Nothing more for a computer that is off. */
export function nextCheck(view: View, holding: boolean, now = Date.now()) {
  if (view.expired) return undefined;
  const renew = view.viewer ? Math.max(5_000, view.viewer.expiresAt - now - 30_000) : undefined;
  return holding || view.locked ? Math.min(checkInEvery, renew ?? checkInEvery) : renew;
}

/** The employee's work on the café computer, as one Assistant UI tool part per turn: the last call of a
 * turn shows the computer, live for the conversation's latest turn, with the owner's Take control. */
export const ComputerPart: ToolCallMessagePartComponent = ({ toolCallId }) => {
  const managed = useManaged();
  const employee = useConversationEmployee();
  if (!managed || !employee) return null;
  const calls = managed.history.items.filter(isComputer);
  const mine = calls.find(item => (item.call_id ?? item.id) === toolCallId);
  const turn = calls.filter(item => item.turn_id === mine?.turn_id && !sharedShot(item));
  if (!mine || turn.at(-1) !== mine) return null;
  const latest = computerSurface(managed.history.items).latestTurn === mine.turn_id;
  const handoff = managed.history.approvals?.some(a => a.id.startsWith("desktop:"));
  const url = turn.map(item => site(item.output)).filter(Boolean).at(-1);
  const live = latest && !handoff && managed.history.ownerBrowser && managed.history.kind === "conversation"
    && managed.connected && employee.state === "active";
  return live ? <BrowserControl managed={managed} employee={employee.name} openingTurn={mine.turn_id} url={url} />
    : <ComputerUse className="max-w-none" url={url ?? employee.name + "'s computer"} steps={[]} activeIndex={-1}>
        <div className="computer-empty">{turn.length === 1 ? "1 step" : turn.length + " steps"} on the café computer</div>
      </ComputerUse>;
};

/** A request for the owner's help on the café computer: while it waits, the live computer with Take control. */
export function DesktopHandoff({ callId, reason, restart }: { callId: string; reason?: string; restart?: string }) {
  const managed = useManaged();
  const employee = useConversationEmployee();
  if (!managed || !employee) return null;
  if (!managed.connected || employee.state !== "active") return <p role="status">Computer access paused.</p>;
  return <BrowserControl managed={managed} employee={employee.name} callId={callId} reason={reason} restart={restart} />;
}

/** The computer for a conversation whose computer turn is not among the loaded messages (older history,
 * or a truncated transcript), so the owner can always reach it, give control back or turn it off. */
export function ComputerOutsideWindow({ managed, employee }: { managed: ManagedConversation; employee?: EmployeeSummary }) {
  const { history } = managed;
  const nav = useNav();
  const [opened, setOpened] = useState(false);
  const pending = history.approvals?.some(a => a.id.startsWith("desktop:"));
  const { latestTurn, fallback } = computerSurface(history.items, history.browserTurnId);
  const ownerBrowser = history.ownerBrowser && history.kind === "conversation";
  // A truncated transcript may omit the computer call: check once through the owner endpoint, without starting anything.
  const check = ownerBrowser && history.checkBrowser && !pending && managed.connected && employee?.state === "active";
  const current = useRef(managed);
  current.current = managed;
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (!check) return;
    const controller = new AbortController();
    const { signal } = controller;
    void current.current.desktop({ type: "status" }, undefined, signal).then(
      result => { if (!signal.aborted) setRunning(result.running === true); },
      () => { if (!signal.aborted) setRunning(false); });
    return () => controller.abort();
  }, [check, managed.id]);
  if (pending || (ownerBrowser && latestTurn)) return null;
  if (!ownerBrowser || !(fallback || (check && running) || opened)) {
    if (history.status !== "idle" || !managed.connected || employee?.state !== "active") return null;
    const failed = sourceInterrupted(history) && !openOwnerRequests(history).length;
    if (!ownerBrowser && !failed && !latestTurn && !fallback && history.kind !== "conversation") return null;
    return <div className="source-help">
      {failed && <span>A tool failed. Check any pending action before trying again. You can share a source or a verified figure here.</span>}
      {history.kind === "conversation" && <ShareSource />}
      {ownerBrowser ? <button type="button" className="chip-btn" onClick={() => setOpened(true)}>
        <Monitor size={16} />Check a source in the shared browser</button>
        : history.kind === "work" && <button type="button" className="chip-btn"
          onClick={() => nav.go({ name: "home", employee: employee.id })}>Check with {employee.name} in chat</button>}
    </div>;
  }
  if (!managed.connected || employee?.state !== "active") return <p role="status">Computer access paused.</p>;
  return <BrowserControl managed={managed} employee={employee.name} openingTurn={history.browserTurnId}
    close={opened ? () => setOpened(false) : undefined} />;
}

function BrowserControl({ managed, employee, callId, reason, openingTurn, url, restart: start, close }: {
  managed: ManagedConversation; employee: string; callId?: string; reason?: string; openingTurn?: string; url?: string;
  restart?: string; close?: () => void;
}) {
  const [lease, setLease] = useState<string>();
  const [view, setView] = useState<View>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [watch, setWatch] = useState(false);
  const [large, setLarge] = useState(false);
  const watchingTurn = !!openingTurn && openingTurn === managed.history.activeTurnId;
  const current = useRef(managed);
  current.current = managed;
  const active = !!lease || !!callId || watch || !!close;
  const control = !!lease && view?.private === true;
  const viewer = view?.viewer;

  useEffect(() => { setWatch(watchingTurn); }, [watchingTurn, openingTurn]);

  // Authorize through the app for a short viewer pass, and renew it before it runs out.
  useEffect(() => {
    if (!active || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const connect = async () => {
      try {
        const next: View = await current.current.desktop({ type: "view", lease }, callId, controller.signal);
        if (controller.signal.aborted) return;
        setError("");
        setView(next);
        // Control ended for this screen: another screen took it, it came back to the employee, or the computer is off.
        const holding = !!lease && next.private === true;
        if (lease && !holding) setLease(undefined);
        const wait = nextCheck(next, holding);
        if (wait !== undefined) timer = setTimeout(connect, wait);
      } catch {
        if (controller.signal.aborted) return;
        setError("The connection to the café computer was lost.");
        // A screen holding control keeps checking in through a short outage, so it keeps control.
        if (lease) timer = setTimeout(connect, checkInEvery);
      }
    };
    void connect();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, busy, lease, callId, version]);

  async function act(type: string, data?: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await current.current.desktop({ type, lease, ...data }, callId);
      if (type === "take" || type === "reopen" || type === "start") {
        setView(undefined);
        setLease(result.lease);
      }
      if (result.allowed || result.released || result.stopped || result.declined || result.forgotten) {
        setView(result.stopped ? { expired: true } : undefined);
        setLease(undefined);
        setLarge(false);
        setWatch(!!result.released && watchingTurn);
        if (result.stopped || result.declined) close?.();
      }
    } catch {
      setError("That action could not be confirmed. Check the screen before trying again.");
    } finally { setBusy(false); }
  }

  // A Google sign-in can use the café's existing Google connection instead of the computer.
  const google = callId && !lease && /(^|\.)google\.com$/.test(URL.parse(start ?? "")?.hostname ?? "");
  const held = callId && !lease && view?.held?.length ? view.held.map(h => h.replace(/^https?:\/\//, "")).join(", ") : "";
  const restart = callId && view?.expired ? view.restart ?? start : undefined;
  const src = viewer && "/api/desktop-viewer#" + new URLSearchParams({ token: viewer.token, scope: viewer.scope, relay: viewer.url, transport: "ws" });

  return <div className={"live-browser aui-kit" + (large ? " large" : "")} aria-label="Café computer">
    <div className="browser-heading" role="status">
      {control ? <LockKeyhole size={17}/> : <Monitor size={17}/>}
      <span>{control ? "You're in control · " + employee + " can't see or act until you give it back" :
        view?.locked ? "You're in control on another screen" : employee + "'s computer"}</span>
      {active && src && <button type="button" className="icon-btn" aria-label={large ? "Smaller" : "Larger"} onClick={() => setLarge(!large)}>
        {large ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button>}
    </div>
    {reason && !control && <p>{reason}</p>}
    {!lease && !callId && managed.history.status === "idle" && <ShareSource />}
    <ComputerUse className="max-w-none" url={url ?? (control ? "Private control" : employee + "'s computer")} steps={[]} activeIndex={-1}>
      {active && src ? <iframe key={viewer.token} className={"desktop-viewer" + (control ? " control" : "")} src={src}
        title={control ? "Café computer, you're in control" : "Café computer, live"} allow="fullscreen; clipboard-read; clipboard-write" />
        : <div className="computer-empty" role="status">{error ? "Not connected." : view?.expired ? restart ? "The café computer is off. Taking control starts it again at " + restart.replace(/^https?:\/\//, "") + ", with its sign-ins."
          : "The café computer is off. Its sign-ins are kept." : view?.locked ? "Take control here to continue on this screen." : active ? "Connecting to the café computer…" : "Hidden."}</div>}
    </ComputerUse>
    {google && <p>This is a Google sign-in. Connecting Google in Connections gives the café's employees Gmail, Calendar and Drive without using the computer. <a href="/#connections">Connect Google instead</a></p>}
    {held && <p>The page tried to send data to {held}. It was held until you allow it or send it yourself.</p>}
    {error && <p role="alert">{error}</p>}
    {control && <p className="foot">Use it as your own computer: click, type and scroll on the screen. Check the site address before entering details. When you give control back, {employee} continues from this page with your sign-in. Only sign-ins carry over, so submit anything you typed first.</p>}
    <div className="btnrow">
      {error && <button className="btn" disabled={busy} onClick={() => {
        setError("");
        // A control pass serves one connection, so a screen holding control reclaims it for a fresh pass.
        if (lease) void act("take"); else setVersion(v => v + 1);
      }}>Reconnect</button>}
      {close && !lease && <button type="button" className="btn" disabled={busy} onClick={close}>Close</button>}
      {!close && !lease && !callId && <button className="btn" onClick={() => { setView(undefined); setWatch(!watch); setError(""); }}>{watch ? "Hide computer" : "Show computer"}</button>}
      {!callId && !lease && view?.expired && managed.history.ownerBrowser && managed.history.status === "idle" && <form className="browser-entry" onSubmit={event => {
        event.preventDefault();
        const address = new FormData(event.currentTarget).get("site");
        if (typeof address === "string") void act("start", { url: address });
      }}>
        <input type="url" name="site" aria-label="Website address" autoComplete="off" required placeholder="https://" disabled={busy} />
        <button type="submit" className="btn primary" disabled={busy}>Start privately</button>
      </form>}
      {!lease && restart && <button className="btn primary" disabled={busy} onClick={() => void act("reopen", { url: restart })}>Take control</button>}
      {active && !lease && (viewer || view?.locked) && !view?.expired && <button className="btn primary" disabled={busy} onClick={() => void act("take")}>Take control</button>}
      {lease && <>
        <button className="btn primary" disabled={busy} onClick={() => void act("release")}>Give control back to {employee}</button>
        <button className="btn" disabled={busy} onClick={() => void act("stop")}>Turn off computer</button>
      </>}
      {callId && !lease && <button className="btn primary" disabled={busy} onClick={() => void act("allow")}>{held ? "Allow sending" : "Allow"}</button>}
      {callId && !lease && <button className="btn" disabled={busy} onClick={() => void act("decline")}>Decline</button>}
      {lease && <button className="btn" disabled={busy} onClick={() => {
        if (confirm("Erase the café computer? Its sign-ins and saved files are deleted.")) void act("forget");
      }}>Erase sign-ins</button>}
    </div>
  </div>;
}
