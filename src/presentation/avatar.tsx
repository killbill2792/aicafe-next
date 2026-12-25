"use client";

import type { CSSProperties, ReactNode } from "react";

/**
 * Employee identity marks. Every kind follows the same grammar: one solid
 * silhouette, a two-mark face, a glazed finish and behaviour states. Kinds
 * are drawn on a 64 unit grid so new ones can be added without other changes.
 */
export type AvatarState = "idle" | "thinking" | "working" | "needs" | "done" | "paused";
export type Appearance = { kind?: string; color?: string | null };
type EyeStyle = "dot" | "pill" | "oval" | "arc" | "wink";
export type AvatarKind = {
  family: "pantry" | "ceramic";
  label: string;
  color: string;
  accent: string;
  eye: string;
  eyes: EyeStyle;
  e: [[number, number], [number, number]];
  sp?: number[];
  sil: (fill: string) => ReactNode;
  det: (fill: string) => ReactNode;
};

const DARK_EYE = "#2E1A0C";
export const avatarKinds: Record<string, AvatarKind> = {
  /* Bakery & café */
  bean: { sp: [21,15,4.5,2.2,-38], family: "pantry", label: "Coffee bean", color: "#5B3726", accent: "#5B3726", eye: "#FFFFFF", eyes: "pill", e: [[24, 28], [40, 34]],
    sil: (f: string) => (<ellipse cx="32" cy="32" rx="20" ry="26.5" fill={f} transform="rotate(28 32 32)" />),
    det: () => (<path d="M46 10C35 19 43 30 32 38S24 50 18 54" stroke="rgba(0,0,0,.28)" strokeWidth="3.4" fill="none" strokeLinecap="round" />) },
  croissant: { sp: [22,17,5.5,2,-18], family: "pantry", label: "Croissant", color: "#E8902F", accent: "#B8621A", eye: DARK_EYE, eyes: "dot", e: [[26, 23], [38, 23]],
    sil: (f: string) => (<path d="M5 43C3 26 16 11 32 11S61 26 59 43C54 37 47 33.5 40.5 34.5C38.5 28 25.5 28 23.5 34.5C17 33.5 10 37 5 43Z" fill={f} />),
    det: () => (<path d="M19 16Q21.5 26 23.5 34.5M32 11.5V29M45 16Q42.5 26 40.5 34.5" stroke="rgba(0,0,0,.17)" strokeWidth="2.8" fill="none" strokeLinecap="round" />) },
  waffle: { sp: [17,15,4.5,2,-22], family: "pantry", label: "Waffle", color: "#F2B544", accent: "#A86A0C", eye: DARK_EYE, eyes: "dot", e: [[25, 33], [39, 33]],
    sil: (f: string) => (<rect x="7" y="7" width="50" height="50" rx="14" fill={f} transform="rotate(-8 32 32)" />),
    det: () => (<g transform="rotate(-8 32 32)" stroke="rgba(0,0,0,.14)" strokeWidth="3.4" strokeLinecap="round"><path d="M17.5 11v42M32 11v42M46.5 11v42M11 21h42M11 45h42" /></g>) },
  toast: { sp: [21,11,6,2,-8], family: "pantry", label: "Toast", color: "#C98543", accent: "#9A5A22", eye: DARK_EYE, eyes: "oval", e: [[26, 34], [38, 34]],
    sil: (f: string) => (<path d="M12 27C5 25 6 12 15 10C21 5 43 5 49 10C58 12 59 25 52 27V52A5 5 0 0 1 47 57H17A5 5 0 0 1 12 52Z" fill={f} />),
    det: () => (<path d="M17 28C12 26 12.5 16.5 19 15C24 11 40 11 45 15C51.5 16.5 52 26 47 28V50A3 3 0 0 1 44 53H20A3 3 0 0 1 17 50Z" fill="rgba(255,255,255,.45)" />) },
  bagel: { sp: [17,14,5.5,2.2,-38], family: "pantry", label: "Bagel", color: "#CE9152", accent: "#8E5A26", eye: DARK_EYE, eyes: "dot", e: [[25, 18], [39, 18]],
    sil: (f: string) => (<path d="M32 6a26 26 0 1 1 0 52a26 26 0 1 1 0-52Zm0 20a7.5 7 0 1 0 0 14a7.5 7 0 1 0 0-14Z" fill={f} fillRule="evenodd" />),
    det: () => (<g fill="rgba(255,248,230,.85)"><ellipse cx="14" cy="34" rx="1.3" ry="2.5" transform="rotate(30 14 34)" /><ellipse cx="48" cy="44" rx="1.3" ry="2.5" transform="rotate(-40 48 44)" /><ellipse cx="22" cy="50" rx="1.3" ry="2.5" transform="rotate(70 22 50)" /><ellipse cx="51" cy="28" rx="1.3" ry="2.5" transform="rotate(10 51 28)" /><ellipse cx="36" cy="51" rx="1.3" ry="2.5" transform="rotate(-70 36 51)" /></g>) },
  donut: { sp: [18,13,5.5,2.2,-38], family: "pantry", label: "Doughnut", color: "#F2679C", accent: "#C93B76", eye: "#FFFFFF", eyes: "wink", e: [[25, 19], [39, 19]],
    sil: (f: string) => (<path d="M32 5a27 27 0 1 1 0 54a27 27 0 1 1 0-54Zm0 21a7 6.5 0 1 0 0 13a7 6.5 0 1 0 0-13Z" fill={f.startsWith("url(") ? f : "#E3AD72"} fillRule="evenodd" />),
    det: (c: string) => (<g><path d="M32 9c9 0 17 5 20.5 12.5c1.5 3 4 4 4 7.5c0 3-2.5 3.5-2 7c.5 4-3.5 6-6 8c-3 2.5-2 6-6 6.5c-3.5.5-5-2-10.5-2s-7 2.5-10.5 2c-4-.5-3-4-6-6.5c-2.5-2-6.5-4-6-8c.5-3.5-2-4-2-7c0-3.5 2.5-4.5 4-7.5C15 14 23 9 32 9Zm0 17a6.5 6 0 1 0 0 12a6.5 6 0 1 0 0-12Z" fill={c} fillRule="evenodd" /><g fill="#fff" opacity=".9"><rect x="14" y="30" width="5" height="1.8" rx=".9" transform="rotate(40 16 31)" /><rect x="45" y="29" width="5" height="1.8" rx=".9" transform="rotate(-30 47 30)" /><rect x="22" y="42" width="5" height="1.8" rx=".9" transform="rotate(-60 24 43)" /><rect x="40" y="42" width="5" height="1.8" rx=".9" transform="rotate(20 42 43)" /></g></g>) },
  macaron: { sp: [19,19,7,2.2,-6], family: "pantry", label: "Macaron", color: "#8CC56A", accent: "#4C8A2A", eye: "#1E3A12", eyes: "dot", e: [[25, 23], [39, 23]],
    sil: (f: string) => (<rect x="7" y="13" width="50" height="38" rx="18" fill={f} />),
    det: () => (<g><rect x="8" y="30" width="48" height="5.5" rx="2.7" fill="rgba(255,255,255,.8)" /><path d="M11 29.5h42M11 36.5h42" stroke="rgba(0,0,0,.12)" strokeWidth="2" strokeDasharray="2.5 2" /></g>) },
  strawberry: { sp: [19,27,2.6,4.6,22], family: "pantry", label: "Strawberry", color: "#E5484D", accent: "#C9353A", eye: "#FFFFFF", eyes: "oval", e: [[25, 33], [39, 33]],
    sil: (f: string) => (<path d="M32 59C15 51 8 37 10 27C12 18.5 21 15.5 32 18.5C43 15.5 52 18.5 54 27C56 37 49 51 32 59Z" fill={f} />),
    det: () => (<g><path d="M32 20C27 14 20 13 16 15C21 16 24 19 26 21C22 21 19 23 18 26C23 24 28 23 32 23C36 23 41 24 46 26C45 23 42 21 38 21C40 19 43 16 48 15C44 13 37 14 32 20Z" fill="#3E9B4C" /><g fill="rgba(255,236,170,.9)"><ellipse cx="19" cy="40" rx=".9" ry="1.6" /><ellipse cx="45" cy="40" rx=".9" ry="1.6" /><ellipse cx="32" cy="48" rx=".9" ry="1.6" /><ellipse cx="25" cy="49" rx=".9" ry="1.6" /><ellipse cx="39" cy="49" rx=".9" ry="1.6" /><ellipse cx="32" cy="41" rx=".9" ry="1.6" /></g></g>) },
  /* Ceramics */
  cup: { family: "ceramic", label: "Espresso cup", color: "#7C5CFF", accent: "#7C5CFF", eye: "#FFFFFF", eyes: "oval", e: [[25, 34], [37, 34]],
    sil: (f: string) => (<path d="M12 21H48V36A18 16 0 0 1 12 36Z" fill={f} stroke={f} strokeWidth="3" strokeLinejoin="round" />),
    det: (c: string) => (<g><ellipse cx="30" cy="55" rx="26" ry="4.5" fill={c} opacity=".5" /><path d="M48 25a8.5 8.5 0 0 1 0 15" stroke={c} strokeWidth="5" fill="none" strokeLinecap="round" /><rect x="17" y="24" width="4" height="14" rx="2" fill="#fff" opacity=".45" /></g>) },
  tumbler: { family: "ceramic", label: "Tumbler", color: "#0FA47F", accent: "#0B8A6A", eye: "#FFFFFF", eyes: "dot", e: [[28, 33], [38, 33]],
    sil: (f: string) => (<path d="M16 8H48L43 57H21Z" fill={f} stroke={f} strokeWidth="6" strokeLinejoin="round" />),
    det: () => (<g><path d="M16 17H48" stroke="rgba(0,0,0,.15)" strokeWidth="2.5" /><rect x="21" y="23" width="4" height="22" rx="2" fill="#fff" opacity=".45" /></g>) },
  carafe: { family: "ceramic", label: "Pour-over carafe", color: "#FF8A1F", accent: "#D46A0A", eye: "#FFFFFF", eyes: "pill", e: [[27, 44], [38, 44]],
    sil: (f: string) => (<path d="M26 4H38V16C51 22 53 40 49 50C46 57 40 59 32 59S18 57 15 50C11 40 13 22 26 16Z" fill={f} />),
    det: () => (<g><path d="M21 33H43" stroke="rgba(0,0,0,.16)" strokeWidth="2.5" strokeLinecap="round" /><rect x="19" y="36" width="4" height="13" rx="2" fill="#fff" opacity=".45" /></g>) },
  mug: { family: "ceramic", label: "Mug", color: "#2F7BFF", accent: "#2F7BFF", eye: "#FFFFFF", eyes: "oval", e: [[23.5, 33], [34.5, 33]],
    sil: (f: string) => (<rect x="9" y="12" width="36" height="44" rx="12" fill={f} />),
    det: (c: string) => (<g><path d="M44 23h4a8.5 8.5 0 0 1 0 17h-4" stroke={c} strokeWidth="5" fill="none" /><rect x="14" y="18" width="4" height="24" rx="2" fill="#fff" opacity=".45" /></g>) },
  jar: { family: "ceramic", label: "Storage jar", color: "#F0398F", accent: "#D42A78", eye: "#FFFFFF", eyes: "wink", e: [[26, 37], [39, 37]],
    sil: (f: string) => (<rect x="10" y="15" width="44" height="44" rx="15" fill={f} />),
    det: (c: string) => (<g><rect x="16" y="5" width="32" height="11" rx="4.5" fill={c} /><rect x="16" y="5" width="32" height="11" rx="4.5" fill="rgba(0,0,0,.2)" /><rect x="16" y="22" width="4" height="22" rx="2" fill="#fff" opacity=".45" /></g>) },
};

