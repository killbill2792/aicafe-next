"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { workspaceEndpoints } from "../application/workspace-contract";
import type { Due, EmployeeSummary, EmployeeTemplate, LessonSummary, MethodEntry, ResponsibilityEntry, ResponsibilityLibrary, WorkMeasures } from "../application/workspace-contract";
import { CardDetail, ResponsibilitiesPage } from "./responsibilities";
import { cafeWords, dateTime, dayWords, deviceWords, fallbackZone, localClock } from "../application/cafe-clock";
import { avatarFamilies, avatarKinds, customColours, Mark, resolveLook, type AvatarFamily } from "./avatar";
import { Icon, StatusIcon } from "./icons";
import { failed, describeSchedule, pendingKey, pendingTitle, useWorkspace } from "./workspace-data";
import { AreYouSure, EmployeeMark, relativeTime, useNav } from "./ui";
import { StaffSection } from "./staff";
import { byChore, useBrief, useWorkRows } from "./work";

function activity(data: ReturnType<typeof useWorkspace>, e: EmployeeSummary) {
  const mood = data.employeeMood(e);
  if (mood === "paused") return "Paused";
  if (mood === "needs") return "Waiting for you";
  if (e.state === "provisioning") return "Getting set up";
  if (e.autonomous && !e.conversationId) return e.role + " · Standing work not started";
  if (mood === "working") {
    const running = data.conversations.find((c) => c.employee.id === e.id && (c.status === "in_progress" || c.status === "requires_action"));
    return running ? "Working on " + data.titleOf(running) : "Working";
  }
  return e.role;
}
export { activity as employeeActivity };


type PresentedDocument = { title: string; byline?: string; markdown: string };
const presentedDocument = (props: Record<string, unknown>): PresentedDocument[] => typeof props.markdown === "string"
  ? [{ title: typeof props.title === "string" && props.title ? props.title : "Document", markdown: props.markdown,
      ...(typeof props.byline === "string" ? { byline: props.byline } : {}) }]
  : [];

/** The `Document` nodes in a saved `present` tree (retired tool; older conversations keep them). */
function documentsIn(node: unknown): PresentedDocument[] {
  if (Array.isArray(node)) return node.flatMap(documentsIn);
  if (!node || typeof node !== "object") return [];
  const value = node as Record<string, unknown>;
  const own = (value._type ?? value.$type) === "Document" ? presentedDocument(value) : [];
  return [...own, ...documentsIn(value.children)];
}

/** The `Document` elements of a `render_spec` call's flat spec. */
function specDocuments(args: unknown): PresentedDocument[] {
  const elements = (args as { spec?: { elements?: unknown } } | undefined)?.spec?.elements;
  if (!elements || typeof elements !== "object") return [];
  return Object.values(elements as Record<string, { type?: unknown; props?: unknown }>).flatMap(element =>
    element?.type === "Document" && element.props && typeof element.props === "object" ? presentedDocument(element.props as Record<string, unknown>) : []);
}

/** Documents an employee showed the owner, from either card format. */
export function presentedDocuments(item: { type: string; server_label?: string | null; name?: string | null; arguments?: unknown; status?: string }): PresentedDocument[] {
  // A refused card was never shown: the one sent instead of it holds the document.
  if (item.type !== "mcp_call" || item.server_label !== "aicafe" || !item.arguments || item.status === "incomplete") return [];
  return item.name === "render_spec" ? specDocuments(item.arguments) : item.name === "present" ? documentsIn(item.arguments) : [];
}

export function Team() {
  const data = useWorkspace();
  const nav = useNav();
  const [adding, setAdding] = useState(false);
  return (
    <div className="scroll"><div className="col mgmt" style={{ maxWidth: 880 }}>
      <div className="mgmt-h"><h1>Team</h1>
        <button className="btn sm" onClick={() => setAdding(true)}><Icon n="userplus" sm />Add employee</button>
        <p>Each employee has their own conversations, responsibilities and access. Employees can propose new roles when the business needs them.</p></div>
      {!data.loaded && <div className="skeleton" style={{ height: 200 }} />}
      {data.loaded && data.failure && failed(data.catalog) && <div className="banner bad" role="alert"><Icon n="alert" /><span>{data.employees.length ? "Some workspace information could not be loaded. Your saved team is shown." : "Your team could not be loaded."}</span><button onClick={() => void data.refresh()}>Retry</button></div>}
      {data.startupFailure && <div className="banner warn" role="alert"><Icon n="alert" /><span>Starter workforce setup: {data.startupFailure}</span><button onClick={() => void data.retryStartup()}>Retry setup</button></div>}
      {data.catalog === "confirmed" && !data.startupFailure && !data.employees.length && <div className="empty"><b>No employees yet</b>Add your first employee to start delegating work.</div>}
      <ul className="row-list">{data.employees.map((e) => (
        <li key={e.id}><button className="lrow" style={{ gridTemplateColumns: "44px minmax(0,1fr) auto auto" }} onClick={() => nav.go({ name: "employee", id: e.id })}>
          <EmployeeMark employee={e} size={40} status state={data.employeeMood(e)} />
          <span className="tt"><b style={{ fontWeight: 600 }}>{e.name}</b><small>{activity(data, e)}</small></span>
          <span className="side hide-sm">{data.catalog === "confirmed" ? data.conversations.filter((c) => c.employee.id === e.id).length + " conversations" : null}</span>
          <Icon n="right" sm />
        </button></li>
      ))}</ul>
      <StaffSection />
      {adding && <AddEmployee close={() => setAdding(false)} />}
    </div></div>
  );
}

