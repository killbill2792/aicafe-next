import { z } from "zod";
import type { AgentSessionItem } from "../ai/managed-agents";
import { toastQuantities, toastReadToolName, type Contribution } from "../integration/business-mcp";
import type { SourceWindow, KnowledgeEvidence } from "../business/workforce-store";
import { nativeToolResult } from "./generative-ui";

export type SignedPage = Omit<SourceWindow,"pages"|"fingerprint"|"complete"> &
  {hash:string;next:string|null;terminal:boolean};
type ObservedPage = SignedPage & NonNullable<ReturnType<typeof toastQuantities>> & {receipt:string};
type Turn = {results:unknown[]; pages:Map<string,ObservedPage>; published:Set<string>};

function decoded(value:unknown) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value) as unknown; } catch { return undefined; }
}

// Consume only completed first-party calls. Provider history is never a
// grant. Discard raw page rows immediately after verification and projection.
export class ObservedResults {
  readonly turns = new Map<string,Turn>();
  constructor(private readonly verify:(receipt:string,payload:unknown)=>SignedPage | undefined) {}

  accept(item: AgentSessionItem) {
    if (item.type === "message" && item.status === "completed" && item.role === "assistant" &&
        item.phase === "final_answer" && item.turn_id) {
      this.turns.get(item.turn_id)?.results.push(item.content.filter(p=>p.type==="output_text").map(p=>p.text));
      return;
    }
    if (item.type !== "mcp_call" || item.server_label !== "aicafe" || item.status !== "completed" ||
        item.error != null || !item.turn_id) return;
    const envelope = nativeToolResult(decoded(item.output));
    if (!envelope.success || envelope.data.isError) return;
    const out = envelope.data.structuredContent ?? decoded(envelope.data.content
      .filter(p=>p.type==="text").map(p=>p.text).join(""));
    if (!out || typeof out !== "object") return;
    let turn = this.turns.get(item.turn_id);
    if (item.name === "render_spec" && "ok" in out && out.ok === true) {
      const result = decoded(item.arguments);
      if (result) turn?.results.push(result);
    } else if (item.name === "remember_cafe_knowledge" || item.name === "revise_cafe_knowledge") {
      const saved = z.object({evidence:z.object({measurement:z.object({amount:z.number()}),
        windows:z.array(z.object({fingerprint:z.string()}))})}).safeParse(out);
      if (saved.success) for (const w of saved.data.evidence.windows) turn?.published.add(w.fingerprint);
    } else if ("pageReceipt" in out && typeof out.pageReceipt === "string" && "payload" in out) {
      const receipt = out.pageReceipt;
      const page = this.verify(receipt,out.payload);
      if (!page || item.name !== toastReadToolName(page.operation)) return;
      const summary = toastQuantities(page.operation,out.payload);
      if (!summary) {
        console.info("aicafe.observation.unsupported");
        return;
      }
      if (!turn) {
        turn = {results:[],pages:new Map(),published:new Set()};
        this.turns.set(item.turn_id,turn);
      }
      turn.pages.set(JSON.stringify([page.operation,page.account,page.restaurantId,page.query]),
        {...page,receipt,...summary});
    }
  }
}

// One complete chain per provider scope. Repeated reads never multiply
// quantity. Do not stitch a range query onto a set of business dates.
export function observationSets(turn:Turn) {
  const chains = new Map<string,ObservedPage[]>();
  for (const page of turn.pages.values()) {
    const {page: _index,...range} = page.query;
    const key = JSON.stringify([page.operation,page.account,page.restaurantId,range]);
    const chain = chains.get(key) ?? [];
    chain.push(page);
    chains.set(key,chain);
  }
  const byScope = new Map<string,Map<string,ObservedPage[]>>();
  for (const chain of chains.values()) {
    chain.sort((a,b)=>Number(a.query.page)-Number(b.query.page));
    const first = chain[0];
    if (chain.some((p,i)=>Number(p.query.page)!==i+1 || p.terminal !== (i===chain.length-1))) {
      console.info("aicafe.observation.incomplete");
      continue;
    }
    const date = first.query.businessDate;
    if (date && chain.some(p=>[...p.dates].some(d=>d!==date))) continue;
    const key = JSON.stringify([first.operation,first.account,first.restaurantId,first.query.startDate,first.query.endDate]);
    const windows = byScope.get(key) ?? new Map();
    windows.set(date ?? "",chain);
    byScope.set(key,windows);
  }
  return [...byScope.values()].flatMap(windows=>{
    const dates = [...windows.keys()].sort();
    // Never describe disconnected observations as a continuous period.
    const days = dates.filter(Boolean).map(d=>Date.parse(d.slice(0,4)+"-"+d.slice(4,6)+"-"+d.slice(6)));
    if (days.some((day,i)=>!Number.isFinite(day) || i>0 && day-days[i-1]!==86_400_000)) {
      console.info("aicafe.observation.incomplete");
      return [];
    }
    const pages = dates.flatMap(k=>windows.get(k)!);
    const orders = new Set<string>(), groups = new Map<string,number>();
    for (const page of pages) {
      for (const id of page.orderIds) {
        if (orders.has(id)) return [];
        orders.add(id);
      }
      for (const [key,n] of page.quantities) groups.set(key,(groups.get(key)??0)+n);
    }
    if (!groups.size) return [];
    const selectionGroups = [...groups].map(([key,quantity],id)=>{
      type Selection = {name:string; id?:string};
      const {item,modifiers} = JSON.parse(key) as {item:Selection;modifiers:Selection[]};
      return {id,item,modifiers,labels:[item.name,...modifiers.map(m=>m.name)],quantity,dimension:key};
    });
    return [{receipts:pages.map(p=>p.receipt), orders:orders.size, selectionGroups}];
  });
}

