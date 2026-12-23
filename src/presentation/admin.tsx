"use client";

import { useCallback, useEffect, useState } from "react";
import { packages, weekLimitCents, workspaceEndpoints, type AdminAction, type AdminCafe, type AdminOverview } from "../application/workspace-contract";
import { dayOf, dollars } from "./cafe-opening";
import { Icon } from "./icons";
import type { Account } from "./workspace-data";

const states: Record<AdminCafe["state"], string> = { waiting: "Waiting for approval", choose: "Approved, not started", ended: "Free days ended", paused: "Paused", limit: "Weekly limit reached", open: "Running" };
const spending = [["openai", "AI"], ["computer", "Computer"], ["meeting", "Meetings"]] as const;
const count = (value: string) => value.trim() === "" ? NaN : Number(value);

/** AI Cafe's own page: approve cafés, set their package, price and free days, and make codes. */
export function AdminScreen({ account }: { account: Account }) {
  const [data, setData] = useState<AdminOverview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const call = useCallback(async <T,>(body?: AdminAction): Promise<T> => {
    const response = await account.fetch(workspaceEndpoints.admin, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const value = await response.json().catch(() => null);
    if (!response.ok) throw new Error(value?.error ?? "The request could not be completed.");
    return value as T;
  }, [account]);
  const read = useCallback(async () => {
    try { setData(await call<AdminOverview>()); setFailure(null); }
    catch (error) { setFailure(error instanceof Error ? error.message : "The cafés could not be read."); }
  }, [call]);
  useEffect(() => { void read(); }, [read]);
  /** The change's own answer, or undefined when it was not made. */
  const change = useCallback(async <T,>(body: AdminAction) => {
    setBusy(true); setFailure(null);
    try { const value = await call<T>(body); await read(); return value; }
    catch (error) { setFailure(error instanceof Error ? error.message : "The change was not saved."); }
    finally { setBusy(false); }
  }, [call, read]);
  return <main className="admin">
    <header><h1>Cafés</h1><span><a className="btn ghost" href="/">My workspace</a><button className="btn ghost" onClick={() => void account.signOut()}>Sign out</button></span></header>
    {failure && <div className="banner bad" role="alert"><Icon n="alert" /><span>{failure}</span><button onClick={() => void read()}>Reload</button></div>}
    {!data && !failure && <div className="skeleton" style={{ height: 160 }} />}
    {data && <>
      {data.cafes.map(cafe => <Cafe key={cafe.id} cafe={cafe} busy={busy} change={change} />)}
      <Codes codes={data.codes} busy={busy} change={change} />
    </>}
  </main>;
}

type Change = <T>(body: AdminAction) => Promise<T | undefined>;

function PackageFields({ id, chosen, price, days, onChange }: { id: string; chosen: number; price: string; days: string;
  onChange: (next: { chosen?: number; price?: string; days?: string }) => void }) {
  return <>
    <div className="field"><label htmlFor={id + "-package"}>Package</label><select id={id + "-package"} className="input" value={chosen}
      onChange={e => onChange({ chosen: Number(e.target.value), price: String(Number(e.target.value) / 100) })}>{packages.map(cents => <option key={cents} value={cents}>{dollars(cents)}</option>)}</select></div>
    <div className="field"><label htmlFor={id + "-price"}>Monthly price ($)</label><input id={id + "-price"} className="input" type="number" min={0} max={chosen / 100} step="0.01" required value={price} onChange={e => onChange({ price: e.target.value })} /></div>
    <div className="field"><label htmlFor={id + "-days"}>Free days</label><input id={id + "-days"} className="input" type="number" min={0} max={365} step={1} required value={days} onChange={e => onChange({ days: e.target.value })} /></div>
  </>;
}

function Cafe({ cafe, busy, change }: { cafe: AdminCafe; busy: boolean; change: Change }) {
  const [terms, setTerms] = useState({ chosen: cafe.packageCents ?? packages[1] as number, price: String((cafe.priceCents ?? packages[1]) / 100), days: "7" });
  const [editing, setEditing] = useState<"package" | "limits" | null>(null);
  const [limits, setLimits] = useState({ openai: "", computer: "", meeting: "" });
  const cents = (value: string) => Math.round(count(value) * 100);
  const place = [cafe.city, cafe.region].filter(Boolean).join(", ");
  return <section className="card admin-cafe" aria-label={cafe.name ?? "Café"}>
    <div className="top"><b>{cafe.name ?? "Unnamed café"}</b><span className={"state " + cafe.state}>{states[cafe.state]}</span></div>
    <p>{[place, cafe.owner, "opened " + new Date(cafe.openedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })].filter(Boolean).join(" · ")}</p>
    <p>{cafe.priceCents === null ? cafe.state === "open" ? "No package, no end date" : "No package yet" : `${dollars(cafe.priceCents)} per month` + (cafe.packageCents !== cafe.priceCents ? ` (package ${dollars(cafe.packageCents!)})` : "")}
      {cafe.state === "open" && cafe.until ? `, free until ${dayOf(cafe.until)}` : ""}</p>
    <p>{"This week: " + spending.map(([kind, label]) => `${label} ${dollars(cafe.week[kind].spentCents)} of ${dollars(cafe.week[kind].limitCents)}`).join(" · ")}</p>
    {editing === "limits" ? <form onSubmit={async event => { event.preventDefault();
      if (await change({ action: "limits", cafe: cafe.id, openaiCents: cents(limits.openai), computerCents: cents(limits.computer), meetingCents: cents(limits.meeting) })) setEditing(null); }}>
      <div className="admin-fields">{spending.map(([kind, label]) => <div key={kind} className="field"><label htmlFor={`${cafe.id}-${kind}`}>{label} per week ($)</label>
        <input id={`${cafe.id}-${kind}`} className="input" type="number" min={kind === "openai" ? 0.01 : 0} max={weekLimitCents / 100} step="0.01" required value={limits[kind]} onChange={e => setLimits(now => ({ ...now, [kind]: e.target.value }))} /></div>)}</div>
      <p className="help">Together at most {dollars(weekLimitCents)}. When the team reaches its limit it pauses until Monday, or until you raise it.</p>
      <div className="btnrow"><button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
        <button className="btn primary" disabled={busy || cents(limits.openai) + cents(limits.computer) + cents(limits.meeting) > weekLimitCents}>Save limits</button></div>
    </form> : editing ? <form onSubmit={async event => { event.preventDefault();
      if (await change({ action: "start", cafe: cafe.id, packageCents: terms.chosen, priceCents: Math.round(count(terms.price) * 100), trialDays: count(terms.days) })) setEditing(null); }}>
      <div className="admin-fields"><PackageFields id={cafe.id} {...terms} onChange={next => setTerms(now => ({ ...now, ...next }))} /></div>
      <p className="help">The team starts now. With 0 free days the package has no end; otherwise the team pauses when the free days end.</p>
      <div className="btnrow"><button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button><button className="btn primary" disabled={busy}>Save and start</button></div>
    </form> : <div className="btnrow">
      {cafe.state === "waiting" && <button className="btn primary" disabled={busy} onClick={() => void change({ action: "approve", cafe: cafe.id })}>Approve</button>}
      <button className="btn" disabled={busy} onClick={() => setEditing("package")}>Set package</button>
      <button className="btn" disabled={busy} onClick={() => { setLimits({ openai: String(cafe.week.openai.limitCents / 100), computer: String(cafe.week.computer.limitCents / 100), meeting: String(cafe.week.meeting.limitCents / 100) }); setEditing("limits"); }}>Weekly limits</button>
      {cafe.state !== "paused" && cafe.state !== "waiting" && <button className="btn danger" disabled={busy} onClick={() => void change({ action: "pause", cafe: cafe.id })}>Pause</button>}
    </div>}
  </section>;
}

