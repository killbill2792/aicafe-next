"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LockKeyhole, Maximize2, Minimize2, Monitor } from "lucide-react";
import type { ManagedConversation } from "./managed-conversation-adapter";
import type { EmployeeSummary } from "../application/workspace-contract";
import { ComputerUse } from "./assistant-ui/elements/computer-use";

type Stream = { url: string; ticket: string };
type View = { private?: boolean; locked?: boolean; expired?: boolean; sites?: string[]; stream?: Stream; lease?: string };
type Frame = { image: string; url: string };
type Input = { t: "move" | "down" | "up"; x: number; y: number; button?: string } | { t: "wheel"; dx: number; dy: number } |
  { t: "key"; key: string } | { t: "text"; text: string };
// Keys the remote page receives as key presses. Printable text arrives through input events.
const special = new Set(["Enter", "Backspace", "Delete", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Home", "End", "PageUp", "PageDown"]);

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
  const [frame, setFrame] = useState<Frame>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [watch, setWatch] = useState(false);
  const [large, setLarge] = useState(false);
  const watchingTurn = !!openingTurn && openingTurn === managed.history.activeTurnId;
  const current = useRef(managed);
  current.current = managed;
  const keys = useRef<HTMLTextAreaElement>(null);
  const queue = useRef<Input[]>([]);
  const sending = useRef(false);
  const stream = view?.stream;
  const active = !!lease || !!callId || watch;
  const control = !!lease && view?.private === true;

  useEffect(() => { setWatch(watchingTurn); }, [watchingTurn, openingTurn]);

  // Authorize through the app, then watch the live screen directly. The stream ends
  // when its ticket expires; reconnecting renews the ticket through the same check.
  useEffect(() => {
    if (!active || busy) return;
    const controller = new AbortController();
    let source: EventSource | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    const connect = async () => {
      try {
        const next: View = await current.current.desktop({ type: "view", lease }, callId, controller.signal);
        if (controller.signal.aborted) return;
        setError("");
        setView(next);
        if (next.locked || next.expired) { setLease(undefined); setFrame(undefined); return; }
        if (!next.stream) return;
        source = new EventSource(next.stream.url + "/live?t=" + encodeURIComponent(next.stream.ticket));
        source.onmessage = event => { try { setFrame(JSON.parse(event.data)); failures = 0; } catch { /* ignore a partial frame */ } };
        // The stream ends when its ticket does; repeated failures back off.
        source.onerror = () => {
          source?.close();
          if (!controller.signal.aborted) timer = setTimeout(connect, Math.min(800 * 2 ** failures++, 10_000));
        };
      } catch {
        if (controller.signal.aborted) return;
        setFrame(undefined);
        setError("The browser connection was lost.");
      }
    };
    void connect();
    return () => { controller.abort(); source?.close(); clearTimeout(timer); };
  }, [active, busy, lease, callId, version]);

  // One request at a time keeps the owner's input in order; pointer moves coalesce.
  const send = useCallback((event: Input) => {
    if (!stream) return;
    const pending = queue.current;
    if (event.t === "move" && pending.at(-1)?.t === "move") pending[pending.length - 1] = event; else pending.push(event);
    if (sending.current) return;
    sending.current = true;
    void (async () => {
      while (queue.current.length) {
        const batch = queue.current.splice(0, queue.current.length);
        const response = await fetch(stream.url + "/input?t=" + encodeURIComponent(stream.ticket), {
          method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(batch),
        }).catch(() => undefined);
        if (!response?.ok) { queue.current = []; setError("Your input was not delivered. Check the screen."); setVersion(v => v + 1); break; }
      }
      sending.current = false;
    })();
  }, [stream]);

  async function act(type: string, data?: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await current.current.desktop({ type, lease, ...data }, callId);
      if (type === "take" || type === "reopen") { setFrame(undefined); setLease(result.lease); }
      if (result.released || result.stopped || result.declined) {
        setFrame(undefined);
        setLease(undefined);
        setLarge(false);
        setWatch(!!result.released && watchingTurn);
      }
    } catch {
      setError("That action could not be confirmed. Check the browser before trying again.");
    } finally { setBusy(false); }
  }

  // Native listeners: text input (including phone keyboards) and wheel scrolling that
  // must not also scroll the chat.
  const screen = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const field = keys.current, area = screen.current;
    if (!control || !field || !area) return;
    field.focus({ preventScroll: true });
    const typed = (event: InputEvent) => {
      event.preventDefault();
      if (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph") send({ t: "key", key: "Enter" });
      else if (event.inputType === "deleteContentBackward") send({ t: "key", key: "Backspace" });
      else if (event.data) send({ t: "text", text: event.data });
    };
    const wheel = (event: WheelEvent) => { event.preventDefault(); send({ t: "wheel", dx: event.deltaX, dy: event.deltaY }); };
    field.addEventListener("beforeinput", typed);
    area.addEventListener("wheel", wheel, { passive: false });
    return () => { field.removeEventListener("beforeinput", typed); area.removeEventListener("wheel", wheel); };
  }, [control, send, frame?.image !== undefined]);
  const at = (event: { clientX: number; clientY: number; currentTarget: Element }) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  };
  const buttonName = (b: number) => b === 1 ? "middle" : b === 2 ? "right" : "left";
  const lastMove = useRef(0);
  const restart = callId && view?.expired ? view.sites?.[0] : undefined;
  const site = frame?.url ? frame.url.replace(/^https?:\/\//, "") : "";

  return <section className={"owner-request live-browser aui-kit" + (large ? " large" : "")} aria-label="Shared browser">
    <div className="browser-heading" role="status">
      {control ? <LockKeyhole size={17}/> : <Monitor size={17}/>}
      <span>{control ? "You're in control · " + employee + " can't see or act until you give it back" :
        view?.locked ? "You're in control on another screen" : reason ? employee + " needs your help" : employee + "'s browser"}</span>
      {active && frame && <button type="button" className="icon-btn" aria-label={large ? "Smaller" : "Larger"} onClick={() => setLarge(!large)}>
        {large ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button>}
    </div>
    {reason && !control && <p>{reason}</p>}
    {active && frame?.image && <ComputerUse url={site || "Blank page"} steps={[]} activeIndex={-1}>
      <div ref={screen} className={"browser-screen" + (control ? " live" : "")} aria-label={control ? "Browser page, you're in control" : "Live browser screen"}
        onPointerDown={control ? event => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
          keys.current?.focus({ preventScroll: true }); send({ t: "down", ...at(event), button: buttonName(event.button) }); } : undefined}
        onPointerUp={control ? event => send({ t: "up", ...at(event), button: buttonName(event.button) }) : undefined}
        onPointerMove={control ? event => { const now = Date.now(); if (now - lastMove.current < 40) return; lastMove.current = now; send({ t: "move", ...at(event) }); } : undefined}
        onContextMenu={control ? event => event.preventDefault() : undefined}>
        <img draggable={false} className="computer-frame" alt="Live browser screen" src={"data:image/jpeg;base64," + frame.image} />
      </div>
    </ComputerUse>}
    {control && <textarea ref={keys} className="browser-keys" aria-label="Keyboard for the browser page" autoCapitalize="off"
      autoCorrect="off" spellCheck={false} rows={1}
      onKeyDown={event => {
        const mods = [event.ctrlKey || event.metaKey ? "Control" : "", event.altKey ? "Alt" : "", event.shiftKey && (event.ctrlKey || event.metaKey || special.has(event.key)) ? "Shift" : ""].filter(Boolean);
        const shortcut = (event.ctrlKey || event.metaKey) && event.key.length === 1 && event.key.toLowerCase() !== "v";
        if (special.has(event.key) || shortcut) { event.preventDefault(); send({ t: "key", key: [...mods, event.key].join("+") }); }
      }}
      onPaste={event => { event.preventDefault(); const text = event.clipboardData.getData("text"); if (text) send({ t: "text", text }); }} />}
    {active && !frame && !error && !view?.expired && !view?.locked && <p role="status">Connecting to the browser…</p>}
    {error && <p role="alert">{error}</p>}
    {control && <p className="foot">Click and type on the page as you normally would. Check the site address before entering details. When you give control back, {employee} sees the page with your sign-in.</p>}
    {active && view?.expired && <p role="status">{restart ? "The browser was closed. Taking control starts a new one at " + restart.replace(/^https?:\/\//, "") + "."
      : "The browser was closed. Its sign-in and unsaved changes are gone."}</p>}
    <div className="btnrow">
      {error && <button className="btn" onClick={() => { setError(""); setVersion(v => v + 1); }}>Reconnect</button>}
      {!lease && !callId && <button className="btn" onClick={() => { setFrame(undefined); setWatch(!watch); setError(""); }}>{watch ? "Hide browser" : "Show browser"}</button>}
      {!lease && restart && <button className="btn primary" disabled={busy} onClick={() => void act("reopen", { url: restart })}>Take control</button>}
      {active && !lease && (frame || view?.stream || view?.locked) && !view?.expired && <button className="btn primary" disabled={busy} onClick={() => void act("take")}>Take control</button>}
      {lease && <>
        <button className="btn primary" disabled={busy} onClick={() => void act("release")}>Give control back to {employee}</button>
        <button className="btn" disabled={busy} onClick={() => void act("stop")}>End browser session</button>
      </>}
      {callId && !lease && <button className="btn" disabled={busy} onClick={() => void act("decline")}>Decline</button>}
    </div>
  </section>;
}