// A match only corroborates an independently computed amount. Never use
// an amount supplied by the projection or a display as the stored value.
function reported(value: unknown, amount: number): boolean {
  if (typeof value === "number") return value === amount;
  if (typeof value === "string") {
    const text = value.replace(/(\d),(?=\d{3}(?!\d))/g,"$1");
    return text.match(/-?\d+(?:\.\d+)?/g)?.some(token => Number(token) === amount) ?? false;
  }
  return !!value && typeof value === "object" && Object.values(value).some(v=>reported(v,amount));
}

export const matchedObservations = z.object({
  observedCalculations: z.array(z.object({
    windowSet: z.number().int().nonnegative(),
    reportedComponents: z.array(z.object({
      reportedQuantity: z.number(),
      selectionGroupIds: z.array(z.number().int().nonnegative()),
    }).strict()),
  }).strict()),
}).strict();

export type ObservationSet = ReturnType<typeof observationSets>[number] & {windows: SourceWindow[]};

// Only connector dimensions and verified quantities become shared knowledge.
// The matcher cannot supply a label, decide visibility or declare a day closed.
export function observedContribution(
  set: ObservationSet, calculation: z.infer<typeof matchedObservations>["observedCalculations"][number],
  results: unknown[], employee: string, timezone?: string,
): { contribution: Contribution; dimensions: string[]; references: {system:string;scope:string;kind:string;id:string}[]; calculation: NonNullable<KnowledgeEvidence["calculation"]> } | undefined {
  // A calculation can report its components without ever stating the sum.
  // Verify every part independently and count each source group only once.
  const selected = new Set<number>();
  let allReported = true;
  for (const { selectionGroupIds, reportedQuantity } of calculation.reportedComponents) {
    const ids = [...new Set(selectionGroupIds)];
    if (!ids.length || ids.some(i => !set.selectionGroups[i] || selected.has(i))) return;
    const subtotal = ids.reduce((n, i) => n + set.selectionGroups[i].quantity, 0);
    if (subtotal !== reportedQuantity) return;
    allReported &&= reported(results, subtotal);
    for (const id of ids) selected.add(id);
  }
  if (!selected.size) return;
  const groups = [...selected].map(i => set.selectionGroups[i]).sort((a,b) => a.dimension.localeCompare(b.dimension));
  const amount = groups.reduce((n,g) => n + g.quantity, 0);
  if (!Number.isFinite(amount) || (!allReported && !reported(results, amount))) return;

  const first = set.windows[0], last = set.windows.at(-1)!;
  const period = first.query.businessDate ?
    first.query.businessDate+" through "+last.query.businessDate :
    first.query.startDate+" to "+first.query.endDate;
  const labels = groups.map(g=>g.labels.join(" / "));
  const variant = groups.map((g,i)=>labels[i]+" × "+g.quantity).join("; ");
  const method = "Sum of parent selection quantities grouped by item and modifiers, excluding deleted, voided and test sales";
  const cutoff = last.observedAt;
  const limitations = "Includes any partial business day. No closeout, refunds or later adjustments verified.";
  const contribution: Contribution = {
    subject: labels.join(", "), topic: "Selection quantities "+period, effectiveFrom: cutoff,
    source: [employee, first.operation, set.orders+" distinct orders", set.windows.length+" complete source windows",
      "Signed pages and quantities verified by the application as of "+cutoff].join(" · "),
    lesson: [amount+" units in total", variant, period, limitations].join(" · "),
    status: "proposed",
    measurement: {
      metric:"Selection quantity", unit:"units", amount, method, grain:"item and modifier combination",
      period, variant, limitations, coverage:"partial", timezone, pages:set.receipts,
    },
  };
  const references = new Map<string,{system:string;scope:string;kind:string;id:string}>();
  for (const group of groups) {
    for (const [index,selection] of [group.item,...group.modifiers].entries()) {
      if (!selection.id) continue;
      const kind = index ? "modifier" : "menuItem";
      references.set(kind+selection.id,{system:"toast",scope:first.restaurantId,kind,id:selection.id});
    }
  }
  return {
    references:[...references.values()], contribution, dimensions: groups.map(g => g.dimension),
    calculation: { operation: "sum", inputs: groups.map(({labels,quantity}) => ({labels,quantity})) },
  };
}
