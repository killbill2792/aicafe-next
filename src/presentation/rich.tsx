"use client";

import { createContext, useContext, useEffect, useRef, useState, type CSSProperties } from "react";
import { TextMessagePartProvider } from "@assistant-ui/react";
import { MarkdownTextPrimitive, type MarkdownTextPrimitiveProps } from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import type { OwnerInteraction } from "../application/conversation-contract";
import { presentationKey, type PresentationContext } from "./managed-conversation-adapter";
import { Icon } from "./icons";
import { actionableDecision } from "./workspace-data";
import { Mark, type Appearance, type AvatarFamily } from "./avatar";

/** What a presented component needs from the conversation that shows it. */
export type PresentationHost = {
  employee: { id: string; name: string; appearance?: Appearance; accent: string };
  family: AvatarFamily;
  answered: (presentationId: string) => OwnerInteraction | undefined;
  respond: (interaction: OwnerInteraction) => Promise<void>;
  openDocument: (doc: { title: string; byline?: string; markdown: string }) => void;
  inThread: boolean;
  /** The employee can't receive an answer while paused; decisions stay visible but can't be answered. */
  paused?: boolean;
};
export const PresentationHostContext = createContext<PresentationHost | null>(null);
const useHost = () => useContext(PresentationHostContext);

const markdownComponents: MarkdownTextPrimitiveProps["components"] = {
  table: ({ node: _node, ...props }) => (
    <div className="table-scroll" role="region" aria-label="Table" tabIndex={0}><table {...props} /></div>
  ),
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
};

/** Markdown inside a message part (streams smoothly). */
export function MessageMarkdown() {
  return <MarkdownTextPrimitive className="prose" remarkPlugins={[remarkGfm]} components={markdownComponents} />;
}

/** Markdown for any text outside a message part, such as fallbacks and documents. */
export function Markdown({ text }: { text: string }) {
  return (
    <TextMessagePartProvider text={text}>
      <MarkdownTextPrimitive className="prose" remarkPlugins={[remarkGfm]} components={markdownComponents} smooth={false} />
    </TextMessagePartProvider>
  );
}

function context(props: Record<string, unknown>): PresentationContext {
  const value = props[presentationKey] as PresentationContext | undefined;
  return value ?? { id: "", fallback: "" };
}
const str = (value: unknown) => typeof value === "string" ? value : value == null ? "" : String(value);
const arr = <T,>(value: unknown): T[] => Array.isArray(value) ? value as T[] : [];

/* ---------------- choice ---------------- */
type Option = { label: string; value?: string };
export function ChoiceCard({ props, leaving, header, onPicked }: {
  props: Record<string, unknown>; leaving?: boolean; header?: React.ReactNode; onPicked?: () => void;
}) {
  const host = useHost();
  const { id } = context(props);
  const options = arr<Option>(props.options).filter((o) => o && typeof o.label === "string");
  const question = str(props.question) || context(props).fallback;
  const answer = host?.answered(id);
  const [busy, setBusy] = useState<number | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const style = { "--emp": host?.employee.accent } as CSSProperties;
  // A choice without options can't be answered here; show the employee's readable text.
  if (!answer && !actionableDecision("choice", props)) return <FallbackCard props={props} />;
  if (answer) {
    return (
      <div className="choice done" style={style}>
        <div className="q">{question}</div>
        <div className="resolved-line"><Icon n="check" sm />{answer.label ?? "Answered"}</div>
      </div>
    );
  }
  async function pick(i: number) {
    if (!host || busy !== null) return;
    setBusy(i); setFailure(null);
    try {
      await host.respond({ presentation: id, component: "choice", action: "choose", label: options[i].label, value: options[i].value ?? options[i].label });
      onPicked?.();
    } catch {
      setFailure("Your answer wasn't confirmed. Try again.");
    } finally {
      setBusy(null);
    }
  }
  return (
    <>
      <div className={"choice" + (leaving ? " leave" : "")} style={style} role="group" aria-label={"Decision from " + (host?.employee.name ?? "your team")}>
        {header}
        <div className="q">{question}</div>
        {str(props.detail) && <div className="meta">{str(props.detail)}</div>}
        {host?.paused && <div className="meta" role="note">{host.employee.name} is paused. Resume them to answer this.</div>}
        <div className="opts">
          {options.map((o, i) => (
            <button key={i} className="opt" onClick={() => pick(i)} disabled={busy !== null || !!host?.paused} aria-busy={busy === i}>
              <span className="k">{"ABCDEFGH"[i] ?? i + 1}</span><span>{o.label}</span>
            </button>
          ))}
        </div>
        {failure && <p className="form-error" role="alert">{failure}</p>}
      </div>
      {host?.inThread && !host.paused && <div className="choice-foot">Or answer in the chat below</div>}
    </>
  );
}

