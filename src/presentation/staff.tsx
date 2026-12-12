"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Markdown } from "./rich";
import { Icon } from "./icons";
import { useWorkspace } from "./workspace-data";
import type { Account } from "./workspace-data";

type StaffMessage = { id: string; role: "user" | "assistant"; text: string };
type StaffChat = { name: string; status: string; messages: StaffMessage[] };

/** The staff screen: one conversation with the general manager, nothing else. */
export function StaffScreen({ account, initial }: { account: Account; initial: StaffChat }) {
  const [chat, setChat] = useState(initial);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    const response = await account.fetch("/api/staff");
    if (response.ok) setChat(await response.json() as StaffChat);
  }, [account]);
  // Poll quickly while the general manager is replying, slowly otherwise.
  useEffect(() => {
    const timer = setTimeout(() => void load(), chat.status === "in_progress" || busy ? 3000 : 15000);
    return () => clearTimeout(timer);
  }, [chat, busy, load]);
  useEffect(() => { void end.current?.scrollIntoView({ block: "end" }); }, [chat.messages.length]);
  async function send(event: React.FormEvent) {
    event.preventDefault();
    const message = draft.trim();
    if (!message) return;
    setBusy(true); setFailure(null);
    const response = await account.fetch("/api/staff", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: crypto.randomUUID(), message }) });
    setBusy(false);
    if (!response.ok) { setFailure("That message didn't send. Try again."); return; }
    setDraft("");
    setChat(current => ({ ...current, status: "in_progress", messages: [...current.messages, { id: "pending", role: "user", text: message }] }));
  }
  return (
    <main className="staff-screen">
      <header className="staff-head"><b>Luna · General Manager</b><button className="link" onClick={() => void account.signOut()}>Sign out</button></header>
      <div className="staff-log">
        {!chat.messages.length && <p className="staff-empty">Hi {chat.name}. Message Luna about shifts, stock or anything on the floor. The owner sees this chat too.</p>}
        {chat.messages.map(m => (
          <div key={m.id} className={"staff-msg " + m.role}>
            {m.role === "assistant" ? <Markdown text={m.text} /> : m.text.replace(/^.*?\(staff, via the staff screen\): /, "")}
          </div>
        ))}
        {chat.status === "in_progress" && <p className="staff-typing">Luna is replying…</p>}
        <div ref={end} />
      </div>
      <form className="staff-compose" onSubmit={send}>
        {failure && <p className="form-error" role="alert">{failure}</p>}
        <textarea className="input" rows={2} value={draft} placeholder="Message Luna" onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
        <button className="btn primary" disabled={busy || !draft.trim()}><Icon n="up" sm />Send</button>
      </form>
    </main>
  );
}

/** Asks the server once whether this account is staff; owners get their workspace. */
export function useStaffCheck(account: Account) {
  const [state, setState] = useState<{ checked: boolean; chat?: StaffChat }>({ checked: false });
  useEffect(() => {
    let live = true;
    void account.fetch("/api/staff").then(async response => {
      if (live) setState(response.ok ? { checked: true, chat: await response.json() as StaffChat } : { checked: true });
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
  async function remove(id: string) {
    await data.request("/api/workforce/staff/" + id, { method: "DELETE" }).catch(() => undefined);
    await load();
  }
  return (
    <section className="staff-section">
      <h2>Staff</h2>
      <p>Staff sign in to chat with Luna. You see their chats in Luna&apos;s conversations.</p>
      <ul className="row-list">{(staff ?? []).map(member => (
        <li key={member.id} className="lrow" style={{ gridTemplateColumns: "minmax(0,1fr) auto" }}>
          <span className="tt"><b style={{ fontWeight: 600 }}>{member.name ?? member.email}</b><small>{member.email}</small></span>
          <button className="btn sm ghost" onClick={() => void remove(member.id)}>Remove</button>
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