function AddEmployee({ close }: { close: () => void }) {
  const data = useWorkspace();
  const nav = useNav();
  const [templates, setTemplates] = useState<EmployeeTemplate[]>([]);
  const [form, setForm] = useState({ name: "", role: "", objectives: "", autonomous: true });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [id] = useState(() => crypto.randomUUID());
  useEffect(() => { data.templates().then((t) => setTemplates(t.templates)).catch(() => setTemplates([])); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setFailure(null);
    try {
      await data.saveEmployee(id, "/api/workforce", { method: "POST", json: { id, ...form } });
      nav.toast(`${form.name} joined the team`);
      close();
      nav.go({ name: "employee", id });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "The employee couldn't be added. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="scrim" onClick={close} />
      <form className="sheet" role="dialog" aria-modal="true" aria-labelledby="add-title" onSubmit={submit}>
        <h2 id="add-title">Add employee</h2>
        <p>Describe the role the way you&apos;d brief a new manager. The employee decides how to carry it out.</p>
        {templates.length > 0 && <div className="templates" aria-label="Suggested roles">{templates.map((t) => (
          <button type="button" key={t.role} onClick={() => setForm({ ...form, role: t.role, objectives: t.objectives, name: form.name || "" })}>{t.role}</button>
        ))}</div>}
        <div className="field"><label htmlFor="new-name">Name</label><input id="new-name" className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="new-role">Role</label><input id="new-role" className="input" required value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} /></div>
        <div className="field"><label htmlFor="new-obj">Responsibilities and objectives</label><textarea id="new-obj" className="input" rows={5} required value={form.objectives} onChange={(e) => setForm({ ...form, objectives: e.target.value })} /></div>
        <div className="toggle-row"><span className="tt"><b>Works on their own</b><small>Starts delegated standing work and follows it through. New recurring commitments require your approval.</small></span>
          <button type="button" className="switch" role="switch" aria-checked={form.autonomous} aria-label="Works on their own" onClick={() => setForm({ ...form, autonomous: !form.autonomous })} /></div>
        {failure && <p className="form-error" role="alert">{failure}</p>}
        <div className="btnrow"><button type="button" className="btn ghost" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || !form.name.trim() || !form.role.trim() || !form.objectives.trim()}>{busy ? "Adding…" : "Add employee"}</button></div>
      </form>
    </>
  );
}

export function LookEditor({ employee, onChange }: { employee: EmployeeSummary; onChange: (look: { kind: string; color: string | null }) => Promise<void> }) {
  const nav = useNav();
  const look = resolveLook(employee.id, employee.appearance, nav.family);
  const [family, setFamily] = useState<AvatarFamily>(look.kind.family);
  const kinds = Object.entries(avatarKinds).filter(([, k]) => k.family === family);
  return (
    <div className="field look"><label>Look</label>
      <div className="look-prev"><Mark id={employee.id} appearance={employee.appearance} family={nav.family} size={84} halo /><div><b>{look.kind.label}</b><small>{avatarFamilies[look.kind.family]} · {look.custom ? "Custom colour" : "Original colour"}</small></div></div>
      <div className="seg" role="group" aria-label="Avatar family">{(Object.keys(avatarFamilies) as AvatarFamily[]).map((k) => <button type="button" key={k} aria-pressed={family === k} onClick={() => setFamily(k)}>{avatarFamilies[k]}</button>)}</div>
      <div className="kinds" role="group" aria-label={avatarFamilies[family]}>{kinds.map(([k, def]) => (
        <button type="button" key={k} className="kind" aria-pressed={look.kindId === k} onClick={() => onChange({ kind: k, color: null })}>
          <Mark id={employee.id} appearance={{ kind: k, color: null }} size={48} /><span>{def.label}</span></button>
      ))}</div>
      <div className="swatches" role="group" aria-label="Colour">
        <button type="button" className="sw orig" aria-pressed={!look.custom} aria-label={"Original colour, " + look.kind.label} style={{ background: look.kind.color }} onClick={() => onChange({ kind: look.kindId, color: null })}><span>Original</span></button>
        {customColours.filter((h) => h.toLowerCase() !== look.kind.color.toLowerCase()).map((h) => (
          <button type="button" key={h} className="sw" aria-label={"Colour " + h} aria-pressed={employee.appearance?.color === h} style={{ background: h }} onClick={() => onChange({ kind: look.kindId, color: h })} />
        ))}
      </div>
    </div>
  );
}

/** One responsibility's results by café day, newest first. Only what an employee recorded as a finding of that
 * work counts: withdrawn or contradicted entries, and anything not yet in effect, are not results. */
export function responsibilityDays(entries: ResponsibilityEntry[], id: string, timeZone: string, now = Date.now()) {
  // A plain date is saved as midnight UTC; it names that calendar day in any time zone.
  const plain = (e: ResponsibilityEntry) => new Date(e.effective_from).toISOString().match(/^(.+)T00:00:00\.000Z$/)?.[1];
  const dayOf = (e: ResponsibilityEntry) => plain(e) ?? localClock(e.effective_from, timeZone).today;
  const begun = (e: ResponsibilityEntry) => plain(e) ? dayOf(e) <= localClock(now, timeZone).today : Date.parse(e.effective_from) <= now;
  const days = Map.groupBy(entries.filter((e) => e.concept_ids.includes(id) && e.kind === "fact" && !e.retired
    && e.status !== "contradicted" && begun(e)), dayOf);
  return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([day, results]) => ({ day, results }));
}
const dayLabel = (day: string, timeZone: string, long = false) => dayWords(day, { day: "numeric", month: long ? "long" : "short", ...(long ? { weekday: "short" } : {}),
  ...(day.slice(0, 4) !== localClock(Date.now(), timeZone).today.slice(0, 4) ? { year: "numeric" } : {}) });

