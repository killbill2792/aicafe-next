"use client";

import { auth, authorizedFetch } from "./session";
import { useEffect, useState, type FormEvent } from "react";
import { Conversation } from "./conversation";

export type Entry = {
  id: string;
  title: string;
  employee: { id: string; name: string; role: string };
};

function Brand() {
  return (
    <div className="brand">
      <i aria-hidden="true" className="bean" />
      AI Cafe
    </div>
  );
}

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
        <div className="emblem" aria-hidden="true">
          <i className="bean" />
        </div>
        <h1>Welcome back.</h1>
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
              {busy ? "Signing in…" : "Sign in"}{" "}
              <span aria-hidden="true">→</span>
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

function SignedIn() {
  const [entries, setEntries] = useState<Entry[]>();
  const [selected, setSelected] = useState("");
  const [history, setHistory] = useState<{ id: string; messages: unknown[] }>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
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
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [retry]);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setError("");
    setHistory(undefined);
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
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [selected, retry]);
  const entry = entries?.find((row) => row.id === selected);
  return (
    <main className="workspace">
      <header>
        <Brand />
        <div className="controls">
          {entries && entries.length > 0 && (
            <select
              aria-label="Employee and conversation"
              value={selected}
              onChange={(e) => {
                const id = e.target.value;
                window.history.replaceState(
                  null,
                  "",
                  "?conversation=" + encodeURIComponent(id),
                );
                setSelected(id);
              }}
            >
              {entries.map((row) => (
                <option value={row.id} key={row.id}>
                  {row.employee.name} · {row.title}
                </option>
              ))}
            </select>
          )}
          <button
            onClick={async () => {
              const result = await auth?.signOut({ scope: "local" });
              if (result?.error) setError(result.error.message);
            }}
          >
            Sign out
          </button>
        </div>
      </header>
      {error ? (
        <section className="notice">
          <p role="alert">{error}</p>
          <button onClick={() => setRetry((n) => n + 1)}>Try again</button>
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
  );
}
