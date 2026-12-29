"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AssistantRuntimeProvider, MessageNotSentError, useExternalStoreRuntime, type AppendMessage, type ThreadMessageLike } from "@assistant-ui/react";
import { Thread } from "./assistant-ui/elements/thread.aui";
import { AreYouSure, NavContext, type Nav } from "./ui";
import { useWorkspace } from "./workspace-data";
import type { Account } from "./workspace-data";
import { clockWords, dateTime } from "../application/cafe-clock";
import { staffDone, staffNotDone } from "../application/workspace-contract";

type ChatMessage = { id: string; picture?: boolean; awaiting?: boolean; plan?: boolean; author: "staff" | "manager"; body: string; at: string };
type StaffChat = { name: string; messages: ChatMessage[]; timeZone?: string };

const asThread = (message: ChatMessage & { src?: string }): ThreadMessageLike => ({ id: message.id, role: message.author === "staff" ? "user" : "assistant",
  content: [{ type: "text", text: message.body }, ...(message.src ? [{ type: "image" as const, image: message.src }] : [])], createdAt: new Date(message.at) });

/** The staff screen: a plain-text chat with the general manager on Assistant UI's own external
 * store runtime and the same Thread. Only the two people's messages are here. */
export function StaffScreen({ account, initial }: { account: Account; initial: StaffChat }) {
  const [messages, setMessages] = useState(initial.messages);
  const [waiting, setWaiting] = useState<string | null>(null);
  const open = messages.filter(m => m.awaiting);
  const [replyTo, setReplyTo] = useState("");
  const retry = useRef<{ id: string; text: string; replyTo?: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const live = useRef(true);
  const refresh = useCallback(async () => {
    const response = await account.fetch("/api/staff").catch(() => null);
    if (live.current && response?.ok) setMessages(((await response.json()) as StaffChat).messages);
  }, [account]);
  useEffect(() => {
    live.current = true;
    const timer = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, waiting ? 4000 : 15000);
    return () => { live.current = false; clearInterval(timer); };
  }, [refresh, waiting]);
  // The picture sent with a message, such as the sign for a plan. One that did not load is tried again with the next read.
  const [pictures, setPictures] = useState<Record<string, string>>({});
  const opening = useRef(new Set<string>());
  useEffect(() => {
    for (const { id, picture } of messages) {
      if (!picture || opening.current.has(id)) continue;
      opening.current.add(id);
      void account.fetch("/api/staff?picture=" + encodeURIComponent(id)).then(async response => {
        if (!response.ok) throw new Error();
        const src = URL.createObjectURL(await response.blob());
        if (live.current) setPictures(current => ({ ...current, [id]: src })); else URL.revokeObjectURL(src);
      }).catch(() => opening.current.delete(id));
    }
  }, [account, messages]);
  const shown = useMemo(() => messages.map(message => pictures[message.id] ? { ...message, src: pictures[message.id] } : message), [messages, pictures]);
  // Luna's reply ends the wait; she may also not need to answer, so the wait is bounded from when it began, however often
  // the messages are read meanwhile.
  useEffect(() => {
    const sent = waiting ? messages.findIndex(message => message.id === waiting) : -1;
    if (sent >= 0 && messages.slice(sent + 1).some(message => message.author === "manager")) setWaiting(null);
  }, [messages, waiting]);
  useEffect(() => {
    if (!waiting) return;
    const stop = setTimeout(() => setWaiting(null), 120000);
    return () => clearTimeout(stop);
  }, [waiting]);
  const onNew = async (message: AppendMessage) => {
    const text = message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n").trim();
    if (!text) return;
    // A tap on Done names the plan it answers; typed words answer the request chosen below.
    const tapped = message.runConfig?.custom?.replyTo, chosen = typeof tapped === "string" ? tapped : replyTo;
    if (chosen && !open.some(m => m.id === chosen)) {
      setReplyTo("");
      throw new MessageNotSentError("This request is already answered. Choose another request or send a new message.");
    }
    const target = chosen || undefined;
    if (retry.current?.text !== text || retry.current.replyTo !== target)
      retry.current = { id: crypto.randomUUID(), text, replyTo: target };
    const { id } = retry.current;
    setNotice(null);
    setMessages(current => [...current, { id, author: "staff", body: text, at: new Date().toISOString() }]);
    const response = await account.fetch("/api/staff", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(retry.current) }).catch(() => null);
    if (!response?.ok) {
      setMessages(current => current.filter(item => item.id !== id));
      throw new MessageNotSentError("That message didn't send. Try again.");
    }
    retry.current = null;
    setReplyTo("");
    void refresh();
    // The two choices on a plan are its whole answer. Nothing is expected back.
    if (typeof tapped !== "string") setWaiting(id);
  };
  const runtime = useExternalStoreRuntime({ messages: shown, convertMessage: asThread, isRunning: !!waiting, onNew });
  const answer = (plan: string, text: string) => runtime.thread.append({ role: "user", content: [{ type: "text", text }], runConfig: { custom: { replyTo: plan } } });
  const nav: Nav = useMemo(() => ({ view: { name: "thread", id: "staff" }, go: () => undefined, panel: null,
    openPanel: () => undefined, toast: setNotice, openSettings: () => undefined, openSearch: () => undefined,
    family: account.preferences.avatarFamily ?? "pantry" }), [account]);
  return (
    <NavContext.Provider value={nav}>
      <AssistantRuntimeProvider runtime={runtime}>
        <main className="staff-screen">
          <header className="staff-head"><b>Luna · General Manager</b><button className="link" onClick={() => void account.signOut()}>Sign out</button></header>
          <Thread components={{ composerPlaceholder: "Message Luna", composerLabel: "Message Luna",
            WelcomeContent: <p className="staff-empty">Hi {initial.name}. Message Luna about shifts, stock or anything on the floor.</p>,
            BeforeComposer: open.length || notice ? <>
              {notice && <p className="form-error" role="alert">{notice}</p>}
              {open.filter(m => m.plan).map(m => <section key={m.id} className="owner-request" aria-label="A plan for you">
                <p className="owner-title">{m.body.split("\n")[0]}</p>
                <div className="staff-invite"><button className="btn sm primary" disabled={!!waiting} onClick={() => answer(m.id, staffDone)}>{staffDone}</button>
                  <button className="btn sm" disabled={!!waiting} onClick={() => answer(m.id, staffNotDone)}>{staffNotDone}</button></div>
              </section>)}
              {open.length > 0 && <label>Reply to
                <select style={{ width: "100%", minHeight: 44 }} value={replyTo} onChange={event => setReplyTo(event.target.value)}>
                  <option value="">New message</option>
                  {open.map(m => <option key={m.id} value={m.id}>{clockWords(m.at, initial.timeZone, dateTime)} · {m.body}</option>)}
                </select>
              </label>}
            </> : undefined,
          }} />
        </main>
      </AssistantRuntimeProvider>
    </NavContext.Provider>
  );
}

