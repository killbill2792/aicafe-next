"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { AlertDialog } from "radix-ui";
import type { EmployeeSummary } from "../application/workspace-contract";
import { Mark, type AvatarFamily } from "./avatar";
import { deviceWords, deviceZone, localClock } from "../application/cafe-clock";
import { Icon } from "./icons";
import type { Answer } from "./managed-conversation-adapter";

export type View =
  | { name: "home"; employee?: string }
  | { name: "thread"; id: string }
  | { name: "work" }
  | { name: "team" }
  /** `section` is a screen inside the profile, such as "routines" or a responsibility's ID. */
  | { name: "employee"; id: string; section?: string }
  | { name: "connections" };

export type Panel =
  | { kind: "computer"; conversationId: string; expanded?: boolean; take?: number }
  | { kind: "document"; title: string; byline?: string; markdown: string; plainText?: boolean; readOnly?: boolean; expanded?: boolean }
  /** A draft the owner and an employee revise together. `id` is the draft's own, the same for every version. */
  | { kind: "draft"; id: string; title: string; byline?: string; expanded?: boolean }
  | { kind: "file"; conversationId: string; artifactId: string; name: string }
  | { kind: "routine"; employeeId: string; routineId: string }
  | { kind: "connection"; id: string };

export type ToastAction = { label: string; run: () => void };

export type Nav = {
  view: View;
  go: (view: View) => void;
  prepareConversation?: (id: string) => void;
  /** The first answer of a chat started here, for when that chat opens. */
  carryConversation?: (id: string, answer: Answer) => void;
  panel: Panel | null;
  openPanel: (panel: Panel | null) => void;
  /** A short notice; with an action it stays longer and offers one button, such as opening a waiting question. */
  toast: (message: string, action?: ToastAction) => void;
  openSettings: () => void;
  openSearch: () => void;
  family: AvatarFamily;
};
export const NavContext = createContext<Nav | null>(null);
export function useNav() {
  const nav = useContext(NavContext);
  if (!nav) throw new Error("Navigation is unavailable outside the shell.");
  return nav;
}

export function viewToHash(view: View) {
  switch (view.name) {
    case "thread": return "thread-" + view.id;
    case "employee": return "employee-" + view.id + (view.section ? "/" + view.section : "");
    case "home": return "home";
    default: return view.name;
  }
}
export function hashToView(hash: string): View {
  const h = hash.replace(/^#/, "");
  if (h.startsWith("google-consent?") || h.startsWith("social-consent?") || h.startsWith("square-consent?")) return { name: "connections" };
  const m = h.match(/^(?:thread-(.+)|employee-([^/]+)(?:\/(.+))?)$/);
  if (m) return m[1] ? { name: "thread", id: decodeURIComponent(m[1]) }
    : { name: "employee", id: decodeURIComponent(m[2]), ...(m[3] ? { section: decodeURIComponent(m[3]) } : {}) };
  if (h === "work" || h === "team" || h === "connections") return { name: h };
  return { name: "home" };
}

/** Employee mark with its stored appearance and the owner's family preference. */
export function EmployeeMark({ employee, size = 28, state, status, halo, speaks }: {
  employee: Pick<EmployeeSummary, "id" | "appearance"> & Partial<Pick<EmployeeSummary, "state">>; size?: number; state?: Parameters<typeof Mark>[0]["state"]; status?: boolean; halo?: boolean; speaks?: boolean;
}) {
  const { family } = useNav();
  return <Mark id={employee.id} appearance={employee.appearance} family={family} size={size} state={employee.state === "paused" ? "paused" : state} status={status} halo={halo} speaks={speaks} />;
}

/* ---------------- ambient light (opening screen) ---------------- */
export function Ambient() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    // Drawn once per size and theme, never as a running film: an open Home costs the phone nothing.
    const draw = () => {
      const { width: w, height: h } = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
      const cs = getComputedStyle(document.documentElement), rgb = cs.getPropertyValue("--mote").trim(), alpha = parseFloat(cs.getPropertyValue("--mote-a")) || .3;
      c.width = w * dpr; c.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (let n = Math.round(Math.min(70, w * h / 11000)); n > 0; n--) {
        const x = w * (.15 + Math.random() * .7), y = Math.random() * h * .55;
        const fade = Math.min(1, y / (h * .3)) * Math.max(0, Math.min(1, (h * .56 - y) / (h * .12)));
        ctx.beginPath(); ctx.arc(x, y, .5 + Math.random() * 1.3, 0, 6.283); ctx.fillStyle = `rgba(${rgb},${(alpha * fade * (.3 + .7 * Math.random())).toFixed(3)})`; ctx.fill();
      }
    };
    const ro = new ResizeObserver(draw); ro.observe(c);
    const mo = new MutationObserver(draw); mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const mq = matchMedia("(prefers-color-scheme: dark)"); mq.addEventListener("change", draw);
    return () => { ro.disconnect(); mo.disconnect(); mq.removeEventListener("change", draw); };
  }, []);
  return <div className="ambient" aria-hidden="true"><div className="glow g1" /><div className="glow g2" /><div className="glow g3" /><canvas ref={canvas} /></div>;
}

export function timeGroup(seconds?: number) {
  if (!seconds) return "Earlier";
  const day = (at: number) => Date.parse(localClock(at, deviceZone()).today);
  const diff = (day(Date.now()) - day(seconds * 1000)) / 86400000;
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) return "Previous 7 days";
  return "Earlier";
}

/** How long ago for the person reading, on their own device: a time today, then "Yesterday", a weekday or a date. */
export function relativeTime(seconds?: number) {
  if (!seconds) return "";
  const at = seconds * 1000, group = timeGroup(seconds);
  if (group === "Today") return deviceWords(at, { hour: "numeric", minute: "2-digit" });
  if (group === "Yesterday") return "Yesterday";
  if (group === "Previous 7 days") return deviceWords(at, { weekday: "short" });
  return deviceWords(at, { day: "numeric", month: "short" });
}

/** The one question before something is taken away: a connection, a person, a note, a conversation. Give it the button that
 * asks, or `open` when something else does. */
export function AreYouSure({ question, children, action, keep = "Cancel", onYes, button, open, onOpenChange }: {
  question: string; children: React.ReactNode; action: string; keep?: string; onYes: () => void;
  button?: React.ReactElement; open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  return <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
    {button && <AlertDialog.Trigger asChild>{button}</AlertDialog.Trigger>}
    <AlertDialog.Portal>
      <AlertDialog.Overlay className="scrim" />
      <AlertDialog.Content className="modal small">
        <AlertDialog.Title className="h">{question}</AlertDialog.Title>
        <AlertDialog.Description>{children}</AlertDialog.Description>
        <div className="btnrow"><AlertDialog.Cancel asChild><button className="btn">{keep}</button></AlertDialog.Cancel>
          <AlertDialog.Action asChild><button className="btn danger" onClick={onYes}>{action}</button></AlertDialog.Action></div>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>;
}