const sections = ["responsibilities", "look", "brief", "routines", "chores", "learned", "files", "history", "team", "active", "needs", "finished", "methods"] as const;
type Sub = "duty" | "card" | (typeof sections)[number];

/** How sure a way of working is, in words, with the count it comes from. */
export const methodWords = ({ level, met, missed }: Pick<MethodEntry, "level" | "met" | "missed">) => level === "untested" ? "Untested"
  : `${level === "mixed" ? "Mixed" : "Observed"} · worked ${met} of ${met + missed}`;

/** The last four weeks: whether the work could run, whether it was finished, and whether it helped, never as one number. */
export function HowItGoes({ name, measures }: { name: string; measures?: WorkMeasures }) {
  if (!measures) return null;
  const { ran, finished, worked } = measures, of = ([some, all]: readonly [number, number], none: string) => all ? `${some} of ${all}` : none;
  const rows: [string, string, string][] = [["Could run", "Days the daily run could start and end", of(ran, "No days yet")], ["Finished", `Work ${name} could act on`, of(finished, "Nothing yet")], ["Worked", "Results that were better or reached their goal", of(worked, "Not measured yet")]];
  return <>
    <div className="cap">Last 4 weeks</div>
    <div className="group">{rows.map(([label, about, value]) => <div className="g-row static" key={label}><span className="tt"><b>{label}</b><small>{about}</small></span><span className="v tnum">{value}</span></div>)}</div>
    <p className="foot">Days the AI service was unavailable, and work that waits for someone, don&apos;t count against {name}.</p>
  </>;
}