/** Asks the server once whether this account is staff; owners get their workspace. */
export function useStaffCheck(account: Account) {
  const [state, setState] = useState<{ checked: boolean; chat?: StaffChat }>({ checked: false });
  useEffect(() => {
    let live = true;
    void account.fetch("/api/staff?access").then(async response => {
      const chat = response.status === 200 ? await response.json() as StaffChat : undefined;
      if (live) setState({ checked: true, chat });
    }).catch(() => { if (live) setState({ checked: true }); });
    return () => { live = false; };
  }, [account]);
  return state;
}

type StaffMember = { id: string; email: string | null; name: string | null };

/** The owner's staff list on the Team page: invite by email, remove. */
export function StaffSection() {
  const data = useWorkspace();
  const [staff, setStaff] = useState<StaffMember[] | null>(null);
  const [form, setForm] = useState({ name: "", email: "" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setStaff((await data.request<{ staff: StaffMember[] }>("/api/workforce/staff")).staff); }
    catch { setStaff([]); }
  }, [data]);
  useEffect(() => { void load(); }, [load]);
  async function add(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setFailure(null);
    try { await data.request("/api/workforce/staff", { method: "POST", json: form }); setForm({ name: "", email: "" }); await load(); }
    catch (error) { setFailure(error instanceof Error ? error.message : "That invite didn't send."); }
    finally { setBusy(false); }
  }
  const [open, setOpen] = useState<{ id: string; messages: ChatMessage[] | null } | null>(null);
  async function read(id: string) {
    if (open?.id === id) { setOpen(null); return; }
    setOpen({ id, messages: null });
    const found = await data.request<{ messages: ChatMessage[] }>("/api/workforce/staff/" + id).catch(() => ({ messages: [] }));
    setOpen(current => current?.id === id ? { id, messages: found.messages } : current);
  }
  async function remove(id: string) {
    setFailure(null);
    try { await data.request("/api/workforce/staff/" + id, { method: "DELETE" }); }
    catch (error) { setFailure(error instanceof Error ? error.message : "They weren't removed. Try again."); }
    await load();
  }
  return (
    <section className="staff-section">
      <h2>Staff</h2>
      <p>Staff sign in to chat with Luna, and Luna texts them when she needs something. Open a chat to read it.</p>
      <ul className="row-list">{(staff ?? []).map(member => (
        <li key={member.id}>
          <div className="lrow" style={{ gridTemplateColumns: "minmax(0,1fr) auto auto" }}>
            <span className="tt"><b style={{ fontWeight: 600 }}>{member.name ?? member.email}</b><small>{member.email}</small></span>
            <button className="btn sm ghost" aria-expanded={open?.id === member.id} onClick={() => void read(member.id)}>Chat</button>
            <AreYouSure question={`Remove ${member.name ?? member.email ?? "this person"}?`} action="Remove" onYes={() => void remove(member.id)}
              button={<button className="btn sm ghost">Remove</button>}>They can no longer sign in here. You can invite them again.</AreYouSure>
          </div>
          {open?.id === member.id && (open.messages === null ? <p className="staff-empty">Loading…</p>
            : !open.messages.length ? <p className="staff-empty">No messages yet.</p>
            : <ol className="staff-chat">{open.messages.map(message => (
              <li key={message.id} className={message.author}><b>{message.author === "staff" ? (member.name ?? "Staff") : "Luna"}</b> {message.body}</li>
            ))}</ol>)}
        </li>
      ))}</ul>
      <form className="staff-invite" onSubmit={add}>
        <input className="input" placeholder="Name" required value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
        <input className="input" type="email" placeholder="Email" required value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} />
        <button className="btn sm primary" disabled={busy}>{busy ? "Inviting…" : "Invite"}</button>
      </form>
      {failure && <p className="form-error" role="alert">{failure}</p>}
    </section>
  );
}
