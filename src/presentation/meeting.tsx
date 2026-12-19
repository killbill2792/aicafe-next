"use client";

import { useEffect, useRef, useState } from "react";
import { AlertDialog, Dialog } from "radix-ui";
import { AudioLines, Captions, Mic, MicOff, Phone, PhoneOff, ScrollText, UserRound, Square } from "lucide-react";
import { useAui } from "@assistant-ui/react";
import { Markdown } from "./rich";
import { meetingTransport } from "./meeting-audio";
import { EmployeeMark, useNav } from "./ui";
import { useAccount, useWorkspace } from "./workspace-data";
import { MeetingCall, type CallState } from "./meeting-call";

function duration(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
}

function CallTime({ started, ends }: { started: number; ends: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(interval);
  }, []);
  const remaining = Math.max(0, Math.ceil((ends - now) / 1000));
  return <div className="call-time tnum">
    <b>{duration(Math.floor((now - started) / 1000))}</b>
    <span className={remaining <= 60 ? "last-minute" : ""}>{duration(remaining)} left today</span>
  </div>;
}

function LiveText({ state, history }: { state: CallState; history: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const { captions, owner, started } = state;
  const current = owner ? { name: "You", text: owner, self: true, interrupted: false, textOnly: false, device: false } :
    state.talking === "owner" ? undefined : captions.at(-1);
  useEffect(() => {
    const node = panel.current;
    if (node && (!history || follow.current)) node.scrollTop = history || owner ? node.scrollHeight : 0;
  }, [captions, owner, history]);

  const elapsed = (at: number) => duration(Math.max(0, Math.floor((at - (started ?? at)) / 1000)));
  return <div ref={panel} tabIndex={0} className={history ? "call-text history" : "call-text"}
    aria-label={history ? "Meeting transcript" : "Live captions"} role={history ? "log" : "region"}
    aria-live="polite" onScroll={e => {
      const node = e.currentTarget;
      follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 12;
    }}>
    {history ? <>
      {captions.map((c, i) => <div key={i}><time className="tnum">{elapsed(c.at)}</time>
        <b>{c.name}</b> {c.textOnly && <small>Text only</small>} {c.interrupted ? <em>Interrupted mid-phrase</em> : c.self ? c.text : <Markdown text={c.text} />}</div>)}
      {owner && <p>{state.ownerAt && <time className="tnum">{elapsed(state.ownerAt)}</time>}<b>You</b> {owner}</p>}
    </> : current && <div><b>{current.name}{current.textOnly && " · Voice unavailable"}{current.device && " · Device voice"}</b>{current.interrupted ? <em>Interrupted mid-phrase</em> : current.self ? current.text : <Markdown text={current.text} />}</div>}
    {!current && !captions.length && <small>{history ? "Your transcript appears here during the call." : "Live captions will appear here."}</small>}
  </div>;
}

export function TeamMeeting() {
  const account = useAccount();
  const data = useWorkspace();
  const aui = useAui();
  const { go, view } = useNav();
  const call = useRef<MeetingCall | null>(null);
  const [open, setOpen] = useState(false);
  const [endRequest, setEndRequest] = useState<{ thread?: string }>();
  const endButton = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<CallState | null>(null);
  const [usage, setUsage] = useState<{ remaining_ms: number; busy: boolean }>();
  const [clockError, setClockError] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [history, setHistory] = useState(false);
  const gallery = useRef<HTMLUListElement>(null);
  const active = data.employees.filter(e => e.state === "active");
  const team = state?.team ?? active;
  const speaker = team.find(e => e.id === state?.speaker);

  useEffect(() => {
    const stop = () => { call.current?.close(); call.current = null; };
    const hide = () => { stop(); setState(null); setOpen(false); };
    window.addEventListener("pagehide", hide);
    return () => { window.removeEventListener("pagehide", hide); stop(); };
  }, [account.fetch]);

  useEffect(() => {
    if (!open || state) return;
    const controller = new AbortController();
    const { signal } = controller;
    let refresh: number;
    const read = async () => {
      const response = await meetingTransport(account.fetch, () => {})({ operation: "usage" }, signal);
      const time = await response.json();
      if (signal.aborted) return;
      setUsage(time);
      if (time.busy || !time.remaining_ms) refresh = window.setTimeout(check, time.busy ? 3000 : 30000);
    };
    const check = () => void read().catch(() => { if (!signal.aborted) setClockError(true); });
    check();
    return () => { controller.abort(); window.clearTimeout(refresh); };
  }, [open, state, account.fetch]);

  useEffect(() => {
    gallery.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [state?.talking, history]);

  useEffect(() => {
    if (state?.captions.at(-1)?.textOnly) setCaptions(true);
  }, [state?.captions]);

  function join() {
    setState({ captions: [], team: active, listening: false, muted: false, status: "Connecting…" });
    try {
      const thread = view.name === "thread" ? data.conversations.find(c =>
        c.id === view.id && c.kind === "conversation" && !c.hostedParent) : undefined;
      const current = new MeetingCall(account.fetch, data, change => {
        if (call.current === current) setState(s => s && { ...s, ...change });
      }, thread);
      call.current = current;
      void current.join();
    } catch {
      setState(s => s && { ...s, error: "Audio isn’t supported in this browser.", status: "Call ended" });
    }
  }

  function closeMeeting() {
    call.current?.close();
    call.current = null;
    setState(null);
    setEndRequest(undefined);
    setOpen(false);
    void aui.threads.reload();
    void data.refreshCatalog();
  }

  const ended = state?.status === "Call ended";
  const status = state?.talking === "owner" ? "You’re speaking" : state?.talking ? speaker?.name + " is speaking" :
    state?.status === "Listening" ? (state.muted ? "Mic off" : "Listening") :
    [speaker?.name, state?.status].filter(Boolean).join(" · ");
  const participants = [...team, { id: "owner", name: "You", role: "Organizer" }];
  return <Dialog.Root open={open} onOpenChange={next => {
    if (!next) {
      if (state && !ended) return setEndRequest({});
      return closeMeeting();
    }
    setEndRequest(undefined);
    setUsage(undefined);
    setClockError(false);
    setHistory(false);
    setOpen(true);
  }}>
    <Dialog.Trigger asChild>
      <button className="icon-btn" title="Team meeting" aria-label="Team meeting"><Phone size={19} /></button>
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="scrim" />
      <Dialog.Content className="modal meeting" onEscapeKeyDown={event => {
        // While the alert is mounting, Radix may still dispatch Escape to
        // the meeting. In that case dismiss the prompt, never the call.
        if (endRequest && !ended) {
          event.preventDefault();
          setEndRequest(undefined);
        }
      }}>
        <header className="call-head">
          <div>
            <Dialog.Title>Team meeting</Dialog.Title>
            <div role="status">{state ? status : participants.length + " participants"}</div>
          </div>
          {state?.started && state.ends ? <CallTime started={state.started} ends={state.ends} /> :
            !state && usage && <div className="call-time tnum"><b>{duration(Math.ceil(usage.remaining_ms / 1000))} left today</b>
              <span>30 min per day</span></div>}
        </header>
        <Dialog.Description className={state ? "sr" : "call-note"}>
          {state ? "Ending the meeting stops the call for everyone. Saved notes and accepted work remain." :
            "The team can use replies heard here and save notes. The transcript disappears when the call ends. Your mic audio goes to .wave. Replies use OpenAI and NVIDIA. If speech is unavailable, the call uses a local device voice or text."}
        </Dialog.Description>
        <ul ref={gallery} className="meeting-roster" data-connected={!!state} aria-label="Participants">
          {participants.map(person => {
            const employee = active.find(e => e.id === person.id);
            const owner = person.id === "owner";
            const speaking = state?.talking === person.id;
            return (employee || owner) && <li key={person.id} aria-current={speaking}>
              {speaking && <span className="call-wave" aria-label="Speaking"><AudioLines size={18} /></span>}
              {owner && state?.muted && <MicOff size={18} aria-label="Microphone off" className="call-wave" />}
              {employee ? <EmployeeMark employee={employee} size={76} /> :
                <span className="call-owner"><UserRound size={32} /></span>}
              <strong>{person.name}</strong>
              {!speaking && !ended && state?.working?.includes(person.id)
                ? <span className="call-working">Working…</span> : <small>{person.role}</small>}
            </li>;
          })}
        </ul>
        {state && (captions || history) && <LiveText key={String(history)} state={state} history={history} />}
        {state?.error && <div role="alert">{state.error}</div>}
        {!state ? <>
          <div className="call-note" role="status">{!team.length ? "No active employees available." :
            clockError ? "Couldn’t check today’s meeting time. Reopen to retry." :
            !usage ? "Checking meeting time…" : !usage.remaining_ms ? "You’ve used today’s time. Come back tomorrow." :
            usage.busy ? "Another call is open. You can join once it ends." :
            "Your mic starts when you join. Only you can end the meeting."}</div>
          <div className="call-controls">
            <Dialog.Close asChild><button className="btn">Cancel</button></Dialog.Close>
            <button className="btn primary" disabled={clockError || !team.length || !usage?.remaining_ms || usage.busy} onClick={join}>
              <Phone size={17} /> Join call</button>
          </div>
        </> : <>
          {!ended && <div className="call-actions">
            {state.partial && <button onClick={() => call.current?.commit()}>Finish speaking</button>}
            {state.hasContext && <button onClick={() => call.current?.toggleContext()}>
              {state.skipContext ? "Restore next quote" : "Skip next quote"}</button>}
            {state.thread && <button onClick={() => setEndRequest({ thread: state.thread })}>End and open chat</button>}
          </div>}
          <div className="call-controls">
            {!ended && <>
              <button className="btn" disabled={!state.listening} aria-pressed={state.muted} onClick={() => call.current?.mute()}>
                {state.muted ? <MicOff size={19} /> : <Mic size={19} />}{state.muted ? "Unmute" : "Mute"}
              </button>
              <button className="btn" title="Live captions" aria-label="Live captions" aria-pressed={captions && !history}
                onClick={() => { setCaptions(history || !captions); setHistory(false); }}><Captions size={21} /></button>
              <button className="btn" title="Transcript" aria-label="Transcript" aria-pressed={history}
                onClick={() => setHistory(!history)}><ScrollText size={20} /></button>
              <button className="btn" title="Stop playback" aria-label="Stop playback"
                disabled={state.status !== "Speaking" && state.status !== "Preparing audio…" && state.status !== "Preparing your brief…"}
                onClick={() => call.current?.interrupt()}><Square size={16} fill="currentColor" /></button>
            </>}
            <Dialog.Close asChild><button ref={endButton} className="btn hang-up" title={ended ? "Close" : "End meeting for everyone"}>
              <PhoneOff size={18} /> {ended ? "Close" : "End"}</button></Dialog.Close>
          </div>
        </>}
        <AlertDialog.Root open={!!endRequest && !!state && !ended} onOpenChange={next => {
          if (!next) setEndRequest(undefined);
        }}>
          <AlertDialog.Portal>
            <AlertDialog.Overlay className="scrim end-meeting-scrim" />
            <AlertDialog.Content className="modal small end-meeting" onCloseAutoFocus={event => {
              event.preventDefault();
              endButton.current?.focus();
            }}>
              <AlertDialog.Title className="h">End the meeting for everyone?</AlertDialog.Title>
              <AlertDialog.Description>
                Your mic will turn off and the team will stop talking. Work you’ve already requested can continue in chat.
              </AlertDialog.Description>
              <div className="btnrow">
                <AlertDialog.Cancel asChild><button className="btn">Stay in meeting</button></AlertDialog.Cancel>
                <AlertDialog.Action asChild><button className="btn hang-up" onClick={() => {
                  closeMeeting();
                  if (endRequest?.thread) go({ name: "thread", id: endRequest.thread });
                }}>{endRequest?.thread ? "End and open chat" : "End meeting"}</button></AlertDialog.Action>
              </div>
            </AlertDialog.Content>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
