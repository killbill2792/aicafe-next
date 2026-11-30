/** Line icons on a 24 unit grid (Lucide geometry). Decorative unless titled. */
const paths: Record<string, string[]> = {
  menu:["M4 6h16","M4 12h16","M4 18h16"],
  compose:["M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7","M18.4 2.6a2.1 2.1 0 1 1 3 3L12 15l-4 1 1-4Z"],
  search:["M21 21l-4.3-4.3","M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z"],
  home:["M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8","M3 10a2 2 0 0 1 .7-1.5l7-6a2 2 0 0 1 2.6 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
  work:["M12.8 2.2a2 2 0 0 0-1.6 0L2.6 6.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9a1 1 0 0 0 0-1.8Z","M22 17.6l-9.2 4.2a2 2 0 0 1-1.6 0L2 17.6","M22 12.6l-9.2 4.2a2 2 0 0 1-1.6 0L2 12.6"],
  users:["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2","M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z","M22 21v-2a4 4 0 0 0-3-3.9","M16 3.1a4 4 0 0 1 0 7.8"],
  plug:["M12 22v-5","M9 8V2","M15 8V2","M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"],
  sliders:["M20 7h-9","M14 17H5","M17 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z","M7 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"],
  down:["m6 9 6 6 6-6"], right:["m9 18 6-6-6-6"], left:["m15 18-6-6 6-6"],
  x:["M18 6 6 18","m6 6 12 12"],
  up:["m5 12 7-7 7 7","M12 19V5"],
  clip:["m21.4 11-9.2 9.2a6 6 0 0 1-8.5-8.5l8.6-8.6A4 4 0 1 1 18 8.8l-8.6 8.6a2 2 0 0 1-2.8-2.8l8.5-8.5"],
  check:["M20 6 9 17l-5-5"],
  clock:["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z","M12 6v6l4 2"],
  pause:["M10 4H6v16h4z","M18 4h-4v16h4z"],
  play:["M6 3l14 9-14 9V3z"],
  doc:["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M16 13H8","M16 17H8","M10 9H8"],
  copy:["M20 8h-10a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2Z","M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"],
  download:["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4","m7 10 5 5 5-5","M12 15V3"],
  more:["M5 12h.01","M12 12h.01","M19 12h.01"],
  panel:["M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z","M9 3v18"],
  alert:["m21.7 18-8-14a2 2 0 0 0-3.5 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3","M12 9v4","M12 17h.01"],
  refresh:["M3 12a9 9 0 0 1 9-9 9.8 9.8 0 0 1 6.7 2.7L21 8","M21 3v5h-5","M21 12a9 9 0 0 1-9 9 9.8 9.8 0 0 1-6.7-2.7L3 16","M8 16H3v5"],
  ext:["M7 7h10v10","M7 17 17 7"],
  repeat:["m17 2 4 4-4 4","M3 11v-1a4 4 0 0 1 4-4h14","m7 22-4-4 4-4","M21 13v1a4 4 0 0 1-4 4H3"],
  phone:["M17 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2Z","M12 18h.01"],
  userplus:["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2","M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z","M19 8v6","M22 11h-6"],
  arrowleft:["m12 19-7-7 7-7","M19 12H5"],
  lock:["M19 11H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2Z","M7 11V7a5 5 0 0 1 10 0v4"],
  logout:["M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4","m16 17 5-5-5-5","M21 12H9"],
  bell:["M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9","M10.3 21a1.9 1.9 0 0 0 3.4 0"],
  gauge:["M12 14l4-4","M3.3 19a10 10 0 1 1 17.4 0"],
  store:["M3 9l1.5-5h15L21 9","M4 9v11h16V9","M3 9h18","M9 20v-6h6v6"],
  user:["M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2","M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z"],
  sun:["M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z","M12 2v2","M12 20v2","m4.9 4.9 1.4 1.4","m17.7 17.7 1.4 1.4","M2 12h2","M20 12h2","m6.3 17.7-1.4 1.4","m19.1 4.9-1.4 1.4"],
  stop:["M7 7h10v10H7z"],
  at:["M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z","M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"],
  table:["M3 3h18v18H3z","M3 9h18","M3 15h18","M9 3v18"],
  mail:["M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z","m22 6-10 7L2 6"],
  folder:["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"],
  pulse:["M22 12h-4l-3 9L9 3l-3 9H2"],
  mic:["M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z","M19 10v2a7 7 0 0 1-14 0v-2","M12 19v3"],
  volume:["M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5Z","M16 9a5 5 0 0 1 0 6","M19.4 18.4a9 9 0 0 0 0-12.8"],
  quote:["M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z","M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"],
  arrowdown:["M12 5v14","m19 12-7 7-7-7"],
};

export type IconName = keyof typeof paths;

export function Icon({ n, sm, title }: { n: string; sm?: boolean; title?: string }) {
  return (
    <svg className={"i" + (sm ? " sm" : "")} viewBox="0 0 24 24" aria-hidden={title ? undefined : true} role={title ? "img" : undefined} focusable="false">
      {title ? <title>{title}</title> : null}
      {(paths[n] || []).map((d, k) => <path key={k} d={d} />)}
    </svg>
  );
}

export function StatusIcon({ s }: { s: "needs" | "progress" | "routine" | "done" | "paused" }) {
  const c = { needs: "var(--warn)", progress: "var(--accent)", routine: "var(--fg-3)", done: "var(--good)", paused: "var(--fg-3)" }[s];
  const label = { needs: "Needs you", progress: "In progress", routine: "Routine", done: "Done", paused: "Paused" }[s];
  return (
    <svg className="status-ic" viewBox="0 0 16 16" role="img" aria-label={label}>
      {s === "needs" && <><circle cx="8" cy="8" r="7" fill={c} /><path d="M8 4.5v4" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" /><circle cx="8" cy="11.3" r=".95" fill="var(--surface)" /></>}
      {s === "progress" && <><circle cx="8" cy="8" r="6.2" fill="none" stroke={c} strokeWidth="1.6" /><path d="M8 4a4 4 0 0 1 0 8z" fill={c} /></>}
      {s === "routine" && <circle cx="8" cy="8" r="6.2" fill="none" stroke={c} strokeWidth="1.6" strokeDasharray="2.4 2.2" />}
      {s === "done" && <><circle cx="8" cy="8" r="7" fill={c} /><path d="m5 8.2 2 2 4-4.2" fill="none" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></>}
      {s === "paused" && <><circle cx="8" cy="8" r="6.2" fill="none" stroke={c} strokeWidth="1.6" /><path d="M6.5 5.8v4.4M9.5 5.8v4.4" stroke={c} strokeWidth="1.6" strokeLinecap="round" /></>}
    </svg>
  );
}
