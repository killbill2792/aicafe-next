"use client";

import { useEffect, useRef, useState } from "react";
import { LockKeyhole, Monitor } from "lucide-react";
import type { ManagedConversation } from "./managed-conversation-adapter";
import type { EmployeeSummary } from "../application/workspace-contract";
import { openOwnerRequests, sourceInterrupted } from "../application/conversation-contract";
import { useNav } from "./ui";
import { useWorkspace } from "./workspace-data";
import { workspaceEndpoints } from "../application/workspace-contract";
import { ComputerUse } from "./assistant-ui/elements/computer-use";

type Frame = { image: string; origin: string; documentId: string; private: boolean; locked?: boolean; expired?: boolean; sites?: string[] };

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

export function LiveBrowser({ managed, employee }: { managed: ManagedConversation; employee?: EmployeeSummary }) {
  const { history } = managed;
  const nav=useNav();
  const [opened,setOpened]=useState(false);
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
  if (!pending && !history.browserTurnId && !(check && running) && !opened) {
    if(history.status!=="idle" || !managed.connected || employee?.state!=="active") return null;
    const failed=sourceInterrupted(history) && !openOwnerRequests(history).length;
    if(!history.ownerBrowser && !failed && history.kind!=="conversation")return null;
    return <div className="source-help">
      {failed && <span>A tool failed. Check any pending action before trying again. You can share a source or a verified figure here.</span>}
      {history.kind==="conversation" && <ShareSource/>}
      {history.ownerBrowser ? <button type="button" className="chip-btn" onClick={()=>setOpened(true)}>
        <Monitor size={16}/>Check a source in the shared browser</button>
        : history.kind==="work" && <button type="button" className="chip-btn"
          onClick={()=>nav.go({name:"home",employee:employee.id})}>Check with {employee.name} in chat</button>}
    </div>;
  }
  if (!managed.connected || employee?.state !== "active") return <p role="status">Browser access paused.</p>;
  return <BrowserControl opened={opened} close={()=>setOpened(false)} managed={managed} employee={employee.name} callId={pending?.id.slice(8)} reason={pending?.message} openingTurn={history.browserTurnId} />;
}

function BrowserControl({ managed, employee, callId, reason, openingTurn, opened, close }: {
  opened:boolean; close:()=>void;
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
    setWatch(watchingTurn || opened);
  }, [watchingTurn, openingTurn, opened]);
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
      if (type === "take" || type === "reopen" || type==="start") {
        setFrame(undefined);
        setLease(result.lease);
      }
      if (result.released || result.stopped || result.declined) {
        setFrame(undefined);
        setLease(undefined);
        setWatch(!!result.released && watchingTurn);
        if(result.stopped || result.declined)close();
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
    {!lease && !callId && managed.history.status==="idle" && <ShareSource/>}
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
      {opened && !lease && !callId && <button type="button" className="btn" disabled={busy} onClick={close}>Close</button>}
      {!lease && !callId && !frame?.expired && <button className="btn" onClick={() => { setFrame(undefined); setWatch(!watch); setError(""); }}>{watch ? "Hide screen" : "View screen"}</button>}
      {active && frame?.expired && <>
        <p role="status">{opened ? "Start in private control. Only return control when the site is ready to share." :
          "The previous browser closed. Its sign-in and unsaved changes are gone."}</p>
        {!callId && managed.history.ownerBrowser && managed.history.status==="idle" && <>
          {frame.sites?.map(url=><button type="button" className="btn" key={url} disabled={busy}
            onClick={()=>void act("start",{url})}>Start privately at {url}</button>)}
          {frame.sites?.length===0 && <form className="browser-entry" onSubmit={event=>{
            event.preventDefault();
            const field=event.currentTarget.elements.namedItem("site") as HTMLInputElement;
            const url=field.value;
            field.value="";
            void act("start",{url});
          }}>
            <input type="url" name="site" aria-label="Website address" autoComplete="off" required placeholder="https://" disabled={busy}/>
            <button className="btn primary" disabled={busy}>Start privately</button>
          </form>}
        </>}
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
