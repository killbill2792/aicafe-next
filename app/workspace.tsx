"use client";

import { auth, authorizedFetch } from "./session";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Conversation } from "./conversation";
import { Avatar, Brand, Icon, IconButton, type Employee } from "./ui";

export type Entry = {
  id: string;
  title: string;
  employee: Employee;
};

export function Workspace() {
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!auth) {
      setUser(null);
      return;
    }
    const { data } = auth.onAuthStateChange((_event, session) =>
      setUser(session?.user.id ?? null),
    );
    return () => data.subscription.unsubscribe();
  }, []);
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!auth) {
      setError("Sign-in is being configured for this workspace.");
      return;
    }
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const result = await auth.signInWithPassword({
        email: String(fields.get("email")),
        password: String(fields.get("password")),
      });
      setError(result.error?.message ?? "");
    } catch {
      setError("Unable to reach sign-in. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  if (user) return <SignedIn key={user} />;
  return (
    <main className="signin">
      <header>
        <Brand />
      </header>
      <section className="signin-body">
        <h1>Welcome back</h1>
        <p>Sign in to your cafe workspace.</p>
        {user === undefined ? (
          <p role="status">Opening workspace…</p>
        ) : (
          <form onSubmit={signIn}>
            <label>
              Email address
              <input
                required
                type="email"
                name="email"
                autoComplete="username"
              />
            </label>
            <label>
              Password
              <input
                required
                type="password"
                name="password"
                autoComplete="current-password"
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <button className="primary" disabled={busy}>
              {busy ? "Signing in…" : "Sign in"}
              <Icon name="chevron" />
            </button>
          </form>
        )}
      </section>
    </main>
  );
}

async function readJson(path: string, signal: AbortSignal) {
  const r = await authorizedFetch(path, { signal });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error ?? "Unable to open the workspace.");
  return data;
}

