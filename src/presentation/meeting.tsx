"use client";

import { useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { Mic, MicOff, Phone, PhoneOff, VolumeX } from "lucide-react";
import { useAui } from "@assistant-ui/react";
import { Markdown } from "./rich";
import { EmployeeMark, useNav } from "./ui";
import { useAccount, useWorkspace } from "./workspace-data";
import { MeetingCall, type CallState } from "./meeting-call";

export function TeamMeeting() {
  const account = useAccount();
  const data = useWorkspace();
  const aui = useAui();
  const { go, view } = useNav();
  const call = useRef<MeetingCall | null>(null);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<CallState | null>(null);
  const active = data.employees.filter(e => e.state === "active");
  const team = state?.team ?? active;
  const speaker = team.find(e => e.id === state?.speaker);

  useEffect(() => {
    const stop = () => { call.current?.close(); call.current = null; };
    const hide = () => { stop(); setState(null); setOpen(false); };
    window.addEventListener("pagehide", hide);
    return () => { window.removeEventListener("pagehide", hide); stop(); };
  }, [account.fetch]);

  function join() {
    setState({ team: active, listening: false, muted: false, status: "Connecting…" });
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

  function leave() {
    call.current?.close();
    call.current = null;
    setState(null);
    setOpen(false);
    void aui.threads.reload();
    void data.refreshCatalog();
  }

  return <Dialog.Root open={open} onOpenChange={next => next ? setOpen(true) : leave()}>
    <Dialog.Trigger asChild>
      <button className="icon-btn" title="Team meeting" aria-label="Team meeting"><Phone size={19} /></button>
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="scrim" />
      <Dialog.Content className="modal meeting">
        <Dialog.Title>Team meeting</Dialog.Title>
        <Dialog.Description>
          {state ? "Replies and requests stay in each employee’s chat." :
            "Test call with your active team. Use synthetic details only. Audio goes to .wave and replies use OpenAI and NVIDIA."}
        </Dialog.Description>
        <div className="meeting-body">
          <ul className="meeting-roster" aria-label="Participants">
            {team.map(person => {
              const employee = active.find(e => e.id === person.id);
              return employee && <li key={employee.id} aria-current={speaker?.id === employee.id}>
                <EmployeeMark employee={employee} size={44} />
                <strong>{employee.name}</strong>
                <small>{employee.role}</small>
              </li>;
            })}
          </ul>
          {state?.owner && <p><b>You</b> {state.owner}</p>}
          {state?.reply && <div aria-live="polite"><b>{speaker?.name}</b><Markdown text={state.reply} /></div>}
          {state?.error && <p role="alert">{state.error}</p>}
          {state?.quoting
            ? <button className="link" onClick={() => call.current?.quoteNext()}>Remove quote</button>
            : state?.reply && speaker && <button className="link" onClick={() =>
                call.current?.quoteNext(speaker.name + " — " + state.reply)}>Quote in next message</button>}
          {state?.thread && <button className="link" onClick={() => {
            leave();
            go({ name: "thread", id: state.thread! });
          }}>Leave and open chat</button>}
        </div>
        {state?.partial && <button className="link" onClick={() => call.current?.commit()}>Finish speaking</button>}
        <div role="status">{state ? [state.muted && "Mic off", speaker?.name, state.status].filter(Boolean).join(" · ") :
          team.length ? "Your microphone starts when you join." : "No active employees available."}</div>
        <div className="btnrow">
          {!state ? <>
            <Dialog.Close asChild><button className="btn">Cancel</button></Dialog.Close>
            <button className="btn primary" disabled={!team.length} onClick={join}><Phone size={17} /> Join call</button>
          </> : <>
            {state.listening && <button className="btn" aria-pressed={state.muted} onClick={() => call.current?.mute()}>
              {state.muted ? <MicOff size={17} /> : <Mic size={17} />}{state.muted ? "Unmute" : "Mute"}
            </button>}
            {state.status === "Speaking" && <button className="btn" aria-label="Stop playback" onClick={() => {
              call.current?.interrupt();
              setState({ ...state, status: "Listening" });
            }}><VolumeX size={18} /></button>}
            <Dialog.Close asChild><button className="btn danger"><PhoneOff size={17} /> Leave</button></Dialog.Close>
          </>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
