"use client";

import { useRef, useState, type RefObject } from "react";
import { AlertDialog } from "radix-ui";
import type { EmployeeSummary, JobEntry, Due, LibraryCardView, OwnResponsibility, Responsibility, ResponsibilityEntry, ResponsibilityLibrary } from "../application/workspace-contract";
import { dollars } from "./cafe-opening";
import { dayWords, dueWords } from "../application/cafe-clock";
import { CardPicture } from "./card-pictures";
import { Icon } from "./icons";

/** What a card waits for, in the owner's words. */
export const startLabel = (card: Pick<LibraryCardView, "start">) =>
  card.start === "ready" ? "Ready today" : card.start === "sign-in" ? "One sign-in" : "Needs info";

/** Where a card that posts can do so, and what to connect for the rest, so it promises only what works. */
const places = ({ posts }: Pick<LibraryCardView, "posts">, name: string) => !posts?.connect.length ? undefined
  : posts.on.length ? `Posts go to ${posts.on.join(" and ")}. Connect ${posts.connect.join(" and ")} in Connections to post there too.`
  : `Connect ${posts.connect.join(" or ")} in Connections first. ${name} can’t post until then.`;
const unconnected = (card: LibraryCardView | OwnResponsibility) => "posts" in card && !!card.posts && !card.posts.on.length;

/** What each card of the library is worth, shown as a discount to nothing. Display only: nothing is charged for a card. */
const cardPriceCents = 500;
export function CardPrice() {
  return <span className="duty-price"><s aria-hidden="true">{dollars(cardPriceCents)}</s><span className="tag ok" aria-hidden="true">Free</span>
    <span className="sr-only">Price {dollars(cardPriceCents)}, free now</span></span>;
}

const outcomeLabels: Record<LibraryCardView["outcome"], string> = {
  guests: "More guests", money: "Save money", time: "Save time", rules: "Stay on the right side of the rules",
};
type Filter = "all" | "ready" | "own" | LibraryCardView["outcome"];
const filters: { id: Filter; label: string }[] = [
  { id: "all", label: "All" }, { id: "ready", label: "Ready today" }, { id: "guests", label: "More guests" },
  { id: "money", label: "Save money" }, { id: "time", label: "Save time" }, { id: "rules", label: "Rules" }, { id: "own", label: "Your own" },
];

/** The times the owner can choose for a responsibility of their own. Without one it is done when it comes up. */
const often: Record<string, { label: string; due?: Due }> = {
  day: { label: "Every day", due: { every: "day" } }, weekday: { label: "Monday to Friday", due: { every: "week", on: [1, 2, 3, 4, 5] } }, week: { label: "Every week", due: { every: "week" } },
  month: { label: "Every month", due: { every: "month" } }, quarter: { label: "Every quarter", due: { every: "quarter" } }, none: { label: "When it comes up" },
};
/** When a responsibility is due and how the app tells whether it helped. Work with no set time says so: nobody can tell that it was missed. */
export const measureWords = ({ due, measures }: { due?: Due; measures?: LibraryCardView["measures"] }) => [!due ? "When it comes up." : dueWords(due) + ".",
  (!due || "when" in due) && "It has no set time, so it is never counted as missed.",
  measures?.result && `${measures.result.metric} for ${measures.result.days} days after, compared with the ${measures.result.before} times ${measures.result.days} days before.`].filter(Boolean).join(" ");

/** A card's steps, with the employee's current name in place of `{name}`. */
export const withName = (text: string, name: string) => text.replaceAll("{name}", name);

/** The library cards in owner groups, in the order the library gives them. */
export function grouped<T extends { group: string }>(cards: T[]) {
  return [...Map.groupBy(cards, card => card.group)];
}

type Latest = (id: string) => { day: string; results: ResponsibilityEntry[] } | undefined;
type Switch = (card: { id: string; title: string }, active: boolean) => Promise<void>;