function Codes({ codes, busy, change }: { codes: AdminOverview["codes"]; busy: boolean; change: Change }) {
  const empty = { code: "", days: "7", off: "0", cafes: "1", note: "" };
  const [form, setForm] = useState(empty);
  const [made, setMade] = useState<string | null>(null);
  const field = (key: keyof typeof empty, label: string, props: React.InputHTMLAttributes<HTMLInputElement>) => <div className="field"><label htmlFor={"code-" + key}>{label}</label>
    <input id={"code-" + key} className="input" {...props} value={form[key]} onChange={e => setForm(now => ({ ...now, [key]: e.target.value }))} /></div>;
  const number = { type: "number", step: 1, required: true };
  return <>
    <h2>Codes</h2>
    <section className="card" aria-label="New code">
      <form onSubmit={async event => { event.preventDefault(); setMade(null);
        const result = await change<{ code: string }>({ action: "create-code", ...(form.code.trim() && { code: form.code }), trialDays: count(form.days), percentOff: count(form.off), maxCafes: count(form.cafes), ...(form.note.trim() && { note: form.note }) });
        if (result) { setMade(result.code); setForm(empty); } }}>
        <div className="admin-fields">
          {field("days", "Free days", { ...number, min: 0, max: 365 })}
          {field("off", "Percent off", { ...number, min: 0, max: 100 })}
          {field("cafes", "How many cafés", { ...number, min: 1, max: 100000 })}
          {field("code", "Code (blank makes one)", { maxLength: 40, autoComplete: "off" })}
          {field("note", "Note for you", { maxLength: 500 })}
        </div>
        <div className="btnrow"><button className="btn primary" disabled={busy}>Create code</button></div>
      </form>
      {made && <p className="form-note" role="status">Your new code is <b className="code">{made}</b>. Copy it now, it is shown only once.</p>}
    </section>
    {codes.map(code => <section key={code.id} className="card admin-cafe" aria-label={"Code ending " + code.hint}>
      <div className="top"><b>…{code.hint}</b><span className="state">{code.active ? `Used ${code.used} of ${code.maxCafes}` : "Off"}</span></div>
      <p>{[code.trialDays ? `${code.trialDays} free days` : "No free days", code.percentOff ? `${code.percentOff}% off` : "Full price", code.note].filter(Boolean).join(" · ")}</p>
      {code.active && <div className="btnrow"><button className="btn danger" disabled={busy} onClick={() => void change({ action: "stop-code", code: code.id })}>Turn off</button></div>}
    </section>)}
  </>;
}
