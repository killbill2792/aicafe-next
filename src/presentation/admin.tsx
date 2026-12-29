"use client";

import { useCallback, useEffect, useState } from "react";
import { enoughResults, lessonRow, lessonTally, packages, weekLimitCents, workspaceEndpoints, type AdminAction, type AdminCafe, type AdminLessons, type AdminOverview, type UniversalLesson } from "../application/workspace-contract";
import { dayOf, dollars } from "./cafe-opening";
import { clockWords } from "../application/cafe-clock";
import { Icon } from "./icons";
import { AreYouSure } from "./ui";
import type { Account } from "./workspace-data";

const states: Record<AdminCafe["state"], string> = { waiting: "Waiting for approval", choose: "Approved, not started", ended: "Free days ended", paused: "Paused", limit: "Weekly limit reached", open: "Running" };
const spending = [["openai", "AI"], ["computer", "Computer"], ["meeting", "Meetings"]] as const;
const count = (value: string) => value.trim() === "" ? NaN : Number(value);

/** AI Cafe's own page: approve cafés, set their package, price and free days, and make codes. */
export function AdminScreen({ account }: { account: Account }) {
  const [data, setData] = useState<AdminOverview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const call = useCallback(async <T,>(body?: AdminAction, path: string = workspaceEndpoints.admin): Promise<T> => {
    const response = await account.fetch(path, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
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
      <Lessons read={() => call<AdminLessons>(undefined, workspaceEndpoints.adminLessons)} />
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
  const [editing, setEditing] = useState<"package" | "limit" | null>(null);
  const [limit, setLimit] = useState("");
  const place = [cafe.city, cafe.region].filter(Boolean).join(", ");
  return <section className="card admin-cafe" aria-label={cafe.name ?? "Café"}>
    <div className="top"><b>{cafe.name ?? "Unnamed café"}</b><span className={"state " + cafe.state}>{states[cafe.state]}</span></div>
    <p>{[place, cafe.owner, "opened " + clockWords(cafe.openedAt, undefined, { month: "short", day: "numeric", year: "numeric" }, "en-US")].filter(Boolean).join(" · ")}</p>
    <p>{cafe.priceCents === null ? cafe.state === "open" ? "No package, no end date" : "No package yet" : `${dollars(cafe.priceCents)} per month` + (cafe.packageCents !== cafe.priceCents ? ` (package ${dollars(cafe.packageCents!)})` : "")}
      {cafe.state === "open" && cafe.until ? `, free until ${dayOf(cafe.until)}` : ""}</p>
    <p>{`This week: ${dollars(cafe.week.spentCents)} of ${dollars(cafe.week.limitCents)} used (` + spending.map(([kind, label]) => `${label} ${dollars(cafe.week.parts[kind] ?? 0)}`).join(" · ") + ")"}</p>
    {editing === "limit" ? <form onSubmit={async event => { event.preventDefault();
      if (await change({ action: "limit", cafe: cafe.id, weeklyCents: Math.round(count(limit) * 100) })) setEditing(null); }}>
      <div className="admin-fields"><div className="field"><label htmlFor={cafe.id + "-limit"}>Weekly limit ($)</label>
        <input id={cafe.id + "-limit"} className="input" type="number" min={0.01} max={weekLimitCents / 100} step="0.01" required value={limit} onChange={e => setLimit(e.target.value)} /></div></div>
      <p className="help">AI, computer and meetings all count toward it, at most {dollars(weekLimitCents)}. When it is reached the team pauses until Monday, or until you raise it.</p>
      <div className="btnrow"><button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button><button className="btn primary" disabled={busy}>Save limit</button></div>
    </form> : editing ? <form onSubmit={async event => { event.preventDefault();
      if (await change({ action: "start", cafe: cafe.id, packageCents: terms.chosen, priceCents: Math.round(count(terms.price) * 100), trialDays: count(terms.days) })) setEditing(null); }}>
      <div className="admin-fields"><PackageFields id={cafe.id} {...terms} onChange={next => setTerms(now => ({ ...now, ...next }))} /></div>
      <p className="help">The team starts now. With 0 free days the package has no end; otherwise the team pauses when the free days end.</p>
      <div className="btnrow"><button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button><button className="btn primary" disabled={busy}>Save and start</button></div>
    </form> : <div className="btnrow">
      {cafe.state === "waiting" && <button className="btn primary" disabled={busy} onClick={() => void change({ action: "approve", cafe: cafe.id })}>Approve</button>}
      <button className="btn" disabled={busy} onClick={() => setEditing("package")}>Set package</button>
      <button className="btn" disabled={busy} onClick={() => { setLimit(String(cafe.week.limitCents / 100)); setEditing("limit"); }}>Weekly limit</button>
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
      {code.active && <div className="btnrow"><AreYouSure question={`Turn off the code ending ${code.hint}?`} action="Turn off" onYes={() => void change({ action: "stop-code", code: code.id })}
        button={<button className="btn danger" disabled={busy}>Turn off</button>}>No more cafés can use it, and it can’t be turned on again.</AreYouSure></div>}
    </section>)}
  </>;
}

/** What cafés' own checked results show, before anyone decides it should reach every café. Nothing is changed from here. */
function Lessons({ read }: { read: () => Promise<AdminLessons> }) {
  const [data, setData] = useState<AdminLessons | "reading" | null>(null);
  const [note, setNote] = useState("");
  const load = async () => {
    setData("reading"); setNote("");
    try { setData(await read()); } catch (error) { setData(null); setNote(error instanceof Error ? error.message : "The lessons could not be read."); }
  };
  return <>
    <h2>Lessons from cafés</h2>
    <section className="card" aria-label="Lessons from cafés">
      <p className="help">Ideas owners accepted that were carried out and measured, in words that name no café. Reaching a target does not show the idea caused it.</p>
      <div className="btnrow"><button className="btn" disabled={data === "reading"} onClick={() => void load()}>{data === "reading" ? "Reading…" : data ? "Read again" : "Read lessons"}</button></div>
      {note && <p className="form-note" role="alert">{note}</p>}
      {data && data !== "reading" && <p className="form-note" role="status">{data.lessons.length ? `A lesson needs ${enoughResults} confirmed results, and more that reached the target than missed. Tick a result only if it is the same idea and the figure is what was promised: opposite ideas read alike, and an equal figure can be another quantity.` : "No café has a finished result yet."}
        {data.unread > 0 && ` ${data.unread} chat${data.unread === 1 ? "" : "s"} with checks could not be opened, so read again later.`}</p>}
    </section>
    {data && data !== "reading" && data.lessons.map(lesson => <Lesson key={lesson.id} lesson={lesson} file={data.file} />)}
  </>;
}

/** One idea and every result that reads like it. Only what the person ticks is counted, and only that is shared. */
function Lesson({ lesson, file }: { lesson: UniversalLesson; file: string }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState("");
  const confirmed = lesson.results.filter(result => ticked.has(result.id)), { met, missed, cafes, shared, ready } = lessonTally(confirmed), [first, ...others] = confirmed;
  const share = () => { const row = lessonRow(lesson, [first, ...others]); void navigator.clipboard.writeText(row).then(
    () => setNote(`Copied. Check the wording, then add it to ${file} in a reviewed change.`), () => setNote(row)); };
  return <section className="card admin-cafe" aria-label={lesson.text}>
    <div className="top"><b>{lesson.text}</b><span className="state">{shared ? "Shared" : ready ? "Ready to share" : "Not enough yet"}</span></div>
    <p>{confirmed.length ? [`${met} reached the target`, `${missed} missed`, cafes === 1 ? "one café" : `${cafes} cafés`].join(" · ") : `${lesson.results.length} to check`}</p>
    {lesson.names.length > 0 && <p>Check for names: {lesson.names.join(", ")}</p>}
    <fieldset className="lesson-results"><legend>Results confirmed as this idea</legend>
      {lesson.results.map(result => <label key={result.id}><input type="checkbox" checked={ticked.has(result.id)} onChange={event => { const add = event.target.checked; setNote("");
        setTicked(all => add ? new Set([...all, result.id]) : new Set([...all].filter(id => id !== result.id))); }} />
        <span>{`${result.day}, café ${result.cafe}${result.shared ? ", already shared" : ""}: ${result.text}. `}<b>{result.met ? "Reached" : "Missed"}</b>{` ${result.target}, measured ${result.amount}${result.byOwner ? " by the owner" : ""}. How: ${result.how || "not said"}. `}
          {result.found.length ? `The same figure is in its reads as: ${result.found.join("; ")}.` : result.byOwner ? "" : "The same figure is not in its reads. An average or a share would not be, so check how it was measured."}</span></label>)}
    </fieldset>
    {ready && !shared && <div className="btnrow"><button className="btn" onClick={share}>Copy for review</button></div>}
    {note && <p className="form-note" role="status">{note}</p>}
  </section>;
}