function WorkspaceNavigation({
  entries,
  entry,
  onSelect,
  onEmployee,
  onSignOut,
  close,
}: {
  entries: Entry[];
  entry: Entry | undefined;
  onSelect: (id: string) => void;
  onEmployee: (id: string, fallback: string) => void;
  onSignOut: () => void;
  close?: () => void;
}) {
  const employees = new Map<string, Entry>();
  for (const row of entries) {
    if (!employees.has(row.employee.id)) employees.set(row.employee.id, row);
  }
  const conversations = entries.filter(
    (row) => row.employee.id === entry?.employee.id,
  );
  return (
    <>
      <div className="rail-brand">
        <Brand />
        {close && (
          <IconButton
            icon="close"
            aria-label="Close navigation"
            onClick={close}
            autoFocus
          />
        )}
      </div>
      <nav className="rail-scroll" aria-label="Employees and conversations">
        <section className="rail-section" aria-label="Team">
          <h2>Team</h2>
          <ul>
            {Array.from(employees.values(), ({ employee, id }) => (
              <li key={employee.id}>
                <button
                  type="button"
                  className="employee-option"
                  aria-pressed={employee.id === entry?.employee.id}
                  onClick={() => onEmployee(employee.id, id)}
                >
                  <Avatar employee={employee} />
                  <span className="employee-label">
                    <strong>{employee.name}</strong>
                    <small>{employee.role}</small>
                  </span>
                  <span className="employee-chevron">
                    <Icon name="chevron" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        {entry && (
          <section
            className="rail-section history"
            aria-label={`${entry.employee.name}'s conversations`}
          >
            <h2>Conversations</h2>
            <ul>
              {conversations.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    className="history-option"
                    title={row.title}
                    aria-current={row.id === entry.id ? "true" : undefined}
                    onClick={() => onSelect(row.id)}
                  >
                    <Icon name="thread" />
                    <span>{row.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </nav>
      <footer className="rail-footer">
        <button type="button" className="signout" onClick={onSignOut}>
          <Icon name="exit" />
          Sign out
        </button>
      </footer>
    </>
  );
}

function SignedIn() {
  const [entries, setEntries] = useState<Entry[]>();
  const [selected, setSelected] = useState("");
  const [history, setHistory] = useState<{ id: string; messages: unknown[] }>();
  const [catalogError, setCatalogError] = useState("");
  const [threadError, setThreadError] = useState("");
  const [signOutError, setSignOutError] = useState("");
  const [catalogRetry, setCatalogRetry] = useState(0);
  const [threadRetry, setThreadRetry] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawer = useRef<HTMLDialogElement>(null);
  const lastConversation = useRef(new Map<string, string>());

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 50rem)");
    function closeOnDesktop() {
      if (desktop.matches) drawer.current?.close();
    }
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    readJson("/api/conversations", controller.signal)
      .then(({ conversations }: { conversations: Entry[] }) => {
        if (controller.signal.aborted) return;
        const requested = new URLSearchParams(location.search).get(
          "conversation",
        );
        const first =
          conversations.find((row) => row.id === requested) ?? conversations[0];
        setEntries(conversations);
        setSelected(first?.id ?? "");
        if (first) lastConversation.current.set(first.employee.id, first.id);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setCatalogError(e.message);
      });
    return () => controller.abort();
  }, [catalogRetry]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    readJson(
      "/api/conversations/" + encodeURIComponent(selected),
      controller.signal,
    )
      .then(({ messages }) => {
        if (!Array.isArray(messages))
          throw new Error("Unable to read conversation history.");
        if (!controller.signal.aborted) setHistory({ id: selected, messages });
      })
      .catch((e) => {
        if (!controller.signal.aborted) setThreadError(e.message);
      });
    return () => controller.abort();
  }, [selected, threadRetry]);

  const entry = entries?.find((row) => row.id === selected);
  function selectConversation(id: string) {
    if (id === selected) return;
    const next = entries?.find((row) => row.id === id);
    if (!next) return;
    lastConversation.current.set(next.employee.id, next.id);
    const url = new URL(window.location.href);
    url.searchParams.set("conversation", next.id);
    window.history.replaceState(null, "", url);
    setThreadError("");
    setHistory(undefined);
    setSelected(next.id);
  }

  const navigation = {
    entries: entries ?? [],
    entry,
    onSelect: selectConversation,
    onEmployee: (id: string, fallback: string) => {
      if (id !== entry?.employee.id) {
        selectConversation(lastConversation.current.get(id) ?? fallback);
      }
    },
    onSignOut: async () => {
      drawer.current?.close();
      setSignOutError("");
      try {
        const result = await auth?.signOut({ scope: "local" });
        if (result?.error) setSignOutError(result.error.message);
      } catch {
        setSignOutError("Unable to sign out. Please try again.");
      }
    },
  };
  function openDrawer() {
    drawer.current?.showModal();
    setDrawerOpen(true);
  }

  return (
    <div className="workspace">
      <a className="skip-link" href="#conversation">
        Skip to conversation
      </a>
      <aside className="rail">
        <WorkspaceNavigation {...navigation} />
      </aside>
      <dialog
        className="drawer"
        id="workspace-drawer"
        ref={drawer}
        aria-label="Workspace navigation"
        onClose={() => setDrawerOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) drawer.current?.close();
        }}
      >
        <div className="drawer-content">
          <WorkspaceNavigation
            {...navigation}
            onSelect={(id) => {
              selectConversation(id);
              drawer.current?.close();
            }}
            onEmployee={(id, fallback) => {
              navigation.onEmployee(id, fallback);
              drawer.current?.close();
            }}
            close={() => drawer.current?.close()}
          />
        </div>
      </dialog>
      <main className="chat" id="conversation" tabIndex={-1}>
        <header className="chat-header">
          <IconButton
            icon="panel"
            className="mobile-navigation"
            aria-label="Open workspace navigation"
            aria-haspopup="dialog"
            aria-controls="workspace-drawer"
            aria-expanded={drawerOpen}
            onClick={openDrawer}
          />
          {entry ? (
            <>
              <div className="identity">
                <Avatar employee={entry.employee} />
                <div>
                  <strong>{entry.employee.name}</strong>
                  <small>{entry.employee.role}</small>
                </div>
              </div>
              <h1 className="conversation-title">{entry.title}</h1>
            </>
          ) : (
            <h1>Conversations</h1>
          )}
        </header>
        {signOutError && (
          <p className="warning" role="alert">
            {signOutError}
          </p>
        )}
        {catalogError || threadError ? (
          <section className="notice">
            <p role="alert">{catalogError || threadError}</p>
            <button
              className="secondary"
              onClick={() => {
                if (catalogError) {
                  setCatalogError("");
                  setCatalogRetry((n) => n + 1);
                } else {
                  setThreadError("");
                  setThreadRetry((n) => n + 1);
                }
              }}
            >
              Try again
            </button>
          </section>
        ) : entry && history?.id === entry.id ? (
          <Conversation
            key={entry.id}
            entry={entry}
            messages={history.messages}
          />
        ) : (
          <p className="notice" role="status">
            {entries?.length === 0
              ? "You have no conversations yet."
              : "Opening conversations…"}
          </p>
        )}
      </main>
    </div>
  );
}
