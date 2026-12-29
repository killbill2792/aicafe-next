"use client";

import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CheckIcon, ChevronDownIcon, CircleAlertIcon, LoaderIcon, MinusIcon, XIcon } from "lucide-react";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import type { EmployeeSummary } from "../application/workspace-contract";
import { CollapsibleRoot, CollapsibleTrigger, CollapsibleContent } from "./assistant-ui/elements/collapsible-root";
import { ToolFallback } from "./assistant-ui/elements/tool-fallback.aui";
import { useConversationEmployee } from "./conversation-runtime";
import { resolveLook } from "./avatar";
import { useNav } from "./ui";
import { lateAfter } from "./workspace-data";
import { EmployeeFace, type FaceSign } from "./verdict";

/** What a card needs from where it is shown. In a conversation there is nothing to say: the chat is already open, and an
 * answered card becomes its one-line record. Home and Work take it off their list once it has left. */
export type CardPlace = {
  employee?: EmployeeSummary | undefined;
  openChat?: (() => void) | undefined;
  /** The row above the question, such as "1 of 4". */
  top?: ReactNode;
  /** Another card to look at first. */
  next?: (() => void) | undefined;
  /** An answer is on its way, has left the screen, is taking long to be saved, was saved, or was refused and why. */
  onStart?: () => void; onLeave?: () => void; onLate?: () => void; onDone?: () => void; onReturn?: (reason: string) => void;
};
export const CardPlaceContext = createContext<CardPlace>({});

type ToolResponse = Parameters<ToolCallMessagePartProps["respondToApproval"]>[0];
export type OwnerResponse = { approved?: boolean; optionId?: string; text?: string; answers?: unknown; reason?: string };
type Way = "yes" | "no";
export type Settled = { outcome: "done" | "refused" | "closed"; line: string };
/** What the card says once tapped. With `sending`, it says that until the work itself is confirmed. */
export type Said = { words: string; way: Way; sending?: string; unsent?: string };
type Reaction = { words: string; way: Way; state: "sending" | "said" | "unsent" | "leaving" | "left"; reason?: string | undefined; late?: boolean };

/** How long the tick is readable, then how long the card takes to leave (decision-leave in system.css). */
const readFor = 900, leaveFor = 380;

/** The card answers the owner before the server does. A tap is saved while the tick shows and the card leaves. Getting it
 * saved is the app's job (keepSending): the card comes back only when it was refused, because something changed, with what
 * was typed and the reason. An email or a post says Sending until it is confirmed, from the answer itself or from the
 * conversation's saved record. */
export function useReaction(settled?: Settled) {
  const place = useContext(CardPlaceContext);
  const latest = useRef(place);
  latest.current = place;
  const [reaction, setReaction] = useState<Reaction>();
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const waiting = useRef<Said>(undefined);
  const stop = () => { timers.current.forEach(clearTimeout); timers.current = []; };
  useEffect(() => stop, []);
  const go = (words: string, way: Way) => {
    setReaction({ words, way, state: "leaving" });
    timers.current.push(setTimeout(() => { setReaction(now => ({ words, way, state: "left", ...(now?.late ? { late: true } : {}) })); latest.current.onLeave?.(); }, leaveFor));
  };
  const say = (words: string, way: Way) => {
    stop();
    setReaction({ words, way, state: "said" });
    timers.current.push(setTimeout(() => go(words, way), readFor));
  };
  const finish = (sent: boolean, reason?: string) => {
    const said = waiting.current;
    if (!said) return;
    waiting.current = undefined;
    if (sent) say(said.words, said.way);
    else setReaction({ words: said.unsent ?? "Not sent", way: "no", state: "unsent", reason });
  };
  useEffect(() => {
    if (waiting.current && settled) finish(settled.outcome === "done", settled.line.split(" · ").slice(2).join(" · ") || undefined);
  }, [settled?.line]); // eslint-disable-line react-hooks/exhaustive-deps
  const answer = async (said: Said, send: () => Promise<unknown> | void) => {
    latest.current.onStart?.();
    if (said.sending) { stop(); waiting.current = said; setReaction({ words: said.sending, way: said.way, state: "sending" }); }
    else say(said.words, said.way);
    // Not one of the card's own timers: the owner may be on another page by then.
    const late = setTimeout(() => { setReaction(now => now && { ...now, late: true }); latest.current.onLate?.(); }, lateAfter);
    try {
      const result = await send() as { status?: unknown; reason?: unknown } | undefined;
      if (typeof result?.status === "string") finish(result.status !== "rejected", typeof result.reason === "string" ? result.reason : undefined);
      setReaction(now => now?.late ? { ...now, late: false } : now);
      latest.current.onDone?.();
    } catch (error) {
      stop(); waiting.current = undefined;
      setReaction(undefined);
      latest.current.onReturn?.(error instanceof Error ? error.message : String(error));
      throw error;
    } finally { clearTimeout(late); }
  };
  return { reaction, answer, close: () => reaction && go(reaction.words, reaction.way) };
}

const settledIcon = { done: CheckIcon, refused: XIcon, closed: MinusIcon };

/** Whatever waits on the owner, drawn the same in the conversation, on Home and in Work (docs/owner-requests.md): the
 * employee asks one short question, with the reason under it and its main figure beside it; then what they need to see, two
 * buttons, and a line to write on. Answered in a conversation it folds to one line saying what happened, which opens to
 * the full card. */
