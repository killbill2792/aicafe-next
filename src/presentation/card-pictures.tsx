import {
  Bike, Calculator, CalendarDays, CalendarRange, Camera, ChartColumn, ClipboardCheck, Clock, Coffee, Coins, CreditCard, Croissant,
  CupSoda, FileClock, FolderOpen, Gauge, Gift, GraduationCap, HandCoins, Handshake, Hourglass, Landmark, ListX, MapPin, Milk,
  PartyPopper, Percent, PhoneCall, Plane, QrCode, Receipt, Scale, ScrollText, Sparkles, SquarePen, Star, Store, Sunrise, Timer,
  Trash2, TrendingUp, UserSearch, Users, Video, Wallet, Wrench, type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

/**
 * Example pictures for responsibilities: a small drawing of what the owner gets from each one, in the café's own colours
 * (the employee's colour, the surface and line colours of the theme), never a photo. Display only.
 */
type Kind = "post" | "carousel" | "story" | "reply" | "listing" | "tent" | "checklist" | "chart" | "figure" | "order"
  | "bill" | "calendar" | "message" | "schedule" | "page" | "score";
type Picture = { kind: Kind; glyph: LucideIcon; text?: string[] };

const pictures: Record<string, Picture> = {
  // Alex
  "AICAFE:google-review-replies": { kind: "reply", glyph: Star },
  "AICAFE:google-listing": { kind: "listing", glyph: MapPin },
  "AICAFE:more-google-reviews": { kind: "tent", glyph: QrCode },
  "AICAFE:feature-of-the-week": { kind: "post", glyph: Coffee },
  "AICAFE:swipe-through-post": { kind: "carousel", glyph: Croissant },
  "AICAFE:todays-special-story": { kind: "story", glyph: Sparkles },
  "AICAFE:offer-post": { kind: "post", glyph: Gift },
  "AICAFE:guest-photo-repost": { kind: "post", glyph: Camera },
  "AICAFE:meet-the-team": { kind: "post", glyph: Users },
  "AICAFE:neighbor-collab": { kind: "post", glyph: Handshake },
  "AICAFE:short-staff-videos": { kind: "story", glyph: Video },
  "AICAFE:neighbors-events": { kind: "calendar", glyph: PartyPopper },
  "AICAFE:slow-hour-offer": { kind: "chart", glyph: Clock },
  "AICAFE:seasonal-drink": { kind: "post", glyph: CupSoda },
  // Leo
  "AICAFE:sales-tax-set-aside": { kind: "figure", glyph: Landmark, text: ["$"] },
  "AICAFE:tax-dates": { kind: "calendar", glyph: CalendarDays },
  "AICAFE:tip-tax-credit": { kind: "figure", glyph: HandCoins, text: ["$"] },
  "AICAFE:small-price-check": { kind: "order", glyph: Percent, text: ["+", "+", "+"] },
  "AICAFE:bills-ahead": { kind: "chart", glyph: Wallet },
  "AICAFE:card-fees": { kind: "bill", glyph: CreditCard },
  "AICAFE:delivery-refunds": { kind: "checklist", glyph: Bike },
  "AICAFE:accountant-pack": { kind: "page", glyph: FolderOpen },
  // Maya
  "AICAFE:pastry-order": { kind: "order", glyph: Croissant, text: ["×", "×", "×"] },
  "AICAFE:supplies-order": { kind: "order", glyph: Milk, text: ["×", "×", "×"] },
  "AICAFE:leftovers-count": { kind: "message", glyph: Trash2 },
  "AICAFE:supplier-bill-check": { kind: "bill", glyph: Receipt },
  "AICAFE:better-supplier-prices": { kind: "order", glyph: Scale, text: ["−", "−", "−"] },
  "AICAFE:items-to-drop": { kind: "chart", glyph: ListX },
  "AICAFE:cost-per-drink": { kind: "figure", glyph: Calculator, text: ["$"] },
  "AICAFE:equipment-care": { kind: "checklist", glyph: Wrench },
  "AICAFE:inspection-ready": { kind: "checklist", glyph: ClipboardCheck },
  // Olivia
  "AICAFE:time-card-check": { kind: "schedule", glyph: Timer },
  "AICAFE:breaks-overtime": { kind: "schedule", glyph: Hourglass },
  "AICAFE:minimum-wage": { kind: "page", glyph: ScrollText },
  "AICAFE:tip-split": { kind: "chart", glyph: Coins },
  "AICAFE:call-out-cover": { kind: "message", glyph: PhoneCall },
  "AICAFE:schedule-draft": { kind: "schedule", glyph: CalendarRange },
  "AICAFE:new-hire-plan": { kind: "calendar", glyph: GraduationCap },
  "AICAFE:hiring-help": { kind: "page", glyph: UserSearch },
  // Luna
  "AICAFE:weekly-scorecard": { kind: "score", glyph: Gauge },
  "AICAFE:responsibility-check-up": { kind: "checklist", glyph: ChartColumn },
  "AICAFE:hours-worth-it": { kind: "chart", glyph: Sunrise },
  "AICAFE:holidays-events": { kind: "calendar", glyph: Store },
  "AICAFE:day-off": { kind: "message", glyph: Plane },
  "AICAFE:paperwork-dates": { kind: "calendar", glyph: FileClock },
  // What AI Cafe already has employees do
  "AICAFE:daily-sales": { kind: "chart", glyph: TrendingUp },
  "AICAFE:cash-voids": { kind: "bill", glyph: Receipt },
  "AICAFE:prime-cost": { kind: "figure", glyph: Calculator, text: ["%"] },
  "AICAFE:supplier-prices": { kind: "bill", glyph: Receipt },
  "AICAFE:waste": { kind: "checklist", glyph: Trash2 },
  "AICAFE:stockouts": { kind: "chart", glyph: Croissant },
  "AICAFE:staffing": { kind: "schedule", glyph: Users },
  "AICAFE:checklists": { kind: "checklist", glyph: ClipboardCheck },
  "AICAFE:instagram": { kind: "post", glyph: Camera },
  "AICAFE:catering": { kind: "message", glyph: Coffee },
  "AICAFE:win-back": { kind: "message", glyph: Coffee },
  "AICAFE:monthly-results": { kind: "chart", glyph: ChartColumn },
};
const ownPicture: Picture = { kind: "checklist", glyph: SquarePen };

const tint = (amount: number) => ({ fill: `color-mix(in oklab, var(--emp) ${amount}%, var(--surface))` });
const box = { fill: "var(--surface)", stroke: "var(--line-strong)", strokeWidth: 1 };
const bar = { fill: "var(--line-strong)" };
const emp = { fill: "var(--emp)" };
const warn = { fill: "var(--warn)" };
const Glyph = ({ g: G, x, y, s, c = "var(--emp)", fill }: { g: LucideIcon; x: number; y: number; s: number; c?: string; fill?: string }) =>
  <G x={x} y={y} width={s} height={s} color={c} fill={fill ?? "none"} strokeWidth={2} />;
const lines = (x: number, y: number, widths: number[], gap = 8) =>
  widths.map((w, i) => <rect key={i} x={x} y={y + i * gap} width={w} height={4} rx={2} style={bar} />);

function draw({ kind, glyph, text }: Picture): ReactNode {
  switch (kind) {
    case "post": return <>
      <rect x={42} y={6} width={76} height={88} rx={8} style={box} />
      <rect x={48} y={12} width={64} height={52} rx={5} style={tint(20)} />
      <Glyph g={glyph} x={68} y={26} s={24} />
      {lines(48, 72, [44, 30])}
      <circle cx={106} cy={74} r={3.5} style={emp} />
    </>;
    case "carousel": return <>
      <rect x={58} y={10} width={64} height={74} rx={8} style={{ ...box, fill: "var(--raised)" }} />
      <rect x={38} y={6} width={76} height={82} rx={8} style={box} />
      <rect x={44} y={12} width={64} height={60} rx={5} style={tint(20)} />
      <Glyph g={glyph} x={64} y={30} s={24} />
      {[0, 1, 2, 3].map(i => <circle key={i} cx={66 + i * 7} cy={80} r={2} style={i ? bar : emp} />)}
    </>;
    case "story": return <>
      <rect x={56} y={4} width={48} height={92} rx={9} style={tint(22)} />
      {lines(62, 10, [36])}
      <Glyph g={glyph} x={68} y={30} s={24} />
      <rect x={62} y={70} width={36} height={14} rx={7} style={box} />
      <rect x={63} y={71} width={17} height={12} rx={6} style={emp} />
    </>;
    case "reply": return <>
      <rect x={10} y={8} width={104} height={38} rx={10} style={box} />
      {[0, 1, 2, 3, 4].map(i => <Glyph key={i} g={glyph} x={18 + i * 11} y={14} s={9} fill={i < 4 ? "var(--emp)" : undefined} />)}
      {lines(18, 30, [84, 60], 7)}
      <rect x={46} y={54} width={104} height={38} rx={10} style={tint(22)} />
      {lines(56, 64, [80, 70, 44], 8)}
    </>;
    case "listing": return <>
      <rect x={24} y={6} width={112} height={88} rx={10} style={box} />
      <Glyph g={glyph} x={32} y={14} s={16} />
      {lines(54, 20, [60])}
      {[0, 1, 2].map(i => <g key={i}>
        <circle cx={38} cy={46 + i * 16} r={4.5} style={i === 1 ? warn : emp} />
        {lines(50, 44 + i * 16, [i === 1 ? 54 : 70])}
      </g>)}
    </>;
    case "tent": return <>
      <path d="M50 92 L64 10 L96 10 L110 92 Z" style={box} />
      <rect x={66} y={22} width={28} height={28} rx={4} style={tint(22)} />
      <Glyph g={glyph} x={70} y={26} s={20} />
      {[0, 1, 2, 3, 4].map(i => <Glyph key={i} g={Star} x={60 + i * 8} y={60} s={7} fill="var(--emp)" />)}
      {lines(64, 74, [32])}
    </>;
    case "checklist": return <>
      <rect x={24} y={6} width={112} height={88} rx={10} style={box} />
      <Glyph g={glyph} x={32} y={14} s={16} />
      {lines(54, 20, [50])}
      {[0, 1, 2].map(i => <g key={i}>
        <circle cx={38} cy={46 + i * 16} r={5} style={i < 2 ? emp : { fill: "none", stroke: "var(--warn)", strokeWidth: 1.6 }} />
        {i < 2 && <path d={`M35.5 ${46 + i * 16} l2 2 3.5-3.6`} stroke="var(--surface)" strokeWidth={1.6} fill="none" strokeLinecap="round" />}
        {lines(50, 44 + i * 16, [[72, 58, 64][i]])}
      </g>)}
    </>;
    case "chart": {
      const heights = [34, 46, 22, 52, 40, 58, 30];
      const pick = 2;
      return <>
        <rect x={16} y={6} width={128} height={88} rx={10} style={box} />
        <Glyph g={glyph} x={24} y={13} s={14} />
        {lines(44, 18, [44])}
        {heights.map((h, i) => <rect key={i} x={28 + i * 15} y={86 - h} width={10} height={h} rx={2} style={i === pick ? emp : bar} />)}
      </>;
    }
    case "figure": return <>
      <rect x={16} y={10} width={128} height={80} rx={10} style={box} />
      <circle cx={42} cy={50} r={16} style={tint(22)} />
      <Glyph g={glyph} x={32} y={40} s={20} />
      <text x={68} y={60} className="duty-pic-n">{text?.[0]}</text>
      <rect x={86} y={40} width={44} height={14} rx={4} style={tint(30)} />
      {lines(68, 70, [56])}
    </>;
    case "order": return <>
      <rect x={20} y={6} width={120} height={88} rx={10} style={box} />
      {[0, 1, 2].map(i => <g key={i}>
        <rect x={28} y={14 + i * 26} width={20} height={20} rx={5} style={tint(20)} />
        <Glyph g={glyph} x={31} y={17 + i * 26} s={14} />
        {lines(56, 22 + i * 26, [[40, 32, 36][i]])}
        <rect x={102} y={16 + i * 26} width={30} height={16} rx={8} style={tint(26)} />
        <text x={110} y={28 + i * 26} className="duty-pic-q">{text?.[i]}</text>
        <rect x={115} y={22 + i * 26} width={11} height={4} rx={2} style={emp} />
      </g>)}
    </>;
    case "bill": return <>
      <path d="M46 6 h68 v80 l-6.8 6 -6.8-6 -6.8 6 -6.8-6 -6.8 6 -6.8-6 -6.8 6 -6.8-6 -6.8 6 -6.8-6 Z" style={box} />
      <Glyph g={glyph} x={54} y={13} s={14} />
      {lines(54, 34, [52, 40])}
      <rect x={50} y={52} width={60} height={12} rx={3} style={{ fill: "color-mix(in oklab, var(--warn) 22%, var(--surface))" }} />
      {lines(54, 56, [36])}
      {lines(54, 72, [48])}
    </>;
    case "calendar": return <>
      <rect x={24} y={6} width={112} height={88} rx={10} style={box} />
      <rect x={24} y={6} width={112} height={18} rx={10} style={tint(22)} />
      <Glyph g={glyph} x={32} y={8} s={14} />
      {Array.from({ length: 21 }, (_, i) => <rect key={i} x={34 + (i % 7) * 13.5} y={32 + Math.floor(i / 7) * 19} width={10} height={14} rx={3}
        style={i === 9 || i === 17 ? emp : { fill: "var(--raised)" }} />)}
    </>;
    case "message": return <>
      <circle cx={26} cy={22} r={12} style={tint(22)} />
      <Glyph g={glyph} x={18} y={14} s={16} />
      <rect x={44} y={8} width={104} height={56} rx={12} style={box} />
      {lines(54, 18, [84, 76, 52], 9)}
      <rect x={98} y={72} width={50} height={20} rx={10} style={{ fill: "var(--ink)" }} />
      <rect x={110} y={80} width={26} height={4} rx={2} style={{ fill: "var(--on-ink)" }} />
    </>;
    case "schedule": return <>
      <rect x={14} y={6} width={132} height={88} rx={10} style={box} />
      <Glyph g={glyph} x={22} y={12} s={14} />
      {lines(42, 17, [40])}
      {[[0, 60], [30, 64], [18, 50], [44, 46]].map(([start, length], i) => <g key={i}>
        <circle cx={28} cy={40 + i * 14} r={4.5} style={bar} />
        <rect x={40 + start} y={36.5 + i * 14} width={length} height={7} rx={3.5} style={i === 2 ? warn : tint(40)} />
      </g>)}
    </>;
    case "page": return <>
      <rect x={44} y={4} width={72} height={92} rx={8} style={box} />
      <Glyph g={glyph} x={52} y={12} s={14} />
      {lines(52, 34, [56, 48, 52])}
      {[18, 28, 22, 34].map((h, i) => <rect key={i} x={54 + i * 12} y={86 - h} width={8} height={h} rx={2} style={i === 3 ? emp : bar} />)}
    </>;
    case "score": return <>
      <Glyph g={glyph} x={14} y={8} s={14} />
      {lines(34, 13, [40])}
      {[0, 1, 2, 3, 4].map(i => <g key={i}>
        <rect x={14 + (i % 3) * 46} y={28 + Math.floor(i / 3) * 34} width={40} height={28} rx={7} style={i === 4 ? tint(24) : box} />
        {lines(20 + (i % 3) * 46, 36 + Math.floor(i / 3) * 34, [20, 28])}
      </g>)}
    </>;
  }
}

/** The example picture for a responsibility: a drawing with no figures in it, never a photo, so it can't be taken for a
 * result. On its own screen it is captioned as an example,
 * so it never reads as the café's own result. */
export function CardPicture({ id, large }: { id: string; large?: boolean }) {
  const picture = <span className={"duty-pic" + (large ? " large" : "")} data-picture={id in pictures ? "example" : "own"}>
    <svg viewBox="0 0 160 100" aria-hidden focusable="false">{draw(pictures[id] ?? ownPicture)}</svg>
  </span>;
  return large ? <figure className="duty-figure">{picture}<figcaption>Example of what you get</figcaption></figure> : picture;
}
