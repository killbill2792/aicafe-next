"use client";

import { useCallback, useEffect, useState } from "react";
import { workspaceEndpoints as endpoints, type AppSummary } from "../application/workspace-contract";
import { Icon } from "./icons";
import { useAccount } from "./workspace-data";

/** The apps an owner can connect, grouped by what they are for. Each is an official provider-hosted MCP server; the
 * owner signs in at the provider and AI Cafe never sees the password. */
const groups: { label: string; categories: AppSummary["category"][] }[] = [
  { label: "Point of sale", categories: ["pos"] },
  { label: "Marketing", categories: ["social", "ads"] },
  { label: "Email and files", categories: ["email", "files", "knowledge"] },
];

const initial = (name: string) => name.slice(0, 1).toUpperCase();

type Notice = { tone: "ok" | "warn"; text: string };

/** The outcome the provider's callback leaves in the address, read once and then removed. */
function returnedNotice(): Notice | null {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  const result = url.searchParams.get("apps");
  if (!result) return null;
  url.searchParams.delete("apps");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  return result === "connected"
    ? { tone: "ok", text: "Connected. Your team can use it in new conversations." }
    : { tone: "warn", text: "That app was not connected. Try again." };
}

export function AppsSection() {
  const account = useAccount();
  const [apps, setApps] = useState<AppSummary[] | "failed" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(() => returnedNotice());

  const load = useCallback(async () => {
    try {
      const response = await account.fetch(endpoints.apps);
      if (!response.ok) throw new Error("apps");
      setApps(((await response.json()) as { apps: AppSummary[] }).apps);
    } catch {
      setApps((current) => (Array.isArray(current) ? current : "failed"));
    }
  }, [account]);

  useEffect(() => { void load(); }, [load]);

  const connect = async (app: AppSummary) => {
    setBusy(app.id);
    setNotice(null);
    try {
      const response = await account.fetch(endpoints.connectApp(app.id), { method: "POST" });
      const body = (await response.json().catch(() => ({}))) as { authorizationUrl?: string; error?: string };
      if (!response.ok || !body.authorizationUrl) throw new Error(body.error ?? "connect");
      window.location.assign(body.authorizationUrl);
    } catch (error) {
      setNotice({ tone: "warn", text: error instanceof Error && error.message !== "connect" ? error.message : `${app.name} could not be reached. Try again.` });
      setBusy(null);
    }
  };

  const disconnect = async (app: AppSummary) => {
    setBusy(app.id);
    setNotice(null);
    try {
      const response = await account.fetch(endpoints.app(app.id), { method: "DELETE" });
      if (!response.ok) throw new Error("disconnect");
      setNotice({ tone: "ok", text: `${app.name} was disconnected.` });
      await load();
    } catch {
      setNotice({ tone: "warn", text: `${app.name} could not be disconnected. Try again.` });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {notice && <div className={"notice" + (notice.tone === "warn" ? " warn" : " plain")} role="status" style={{ marginTop: 14 }}><Icon n={notice.tone === "warn" ? "alert" : "check"} /><div>{notice.text}</div></div>}
      {apps === null && <div className="skeleton" style={{ height: 120, marginTop: 14 }} />}
      {apps === "failed" && (
        <div className="notice warn" role="alert" style={{ marginTop: 14 }}><Icon n="alert" /><div>Apps are unavailable right now. <button className="btn sm ghost" onClick={() => void load()}>Try again</button></div></div>
      )}
      {Array.isArray(apps) && groups.map((group) => {
        const rows = apps.filter((app) => group.categories.includes(app.category));
        if (!rows.length && group.categories[0] !== "pos") return null;
        return (
          <section key={group.label} aria-label={group.label}>
            <div className="group-h">{group.label}</div>
            <ul className="row-list">
              {group.categories[0] === "pos" && (
                <li><div className="lrow conn">
                  <span className="conn-logo">T</span>
                  <span className="tt"><b>Toast</b><small>Sales, items, labour and costs · read only</small></span>
                  <span className="side hide-sm" />
                  <span className="side"><span className="tag ok">Connected</span></span>
                </div></li>
              )}
              {rows.map((app) => (
                <li key={app.id}><div className="lrow conn">
                  <span className="conn-logo">{initial(app.name)}</span>
                  <span className="tt"><b>{app.name}</b><small>{app.summary}</small></span>
                  <span className="side hide-sm" />
                  <span className="side" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    {app.status === "connected" && (
                      <>
                        <span className="tag ok">Connected</span>
                        <button className="btn sm ghost danger" disabled={busy === app.id} onClick={() => void disconnect(app)} aria-label={`Disconnect ${app.name}`}>Disconnect</button>
                      </>
                    )}
                    {app.status === "available" && (
                      <button className="btn sm primary" disabled={busy === app.id} onClick={() => void connect(app)} aria-label={`Connect ${app.name}`}>
                        {busy === app.id ? "Opening…" : "Connect"}
                      </button>
                    )}
                    {app.status === "needs_setup" && (
                      <span className="tag mute" title="Whoever deploys AI Cafe must add this provider's sign-in credentials first.">Needs setup</span>
                    )}
                  </span>
                </div></li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}
