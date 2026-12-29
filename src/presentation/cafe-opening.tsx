"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AvatarDefs } from "./avatar";
import { dayWords, localClock } from "../application/cafe-clock";
import { Ambient } from "./ui";
import { Icon } from "./icons";
import { Dialog } from "radix-ui";
import { useAccount, useWorkspace } from "./workspace-data";
import { packages, type CafeAccess, type CafeOpening } from "../application/workspace-contract";

const days = [["mon", "Monday"], ["tue", "Tuesday"], ["wed", "Wednesday"], ["thu", "Thursday"], ["fri", "Friday"], ["sat", "Saturday"], ["sun", "Sunday"]] as const;

/** The café's details, as the owner enters them. Times start empty: nobody's hours are guessed. What was saved with the
 * account fills the fields this form has, whichever version of the form saved it. */
export function useCafeDetails(saved?: Partial<CafeOpening>) {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [cafe, setCafe] = useState<CafeOpening>(() => {
    const empty: CafeOpening = { name: "", address: "", suite: "", city: "", region: "", postalCode: "", timezone: here,
    openHours: Object.fromEntries(days.map(([day]) => [day, [["", ""]]])) as CafeOpening["openHours"] };
    return Object.fromEntries(Object.entries(empty).map(([field, value]) => [field, saved?.[field as keyof CafeOpening] ?? value])) as CafeOpening;
  });
  return [cafe, setCafe] as const;
}

