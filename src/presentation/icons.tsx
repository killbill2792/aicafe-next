import {
  Activity, ArrowDown, ArrowLeft, ArrowUp, ArrowUpRight, AtSign, Bell, Check, ChevronDown, ChevronLeft, ChevronRight, Clock,
  Copy, Download, Ellipsis, FileText, Folder, Gauge, House, Layers, Lock, LogOut, Mail, Menu, Mic, PanelLeft, Paperclip,
  Pause, Play, Plug, Quote, RefreshCw, Repeat, Search, SlidersHorizontal, Smartphone, Square, SquarePen, Store, Sun, Table,
  TriangleAlert, User, UserPlus, Users, Volume2, X, type LucideIcon,
} from "lucide-react";

/** The app's icon names, drawn by Lucide (the same set Assistant UI's own components use). Decorative unless titled. */
const icons: Record<string, LucideIcon> = {
  menu: Menu, compose: SquarePen, search: Search, home: House, work: Layers, users: Users, plug: Plug, sliders: SlidersHorizontal,
  down: ChevronDown, right: ChevronRight, left: ChevronLeft, x: X, up: ArrowUp, clip: Paperclip, check: Check, clock: Clock,
  pause: Pause, play: Play, doc: FileText, copy: Copy, download: Download, more: Ellipsis, panel: PanelLeft, alert: TriangleAlert,
  refresh: RefreshCw, ext: ArrowUpRight, repeat: Repeat, phone: Smartphone, userplus: UserPlus, arrowleft: ArrowLeft, lock: Lock,
  logout: LogOut, bell: Bell, gauge: Gauge, store: Store, user: User, sun: Sun, stop: Square, at: AtSign, table: Table, mail: Mail,
  folder: Folder, pulse: Activity, mic: Mic, volume: Volume2, quote: Quote, arrowdown: ArrowDown,
};

export function Icon({ n, sm, title }: { n: string; sm?: boolean; title?: string }) {
  const Glyph = icons[n];
  if (!Glyph) return null;
  return (
    <Glyph className={"i" + (sm ? " sm" : "")} aria-hidden={title ? undefined : true} role={title ? "img" : undefined} focusable="false">
      {title ? <title>{title}</title> : null}
    </Glyph>
  );
}

export function StatusIcon({ s }: { s: "needs" | "progress" | "routine" | "chore" | "done" | "paused" }) {
  const c = { needs: "var(--warn)", progress: "var(--accent)", routine: "var(--fg-3)", chore: "var(--fg-3)", done: "var(--good)", paused: "var(--fg-3)" }[s];
  const label = { needs: "Needs you", progress: "In progress", routine: "Routine", chore: "Chore", done: "Done", paused: "Paused" }[s];
  return (
    <svg className="status-ic" viewBox="0 0 16 16" role="img" aria-label={label}>
      {s === "needs" && <><circle cx="8" cy="8" r="7" fill={c} /><path d="M8 4.5v4" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" /><circle cx="8" cy="11.3" r=".95" fill="var(--surface)" /></>}
      {s === "progress" && <><circle cx="8" cy="8" r="6.2" fill="none" stroke={c} strokeWidth="1.6" /><path d="M8 4a4 4 0 0 1 0 8z" fill={c} /></>}
      {s === "routine" && <circle cx="8" cy="8" r="6.2" fill="none" stroke={c} strokeWidth="1.6" strokeDasharray="2.4 2.2" />}
      {s === "chore" && <circle cx="8" cy="8" r="6.2" fill="none" stroke={c} strokeWidth="1.6" />}
      {s === "done" && <><circle cx="8" cy="8" r="7" fill={c} /><path d="m5 8.2 2 2 4-4.2" fill="none" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></>}
      {s === "paused" && <><circle cx="8" cy="8" r="6.2" fill="none" stroke={c} strokeWidth="1.6" /><path d="M6.5 5.8v4.4M9.5 5.8v4.4" stroke={c} strokeWidth="1.6" strokeLinecap="round" /></>}
    </svg>
  );
}