export const avatarFamilies = { pantry: "Bakery & café", ceramic: "Ceramics" } as const;
export type AvatarFamily = keyof typeof avatarFamilies;
export const customColours = ["#5B3726", "#E8902F", "#F2B544", "#E5484D", "#F2679C", "#8CC56A", "#7C5CFF", "#2F7BFF", "#12A5C9", "#1A1A1A"];

function hash(value: string) {
  let h = 2166136261;
  for (const ch of value) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** The kind shown before an owner chooses one: a stable pick within the family. */
export function defaultKind(employeeId: string, family: AvatarFamily = "pantry") {
  const kinds = Object.keys(avatarKinds).filter((k) => avatarKinds[k].family === family);
  return kinds[hash(employeeId) % kinds.length];
}

export function resolveLook(employeeId: string, appearance: Appearance | undefined, family: AvatarFamily = "pantry") {
  const kindId = appearance?.kind && avatarKinds[appearance.kind] ? appearance.kind : defaultKind(employeeId, family);
  const kind = avatarKinds[kindId];
  return { kindId, kind, fill: appearance?.color || kind.color, accent: appearance?.color || kind.accent, custom: !!appearance?.color };
}

function eyesSvg(style: EyeStyle, [x1, y1]: number[], [x2, y2]: number[], col: string, r = 3.6) {
  if (style === "arc") return <path d={`M${x1 - r} ${y1 + 1.4}q${r} ${-r * 1.5} ${r * 2} 0M${x2 - r} ${y2 + 1.4}q${r} ${-r * 1.5} ${r * 2} 0`} fill="none" stroke={col} strokeWidth={r * .95} strokeLinecap="round" />;
  if (style === "pill") return <g fill={col}><rect x={x1 - r * .75} y={y1 - r * 1.7} width={r * 1.5} height={r * 3.4} rx={r * .75} transform={`rotate(-20 ${x1} ${y1})`} /><rect x={x2 - r * .75} y={y2 - r * 1.7} width={r * 1.5} height={r * 3.4} rx={r * .75} transform={`rotate(-20 ${x2} ${y2})`} /></g>;
  if (style === "oval") return <g fill={col}><ellipse cx={x1} cy={y1} rx={r * .78} ry={r * 1.25} /><ellipse cx={x2} cy={y2} rx={r * .78} ry={r * 1.25} /></g>;
  if (style === "wink") return <g><circle cx={x1} cy={y1} r={r} fill={col} /><path d={`M${x2 - r} ${y2}h${r * 2}`} stroke={col} strokeWidth={r} strokeLinecap="round" /></g>;
  return <g fill={col}><circle cx={x1} cy={y1} r={r} /><circle cx={x2} cy={y2} r={r} /></g>;
}

function eyeSet(k: AvatarKind) {
  const [[x1, y1], [x2, y2]] = k.e; const r = 3.6, col = k.eye, dark = col !== "#FFFFFF";
  const shine = dark && (k.eyes === "dot" || k.eyes === "oval")
    ? <g fill="#fff" opacity=".9"><circle cx={x1 + 1.1} cy={y1 - 1.2} r="1" /><circle cx={x2 + 1.1} cy={y2 - 1.2} r="1" /></g> : null;
  return (
    <g className="eyes">
      <g className="e-open">{eyesSvg(k.eyes, k.e[0], k.e[1], col)}{shine}</g>
      <g className="e-happy"><path d={`M${x1 - r} ${y1 + 1.6}q${r} ${-r * 1.6} ${r * 2} 0M${x2 - r} ${y2 + 1.6}q${r} ${-r * 1.6} ${r * 2} 0`} fill="none" stroke={col} strokeWidth={r * .95} strokeLinecap="round" /></g>
      <g className="e-closed"><path d={`M${x1 - r} ${y1 + 1}q${r} ${r * .9} ${r * 2} 0M${x2 - r} ${y2 + 1}q${r} ${r * .9} ${r * 2} 0`} fill="none" stroke={col} strokeWidth={r * .85} strokeLinecap="round" /></g>
    </g>
  );
}

/** Shared gradients for every mark. Render once near the root. */
export function AvatarDefs() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="mk-gloss" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".62" /><stop offset=".22" stopColor="#fff" stopOpacity=".26" /><stop offset=".48" stopColor="#fff" stopOpacity="0" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
        <radialGradient id="mk-shade" cx=".42" cy=".3" r=".85"><stop offset=".5" stopColor="#000" stopOpacity="0" /><stop offset=".85" stopColor="#000" stopOpacity=".16" /><stop offset="1" stopColor="#000" stopOpacity=".32" /></radialGradient>
      </defs>
    </svg>
  );
}

