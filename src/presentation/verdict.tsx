"use client";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useAuiState } from "@assistant-ui/react";
import type { VerdictProps } from "../application/generative-ui";
import type { EmployeeSummary } from "../application/workspace-contract";
import { useConversationEmployee } from "./conversation-runtime";
import { EmployeeMark } from "./ui";

export type FaceSign = VerdictProps["status"] | "asks";
const signs: Record<FaceSign, string> = {
  good: "M5 9.2l2.7 2.7 5.3-5.6", unsure: "M9 4.6v5.2M9 12.9v.1", problem: "M9 4.6v5.2M9 12.9v.1",
  asks: "M6.8 7.1a2.2 2.2 0 1 1 3.2 2c-.7.4-1 .8-1 1.6M9 13.3v.1",
};

/** The employee, with a small mark for what they bring: good news, something unsure, a problem, or a question. */
export function EmployeeFace({ employee, sign, size = 52 }: { employee: EmployeeSummary; sign: FaceSign; size?: number }) {
  return <span className="face" data-sign={sign}>
    <EmployeeMark employee={employee} size={size} state={sign === "good" ? "done" : "idle"} speaks />
    <svg className="face-sign" viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="9"/><path d={signs[sign]}/></svg>
  </span>;
}

// Answers that already spoke on this visit. One employee speaks at a time, and never to an empty screen.
const spoken = new Set<string>();
const speech = 2500;

/** The employee says a new answer once, while the owner is looking at it: not off screen or in another tab, not again
 * after a scroll, and not once the owner has asked something else. Then nothing on the page moves. */
function SpeaksOnce({ target }: { target: RefObject<HTMLElement | null> }) {
  const id = useAuiState(s => s.message.id);
  const newest = useAuiState(s => s.message.isLast);
  useEffect(() => {
    const element = target.current;
    if (!element || !newest || spoken.has(id)) return;
    let inView = false, timer: ReturnType<typeof setTimeout> | undefined;
    const quiet = () => { clearTimeout(timer); timer = undefined; element.classList.remove("speaking"); };
    const look = () => {
      if (document.visibilityState !== "visible") return quiet();
      if (!inView || spoken.has(id)) return;
      spoken.add(id);
      element.classList.add("speaking");
      timer = setTimeout(quiet, speech);
    };
    const observer = new IntersectionObserver(entries => { inView = entries.at(-1)!.intersectionRatio >= .6; look(); }, { threshold: .6 });
    observer.observe(element);
    document.addEventListener("visibilitychange", look);
    return () => { observer.disconnect(); document.removeEventListener("visibilitychange", look); quiet(); };
  }, [id, newest, target]);
  return null;
}

/** An employee's answer as they would say it: their face, the answer, its figure, and what is missing or wrong. */
export function Verdict({ status = "good", says, about, figure, figureNote, catch: catches }: Partial<VerdictProps>) {
  const employee = useConversationEmployee();
  const element = useRef<HTMLDivElement>(null);
  // The figure is said once: the card below that holds only this figure again adds reading and nothing else. One with a
  // change of its own stays, and so does a small count, which can be equal by chance.
  useLayoutEffect(() => {
    const amount = (text?: string | null) => text?.trim().replace(/\.00$/, "").toLowerCase();
    const telling = (figure?.match(/\d/g)?.length ?? 0) > 2;
    element.current?.closest("[data-gf-spec],[data-aui=root]")?.querySelectorAll<HTMLElement>("[data-aui=fact]").forEach(fact => {
      fact.hidden = telling && !fact.querySelector("[data-aui=fact-delta]") && amount(fact.querySelector("[data-aui=fact-value]")?.firstChild?.textContent) === amount(figure);
    });
  });
  if (!says) return null;
  return <div className="verdict" data-status={status} ref={element}>
    {employee && <><EmployeeFace employee={employee} sign={status}/><SpeaksOnce target={element}/></>}
    <div className="verdict-body">
      <div className="verdict-line">
        <div className="verdict-says"><b>{says}</b>{about && <span>{about}</span>}</div>
        {figure && <div className="verdict-figure" data-long={figure.length > 8 || undefined}><b>{figure}</b>{figureNote && <span>{figureNote}</span>}</div>}
      </div>
      {catches && <div className="verdict-catch"><b>{catches.title}</b><span>{catches.detail}</span></div>}
    </div>
  </div>;
}
