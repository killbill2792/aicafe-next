"use client";

import { useEffect, useRef, useState } from "react";
import { LockKeyhole, Maximize2, Minimize2, Monitor } from "lucide-react";
import type { ManagedConversation } from "./managed-conversation-adapter";
import type { EmployeeSummary } from "../application/workspace-contract";

// A Screen Relay viewer pass for the café computer: watch while the employee works, control while the owner does.
type Viewer = { url: string; token: string; scope: "watch" | "control"; expiresAt: number };
type View = { private?: boolean; locked?: boolean; expired?: boolean; sites?: string[]; viewer?: Viewer; lease?: string };

export function LiveBrowser({ managed, employee }: { managed: ManagedConversation; employee?: EmployeeSummary }) {
  const { history } = managed;
  const pending = history.approvals?.find(a => a.id.startsWith("desktop:"));
  // A truncated transcript may omit the open call. Check once on connection
  // through the same owner endpoint, independently of chat rendering.
  const check = history.checkBrowser && !pending && managed.connected && employee?.state === "active";
  const current = useRef(managed);
  current.current = managed;
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (!check) return;
    const controller = new AbortController();
    const { signal } = controller;
    void current.current.desktop({ type: "status" }, undefined, signal).then(
      result => { if (!signal.aborted) setRunning(result.running === true); },
      () => { if (!signal.aborted) setRunning(false); },
    );
    return () => controller.abort();
  }, [check, managed.id]);
  if (!pending && !history.browserTurnId && !(check && running)) return null;
  if (!managed.connected || employee?.state !== "active") return <p role="status">Browser access paused.</p>;
  return <BrowserControl managed={managed} employee={employee.name} callId={pending?.id.slice(8)} reason={pending?.message} openingTurn={history.browserTurnId} />;
}

function BrowserControl({ managed, employee, callId, reason, openingTurn }: {
  managed: ManagedConversation; employee: string; callId?: string; reason?: string; openingTurn?: string;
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
  const active = !!lease || !!callId || watch;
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
        if (next.locked || next.expired) { setLease(undefined); return; }
        if (next.viewer) timer = setTimeout(connect, Math.max(5_000, next.viewer.expiresAt - Date.now() - 30_000));
      } catch {
        if (!controller.signal.aborted) setError("The connection to the café computer was lost.");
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
      if (type === "take" || type === "reopen") setLease(result.lease);
      if (result.released || result.stopped || result.declined || result.forgotten) {
        setView(undefined);
        setLease(undefined);
        setLarge(false);
        setWatch(!!result.released && watchingTurn);
      }
    } catch {
      setError("That action could not be confirmed. Check the screen before trying again.");
    } finally { setBusy(false); }
  }

  const restart = callId && view?.expired ? view.sites?.[0] : undefined;
  const src = viewer && "/api/desktop-viewer#" + new URLSearchParams({ token: viewer.token, scope: viewer.scope, relay: viewer.url, transport: "ws" });

  return <section className={"owner-request live-browser aui-kit" + (large ? " large" : "")} aria-label="Café computer">
    <div className="browser-heading" role="status">
      {control ? <LockKeyhole size={17}/> : <Monitor size={17}/>}
      <span>{control ? "You're in control · " + employee + " can't see or act until you give it back" :
        view?.locked ? "You're in control on another screen" : reason ? employee + " needs your help" : employee + "'s computer"}</span>
      {active && src && <button type="button" className="icon-btn" aria-label={large ? "Smaller" : "Larger"} onClick={() => setLarge(!large)}>
        {large ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button>}
    </div>
    {reason && !control && <p>{reason}</p>}
    {active && src && <iframe key={viewer.token} className={"desktop-viewer" + (control ? " control" : "")} src={src}
      title={control ? "Café computer, you're in control" : "Café computer, live"} allow="fullscreen; clipboard-read; clipboard-write" />}
    {active && !src && !error && !view?.expired && !view?.locked && <p role="status">Connecting to the café computer…</p>}
    {error && <p role="alert">{error}</p>}
    {control && <p className="foot">Use it as your own computer: click, type and scroll on the screen. Check the site address before entering details. When you give control back, {employee} continues from this page with your sign-in.</p>}
    {active && view?.expired && <p role="status">{restart ? "The café computer is off. Taking control starts it again at " + restart.replace(/^https?:\/\//, "") + ", with its sign-ins."
      : "The café computer is off. Its sign-ins are kept."}</p>}
    <div className="btnrow">
      {error && <button className="btn" onClick={() => { setError(""); setVersion(v => v + 1); }}>Reconnect</button>}
      {!lease && !callId && <button className="btn" onClick={() => { setView(undefined); setWatch(!watch); setError(""); }}>{watch ? "Hide computer" : "Show computer"}</button>}
      {!lease && restart && <button className="btn primary" disabled={busy} onClick={() => void act("reopen", { url: restart })}>Take control</button>}
      {active && !lease && (viewer || view?.locked) && !view?.expired && <button className="btn primary" disabled={busy} onClick={() => void act("take")}>Take control</button>}
      {lease && <>
        <button className="btn primary" disabled={busy} onClick={() => void act("release")}>Give control back to {employee}</button>
        <button className="btn" disabled={busy} onClick={() => void act("stop")}>Turn off computer</button>
      </>}
      {callId && !lease && <button className="btn" disabled={busy} onClick={() => void act("decline")}>Decline</button>}
      {lease && <button className="btn" disabled={busy} onClick={() => {
        if (confirm("Erase the café computer? Its sign-ins and saved files are deleted.")) void act("forget");
      }}>Erase sign-ins</button>}
    </div>
  </section>;
}
