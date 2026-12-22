"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { EmployeeSummary } from "../application/workspace-contract";
import { Mark, type AvatarFamily } from "./avatar";
import { Icon } from "./icons";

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
  | { kind: "document"; title: string; byline?: string; markdown: string; plainText?: boolean; expanded?: boolean }
  | { kind: "file"; conversationId: string; artifactId: string; name: string }
  | { kind: "routine"; employeeId: string; routineId: string }
  | { kind: "connection"; id: string };

export type ToastAction = { label: string; run: () => void };

export type Nav = {
  view: View;
  go: (view: View) => void;
  prepareConversation?: (id: string) => void;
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
  if (h.startsWith("google-consent?") || h.startsWith("instagram-consent?")) return { name: "connections" };
  const m = h.match(/^(?:thread-(.+)|employee-([^/]+)(?:\/(.+))?)$/);
  if (m) return m[1] ? { name: "thread", id: decodeURIComponent(m[1]) }
    : { name: "employee", id: decodeURIComponent(m[2]), ...(m[3] ? { section: decodeURIComponent(m[3]) } : {}) };
  if (h === "work" || h === "team" || h === "connections") return { name: h };
  return { name: "home" };
}

/** Employee mark with its stored appearance and the owner's family preference. */
export function EmployeeMark({ employee, size = 28, state, status, halo }: {
  employee: Pick<EmployeeSummary, "id" | "appearance"> & Partial<Pick<EmployeeSummary, "state">>; size?: number; state?: Parameters<typeof Mark>[0]["state"]; status?: boolean; halo?: boolean;
}) {
  const { family } = useNav();
  return <Mark id={employee.id} appearance={employee.appearance} family={family} size={size} state={employee.state === "paused" ? "paused" : state} status={status} halo={halo} />;
}

/* ---------------- ambient light (opening screen) ---------------- */
export function Ambient() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0, h = 0, raf = 0;
    const dpr = Math.min(2, devicePixelRatio || 1);
    type Mote = { x: number; y: number; r: number; v: number; ph: number; sw: number; life: number };
    let motes: Mote[] = [];
    const tint = (): [string, number] => {
      const cs = getComputedStyle(document.documentElement);
      return [cs.getPropertyValue("--mote").trim(), parseFloat(cs.getPropertyValue("--mote-a")) || .3];
    };
    let [rgb, alpha] = tint();
    const spawn = (any: boolean): Mote => ({ x: w * (.15 + Math.random() * .7), y: any ? Math.random() * h * .55 : h * (.42 + Math.random() * .14), r: .5 + Math.random() * 1.3, v: .08 + Math.random() * .22, ph: Math.random() * 6.28, sw: 6 + Math.random() * 14, life: 0 });
    const size = () => {
      const r = c.getBoundingClientRect(); w = r.width; h = r.height;
      c.width = w * dpr; c.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      motes = Array.from({ length: Math.round(Math.min(70, w * h / 11000)) }, () => spawn(true));
    };
    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      for (const m of motes) {
        if (!still) { m.y -= m.v; m.life += 1; if (m.y < -10) Object.assign(m, spawn(false)); }
        const x = m.x + Math.sin(t / 2600 + m.ph) * m.sw;
        const fade = Math.min(1, m.y / (h * .3)) * Math.max(0, Math.min(1, (h * .56 - m.y) / (h * .12)));
        const a = alpha * fade * Math.min(1, m.life / 120 + (still ? 1 : 0)) * (.55 + .45 * Math.sin(t / 900 + m.ph * 3));
        if (a <= .01) continue;
        ctx.beginPath(); ctx.arc(x, m.y, m.r, 0, 6.283); ctx.fillStyle = `rgba(${rgb},${a.toFixed(3)})`; ctx.fill();
      }
      if (!still) raf = requestAnimationFrame(draw);
    };
    size(); raf = requestAnimationFrame(draw);
    const ro = new ResizeObserver(size); ro.observe(c);
    const vis = () => { cancelAnimationFrame(raf); if (!document.hidden) raf = requestAnimationFrame(draw); };
    const retint = () => { [rgb, alpha] = tint(); };
    const mo = new MutationObserver(retint); mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const mq = matchMedia("(prefers-color-scheme: dark)"); mq.addEventListener("change", retint);
    document.addEventListener("visibilitychange", vis);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); mq.removeEventListener("change", retint); document.removeEventListener("visibilitychange", vis); };
  }, []);
  return <div className="ambient" aria-hidden="true"><div className="glow g1" /><div className="glow g2" /><div className="glow g3" /><canvas ref={canvas} /></div>;
}

export function timeGroup(seconds?: number) {
  if (!seconds) return "Earlier";
  const d = new Date(seconds * 1000), now = new Date();
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = (day(now) - day(d)) / 86400000;
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) return "Previous 7 days";
  return "Earlier";
}

export function relativeTime(seconds?: number) {
  if (!seconds) return "";
  const d = new Date(seconds * 1000);
  const group = timeGroup(seconds);
  if (group === "Today") return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (group === "Yesterday") return "Yesterday";
  if (group === "Previous 7 days") return d.toLocaleDateString(undefined, { weekday: "short" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