export function CafeDetails({ cafe, onChange }: { cafe: CafeOpening; onChange: (cafe: CafeOpening) => void }) {
  const zones = useMemo(() => [...new Set([cafe.timezone, ...Intl.supportedValuesOf("timeZone")])], [cafe.timezone]);
  const set = (change: Partial<CafeOpening>) => onChange({ ...cafe, ...change });
  const setDay = (day: typeof days[number][0], hours: [string, string][]) => set({ openHours: { ...cafe.openHours, [day]: hours } });
  const [first] = cafe.openHours.mon;
  return <>
    <div className="field"><label htmlFor="cafe-name">Café name</label><input id="cafe-name" className="input" autoComplete="organization" maxLength={80} required value={cafe.name} onChange={e => set({ name: e.target.value })} /></div>
    <div className="field"><label htmlFor="cafe-address">Street address</label><input id="cafe-address" className="input" autoComplete="address-line1" maxLength={120} required value={cafe.address} onChange={e => set({ address: e.target.value })} />
      <span className="help">Your team uses it to find events, suppliers and customers near you.</span></div>
    <div className="cafe-place">
      <div className="field"><label htmlFor="cafe-suite">Suite (optional)</label><input id="cafe-suite" className="input" autoComplete="address-line2" maxLength={40} value={cafe.suite} onChange={e => set({ suite: e.target.value })} /></div>
      <div className="field"><label htmlFor="cafe-city">City</label><input id="cafe-city" className="input" autoComplete="address-level2" maxLength={80} required value={cafe.city} onChange={e => set({ city: e.target.value })} /></div>
      <div className="field"><label htmlFor="cafe-region">State</label><input id="cafe-region" className="input" autoComplete="address-level1" maxLength={80} required value={cafe.region} onChange={e => set({ region: e.target.value })} /></div>
      <div className="field"><label htmlFor="cafe-zip">ZIP code</label><input id="cafe-zip" className="input" autoComplete="postal-code" inputMode="numeric" pattern="\d{5}(-\d{4})?" title="5 digits, such as 60601" maxLength={10} required value={cafe.postalCode} onChange={e => set({ postalCode: e.target.value })} /></div>
    </div>
    <div className="field"><label htmlFor="cafe-zone">Time zone</label><select id="cafe-zone" className="input" value={cafe.timezone} onChange={e => set({ timezone: e.target.value })}>
      {zones.map(zone => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
    </select></div>
    <fieldset className="cafe-hours">
      <legend>Opening hours</legend>
      {days.map(([day, name]) => {
        const [open] = cafe.openHours[day];
        return <div key={day} className="cafe-day">
          <label><input type="checkbox" checked={!!open} onChange={e => setDay(day, e.target.checked ? [["", ""]] : [])} />{name}</label>
          {open ? <span>
            <input type="time" className="input" aria-label={name + " opens"} required value={open[0]} onChange={e => setDay(day, [[e.target.value, open[1]]])} />
            <input type="time" className="input" aria-label={name + " closes"} required value={open[1]} onChange={e => setDay(day, [[open[0], e.target.value]])} />
          </span> : <span className="closed">Closed</span>}
        </div>;
      })}
      {first?.[0] && first[1] && <button type="button" className="link" onClick={() => set({ openHours: Object.fromEntries(days.map(([day]) =>
        [day, cafe.openHours[day].length ? cafe.openHours.mon : []])) as CafeOpening["openHours"] })}>Use Monday&apos;s hours for every open day</button>}
    </fieldset>
  </>;
}

/** A signed-in account without a café: opens it with what was entered at sign-up, or asks for it here. */
export function OpenCafe() {
  const account = useAccount();
  const { openCafe } = useWorkspace();
  const [cafe, setCafe] = useCafeDetails(account.cafe);
  // Opened at once only when sign-up asked for everything a café needs now. Otherwise the owner completes it here.
  const [complete] = useState(() => !!account.cafe && Object.keys(cafe).every(field => field in account.cafe!));
  const [busy, setBusy] = useState(complete);
  const [failure, setFailure] = useState<string | null>(null);
  const started = useRef(false);
  async function open() {
    setBusy(true); setFailure(null);
    try {
      await openCafe(cafe);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Your café could not be opened. Try again.");
      setBusy(false);
    }
  }
  useEffect(() => {
    if (started.current || !complete) return;
    started.current = true;
    void open();
    // Once, for the details that came with the account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <main className="auth-screen">
      <AvatarDefs />
      <Ambient />
      <div className="auth-card">
        <span className="biz-mark" style={{ width: 40, height: 40, borderRadius: 12, fontSize: 15 }} aria-hidden="true">AI</span>
        <h1 className="greet">{busy && complete ? "Opening your café" : "Tell us about your café"}</h1>
        <p>{busy && complete ? "This takes a moment." : "Your team works from these details."}</p>
        {busy && complete ? <div className="skeleton" style={{ height: 140 }} /> : <form onSubmit={event => { event.preventDefault(); void open(); }}>
          <CafeDetails cafe={cafe} onChange={setCafe} />
          {failure && <p className="form-error" role="alert">{failure}</p>}
          <button className="btn primary" disabled={busy}>{busy ? "Please wait…" : "Open my café"}</button>
          <button type="button" className="link" onClick={() => void account.signOut()}>Sign out</button>
        </form>}
      </div>
    </main>
  );
}

export const dollars = (cents: number) => "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0 });
export const dayOf = (date: string) => dayWords(date, { month: "long", day: "numeric" }, "en-US");

/** The pop-up between a café and its team: waiting for AI Cafe's approval, then a package and a code.
 * Without `close` it is the owner's only screen; with a team, the workspace stays readable behind it. */
function CafeStart({ access, close }: { access: CafeAccess; close?: () => void }) {
  const account = useAccount();
  const { business, startCafe, refresh } = useWorkspace();
  const [chosen, setChosen] = useState<number>(access.packageCents ?? packages[1]);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const waiting = access.state === "waiting", paused = access.state === "paused";
  const cafe = business?.name ?? "your café";
  async function act(run: () => Promise<void>, otherwise: string) {
    setBusy(true); setFailure(null);
    try { await run(); close?.(); } catch (error) { setFailure(error instanceof Error ? error.message : otherwise); }
    setBusy(false);
  }
  return <Dialog.Root open onOpenChange={open => { if (!open) close?.(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="scrim" />
      <Dialog.Content className="sheet cafe-start" {...(!close && { onEscapeKeyDown: (e: Event) => e.preventDefault(), onInteractOutside: (e: Event) => e.preventDefault() })}>
        <Dialog.Title asChild><h2>{waiting ? "Waiting for admin approval" : paused ? "Your café is paused" : access.state === "ended" ? "Your free days have ended" : access.state === "open" ? "Keep your team working" : "Your café is approved"}</h2></Dialog.Title>
        <Dialog.Description asChild><p>{waiting ? `An AI Cafe admin needs to approve ${cafe} before your team can start. This page updates by itself once it is approved.`
          : paused ? `AI Cafe paused ${cafe}. Ask your AI Cafe contact to start it again.` : access.state === "open" ? "Choose a package and enter the code AI Cafe gave you, so your team does not stop." : "Choose a package and enter the code AI Cafe gave you to start your team."}</p></Dialog.Description>
        {!waiting && !paused && <form onSubmit={event => { event.preventDefault(); void act(() => startCafe(chosen, code), "Your café could not be started. Try again."); }}>
          <div className="packages" role="radiogroup" aria-label="Package">{packages.map(cents => <label key={cents}>
            <input type="radio" name="package" checked={chosen === cents} onChange={() => setChosen(cents)} /><b>{dollars(cents)}</b><small>per month</small></label>)}</div>
          <div className="field"><label htmlFor="cafe-code">Code</label><input id="cafe-code" className="input" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={64} required value={code} onChange={e => setCode(e.target.value)} />
            <span className="help">A code can include free days or a lower price. No payment is taken here.</span></div>
          {failure && <p className="form-error" role="alert">{failure}</p>}
          <div className="btnrow">{close ? <button type="button" className="btn ghost" onClick={close}>Not now</button> : <button type="button" className="btn ghost" onClick={() => void account.signOut()}>Sign out</button>}
            <button className="btn primary" disabled={busy}>{busy ? "Please wait…" : access.state === "open" ? "Save" : "Start my team"}</button></div>
        </form>}
        {(waiting || paused) && <>
          {failure && <p className="form-error" role="alert">{failure}</p>}
          <div className="btnrow">{close ? <button className="btn" onClick={close}>Close</button> : <><button className="btn ghost" onClick={() => void account.signOut()}>Sign out</button>
            <button className="btn" disabled={busy} onClick={() => void act(refresh, "Could not check. Try again.")}>{busy ? "Checking…" : "Check again"}</button></>}</div>
        </>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

/** A café without a team yet: nothing else is there to see. */
export function StartCafe({ access }: { access: CafeAccess }) {
  return <main className="auth-screen"><AvatarDefs /><Ambient /><CafeStart key={access.state} access={access} /></main>;
}

/** A café whose team is paused because its access ended or this week's usage is used up. Everything it has stays readable. */
export function AccessBanner() {
  const { access, business } = useWorkspace();
  const [open, setOpen] = useState(false);
  if (!access) return null;
  // The last days of a trial, while there is still time to choose a package without stopping.
  const left = access.state === "open" && access.until ? (Date.parse(access.until) - Date.parse(localClock(Date.now(), business?.timezone).today)) / 86_400_000 : null;
  if (access.state === "limit" || access.state === "open" && (left === null || left > 3))
    return access.state === "open" && access.used < 75 ? null : <div className="banner warn" role="status"><Icon n="alert" /><span>{access.state === "limit"
      ? `Your café has used all of this week's usage, so your team is paused. It starts again on ${dayOf(access.until!)}.`
      : `Your café has used ${access.used}% of this week's usage. It starts fresh on Monday.`}</span></div>;
  return <>
    <div className="banner warn" role="status"><Icon n="alert" /><span>{access.state === "open" ? `Your free days end on ${dayOf(access.until!)}.`
      : access.state === "paused" ? "AI Cafe paused your café, so your team is paused." : access.state === "waiting" ? "Your team starts once AI Cafe approves your café."
      : "Your free days have ended, so your team is paused."}</span><button onClick={() => setOpen(true)}>{access.state === "open" || access.state === "ended" || access.state === "choose" ? "Choose a package" : "Details"}</button></div>
    {open && <CafeStart access={access} close={() => setOpen(false)} />}
  </>;
}