/** A mouth for the moment an employee speaks: the hole of a ring, or just under the eyes. */
function mouth(k: AvatarKind, kindId: string) {
  const ring = kindId === "donut" || kindId === "bagel", [[x1, y1], [x2, y2]] = k.e;
  return <ellipse className="mouth" cx={ring ? 32 : (x1 + x2) / 2} cy={ring ? 32.8 : Math.max(y1, y2) + 9} rx={ring ? 6.6 : 3} ry={ring ? 6 : 2.7} fill={ring ? DARK_EYE : k.eye} />;
}

export function Mark({ id, appearance, family, size = 28, state = "idle", status, halo, speaks }: {
  id: string; appearance?: Appearance; family?: AvatarFamily; size?: number; state?: AvatarState; status?: boolean; halo?: boolean; speaks?: boolean;
}) {
  const { kindId, kind: k, fill, accent } = resolveLook(id, appearance, family);
  const delay = (hash(id) % 40) / 10;
  const style = { width: size, height: size, "--hue": accent, "--blink-delay": `-${delay}s` } as CSSProperties;
  return (
    <span className={"mark" + (halo ? " halo" : "") + (size >= 44 ? " lively" : "")} data-state={state} style={style} aria-hidden="true">
      <svg viewBox="0 0 64 64">
        <g className="mk-body">
          {k.sil(fill)}{k.det(fill)}{k.sil("url(#mk-shade)")}{k.sil("url(#mk-gloss)")}
          {k.sp && (
            <g className="glint">
              <ellipse cx={k.sp[0]} cy={k.sp[1]} rx={k.sp[2]} ry={k.sp[3]} transform={`rotate(${k.sp[4]} ${k.sp[0]} ${k.sp[1]})`} fill="#fff" opacity=".78" />
              <circle cx={k.sp[0] + k.sp[2] + 2.4} cy={k.sp[1] + (k.sp[4] < 0 ? -1.6 : 1.6)} r="1.15" fill="#fff" opacity=".7" />
            </g>
          )}
          {eyeSet(k)}{speaks && mouth(k, kindId)}
        </g>
      </svg>
      {status ? <i className={"st " + state} /> : null}
    </span>
  );
}