export function DecisionCard({ ask, question, sub, figure, figureNote, sign = "asks", yes, links, settled, after, said, controls, children }: {
  ask: string; question: ReactNode; sub?: ReactNode; figure?: string | undefined; figureNote?: ReactNode; sign?: FaceSign;
  /** What follows a yes, when it is not already plain. */
  yes?: ReactNode; links?: ReactNode; settled?: Settled | undefined; after?: ReactNode;
  said?: ReturnType<typeof useReaction>; controls?: ReactNode; children?: ReactNode;
}) {
  const place = useContext(CardPlaceContext), inChat = useConversationEmployee(), nav = useNav();
  const employee = place.employee ?? inChat;
  const reaction = said?.reaction, state = reaction?.state;
  if (settled && (!state || state === "left")) {
    const Mark = settledIcon[settled.outcome];
    return <><CollapsibleRoot className="owner-request owner-settled" data-outcome={settled.outcome}>
      <CollapsibleTrigger className="owner-line">
        <Mark aria-hidden size={14} className="owner-line-mark" /><span className="owner-line-text">{settled.line}</span>
        <ChevronDownIcon aria-hidden size={14} className="owner-line-chevron" />
      </CollapsibleTrigger>
      <CollapsibleContent className="owner-settled-body"><p className="owner-title">{question}</p>{sub && <p>{sub}</p>}{children}</CollapsibleContent>
    </CollapsibleRoot>{after}</>;
  }
  // The whole card is in the colour of who asks, wherever it is, and not of who is chosen on the page around it.
  const style = employee ? { "--emp": resolveLook(employee.id, employee.appearance, nav.family).accent } as CSSProperties : undefined;
  // It stays mounted until the answer is saved, so a card that has to come back still holds what was typed.
  return <>
    <div className="decision-fold" data-state={state} data-way={reaction?.way} hidden={state === "left"} style={style}>
      <section className="decision" aria-label={employee ? employee.name + " " + ask : ask}>
        <div className="decision-body" inert={!!state}>
          {(place.top || place.openChat) && <div className="decision-top">{place.top}
            {place.openChat && <button type="button" className="link" onClick={place.openChat}>Open chat</button>}
            {place.next && <button type="button" className="chip-btn" onClick={place.next}>Next</button>}</div>}
          <div className="decision-head">
            {employee && <EmployeeFace employee={employee} sign={sign} size={50}/>}
            <div className="decision-ask"><b>{question}</b>{sub && <span>{sub}</span>}</div>
            {figure && <div className="decision-figure" data-long={figure.length > 8 || undefined}><b>{figure}</b>{figureNote && <span>{figureNote}</span>}</div>}
          </div>
          {children}
          {yes && <div className="decision-yes"><b>If you say yes</b>{yes}</div>}
          {controls}
          {links && <div className="decision-links">{links}</div>}
        </div>
        {reaction && state !== "left" && <div className="decision-said" role="status">
          {state === "sending" ? <LoaderIcon aria-hidden className="spin"/> : state === "unsent" ? <CircleAlertIcon aria-hidden/>
            : reaction.way === "yes" ? <CheckIcon aria-hidden/> : <XIcon aria-hidden/>}
          <b>{reaction.words}</b>
          {reaction.reason && <span>{reaction.reason}</span>}
          {state === "unsent" && <button type="button" className="btn" onClick={said!.close}>OK</button>}
        </div>}
      </section>
    </div>
    {state === "left" && !place.onLeave && <p className="owner-request owner-line" role="status">
      <CheckIcon aria-hidden size={14} className="owner-line-mark"/><span className="owner-line-text">{reaction!.words}{reaction!.late && ". Still sending it, nothing for you to do."}</span></p>}
  </>;
}

type Approval = NonNullable<ToolCallMessagePartProps["approval"]>;
/** Assistant UI's own answer controls, saved through `respond`: the options, a line to write on, or a form. */
export function DecisionControls({ approval, respond, placeholder, draft }: {
  approval: Approval; respond: (response: OwnerResponse) => Promise<void>; placeholder?: string | undefined; draft?: string | undefined;
}) {
  return <ToolFallback.Approval approval={approval} status={{ type: "requires-action", reason: "tool-calls" }} placeholder={placeholder} draft={draft}
    respondToApproval={(response: ToolResponse) => respond(response as OwnerResponse)} />;
}

/** Yes and Decline with a line for the owner's own words. Words alone decide nothing: they go to the employee. */
export const yesNo = (id: string, yes: string, words = true, no = "Decline"): Approval => ({
  id, ...(words ? { display: "select" as const, allowFreeform: true } : {}),
  options: [{ id: "yes", kind: "allow-once", label: yes }, { id: "no", kind: "reject-once", label: no }],
} as Approval);

/** A decision with a yes and a no, in one tap. `words` alone go to the employee as the reason it was not carried out. */
export const readYesNo = ({ optionId, approved, text }: OwnerResponse) => {
  const note = text?.trim() || undefined;
  return optionId === undefined && note && approved === undefined ? { choice: "words" as const, note } : { choice: optionId === "yes" || (optionId === undefined && approved) ? "yes" as const : "no" as const, note };
};
export const sentTo = (employee?: { name: string }) => ({ words: "Sent to " + (employee?.name ?? "your team"), way: "yes" as const });
export const declined: Said = { words: "Declined", way: "no" };
/** Who is asking: the card's own place on Home and Work, else the conversation's employee. */
export function useAsker() {
  const place = useContext(CardPlaceContext), inChat = useConversationEmployee();
  return place.employee ?? inChat;
}
/** A sentence as a question, such as "Put a sign on the counter?". */
export const asQuestion = (text: string) => text.trim().replace(/[.!?\s]+$/, "") + "?";