export function Profile({ id, section }: { id: string; section?: string }) {
  const data = useWorkspace();
  const nav = useNav();
  const employee = data.employees.find((e) => e.id === id);
  const shown = employee?.responsibilities?.find((r) => r.id === section);
  const [library, setLibrary] = useState<ResponsibilityLibrary | null | undefined>();
  const card = section && !shown ? library?.cards.find((c) => c.id === section) ?? library?.own.find((c) => c.id === section) : undefined;
  const sub: Sub | null = shown ? "duty" : card ? "card" : sections.find((s) => s === section && !(s === "brief" && employee?.responsibilities)
    && !(s === "responsibilities" && !employee?.responsibilities)) ?? null;
  // Each screen is a place in the app's own navigation, so its one Back button and the browser's agree.
  const open = (next?: string) => nav.go({ name: "employee", id, ...(next ? { section: next } : {}) });
  const current = useRef<string | undefined>(section);
  useEffect(() => { current.current = section; return () => { current.current = undefined; }; }, [section]);
  const [confirm, setConfirm] = useState(false);
  const [lessons, setLessons] = useState<LessonSummary[] | null>(null);
  const [lessonsFailed, setLessonsFailed] = useState(false);
  const [missed, setMissed] = useState<{ sessionId: string; at: number }[]>([]);
  const [form, setForm] = useState({ name: "", role: "", objectives: "" });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");
  const [editError, setEditError] = useState("");
  const [log, setLog] = useState<ResponsibilityEntry[] | null | undefined>();
  const [allDays, setAllDays] = useState(false);
  const [lookStatus, setLookStatus] = useState<"idle" | "saving" | "saved">("idle");
  useEffect(() => {
    if (sub || !saved) return;
    const timer = window.setTimeout(() => setSaved(""), 5000);
    return () => window.clearTimeout(timer);
  }, [saved, sub]);
  useEffect(() => {
    if (sub) setSaved("");
    setEditError("");
    setLookStatus("idle");
    setAllDays(false);
  }, [sub, section]);
  useEffect(() => { if (employee) setForm({ name: employee.name, role: employee.role, objectives: employee.objectives ?? "" }); }, [employee?.id, employee?.name, employee?.role, employee?.objectives]); // eslint-disable-line react-hooks/exhaustive-deps
  // A failed read is not an empty list: it says so and offers a retry instead of claiming nothing was learned.
  const loadLessons = () => { setLessons(null); setLessonsFailed(false); data.lessons(id).then((l) => { setLessons(l.lessons); setMissed(l.missed); }).catch(() => setLessonsFailed(true)); };
  const { setFilesEmployee, request, activity: changed } = data;
  const hasDuties = !!employee?.responsibilities;
  const [logRead, setLogRead] = useState(0);
  useEffect(() => {
    if (!hasDuties) return;
    const controller = new AbortController();
    request<{ knowledge: ResponsibilityEntry[] }>(workspaceEndpoints.responsibilityLog, { signal: controller.signal })
      .then((r) => { if (!controller.signal.aborted) setLog(r.knowledge); })
      // A failed read is not an empty log.
      .catch(() => { if (!controller.signal.aborted) setLog(null); });
    return () => controller.abort();
  }, [request, hasDuties, changed, logRead]);
  const { brief, refresh: rereadBrief } = useBrief(!!employee);
  const measures = brief?.measures?.find((m) => m.employeeId === id), methods = brief?.methods?.filter((m) => m.employeeId === id).sort((a, b) => b.met + b.missed - a.met - a.missed || a.title.localeCompare(b.title)) ?? [];
  const chores = useWorkRows(brief?.chores).filter((r) => r.chore && r.employeeId === id).sort(byChore);
  const [libraryRead, setLibraryRead] = useState(0);
  const [askingAbout, setAskingAbout] = useState(false);
  useEffect(() => {
    if (!hasDuties) return;
    const controller = new AbortController();
    request<ResponsibilityLibrary>(workspaceEndpoints.responsibilities(id), { signal: controller.signal })
      .then((r) => { if (!controller.signal.aborted) setLibrary(r); })
      // A failed read is not an empty library.
      .catch(() => { if (!controller.signal.aborted) setLibrary(null); });
    return () => controller.abort();
  }, [request, hasDuties, id, libraryRead]);
  useEffect(() => {
    if (sub !== "files") return;
    setFilesEmployee(id);
    return () => setFilesEmployee(null);
  }, [id, sub, setFilesEmployee]);
  useEffect(() => { loadLessons(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!employee) {
    return <div className="scroll"><div className="col mgmt">{data.loaded && data.failure && failed(data.catalog) ? <div className="empty"><b>This employee couldn&apos;t be loaded</b><button className="btn" onClick={() => void data.refresh()}>Try again</button></div> : data.catalog === "confirmed" ? <div className="empty"><b>This employee is no longer on the team</b><button className="btn" onClick={() => nav.go({ name: "team" })}>Back to team</button></div> : <div className="skeleton" style={{ height: 300, marginTop: 40 }} />}</div></div>;
  }
  const look = resolveLook(employee.id, employee.appearance, nav.family);
  const mood = data.employeeMood(employee);
  const conversations = data.conversations.filter((c) => c.employee.id === id);
  const needs = [...data.decisions.actionable, ...data.decisions.paused].filter((p) => p.employeeId === id);
  const active = conversations.filter((c) => (c.status === "in_progress" || c.status === "requires_action")
    && !(c.status === "requires_action" && needs.some(p => p.conversationId === c.id)));
  // Native owner actions and saved documents have different read certainty.
  // The roster arrives before the conversation catalog.
  const belongs = (cid: string) => conversations.some(c => c.id === cid);
  // After the list settles, a superseded thread can still lack a saved
  // read. Keep Retry available even when native owner actions are known.
  const checking = !data.failure && (data.catalog === "unavailable" || data.catalog === "refreshing");
  const incomplete = !checking && (data.catalog !== "confirmed"
    || data.decisions.unchecked.some(belongs) || data.decisions.reconciling.some(belongs));
  const unread = checking || incomplete;
  const activityNotice = checking ? <p className="foot" role="status">Checking activity…</p>
    : incomplete ? <p className="foot" role="status">Some activity couldn&apos;t be loaded. <button className="link" onClick={() => void data.refresh()}>Retry</button></p> : null;
  const loadingFiles = data.loadingFiles(id);
  const filesUnread = data.catalog !== "confirmed" || conversations.some(c => !data.historyAvailable(c));
  const finished = conversations.filter((c) => c.status === "idle" && c.lastActiveAt && Date.now() - c.lastActiveAt * 1000 < 7 * 86400000);
  const { certainty, routines: scheduled } = data.routinesOf(id);
  // What happens once is a chore. A routine comes back.
  const routines = scheduled.filter((r) => r.type !== "once");
  const routineCertainty = employee.autonomous && checking ? "refreshing" : certainty;
  const files = conversations.flatMap((c) => {
    const history = data.histories[c.id]?.history;
    const docs = (history?.items ?? []).flatMap((i) => presentedDocuments(i).map((doc, n) => ({
      key: i.id + ":" + n, title: doc.title, detail: data.titleOf(c), open: () => nav.openPanel({ kind: "document", ...doc }),
    })));
    const artifacts = (history?.artifacts ?? []).map((a) => ({ key: c.id + ":" + a.id, title: a.name, detail: [data.titleOf(c), a.createdAt ? deviceWords(a.createdAt*1000, dateTime) : undefined, (a.size/1024).toFixed(1)+" KB", a.id.slice(-8)].filter(Boolean).join(" · "), open: () => nav.openPanel({kind:"file", conversationId:c.id, artifactId:a.id, name:a.name}) }));
    return [...docs, ...artifacts];
  });
  const colleagues = data.employees.filter((e) => e.id !== id && e.state === "active");
  const statePending = data.employeeStatePending[id];
  const moodLine = employee.state === "provisioning" ? "Getting set up"
    : mood === "paused" ? "Paused"
    : data.failure ? "Activity unavailable"
    : checking ? "Active · Checking activity…"
    : { thinking: "Thinking about your message", working: active[0] ? "Working on " + data.titleOf(active[0]) : "Working", needs: `Waiting for you · ${needs.length} decision${needs.length === 1 ? "" : "s"}`, done: "Just finished", paused: "Paused", idle: incomplete ? "Active · Activity incomplete" : "Ready for work" }[mood];
  const style = { maxWidth: 600, "--emp": look.accent } as CSSProperties;
  const latest = (cardId: string) => log ? responsibilityDays(log, cardId, timeZone)[0] : undefined;
  const switchCard = async (c: { id: string; title: string }, active: boolean) => {
    try {
      const saved = await request<{ card_id: string; active: boolean; changed_at: string }>(workspaceEndpoints.responsibilities(id, c.id), { method: "PATCH", json: { active } });
      setLibrary((l) => l && {
        cards: l.cards.map((x) => x.id === saved.card_id ? { ...x, active: saved.active, changedAt: saved.changed_at } : x),
        own: l.own.map((x) => x.id === saved.card_id ? { ...x, active: saved.active, changedAt: saved.changed_at } : x),
      });
      nav.toast(`${c.title} is ${saved.active ? "on" : "off"}`);
    } catch (error) {
      nav.toast(error instanceof Error ? error.message : "That didn't change. Try again.");
    }
  };
  const addOwn = async (own: { title: string; instructions: string; due?: Due }) => {
    try {
      const saved = await request<{ card_id: string; active: boolean; title: string; instructions: string; due: Due | null; changed_at: string }>(workspaceEndpoints.responsibilities(id), { method: "POST", json: own });
      setLibrary((l) => l && { ...l, own: [...l.own, { id: saved.card_id, title: saved.title, instructions: saved.instructions, ...(saved.due ? { due: saved.due } : {}), active: saved.active, changedAt: saved.changed_at }] });
      nav.toast(`${own.title} added. It's off until you switch it on.`);
    } catch (error) {
      nav.toast(error instanceof Error ? error.message : "That wasn't added. Try again.");
      throw error;
    }
  };
  const askAbout = async (title: string) => {
    setAskingAbout(true);
    try {
      const thread = await data.startConversation(id, [{ type: "input_text", text: `Tell me about the "${title}" responsibility: what you would do, what you need from me, and what it has found so far.` }], undefined, nav.carryConversation);
      nav.go({ name: "thread", id: thread });
    } catch (error) {
      nav.toast(error instanceof Error ? error.message : "That message wasn't sent. Try again.");
    } finally { setAskingAbout(false); }
  };
  const onCount = (library?.cards.filter((c) => c.active).length ?? 0) + (library?.own.filter((c) => c.active).length ?? 0) + (employee.responsibilities?.length ?? 0);

  async function run(label: string, operation: () => Promise<unknown>, pendingLabel?: string) {
    setBusy(true);
    const editing = sub === "look" || sub === "brief";
    try {
      await operation();
      if (editing) setSaved(label);
      else nav.toast(label);
      return true;
    }
    catch (error) {
      // A failed pause may have already revoked business access. Read back
      // authoritative state rather than assuming the previous state survived.
      if (pendingLabel) void data.refreshCatalog();
      const message = error instanceof Error ? error.message : "That didn't work. Try again.";
      if (editing) setEditError(message);
      else nav.toast(message);
      return false;
    }
    finally { setBusy(false); }
  }
  const base = "/api/workforce/" + encodeURIComponent(id);
  const Row = ({ ic, label, value, onClick, attn }: { ic: string; label: string; value: React.ReactNode; onClick: () => void; attn?: boolean }) => (
    <button className="g-row" onClick={onClick}><Icon n={ic} /><span>{label}</span><span className={"v" + (attn ? " attn" : "")}><span className="vt">{value}</span><Icon n="right" sm /></span></button>
  );
  const list = (items: typeof conversations, empty: string) => items.length
    ? <ul className="row-list">{items.map((c) => <li key={c.id}><button className="lrow" style={{ gridTemplateColumns: "20px minmax(0,1fr) auto" }} onClick={() => nav.go({ name: "thread", id: c.id })}><Icon n="compose" sm /><span className="tt"><b>{data.titleOf(c)}</b><small>{c.kind === "work" ? "Standing work" : "Conversation"}</small></span><span className="side">{relativeTime(c.lastActiveAt)}</span></button></li>)}</ul>
    : unread ? null : <p className="foot">{empty}</p>;
  const timeZone = data.business?.timezone ?? fallbackZone;
  const dutyDays = shown && log ? responsibilityDays(log, shown.id, timeZone) : [];
  const titles: Record<Sub, string> = { duty: shown?.label ?? "Responsibility", card: card?.title ?? "Responsibility", responsibilities: "Responsibilities", look: "Name and look", brief: "Role and objectives", routines: "Routines", chores: "Chores", learned: "Learned from you", files: "Files", history: "Conversations", team: "Works with", active: "In progress", needs: "Needs you", finished: "Finished this week", methods: "Ways of working" };

  const unchanged = form.name === employee.name && form.role === employee.role && form.objectives === (employee.objectives ?? "");
  if (sub) return (
    <div className="scroll"><div className="col mgmt" style={{ ...style, maxWidth: sub === "responsibilities" ? 900 : 640 }}>
      <div className="sub-h"><EmployeeMark employee={employee} size={28} /><h1>{titles[sub]}</h1></div>
      {sub === "duty" && shown && <>
        <p className="foot">{shown.summary}</p>
        {log === undefined && <div className="skeleton" style={{ height: 120 }} />}
        {log === null && <p className="foot" role="status">These results couldn&apos;t be loaded just now. <button className="link" onClick={() => { setLog(undefined); setLogRead((n) => n + 1); }}>Retry</button></p>}
        {log && (dutyDays.length
          ? <><div className="cap">By day</div><div className="group">{(allDays ? dutyDays : dutyDays.slice(0, 14)).map(({ day, results }) => (
              <div className="g-row static" key={day}><span className="tt"><small><time dateTime={day}>{dayLabel(day, timeZone, true)}</time></small>
                {results.map((r) => <b key={r.id}>{r.lesson}{r.basis_changed ? <small>The figures behind this have changed since.</small> : r.status !== "confirmed" && <small>Not confirmed yet</small>}</b>)}</span></div>
            ))}</div>
            {!allDays && dutyDays.length > 14 && <button className="btn ghost" onClick={() => setAllDays(true)}>Show earlier days</button>}</>
          : <p className="foot">No results yet. {employee.name} adds a short line here on days this work finds or finishes something.</p>)}
      </>}
      {(sub === "look" || sub === "brief") && (
        <form onInput={() => setEditError("")} onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setEditError("");
          if (await run("Profile saved", () => data.saveEmployee(id, base, { method: "PATCH", json: employee.responsibilities ? { name: form.name } : form }))) {
            // Saving can finish after the owner has moved on; leave them where they are.
            if (current.current === section) open();
          }
        }}>
          {sub === "look" && <div className="field"><label htmlFor="f-name">Name</label><input id="f-name" readOnly={busy} className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>}
          {sub === "look" && <>
            <p className="foot" role="status">{lookStatus === "saving" ? "Saving appearance…" : lookStatus === "saved" ? "Appearance saved" : "Changes to the avatar and colour save automatically."}</p>
            <LookEditor employee={employee} onChange={async (appearance) => {
              setLookStatus("saving");
              try {
                await data.setAppearance(id, appearance);
                setLookStatus("saved");
              } catch (error) {
                setLookStatus("idle");
                nav.toast(error instanceof Error ? error.message : "The new look wasn't saved. Try again.");
              }
            }} />
          </>}
          {sub === "brief" && <>
            <div className="field"><label htmlFor="f-role">Role</label><input id="f-role" readOnly={busy} className="input" required value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} /></div>
            <div className="field"><label htmlFor="f-obj">Responsibilities and objectives</label><textarea id="f-obj" readOnly={busy} className="input" rows={7} required value={form.objectives} onChange={(e) => setForm({ ...form, objectives: e.target.value })} /><span className="help">Say what good looks like. {employee.name} plans their own work and routines around it.</span></div>
          </>}
          {editError && <p className="banner bad" role="alert">{editError}</p>}
          <div className="btnrow"><button type="submit" aria-busy={busy || lookStatus === "saving"} className="btn emp" disabled={busy || lookStatus === "saving" || unchanged}>
            {busy || lookStatus === "saving" ? "Saving…" : unchanged && lookStatus === "saved" ? "Saved" : "Save"}
          </button></div>
        </form>
      )}
      {(sub === "routines" || sub === "chores") && routineCertainty === "refreshing" && <p className="foot" role="status">Checking for the latest schedule.</p>}
      {(sub === "routines" || sub === "chores") && routineCertainty === "stale" && <p className="foot" role="status">These routines couldn&apos;t be refreshed just now. This is the last known schedule. <button className="link" onClick={() => void data.refresh()}>Retry</button></p>}
      {(sub === "routines" || sub === "chores") && employee.autonomous && routineCertainty === "unavailable" && <p className="foot" role="alert">{employee.name}&apos;s routines couldn&apos;t be loaded, so they aren&apos;t shown here. Any that exist keep running. <button className="link" onClick={() => void data.refresh()}>Retry</button></p>}
      {sub === "routines" && !(employee.autonomous && routineCertainty === "unavailable") && (routines.length || (employee.autonomous && routineCertainty !== "confirmed")
        ? <ul className="row-list">{routines.map((r) => <li key={r.id}><button className="lrow" style={{ gridTemplateColumns: "20px minmax(0,1fr) auto" }} onClick={() => { nav.go({ name: "work" }); nav.openPanel({ kind: "routine", employeeId: id, routineId: r.id }); }}><StatusIcon s={r.status === "paused" ? "paused" : "routine"} /><span className="tt"><b>{r.name}</b><small>{r.status === "completed" ? "Schedule completed · review delivery" : describeSchedule(r, data.business?.timezone)}</small></span><span className="side">{r.created_by?.type === "agent" || r.set_up_by_employee ? "Set up by " + employee.name : "Set up by you"}</span></button></li>)}</ul>
        : <p className="foot">{employee.autonomous ? `${employee.name} hasn't set up any routines yet.` : `${employee.name} works when given an assignment and doesn't run routines.`}</p>)}
      {sub === "chores" && <p className="foot">What {employee.name} has planned to do once or noted for themselves. Nothing here waits for your yes.</p>}
      {sub === "chores" && brief === null && <p className="foot" role="status">What {employee.name} noted to do couldn&apos;t be loaded just now. <button className="link" onClick={rereadBrief}>Retry</button></p>}
      {sub === "chores" && (chores.length
        ? <ul className="row-list">{chores.map((r) => <li key={r.key}><button className="lrow" style={{ gridTemplateColumns: "20px minmax(0,1fr) auto" }} onClick={() => { if (r.chore?.from === "schedule") nav.go({ name: "work" }); r.open(); }}><StatusIcon s={r.s} /><span className="tt"><b>{r.title}</b><small>{r.why}</small></span><span /></button></li>)}</ul>
        : brief && (!employee.autonomous || routineCertainty === "confirmed") ? <p className="foot">{employee.name} has nothing planned right now.</p> : null)}
      {sub === "learned" && lessonsFailed && <p className="foot" role="status">What {employee.name} has learned couldn&apos;t be loaded just now. <button className="link" onClick={loadLessons}>Retry</button></p>}
      {sub === "learned" && !lessonsFailed && missed.map((m) => (
        <p className="foot" role="status" key={m.sessionId}>Not everything {employee.name} learned from work on {cafeWords(m.at, timeZone, { month: "short", day: "numeric" })} could be saved. <button className="link" onClick={() => nav.go({ name: "thread", id: m.sessionId })}>Open that work</button></p>
      ))}
      {sub === "learned" && !lessonsFailed && (lessons === null ? <div className="skeleton" style={{ height: 120 }} /> : lessons.length
        ? <div className="group">{lessons.map((l) => (
            <div className="g-row static" key={l.id}><Icon n="check" /><span className="tt"><b>{l.lesson}</b><small>{l.topic} · {l.source}{l.scope ? (l.scope === "cafe" ? " · shared café" : " · private employee") : ""}{l.author === "owner" ? " · your correction" : ""}</small></span>
              <AreYouSure question={`Make ${employee.name} forget this?`} action="Forget" onYes={() => run(l.scope ? "Native note removed" : `${employee.name} will no longer use that`, () => data.mutate(id, `${base}/lessons/${encodeURIComponent(l.id)}`, { method: "PATCH", json: { revision: l.revision, ...(l.scope ? { scope: l.scope } : {}) } }, () => setLessons(current => current?.filter(x => x.id !== l.id) ?? null)))}
                button={<button className="btn sm ghost" disabled={busy}>Forget</button>}>“{l.lesson}” {l.scope === "cafe" ? "is removed for the whole team" : `is no longer used by ${employee.name}`}.</AreYouSure></div>
          ))}</div>
        : <p className="foot">Nothing yet. Lessons {employee.name} keeps from your corrections and their own work appear here.</p>)}
      {sub === "learned" && !lessonsFailed && <p className="foot">{employee.name} keeps these across conversations. Native notes show their scope. Removing a note does not erase earlier conversation history.</p>}
      {sub === "files" && filesUnread && loadingFiles && <p className="foot" role="status">Looking for files in {employee.name}&apos;s conversations…</p>}
      {(sub === "files" && filesUnread && !loadingFiles) && <p className="foot" role="status">Some of {employee.name}&apos;s conversations couldn&apos;t be read just now, so this may be incomplete. <button className="link" onClick={() => void data.refresh()}>Retry</button></p>}
      {sub === "files" && (files.length ? <div className="group">{files.map((f) => <button key={f.key} className="g-row" onClick={f.open}><Icon n="doc" /><span className="tt"><b>{f.title}</b><small>{f.detail}</small></span><span className="v"><Icon n="right" sm /></span></button>)}</div> : (filesUnread ? null : <p className="foot">No files yet. Documents {employee.name} creates appear here.</p>))}
      {(["history", "active", "finished", "needs"].includes(sub)) && activityNotice}
      {sub === "history" && list(conversations, "No conversations yet.")}
      {sub === "active" && list(active, "Nothing in progress right now.")}
      {sub === "responsibilities" && <ResponsibilitiesPage employee={employee} programs={employee.responsibilities ?? []} library={library} latest={latest}
        onOpen={open} onSwitch={switchCard} onAdd={addOwn} onRetry={() => { setLibrary(undefined); setLibraryRead((n) => n + 1); }} />}
      {sub === "card" && card && <CardDetail card={card} name={employee.name} days={log ? responsibilityDays(log, card.id, timeZone) : []}
        jobs={brief?.jobs?.filter((job) => job.employeeId === id && job.responsibility === card.id) ?? []} onSwitch={switchCard} onAsk={() => void askAbout(card.title)} asking={askingAbout} />}
      {sub === "methods" && (methods.length
        ? <><div className="group">{methods.map((m) => <div className="g-row static" key={m.id}><span className="tt"><b>{m.title}</b><small>{methodWords(m)}</small></span></div>)}</div>
          <p className="foot">One good result is an observation, not proof. A way of working counts only after its result was measured.</p></>
        : brief ? <p className="foot">Nothing yet. Ways of working {employee.name} saves appear here with how often they worked.</p> : null)}
      {sub === "finished" && list(finished, "Nothing finished this week.")}
      {sub === "needs" && (needs.length ? <ul className="row-list">{needs.map((p) => <li key={pendingKey(p)}><button className="lrow" style={{ gridTemplateColumns: "20px minmax(0,1fr) auto" }} onClick={() => nav.go({ name: "thread", id: p.conversationId })}><StatusIcon s="needs" /><span className="tt"><b>{pendingTitle(p)}</b><small>Open the conversation to answer</small></span><span /></button></li>)}</ul> : unread ? null : <p className="foot">Nothing needs you.</p>)}
      {sub === "team" && <>
        <div className="group">{colleagues.map((c) => <button className="g-row" key={c.id} onClick={() => nav.go({ name: "employee", id: c.id })}><EmployeeMark employee={c} size={30} status state={data.employeeMood(c)} /><span className="tt"><b>{c.name}</b><small>{c.role}</small></span><span className="v"><Icon n="right" sm /></span></button>)}</div>
        <p className="foot">{employee.name} brings colleagues in when they can help. You don&apos;t need to set up a chain of command.</p>
      </>}
    </div></div>
  );

  return (
    <div className="scroll"><div className="col mgmt profile" style={style}>
      <div className="profile-hero"><div className="aura" /><EmployeeMark employee={employee} size={128} halo state={mood} />
        <h1>{employee.name}</h1><p>{employee.role}</p>
        <div className={"mood mood-" + mood} role="status">{statePending === "paused" ? "Pausing…" : statePending === "active" ? "Resuming…" : moodLine}</div>
        <div className="btnrow" style={{ justifyContent: "center", marginTop: 12 }}>
          <button className="btn emp" onClick={() => { const recent = conversations.find((c) => c.kind === "conversation"); nav.go(recent ? { name: "thread", id: recent.id } : { name: "home", employee: id }); }} disabled={employee.state !== "active"}>Message</button>
          <button className="btn" onClick={() => open("look")}>Edit</button></div>
        {incomplete && activityNotice}
        {saved && <div className="profile-saved" role="status"><Icon n="check" sm />{saved}</div>}
      </div>
      <div className="pulse-row" role="group" aria-label="This week">
        <button onClick={() => open("active")}><b className="tnum">{unread ? "…" : active.length}</b><span>In progress</span></button>
        <button className={needs.length ? "attn" : ""} onClick={() => open("needs")}><b className="tnum">{unread ? needs.length ? `${needs.length}+` : "…" : needs.length}</b><span>Needs you</span></button>
        <button onClick={() => open("finished")}><b className="tnum">{unread ? "…" : finished.length}</b><span>Finished</span></button>
      </div>
      <div className="cap">Responsibilities</div>
      <div className="group">
        {employee.responsibilities
          ? <Row ic="doc" label="Responsibilities" value={library === undefined ? "…" : `${onCount} on`} onClick={() => open("responsibilities")} />
          : <Row ic="doc" label="Role and objectives" value={employee.role} onClick={() => open("brief")} />}
        <Row ic="repeat" label="Routines" value={!employee.autonomous ? "Off" : routineCertainty === "refreshing" && !routines.length ? "…" : routineCertainty === "unavailable" ? "Unavailable" : `${routines.filter((r) => r.status === "active").length} on`} onClick={() => open("routines")} />
        <Row ic="check" label="Chores" value={chores.filter((r) => !r.chore?.over).length || (brief === undefined || (employee.autonomous && routineCertainty === "refreshing") ? "…" : brief === null || (employee.autonomous && failed(routineCertainty)) ? "Unavailable" : "None")} onClick={() => open("chores")} />
      </div>
      <p className="foot">{employee.autonomous ? `${employee.name} works independently on delegated responsibilities. New recurring commitments are proposed for your decision.` : `${employee.name} works when given an assignment.`}</p>
      <div className="cap">Knowledge</div>
      <div className="group">
        <Row ic="sliders" label="Learned from you" value={lessonsFailed ? "Unavailable" : lessons === null ? "…" : lessons.length} onClick={() => open("learned")} />
        <Row ic="doc" label="Ways of working" value={brief === undefined ? "…" : brief === null ? "Unavailable" : methods.length || "None"} onClick={() => open("methods")} />
        <Row ic="folder" label="Files" value={filesUnread ? files.length ? `${files.length}+` : "…" : files.length || "None"} onClick={() => open("files")} />
        <Row ic="compose" label="Conversations" value={unread ? "…" : conversations.length} onClick={() => open("history")} />
      </div>
      <HowItGoes name={employee.name} measures={measures} />
      <div className="cap">Works with</div>
      <div className="group">
        <Row ic="users" label="Colleagues" value={colleagues.length ? <span className="mini-stack">{colleagues.slice(0, 4).map((c) => <EmployeeMark key={c.id} employee={c} size={22} />)}</span> : "None"} onClick={() => open("team")} />
        <button className="g-row" onClick={() => nav.go({ name: "connections" })}><Icon n="plug" /><span>Systems</span><span className="v">Connections<Icon n="right" sm /></span></button>
      </div>
      <div className="group" style={{ marginTop: 24 }}>
        {employee.state === "paused"
          ? <button className="g-row" disabled={busy || !!statePending} aria-busy={busy || !!statePending} onClick={() => run(`${employee.name} resumed`, () => data.changeEmployeeState(id, "active"), `Resuming ${employee.name}…`)}><Icon n="play" /><span>{statePending === "active" ? "Resuming…" : `Resume ${employee.name}`}</span></button>
          : <button className="g-row" disabled={busy || !!statePending || employee.state !== "active"} aria-busy={busy || !!statePending} onClick={() => run(`${employee.name} is paused`, () => data.changeEmployeeState(id, "paused"), `Pausing ${employee.name}…`)}><Icon n="pause" /><span>{statePending === "paused" ? "Pausing…" : `Pause ${employee.name}`}</span></button>}
        {confirm
          ? <div className="g-row static"><span style={{ flex: 1 }}>Remove {employee.name}? Their access ends and ongoing work stops.</span><button className="btn danger sm" disabled={busy} onClick={async () => { if (await run(`${employee.name} removed`, () => data.removeEmployee(id))) nav.go({ name: "team" }); }}>Remove</button><button className="btn sm ghost" onClick={() => setConfirm(false)}>Cancel</button></div>
          : <button className="g-row danger" onClick={() => setConfirm(true)}><Icon n="x" /><span>Remove from team</span></button>}
      </div>
      <p className="foot">Pausing stops {employee.name}&apos;s routines and ongoing work until you resume. Removing ends their access.</p>
    </div></div>
  );
}
