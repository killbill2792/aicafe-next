"use client";

import { useEffect, useRef, useState } from "react";
import { LockKeyhole, Monitor } from "lucide-react";
import type { ManagedConversation } from "./managed-conversation-adapter";
import type { EmployeeSummary } from "../application/workspace-contract";
import { ComputerUse } from "./assistant-ui/elements/computer-use";

type Frame = { image: string; origin: string; documentId: string; private: boolean; locked?: boolean; expired?: boolean; sites?: string[] };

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
  const [frame, setFrame] = useState<Frame>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [watch, setWatch] = useState(false);
  const watchingTurn = !!openingTurn && openingTurn === managed.history.activeTurnId;
  const current = useRef(managed);
  current.current = managed;
  const active = !!lease || !!callId || watch;

  useEffect(() => {
    setWatch(watchingTurn);
  }, [watchingTurn, openingTurn]);
  useEffect(() => {
    if (!active || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      if (!document.hidden) {
        try {
          const next = await current.current.desktop({ type: "view", lease }, callId, controller.signal);
          if (controller.signal.aborted) return;
          setError("");
          setFrame(next);
          if (next.locked || next.expired) setLease(undefined);
          if (next.expired) return;
        } catch {
          if (controller.signal.aborted) return;
          setFrame(undefined);
          setError("The browser connection was lost. Check the screen before continuing.");
          return;
        }
      }
      timer = setTimeout(refresh, lease ? 500 : 1800);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, busy, lease, callId, version]);

  async function act(type: string, data?: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await current.current.desktop({ type, lease, origin: frame?.origin, documentId: frame?.documentId, ...data }, callId);
      if (type === "take" || type === "reopen") {
        setFrame(undefined);
        setLease(result.lease);
      }
      if (result.released || result.stopped || result.declined) {
        setFrame(undefined);
        setLease(undefined);
        setWatch(!!result.released && watchingTurn);
      }
    } catch {
      setFrame(undefined);
      setError("That action could not be confirmed. Check the browser before trying again.");
    } finally { setBusy(false); }
  }

  const control = !!lease && frame?.private === true;
  return <section className="owner-request live-browser aui-kit" aria-label="Shared browser">
    <div className="browser-heading" role="status">
      {control ? <LockKeyhole size={17}/> : <Monitor size={17}/>}
      {control ? "Private control · Employee input and screenshots paused" :
        frame?.locked ? "Private control on another screen" : reason ? employee + " needs your help" : "Shared browser"}
    </div>
    {reason && <p>{reason}</p>}
    {active && frame?.image && <ComputerUse url={frame.origin === "null" ? "Blank page" : frame.origin} steps={[]} activeIndex={-1}>
      <button type="button" className="browser-screen" disabled={!control || busy} aria-label="Interact with browser page"
        onClick={event => {
          if (!event.detail) return;
          const box = event.currentTarget.getBoundingClientRect();
          void act("click", { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height });
        }}>
        <img draggable={false} className="computer-frame" alt="Current browser screen" src={"data:image/jpeg;base64," + frame.image} />
      </button>
    </ComputerUse>}
    {active && !frame && !error && <p role="status">Connecting to browser…</p>}
    {error && <p role="alert">{error}</p>}
    {control && <>
      <form className="browser-entry" onSubmit={event => {
        event.preventDefault();
        const field = event.currentTarget.elements.namedItem("entry") as HTMLInputElement;
        const text = field.value;
        field.value = "";
        void act("type", { text });
      }}>
        <input key={frame.documentId} type="password" autoComplete="off" aria-label="Private text" name="entry"
          placeholder="Text for the selected field" disabled={busy} required />
        <button className="btn" disabled={busy}>Type</button>
      </form>
      <div className="btnrow">
        {["Tab", "Enter", "Backspace"].map(key => <button key={key} className="btn" disabled={busy}
          onClick={() => void act("key", { keys: [key] })}>{key}</button>)}
        <button className="btn" disabled={busy} onClick={() => void act("scroll", { dx: 0, dy: -580 })}>Scroll up</button>
        <button className="btn" disabled={busy} onClick={() => void act("scroll", { dx: 0, dy: 580 })}>Scroll down</button>
      </div>
      <p className="foot">Check the site before typing. When you return control, {employee} sees the reopened page with its sign-in cookies. Unsaved changes may be lost.</p>
    </>}
    <div className="btnrow">
      {error && <button className="btn" onClick={() => { setError(""); setVersion(v => v + 1); }}>Reconnect</button>}
      {!lease && !callId && <button className="btn" onClick={() => { setFrame(undefined); setWatch(!watch); setError(""); }}>{watch ? "Hide screen" : "View screen"}</button>}
      {active && frame?.expired && <>
        <p role="status">The previous browser closed. Its sign-in and unsaved changes are gone.</p>
        {callId && frame.sites?.map(url => <button key={url} className="btn" disabled={busy}
          onClick={() => void act("reopen", { url })}>Start privately at {url}</button>)}
      </>}
      {active && !lease && frame && !frame.expired && <button className="btn primary" disabled={busy} onClick={() => void act("take")}>Take private control</button>}
      {lease && <>
        <button className="btn primary" disabled={busy} onClick={() => void act("release")}>Return control to {employee}</button>
        <button className="btn" disabled={busy} onClick={() => void act("stop")}>End browser session</button>
      </>}
      {callId && !lease && <button className="btn" disabled={busy} onClick={() => void act("decline")}>Decline</button>}
    </div>
  </section>;
}
