"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AssistantRuntimeProvider, MessageNotSentError } from "@assistant-ui/react";
import { Thread } from "./assistant-ui/elements/thread.aui";
import { conversationConfig } from "./conversation-runtime";
import { useManagedConversation } from "./managed-conversation-adapter";
import { NavContext, type Nav } from "./ui";
import { useWorkspace } from "./workspace-data";
import type { Account } from "./workspace-data";
import type { ConversationInput } from "../application/conversation-contract";

type StaffChat = { name: string; id: string | null };

/** The staff screen: the owner's own conversation view (same Assistant UI runtime, thread,
 * composer and cards), on the one chat this staff member has with the general manager. */
export function StaffScreen({ account, initial }: { account: Account; initial: StaffChat }) {
  const [id, setId] = useState(initial.id);
  const [notice, setNotice] = useState<string | null>(null);
  const start = async (content: ConversationInput["content"]) => {
    const response = await account.fetch("/api/staff", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: crypto.randomUUID(), content }) });
    if (!response.ok) throw new MessageNotSentError("That message didn't send. Try again.");
    setId(((await response.json()) as { id: string }).id);
  };
  const managed = useManagedConversation(id, account.fetch, { start });
  // Cards that open owner panels (documents, the computer) have none here; messages still show.
  const nav: Nav = useMemo(() => ({ view: { name: "thread", id: id ?? "" }, go: () => undefined, panel: null,
    openPanel: () => undefined, toast: setNotice, openSettings: () => undefined, openSearch: () => undefined,
    family: account.preferences.avatarFamily ?? "pantry" }), [id, account]);
  return (
    <NavContext.Provider value={nav}>
      <AssistantRuntimeProvider runtime={managed.runtime} config={conversationConfig(account, id ?? "none")}>
        <main className="staff-screen">
          <header className="staff-head"><b>Luna · General Manager</b><button className="link" onClick={() => void account.signOut()}>Sign out</button></header>
          <Thread components={{ composerPlaceholder: "Message Luna", composerLabel: "Message Luna",
            WelcomeContent: <p className="staff-empty">Hi {initial.name}. Message Luna about shifts, stock or anything on the floor. The owner sees this chat too.</p>,
            BeforeComposer: notice ? <p className="form-error" role="alert">{notice}</p> : undefined,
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