/** The employee's own colour, carried to the sheet that sits outside the profile. */
const accent = () => {
  const profile = typeof document === "undefined" ? null : document.querySelector(".mgmt");
  const emp = profile ? getComputedStyle(profile).getPropertyValue("--emp").trim() : "";
  return (emp ? { "--emp": emp } : {}) as React.CSSProperties;
};

/** Asks before any switch, in a sheet over the page: focus moves into it, stays there, and returns to the switch. */
function Confirm({ title, on, name, onYes, onNo, busy, returnTo }: { title: string; on: boolean; name: string; onYes: () => void; onNo: () => void; busy: boolean;
  /** The switch that opened it: keyboard focus goes back there when it closes. */
  returnTo: RefObject<HTMLButtonElement | null> }) {
  return (
    <AlertDialog.Root open onOpenChange={open => { if (!open && !busy) onNo(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="scrim duty-scrim" />
        <AlertDialog.Content className="duty-sheet" style={accent()} aria-label={`Switch ${on ? "on" : "off"} ${title}`}
          onCloseAutoFocus={event => { event.preventDefault(); returnTo.current?.focus(); }}>
          <AlertDialog.Title asChild><b>Are you sure?</b></AlertDialog.Title>
          <AlertDialog.Description asChild>
            <p>{on ? `${name} starts "${title}" from the next time ${name} works.` : `${name} stops "${title}". Its results so far stay here.`}</p>
          </AlertDialog.Description>
          <div className="btnrow">
            <button className="btn emp" disabled={busy} aria-busy={busy} onClick={onYes}>{on ? "Switch on" : "Switch off"}</button>
            <AlertDialog.Cancel asChild><button className="btn ghost" disabled={busy}>Cancel</button></AlertDialog.Cancel>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function CardTile({ card, name, latest, onOpen, onSwitch }: {
  card: LibraryCardView | OwnResponsibility; name: string; latest: Latest; onOpen: () => void; onSwitch: Switch;
}) {
  const [asking, setAsking] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const last = card.active ? latest(card.id) : undefined;
  const line = "line" in card ? card.line : card.instructions;
  return (
    <div className={"duty-tile" + (card.active ? " on" : "")} data-card={card.id}>
      <button className="duty-open" onClick={onOpen}>
        <CardPicture id={card.id} />
        <b>{card.title}</b>
        {"start" in card && <CardPrice />}
        <small>{last ? `Latest: ${last.results[0]?.lesson}` : line}</small>
      </button>
      <div className="duty-foot">
        {"start" in card ? <span className={"tag " + (card.start === "ready" ? "ok" : "mute")}>{card.active && card.start !== "ready" ? "Needs you" : unconnected(card) ? "Connect first" : startLabel(card)}</span>
          : <span className="tag mute">Your own</span>}
        <button ref={toggle} className="switch emp" role="switch" aria-checked={card.active} aria-label={`${card.title}: ${card.active ? "on" : "off"}`}
          disabled={busy} onClick={() => setAsking(!card.active)} />
      </div>
      {asking !== null && <Confirm title={card.title} on={asking} name={name} busy={busy} returnTo={toggle} onNo={() => setAsking(null)}
        onYes={() => { setBusy(true); void onSwitch(card, asking).finally(() => { setBusy(false); setAsking(null); }); }} />}
    </div>
  );
}

/** The Responsibilities screen: what the employee does now, then everything the owner can switch on. */
export function ResponsibilitiesPage({ employee, programs, library, latest, onOpen, onSwitch, onAdd, onRetry }: {
  employee: Pick<EmployeeSummary, "name">;
  /** What AI Cafe already has the employee do. They stay as they are. */
  programs: Responsibility[];
  library: ResponsibilityLibrary | null | undefined;
  latest: Latest;
  onOpen: (id: string) => void;
  onSwitch: Switch;
  onAdd: (own: { title: string; instructions: string; due?: Due }) => Promise<void>;
  onRetry: () => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [adding, setAdding] = useState(false);
  const [own, setOwn] = useState({ title: "", instructions: "", often: "" });
  const [saving, setSaving] = useState(false);
  const name = employee.name;
  const on = library ? [...library.cards.filter(c => c.active), ...library.own.filter(c => c.active)] : [];
  const more = library ? library.cards.filter(c => !c.active && (filter === "all" || (filter === "ready" ? c.start === "ready" : c.outcome === filter))) : [];
  const ownOff = library ? library.own.filter(c => !c.active) : [];
  return <>
    <div className="cap">Doing now</div>
    <div className="duty-grid">
      {programs.map((r) => {
        const last = latest(r.id);
        return <div className="duty-tile on" key={r.id} data-card={r.id}>
          <button className="duty-open" onClick={() => onOpen(r.id)}><CardPicture id={r.id} /><b>{r.label}</b><small>{last ? `Latest: ${last.results[0]?.lesson}` : r.summary}</small></button>
          <div className="duty-foot"><span className="tag info">Included</span><Icon n="right" sm /></div>
        </div>;
      })}
      {on.map(card => <CardTile key={card.id} card={card} name={name} latest={latest} onOpen={() => onOpen(card.id)} onSwitch={onSwitch} />)}
    </div>
    {library && !on.length && <p className="foot">Nothing from the list below is on yet. Switch one on and {name} starts it from the next time {name} works.</p>}
    {library === undefined && <div className="skeleton" style={{ height: 160, marginTop: 24 }} />}
    {library === null && <p className="foot" role="status">The list of responsibilities couldn&apos;t be loaded just now. <button className="link" onClick={onRetry}>Retry</button></p>}
    {library && <>
      <div className="cap">More {name} can do</div>
      <div className="seg duty-filters" role="group" aria-label="Show">
        {filters.map(f => <button key={f.id} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>)}
      </div>
      {filter !== "own" && grouped(more).map(([group, cards]) => <section key={group} aria-label={group}>
        <div className="group-h">{group}<span className="n">{cards.length}</span></div>
        <div className="duty-grid">{cards.map(card => <CardTile key={card.id} card={card} name={name} latest={latest} onOpen={() => onOpen(card.id)} onSwitch={onSwitch} />)}</div>
      </section>)}
      {filter !== "own" && !more.length && <p className="foot">Everything that fits is already on.</p>}
      {(filter === "all" || filter === "own") && <section aria-label="Your own">
        <div className="group-h">Your own<span className="n">{library.own.length}</span></div>
        <div className="duty-grid">
          {ownOff.map(card => <CardTile key={card.id} card={card} name={name} latest={latest} onOpen={() => onOpen(card.id)} onSwitch={onSwitch} />)}
          {!adding && <button className="duty-tile duty-new" onClick={() => setAdding(true)}><Icon n="compose" /><b>Add your own</b><small>Something only your café does</small></button>}
        </div>
        {adding && <form className="duty-add" onSubmit={(e) => {
          e.preventDefault(); setSaving(true);
          const { often: chosen, ...words } = own, { due } = often[chosen];
          void onAdd({ ...words, ...(due ? { due } : {}) }).then(() => { setOwn({ title: "", instructions: "", often: "" }); setAdding(false); }).finally(() => setSaving(false));
        }}>
          <div className="field"><label htmlFor="own-title">What should {name} take on?</label>
            <input id="own-title" className="input" maxLength={80} required value={own.title} placeholder="Check the pastry case at 2 PM" onChange={e => setOwn({ ...own, title: e.target.value })} /></div>
          <div className="field"><label htmlFor="own-often">How often?</label>
            <select id="own-often" className="input" required value={own.often} onChange={e => setOwn({ ...own, often: e.target.value })}>
              <option value="" disabled>Choose</option>
              {Object.entries(often).map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
            </select></div>
          <div className="field"><label htmlFor="own-how">How you want it done</label>
            <textarea id="own-how" className="input" maxLength={600} required value={own.instructions} placeholder="At 2 PM, ask the person on shift what's left and tell me if anything ran out." onChange={e => setOwn({ ...own, instructions: e.target.value })} />
            <span className="help">It starts switched off. {name} reads it only while you have it on.</span></div>
          <div className="btnrow"><button className="btn emp" disabled={saving || !own.often || !own.title.trim() || !own.instructions.trim()} aria-busy={saving}>Add</button>
            <button type="button" className="btn ghost" onClick={() => setAdding(false)}>Cancel</button></div>
        </form>}
      </section>}
    </>}
  </>;
}

/** One card's own screen: what it does, how, what the owner gives, its results, and a way to ask about it. */
export function CardDetail({ card, name, days, jobs = [], onSwitch, onAsk, asking }: {
  card: LibraryCardView | OwnResponsibility; name: string; days: { day: string; results: ResponsibilityEntry[] }[];
  /** The times it was done or due lately, newest first. */
  jobs?: JobEntry[];
  onSwitch: Switch; onAsk: () => void; asking: boolean;
}) {
  const [confirming, setConfirming] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const library = "steps" in card;
  return <>
    <CardPicture id={card.id} large />
    <p className="foot">{library ? card.line : card.instructions}</p>
    <div className="group" style={{ marginTop: 16 }}>
      <div className="g-row static"><span className="tt"><b>{card.active ? "On" : "Off"}</b>
        <small>{card.active ? `${name} does this while it's on.` : "Switch it on when you want it."}</small></span>
        <button ref={toggle} className="switch emp" role="switch" aria-checked={card.active} aria-label={`${card.title}: ${card.active ? "on" : "off"}`} disabled={busy} onClick={() => setConfirming(!card.active)} /></div>
      {library ? <div className="g-row static"><span className="tt"><b>Price</b></span><CardPrice /></div>
        : <div className="g-row static"><span className="tt"><b>How often</b><small>{measureWords(card)}</small></span></div>}
    </div>
    {confirming !== null && <Confirm title={card.title} on={confirming} name={name} busy={busy} returnTo={toggle} onNo={() => setConfirming(null)}
      onYes={() => { setBusy(true); void onSwitch(card, confirming).finally(() => { setBusy(false); setConfirming(null); }); }} />}
    {library && card.active && card.start !== "ready" && card.needs && <div className="banner" role="status"><Icon n="alert" /><span>Needs you: {card.needs}</span></div>}
    {library && places(card, name) && <div className="banner" role="status"><Icon n="plug" /><span>{places(card, name)}</span></div>}
    {library && <>
      <div className="cap">How it works</div>
      <ol className="group duty-steps">{card.steps.map((step, i) => <li className="g-row static" key={i}><span className="duty-n">{i + 1}</span><span className="tt"><b>{withName(step, name)}</b></span></li>)}</ol>
      <div className="cap">What you give</div>
      <div className="group"><div className="g-row static"><span className="tt"><b>{card.gives}</b><small>{startLabel(card)} · {outcomeLabels[card.outcome]}</small></span></div></div>
      <div className="cap">What you'll see</div>
      <div className="group"><div className="g-row static"><span className="tt"><b>{card.shows}</b><small>{measureWords(card)}</small></span></div></div>
    </>}
    {jobs.length > 0 && <>
      <div className="cap">Lately</div>
      <div className="group">{jobs.slice(0, 8).map(job => <div className="g-row static" key={job.id}><span className="tt"><small><time dateTime={job.day}>{dayWords(job.day, { weekday: "short", month: "short", day: "numeric" })}</time></small>
        <b>{job.words}</b>{job.result && <small>{job.result}</small>}</span></div>)}</div>
    </>}
    <div className="cap">Results</div>
    {days.length
      ? <div className="group">{days.slice(0, 14).map(({ day, results }) => <div className="g-row static" key={day}><span className="tt"><small><time dateTime={day}>{dayWords(day, { weekday: "short", month: "short", day: "numeric" })}</time></small>
          {results.map(r => <b key={r.id}>{r.lesson}</b>)}</span></div>)}</div>
      : <p className="foot">{card.active ? `No results yet. ${name} adds a short line here on days this finds or finishes something.` : "Results show here once it's on."}</p>}
    <div className="btnrow" style={{ marginTop: 20 }}>
      <button className="btn emp" disabled={asking} aria-busy={asking} onClick={onAsk}>Ask {name} about it</button>
    </div>
  </>;
}
