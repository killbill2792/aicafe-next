"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AvatarDefs } from "./avatar";
import { Ambient } from "./ui";
import { useAccount, useWorkspace } from "./workspace-data";
import { workspaceEndpoints, type CafeOpening } from "../application/workspace-contract";

const days = [["mon", "Monday"], ["tue", "Tuesday"], ["wed", "Wednesday"], ["thu", "Thursday"], ["fri", "Friday"], ["sat", "Saturday"], ["sun", "Sunday"]] as const;

/** The café's details, as the owner enters them. Times start empty: nobody's hours are guessed. */
export function useCafeDetails(saved?: CafeOpening) {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [cafe, setCafe] = useState<CafeOpening>(() => saved ?? { name: "", city: "", region: "", timezone: here, sharesLessons: false,
    openHours: Object.fromEntries(days.map(([day]) => [day, [["", ""]]])) as CafeOpening["openHours"] });
  return [cafe, setCafe] as const;
}

export function CafeDetails({ cafe, onChange }: { cafe: CafeOpening; onChange: (cafe: CafeOpening) => void }) {
  const zones = useMemo(() => [...new Set([cafe.timezone, ...Intl.supportedValuesOf("timeZone")])], [cafe.timezone]);
  const set = (change: Partial<CafeOpening>) => onChange({ ...cafe, ...change });
  const setDay = (day: typeof days[number][0], hours: [string, string][]) => set({ openHours: { ...cafe.openHours, [day]: hours } });
  const [first] = cafe.openHours.mon;
  return <>
    <div className="field"><label htmlFor="cafe-name">Café name</label><input id="cafe-name" className="input" autoComplete="organization" maxLength={80} required value={cafe.name} onChange={e => set({ name: e.target.value })} /></div>
    <div className="cafe-place">
      <div className="field"><label htmlFor="cafe-city">City</label><input id="cafe-city" className="input" autoComplete="address-level2" maxLength={80} required value={cafe.city} onChange={e => set({ city: e.target.value })} /></div>
      <div className="field"><label htmlFor="cafe-region">State</label><input id="cafe-region" className="input" autoComplete="address-level1" maxLength={80} required value={cafe.region} onChange={e => set({ region: e.target.value })} /></div>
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
    <label className="cafe-share"><input type="checkbox" checked={cafe.sharesLessons} onChange={e => set({ sharesLessons: e.target.checked })} />
      <span>Lessons that work here may help other cafés. Names, prices, recipes and customer details are never shared.</span></label>
  </>;
}

/** A signed-in account without a café: opens it with what was entered at sign-up, or asks for it here. */
export function OpenCafe() {
  const account = useAccount();
  const { request, refresh } = useWorkspace();
  const [cafe, setCafe] = useCafeDetails(account.cafe);
  const [busy, setBusy] = useState(!!account.cafe);
  const [failure, setFailure] = useState<string | null>(null);
  const started = useRef(false);
  async function open() {
    setBusy(true); setFailure(null);
    try {
      await request(workspaceEndpoints.workspace, { method: "POST", json: cafe });
      await refresh();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Your café could not be opened. Try again.");
      setBusy(false);
    }
  }
  useEffect(() => {
    if (started.current || !account.cafe) return;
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
        <h1 className="greet">{busy && account.cafe ? "Opening your café" : "Tell us about your café"}</h1>
        <p>{busy && account.cafe ? "Your team is getting ready." : "Your team works from these details."}</p>
        {busy && account.cafe ? <div className="skeleton" style={{ height: 140 }} /> : <form onSubmit={event => { event.preventDefault(); void open(); }}>
          <CafeDetails cafe={cafe} onChange={setCafe} />
          {failure && <p className="form-error" role="alert">{failure}</p>}
          <button className="btn primary" disabled={busy}>{busy ? "Please wait…" : "Open my café"}</button>
          <button type="button" className="link" onClick={() => void account.signOut()}>Sign out</button>
        </form>}
      </div>
    </main>
  );
}
