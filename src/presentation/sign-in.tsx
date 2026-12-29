"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Eye, EyeOff, LockKeyhole } from "lucide-react";
import type { SavedSignIn, SignInOutcome } from "../application/conversation-contract";
import type { ComputerAccess } from "./live-browser";

export type TypedLogin = { username: string; password: string; save: boolean; note?: string };
const hostOf = (site: string) => URL.parse(site)?.host ?? site;

/** What the owner reads when a sign-in did not finish by itself. */
export function signInWords(outcome: SignInOutcome | undefined, host: string, saved = false): string | undefined {
  switch (outcome) {
    case "refused": return host + (saved ? " didn’t accept the saved login. Type the one that works now." : " didn’t accept that email or password.");
    case "more": return host + " may need one more step, such as a code. Open the screen to check, then say that you’re done.";
    case "elsewhere": return host + " sends you to another website to sign in. Nothing was typed there. If you know it, sign in there.";
    case "blocked": return "This page tried to send your login to another website, so it was stopped. Check the address on the screen before you go on.";
    case "no_form": return "There was no place to type it on " + host + ". Open the screen to sign in there.";
    case "unreachable": return host + " couldn’t be opened just now. Try again, or open the screen.";
    default: return undefined;
  }
}

/** A website login, typed once: on an employee's sign-in card, and for a new password in Connections. It names the one website
 * the password goes to, as its address really is. `onSubmit` says whether to keep what was typed. On a card the yes is the card's
 * own button, which sends the form through `submit`; elsewhere the form has a button that says `action`. */
export function SignInForm({ site, username = "", keep, busy, action, submit, note, onSubmit }: {
  site: string; username?: string | undefined; keep?: boolean; busy?: boolean; action?: string; submit?: RefObject<((note?: string) => Promise<void>) | undefined>; note?: ReactNode; onSubmit: (login: TypedLogin) => Promise<boolean>;
}) {
  const id = useId(), host = hostOf(site);
  const [name, setName] = useState<string>(), [password, setPassword] = useState(""), [shown, setShown] = useState(false), [save, setSave] = useState(true);
  const typed = name ?? username, ready = !!typed.trim() && !!password;
  const send = async (words?: string) => {
    if (await onSubmit({ username: typed.trim(), password, save, ...(words ? { note: words } : {}) })) return;
    setPassword(""); setShown(false);
  };
  const form = useRef<HTMLFormElement>(null);
  // Something is missing: the browser points at the empty field, so the card has no words of its own about it.
  if (submit) submit.current = words => ready ? send(words) : Promise.reject(new Error(form.current?.reportValidity() === false ? "" : "Type the email or username first."));
  return <form ref={form} className="sign-in" onSubmit={event => { event.preventDefault(); if (!busy && ready) void send(); }}
    onKeyDown={event => {
      // A form without a button of its own does not send on Enter by itself.
      if (!submit || event.key !== "Enter" || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return;
      event.preventDefault(); event.currentTarget.requestSubmit();
    }}>
    <div className="field"><label htmlFor={id + "name"}>Email or username</label>
      <input id={id + "name"} className="input" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={320} value={typed} onChange={event => setName(event.target.value)} /></div>
    <div className="field"><label htmlFor={id + "password"}>Password</label>
      <span className="secret"><input id={id + "password"} className="input" type={shown ? "text" : "password"} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={1000}
        value={password} onChange={event => setPassword(event.target.value)} />
        <button type="button" aria-label={shown ? "Hide password" : "Show password"} aria-pressed={shown} onClick={() => setShown(on => !on)}>{shown ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}</button></span></div>
    {keep && <div className="keep"><button type="button" className="switch" role="switch" aria-checked={save} aria-labelledby={id + "keep"} onClick={() => setSave(on => !on)} />
      <span id={id + "keep"}>Save securely for next time</span></div>}
    <p className="foot sign-in-site"><LockKeyhole size={14} aria-hidden /><span>Your password goes only to <b>{host}</b>.{/(^|\.)xn--/.test(host) && " This address has letters that can look like others, so check it first."}{note && <> {note}</>}</span></p>
    {!submit && <button type="submit" className="btn primary sign-in-go" disabled={busy || !ready} aria-busy={busy}>{action}</button>}
  </form>;
}

/** What is saved for the website a waiting request asks for. The app tries a saved login by itself moments after the request
 * arrives, so this looks a few times, and keeps looking while it does. */
export function useSavedSignIn(access: ComputerAccess | undefined, callId: string | undefined) {
  const [saved, setSaved] = useState<SavedSignIn>({});
  const latest = useRef(access);
  latest.current = access;
  const active = !!access && !!callId;
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>, looks = 0;
    const look = async () => {
      const now = await latest.current?.desktop({ type: "login" }, callId, controller.signal).catch(() => undefined) as SavedSignIn | undefined;
      if (controller.signal.aborted) return;
      if (now) setSaved(now);
      if (++looks < (now?.trying ? 60 : 3)) timer = setTimeout(look, 3_000);
      else if (now?.trying) setSaved({ ...now, trying: false });
    };
    void look();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, callId]);
  return saved;
}