/* ---------------- draft ---------------- */
export function DraftCard({ props, header, onPicked }: { props: Record<string, unknown>; header?: React.ReactNode; onPicked?: () => void }) {
  const host = useHost();
  const { id } = context(props);
  const [edit, setEdit] = useState(false);
  const [body, setBody] = useState(str(props.body));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const answer = host?.answered(id);
  const channel = str(props.channel) || "Message";
  const email = /mail/i.test(channel);
  // A draft is approved only by its Send action; a reply in the chat resolves it without approving it.
  const resolved = !!answer;
  const approved = answer?.action === "approve";
  // Without a recipient and a body there is nothing to approve; show the readable fallback.
  if (!resolved && !actionableDecision("draft", props)) return <FallbackCard props={props} />;
  const shown = approved && answer?.value && typeof answer.value === "object" && "body" in answer.value
    ? str((answer.value as { body: unknown }).body) : body;
  async function approve() {
    if (!host) return;
    setBusy(true); setFailure(null);
    try {
      await host.respond({ presentation: id, component: "draft", action: "approve", label: `Approved the ${channel.toLowerCase()} to ${str(props.to)}`, value: { body } });
      setEdit(false);
      onPicked?.();
    } catch {
      setFailure("Approval wasn't confirmed. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="draft" style={{ "--emp": host?.employee.accent } as CSSProperties}>
      {header && <div style={{ padding: "14px 18px 0" }}>{header}</div>}
      <div className="draft-h"><Icon n={email ? "mail" : "phone"} sm /><b>{channel} to {str(props.to)}</b>
        <span className={"tag " + (approved ? "ok" : "mute")} style={{ marginLeft: "auto" }}>{approved ? "Approved" : resolved ? answer?.label ?? "Answered" : "Draft"}</span></div>
      {str(props.subject) && <div className="subj">{str(props.subject)}</div>}
      {edit
        ? <div style={{ padding: "8px 14px 0" }}><textarea id={"draft-" + id} className="input" rows={7} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Edit draft" /></div>
        : <div className={"body" + (resolved ? " full" : "")}>{shown}</div>}
      {!resolved && host?.paused && <p className="hint" role="note" style={{ padding: "0 18px 14px" }}>{host.employee.name} is paused. Resume them to send this.</p>}
      {!resolved && !host?.paused && (
        <div className="acts">
          <button className="btn emp" onClick={approve} disabled={busy}><Icon n="up" sm />Send</button>
          <button className="btn" onClick={() => setEdit(!edit)}>{edit ? "Done" : "Edit"}</button>
          <span className="hint">{host?.employee.name} sends it after you approve</span>
        </div>
      )}
      {failure && <p className="form-error" role="alert" style={{ padding: "0 18px 14px" }}>{failure}</p>}
    </div>
  );
}

/* ---------------- chart ---------------- */
const seriesColours = ["var(--series-a)", "var(--series-b)", "var(--series-c)", "var(--series-d)"];
function formatValue(v: number, unit?: string) {
  if (!Number.isFinite(v)) return "–";
  const abs = Math.abs(v);
  const n = abs >= 1e6 ? (v / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : abs >= 1e4 ? (v / 1e3).toFixed(1).replace(/\.0$/, "") + "k" : v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (!unit) return n;
  return unit.length <= 1 || unit === "US$" ? unit + n : n + " " + unit;
}
function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((m) => m >= v) ?? v;
}
export function ChartCard({ props }: { props: Record<string, unknown> }) {
  const categories = arr<unknown>(props.categories).map(str);
  const supplied = arr<{ name?: unknown; values?: unknown }>(props.series).map((s) => ({ name: str(s?.name), values: arr<unknown>(s?.values) }));
  const series = supplied.map((s) => ({ name: s.name, values: s.values.map((v) => typeof v === "number" ? v : NaN) }));
  const unit = str(props.unit) || undefined;
  const kind = props.kind === "line" ? "line" : "bar";
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (!categories.length || !supplied.length) return <FallbackCard props={props} />;
  // A chart is drawn only when every value is a finite number, every series has one value per category
  // and the palette can tell the series apart. Anything else is shown as a table of the values as supplied.
  if (series.length > seriesColours.length || series.some((s) => s.values.length !== categories.length || !s.values.every(Number.isFinite))) {
    const length = Math.max(categories.length, ...supplied.map((s) => s.values.length));
    return <TableCard props={{ title: str(props.title), [presentationKey]: props[presentationKey],
      columns: [str(props.unit) ? `(${str(props.unit)})` : "", ...supplied.map((s) => s.name)],
      rows: Array.from({ length }, (_, i) => [categories[i] ?? "", ...supplied.map((s) => s.values[i] ?? "")]) }} />;
  }
  const H = W < 420 ? 180 : 220, L = 48, R = 6, T = 12, B = 28;
  // The domain always includes zero and every value, so losses and below-zero balances stay visible.
  const finite = series.flatMap((s) => s.values.filter(Number.isFinite));
  const high = Math.max(0, ...finite), low = Math.min(0, ...finite);
  const step = niceMax((high - low) / 4 || 1);
  const min = Math.floor(low / step) * step, max = Math.max(Math.ceil(high / step) * step, min + step);
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step);
  const y = (v: number) => T + (H - T - B) * (1 - (v - min) / (max - min));
  const band = (W - L - R) / categories.length;
  const bw = Math.max(3, Math.min(22, band / (series.length + 1.2)));
  const x = (i: number) => L + band * i + band / 2;
  const summary = series.map((s) => `${s.name}: ${categories.map((c, i) => `${c} ${formatValue(s.values[i], unit)}`).join(", ")}`).join(". ");
  return (
    <figure className="rich" style={{ margin: 0 }}>
      <div className="rich-h"><b>{str(props.title)}</b>{str(props.subtitle) && <span>{str(props.subtitle)}</span>}
        {series.length > 1 && <div className="legend" aria-hidden="true">{series.map((s, i) => <span key={i}><i style={{ background: seriesColours[i] }} />{s.name}</span>)}</div>}
      </div>
      <div className="chart-wrap" ref={box}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ display: "block", maxWidth: "100%" }} role="img" aria-label={(str(props.title) ? str(props.title) + ". " : "") + summary} onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth="1" />
              <text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--fg-3)" className="tnum">{formatValue(t, unit)}</text></g>
          ))}
          {kind === "line" && series.map((s, si) => (
            <path key={si} d={s.values.map((v, i) => `${i ? "L" : "M"}${x(i)} ${y(Number.isFinite(v) ? v : 0)}`).join("")} fill="none" stroke={seriesColours[si]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {categories.map((c, i) => {
            const dim = hover !== null && hover !== i;
            return (
              <g key={i} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0}
                aria-label={`${c}: ${series.map((s) => `${s.name} ${formatValue(s.values[i], unit)}`).join(", ")}`}>
                <rect x={L + band * i} y={T} width={band} height={H - T - B} fill="transparent" />
                {kind === "bar" && series.map((s, si) => {
                  const v = Number.isFinite(s.values[i]) ? s.values[i] : 0;
                  const end = y(v), base = y(0), x0 = x(i) - (series.length * (bw + 2)) / 2 + si * (bw + 2);
                  // Bars grow away from zero; the rounded end is the one furthest from the baseline.
                  const r = Math.min(4, bw / 2, Math.abs(base - end)), d = v < 0 ? -1 : 1;
                  return <path key={si} d={`M${x0} ${base}V${end + d * r}a${r} ${r} 0 0 ${d > 0 ? 1 : 0} ${r} ${-d * r}h${bw - 2 * r}a${r} ${r} 0 0 ${d > 0 ? 1 : 0} ${r} ${d * r}V${base}Z`} fill={seriesColours[si]} opacity={dim ? .45 : 1} />;
                })}
                {kind === "line" && series.map((s, si) => Number.isFinite(s.values[i]) && (
                  <circle key={si} cx={x(i)} cy={y(s.values[i])} r={hover === i ? 5 : 3.5} fill={seriesColours[si]} stroke="var(--surface)" strokeWidth="2" />
                ))}
                <text x={x(i)} y={H - 8} textAnchor="middle" fontSize="12" fill={hover === i ? "var(--fg)" : "var(--fg-3)"}>{c.length > 10 && band < 70 ? c.slice(0, 9) + "…" : c}</text>
              </g>
            );
          })}
          <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke="var(--line-strong)" />
        </svg>
        {hover !== null && (
          <div className="tip tnum" style={{ left: `clamp(0px, calc(${(x(hover) / W) * 100}% - 70px), calc(100% - 150px))`, top: 0 }}>
            <b>{categories[hover]}</b>
            {series.map((s, si) => <div key={si}>{s.name ? s.name + " " : ""}{formatValue(s.values[hover], unit)}</div>)}
          </div>
        )}
      </div>
    </figure>
  );
}

/* ---------------- table ---------------- */
export function TableCard({ props }: { props: Record<string, unknown> }) {
  const rows = arr<unknown>(props.rows).map((r) => arr<unknown>(r));
  const declared = arr<unknown>(props.columns).map(str);
  if (!declared.length) return <FallbackCard props={props} />;
  // Rows wider than the headings keep every supplied cell under an unnamed column.
  const columns = [...declared, ...Array(Math.max(0, ...rows.map((r) => r.length - declared.length))).fill("")];
  const numeric = columns.map((_, j) => rows.length > 0 && rows.every((r) => typeof r[j] === "number" || /^[−\-+]?[$£€¥]?\s?[\d,.]+%?$/.test(str(r[j]).trim())));
  return (
    <div className="rich tbl-wrap">
      {str(props.title) && <div className="rich-h" style={{ paddingBottom: 6 }}><b>{str(props.title)}</b></div>}
      <table className="tbl">
        <thead><tr>{columns.map((c, j) => <th key={j} className={numeric[j] ? "n" : ""}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{columns.map((_, j) => <td key={j} className={numeric[j] ? "n" : ""}>{typeof r[j] === "number" ? (r[j] as number).toLocaleString() : str(r[j])}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/* ---------------- document ---------------- */
export function DocumentCard({ props }: { props: Record<string, unknown> }) {
  const host = useHost();
  const title = str(props.title) || "Document";
  const markdown = str(props.markdown) || context(props).fallback;
  return (
    <button className="artifact-chip" onClick={() => host?.openDocument({ title, byline: str(props.byline) || undefined, markdown })}>
      <span className="ic"><Icon n="doc" /></span>
      <span style={{ minWidth: 0 }}><b>{title}</b><small>Document{str(props.byline) ? " · " + str(props.byline) : ""}</small></span>
      <span className="go">Open</span>
    </button>
  );
}

/* ---------------- fallback ---------------- */
export function FallbackCard({ props }: { props?: unknown }) {
  const fallback = props && typeof props === "object" ? context(props as Record<string, unknown>).fallback : "";
  return <div className="bubble fallback-card"><Markdown text={fallback || "This content can't be shown here."} /></div>;
}

/** The allowlist of components employees can present (Assistant UI generative UI). */
type SpecProps = Record<string, unknown>;
/* ---------------- resolved ---------------- */
/** The employee's note that an earlier decision no longer waits for the owner. */
export function ResolvedNote({ props }: { props: Record<string, unknown> }) {
  const outcome = str(props.outcome) || context(props).fallback;
  if (!outcome) return <FallbackCard props={props} />;
  return <div className="resolved-line" role="note"><Icon n="check" sm />{outcome}</div>;
}

export const presentationComponents = {
  choice: (props: SpecProps) => <ChoiceCard props={props} />,
  draft: (props: SpecProps) => <DraftCard props={props} />,
  chart: (props: SpecProps) => <ChartCard props={props} />,
  table: (props: SpecProps) => <TableCard props={props} />,
  document: (props: SpecProps) => <DocumentCard props={props} />,
  resolved: (props: SpecProps) => <ResolvedNote props={props} />,
};

export function HostMark({ size = 22 }: { size?: number }) {
  const host = useHost();
  if (!host) return null;
  return <Mark id={host.employee.id} appearance={host.employee.appearance} family={host.family} size={size} />;
}
