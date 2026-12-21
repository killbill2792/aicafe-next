import { createHash } from "node:crypto";
import { z } from "zod";
import type { AgentSessionItem } from "../ai/managed-agents";
import { addCalendarDays, localClock, sourceBusinessDay, toastQuantities, toastReadToolName, type Contribution } from "../integration/business-mcp";
import type { SourceWindow, KnowledgeEvidence, KnowledgeVersion, CafeKnowledgeInput, ReviewPeriod } from "../business/workforce-store";
import { nativeToolResult } from "./generative-ui";

export type SignedPage = Omit<SourceWindow,"pages"|"fingerprint"|"complete"> &
  {hash:string;next:string|null;terminal:boolean};
type ObservedPage = SignedPage & NonNullable<ReturnType<typeof toastQuantities>> & {receipt:string; hashes:string[]};
type Turn = {evidence:KnowledgeVersion[]; proposed:boolean; answers:string[]; results:unknown[]; pages:Map<string,ObservedPage>};

function decoded(value:unknown) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value) as unknown; } catch { return undefined; }
}

// Consume only completed first-party calls. Provider history is never a
// grant. Discard raw page rows immediately after verification and projection.
export class ObservedResults {
  readonly failures=new Map<string,{name:string;turnId:string}>();
  readonly completedCalls=new Set<string>();
  readonly turns = new Map<string,Turn>();
  constructor(private readonly verify:(receipt:string,payload:unknown)=>SignedPage | undefined,
    private readonly signOperation?:(identity:string)=>string) {}

  private turn(id:string) {
    const found = this.turns.get(id);
    if (found) return found;
    const turn:Turn = {results:[],answers:[],evidence:[],proposed:false,pages:new Map()};
    this.turns.set(id,turn);
    return turn;
  }
  accept(item: AgentSessionItem) {
    if (item.type === "message" && item.status === "completed" && item.role === "assistant" &&
        item.phase === "final_answer" && item.turn_id) {
      const parts = item.content.filter(p=>p.type==="output_text").map(p=>p.text);
      const turn = this.turns.get(item.turn_id);
      turn?.results.push(parts);
      turn?.answers.push(...parts);
      return;
    }
    if(this.signOperation && item.type==="mcp_call" && item.turn_id && item.name){
      const args=decoded(item.arguments);
      // The SDK delivers arguments as unknown. Compare complete JSON objects
      // regardless of encoding or property order. Missing arguments cannot
      // identify a recovery, but the native item still identifies a failure.
      const operation=args && typeof args==="object" && !Array.isArray(args) && item.server_label
        ? this.signOperation(JSON.stringify([item.server_label,item.name,args],(_key,value)=>
          value && typeof value==="object" && !Array.isArray(value)
            ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])) : value))
        : undefined;
      const result=item.server_label==="aicafe"?nativeToolResult(decoded(item.output)):undefined;
      if(item.error!=null || item.status==="failed" || (result?.success && result.data.isError)){
        const key=operation ?? this.signOperation(JSON.stringify(["unidentified",item.id]));
        this.failures.set(key,{name:item.name,turnId:item.turn_id});
        this.completedCalls.delete(key);
      }else if(operation && item.status==="completed" && (item.server_label!=="aicafe" || result?.success)){
        this.failures.delete(operation);
        this.completedCalls.add(operation);
      }
    }
    if (item.type !== "mcp_call" || item.server_label !== "aicafe" || item.status !== "completed" ||
        item.error != null || !item.turn_id) return;
    const envelope = nativeToolResult(decoded(item.output));
    if (!envelope.success || envelope.data.isError) return;
    const out = envelope.data.structuredContent ?? decoded(envelope.data.content
      .filter(p=>p.type==="text").map(p=>p.text).join(""));
    if (!out || typeof out !== "object") return;
    if (["cafe_knowledge","remember_cafe_knowledge","revise_cafe_knowledge"].includes(item.name)) {
      const rows = Array.isArray(out) ? out : "knowledge" in out && Array.isArray(out.knowledge) ? out.knowledge : [out];
      for (const row of rows) {
        if (!row || row.role || row.retired || row.basis_changed || row.status === "contradicted" ||
            !z.uuid().safeParse(row.id).success || !Number.isInteger(row.revision)) continue;
        const turn = this.turn(item.turn_id);
        if (item.name !== "cafe_knowledge" && row.evidence?.review) turn.proposed = true;
        if (row.evidence?.measurement && !row.evidence.outcome) turn.evidence.push({id:row.id,revision:row.revision});
      }
    }
    const turn = this.turns.get(item.turn_id);
    if (item.name === "render_spec" && "ok" in out && out.ok === true) {
      const result = decoded(item.arguments);
      if (result) turn?.results.push(result);
    } else if ("pageReceipt" in out && typeof out.pageReceipt === "string" && "payload" in out) {
      const receipt = out.pageReceipt;
      const page = this.verify(receipt,out.payload);
      if (!page || item.name !== toastReadToolName(page.operation)) return;
      this.capture(item.turn_id,receipt,page,out.payload);
    }
  }

  capture(id:string, receipt:string, page:SignedPage, payload:unknown) {
    const summary = toastQuantities(page.operation,payload);
    if (!summary) {
      console.info("aicafe.observation.unsupported");
      return;
    }
    // This transient digest ignores transport pagination and preserves
    // corrections to any underlying order, including a late void.
    const hashes = Array.isArray(payload) ? payload.map(row=>createHash("sha256").update(JSON.stringify(row)).digest("hex")) : [page.hash];
    this.turn(id).pages.set(JSON.stringify([page.operation,page.account,page.restaurantId,page.query]),
      {...page,receipt,hashes,...summary});
  }
}

// One complete chain per provider scope. Repeated reads never multiply
// quantity. Do not stitch a range query onto a set of business dates.
export function observationSets(turn:Turn) {
  const scopeKey = (page:ObservedPage, queryDigest:string) =>
    JSON.stringify([page.operation,page.account,page.restaurantId,queryDigest]);
  const byQuery = new Map([...turn.pages.values()].map(page => [
    scopeKey(page,createHash("sha256").update(JSON.stringify(page.query)).digest("hex")),page,
  ]));
  const byScope = new Map<string,Map<string,ObservedPage[]>>();
  // Follow the verified Link receipt. The provider can add its effective
  // page size to the continuation without changing the measured scope.
  for (const first of byQuery.values()) {
    if (first.query.page !== "1") continue;
    const chain = [first];
    let tail = first;
    while (!tail.terminal && tail.next) {
      const next = byQuery.get(scopeKey(tail,tail.next));
      if (!next || Number(next.query.page) !== chain.length + 1) break;
      chain.push(next);
      tail = next;
    }
    if (!tail.terminal || tail.next) {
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
    const runs:Map<string,ObservedPage[]>[]=[];
    let previous:number|undefined;
    for (const d of [...windows.keys()].sort()) {
      const day=Date.parse(d.slice(0,4)+"-"+d.slice(4,6)+"-"+d.slice(6));
      if (previous===undefined || day-previous!==86400000) runs.push(new Map());
      runs.at(-1)!.set(d,windows.get(d)!);
      previous=day;
    }
    return runs;
  }).flatMap(windows=>{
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
    const checks = pages.flatMap(page=>page.checks);
    const ids = checks.flatMap(c=>c.id ? [c.id] : []);
    if (ids.length !== new Set(ids).size) return [];
    const selectionGroups = [...groups].map(([key,quantity],id)=>{
      type Selection = {name:string; id?:string};
      const {item,modifiers} = JSON.parse(key) as {item:Selection;modifiers:Selection[]};
      return {id,item,modifiers,labels:[item.name,...modifiers.map(m=>m.name)],quantity,dimension:key};
    });
    const content = createHash("sha256").update(pages.flatMap(p=>p.hashes).sort().join("")).digest("hex");
    const windowChecks=dates.map(date=>windows.get(date)!.flatMap(page=>page.checks));
    return [{checks,windowChecks,content,receipts:pages.map(p=>p.receipt), orders:orders.size, selectionGroups}];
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

const quantityMethod = "Sum of parent selection quantities grouped by item and modifiers, excluding deleted, voided and test sales";
type SelectionCalculation = {reportedComponents:{reportedQuantity:number;selectionGroupIds:number[]}[]};
type Aggregate = {field:NonNullable<Projection["field"]>;selectedGroupIds:number[];onChecksContainingAnyGroupIds:number[];reportedAmount:number};

type ObservedSet = ReturnType<typeof observationSets>[number];
export type ObservationSet = Omit<ObservedSet,"windowChecks"> & Partial<Pick<ObservedSet,"windowChecks">> & {windows: SourceWindow[]};

// Only connector dimensions and verified quantities become shared knowledge.
// The matcher cannot supply a label, decide visibility or declare a day closed.
export function observedContribution(
  set: ObservationSet, calculation: SelectionCalculation,
  results: unknown[], employee: string, timezone?: string, closeoutHour?:number,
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
  const method = quantityMethod;
  const cutoff = last.observedAt;
  const closed = closedPeriod(set.windows,timezone,closeoutHour);
  const limitations = closed ? undefined : "Includes any partial business day. No closeout, refunds or later adjustments verified.";
  const contribution: Contribution = {
    subject: labels.join(", "), topic: "Selection quantities "+period, effectiveFrom: cutoff,
    source: [employee, first.operation, set.orders+" distinct orders", set.windows.length+" complete source windows",
      "Signed pages and quantities verified by the application as of "+cutoff].join(" · "),
    lesson: [amount+" units in total", variant, period, limitations ?? "At observation time, subject to later adjustments."].join(" · "),
    status: "proposed",
    measurement: {
      metric:"Selection quantity", unit:"units", amount, method, grain:"item and modifier combination",
      period, variant:labels.join("; "), limitations, coverage:closed ? "complete" : "partial", timezone, closeoutHour, pages:set.receipts,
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

export function closedPeriod(windows:SourceWindow[], zone?:string, hour?:number) {
  if (!zone || hour === undefined || !Number.isInteger(hour) || hour<0 || hour>23 || !windows.length) return false;
  try {
    return windows.every(w=>w.complete && /^\d{8}$/.test(w.query.businessDate) &&
      w.query.businessDate < sourceBusinessDay(new Date(w.observedAt),zone,hour).replaceAll("-",""));
  } catch { return false; }
}

export function locationClock(locations:unknown, restaurantId:string) {
  const parsed = z.object({locations:z.array(z.unknown())}).safeParse(locations);
  if (!parsed.success) return;
  const matches = parsed.data.locations.flatMap(row=>{
    const result = z.object({restaurant_guid:z.literal(restaurantId),toast_time_zone:z.string().min(1),
      closeout_hour:z.number().int().min(0).max(23)}).safeParse(row);
    return result.success ? [result.data] : [];
  });
  if (matches.length !== 1) return;
  return {zone:matches[0].toast_time_zone,hour:matches[0].closeout_hour};
}

type Projection = NonNullable<KnowledgeEvidence["projection"]>;


// The program chooses the dimensions. Only source values participate in the
// sum. No customer identifiers, rows, payment details or free text persist.
export function project(set:ObservationSet, spec:Projection, currency?:string|null) {
  const {field="quantity",dimensions,eligible=[]} = spec;
  const line = field === "quantity" || field === "price";
  if (line !== !!dimensions.length) return;
  const money = field !== "quantity" && field !== "checks";
  if (money && (!currency || !/^[A-Z]{3}$/.test(currency))) return;
  const unit = money ? currency! : line ? "units" : "checks";
  const selected = new Set(dimensions);
  const qualifies = new Set(eligible);
  const checks = set.checks.filter(c=>!qualifies.size || c.selections.some(s=>qualifies.has(s.dimension)));
  const values = line ? checks.flatMap(c=>c.selections.filter(s=>selected.has(s.dimension))
    .map(s=>field==="price" ? s.price : s.quantity)) : checks.map(c=>field==="checks"?1:c.fields[field]);
  const groups = new Map<number,number>();
  for (const value of values) {
    if (value === undefined || !Number.isFinite(value)) return;
    groups.set(value,(groups.get(value)??0)+1);
  }
  const inputs = [...groups].map(([value,count])=>({labels:[field,String(value),"×",String(count)],quantity:value*count}));
  if (!inputs.length) inputs.push({labels:[field,"No matching rows"],quantity:0});
  const raw = inputs.reduce((n,input)=>n+input.quantity,0);
  const digits = money ? new Intl.NumberFormat("en",{style:"currency",currency:unit}).resolvedOptions().maximumFractionDigits : undefined;
  const total = digits===undefined ? raw : Number(raw.toFixed(digits));
  if (!Number.isFinite(total)) return;
  return {total,unit,denominator:checks.length,inputs,digits};
}

export function observationIdentity(set:Pick<ObservationSet,"windows">,projection:Projection) {
  const scope=set.windows.map(({operation,restaurantId,account,query})=>
    [operation,restaurantId,account,query.businessDate,query.startDate,query.endDate]);
  return [scope,projection.field??"quantity",[...projection.dimensions].sort(),[...(projection.eligible??[])].sort()];
}

function projectionFingerprint(checks:ObservationSet["checks"], spec:Projection) {
  const {field="quantity",dimensions,eligible=[]}=spec;
  const selected=new Set(dimensions), cohort=new Set(eligible);
  const values=checks.flatMap(check=>{
    if (cohort.size && !check.selections.some(line=>cohort.has(line.dimension))) return [];
    const lines=check.selections.filter(line=>selected.has(line.dimension)).map(line=>JSON.stringify([
      line.dimension,field==="price"?line.price:line.quantity,
      field==="quantity" && cohort.size ? line.price : undefined,
    ])).sort();
    return [JSON.stringify([check.id,field==="checks"?1:check.fields[field],lines])];
  }).sort();
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

// The page receipt preserves source provenance. The independent projection
// fingerprint treats pagination and fields unused by this measurement alike.
export function projectionSources(set:ObservationSet, spec:Projection) {
  const {windowChecks,windows}=set;
  if (!windowChecks || windowChecks.length!==windows.length)
    return {windows,contentDigest:set.content};
  const scoped=windows.map((window,i)=>({...window,projectionFingerprint:projectionFingerprint(windowChecks[i],spec)}));
  const contentDigest=createHash("sha256").update(JSON.stringify(scoped.map(w=>w.projectionFingerprint))).digest("hex");
  return {windows:scoped,contentDigest};
}

export function reportedAggregate(set:ObservationSet, spec:Aggregate, results:unknown[], currency?:string|null) {
  const keys = (ids:number[])=>[...new Set(ids)].map(i=>set.selectionGroups[i]?.dimension).sort();
  const dimensions=keys(spec.selectedGroupIds),eligible=keys(spec.onChecksContainingAnyGroupIds);
  if ([...dimensions,...eligible].some(d=>!d)) return;
  const projection = {field:spec.field,dimensions,eligible};
  const sum = project(set,projection,currency);
  if (!sum || sum.total !== spec.reportedAmount || !reported(results,sum.total)) return;
  return projection;
}

export function projectedValue(set:ObservationSet, projection:Projection, clock:ReturnType<typeof locationClock>,
  currency?:string|null):CafeKnowledgeInput|undefined {
  const sum = project(set,projection,currency);
  if (!sum) return;
  const {total,unit,denominator} = sum;
  const first=set.windows[0],last=set.windows.at(-1)!;
  const period = first.query.businessDate ? first.query.businessDate+" through "+last.query.businessDate :
    first.query.startDate+" to "+first.query.endDate;
  const label = (dimension:string) => {
    const {item,modifiers} = JSON.parse(dimension);
    return [item.name,...modifiers.map((m:{name:string})=>m.name)].join(" / ");
  };
  const variant = projection.dimensions.map(label).join("; ") +
    (projection.eligible?.length ? " on checks containing "+projection.eligible.map(label).join(" or ") : "");
  const field = projection.field ?? "quantity";
  // Selection price is the provider line amount. Sum it once across the
  // same matched checks, never multiply by the reported unit count.
  const prices=field==="quantity" && projection.eligible?.length ? project(set,{...projection,field:"price"},currency) : undefined;
  const lineSales=prices ? {amount:prices.total,currency:prices.unit} : undefined;
  const variants=field==="quantity" && !projection.eligible?.length
    ? projection.dimensions.map(d=>({label:label(d),amount:set.selectionGroups.find(g=>g.dimension===d)?.quantity??0})) : undefined;
  const grain = projection.dimensions.length ? "item and modifier combination" : "check";
  const metric = field==="netSales"?"Sales net of recorded item refunds by sale date":
    field==="itemRefunds"?"Recorded item refunds by sale date":field === "quantity" ? "Selection quantity" : field === "checks" ? "Check count" : grain+" "+field;
  const method = field==="netSales"?"Closed check amount less item refunds once, by sale date":
    field==="itemRefunds"?"Closed check item refunds by original sale date, independent of settlement":
    field === "quantity" ? quantityMethod : "Sum of "+field+" by "+grain+", excluding deleted, voided and test sales";
  const coverage = closedPeriod(set.windows,clock?.zone,clock?.hour) ? "complete" : "partial";
  return {subject:variant || metric,topic:metric+" · "+period,status:"proposed",effectiveFrom:last.observedAt,
    source:[first.operation,denominator+" eligible checks",last.observedAt].join(" · "),
    lesson:[total+" "+unit,variant,period,denominator+" eligible checks",
      lineSales && lineSales.amount+" "+lineSales.currency+" in recorded line sales",
      "At observation time. Later adjustments and incremental impact unverified."].filter(Boolean).join(" · "),
    evidence:{basis:[],...projectionSources(set,projection),projection,variants,lineSales,eligibleChecks:denominator,calculation:{operation:"sum",inputs:sum.inputs,digits:sum.digits},
      measurement:{metric,amount:total,unit,grain,method,period,variant,coverage,timezone:clock?.zone,closeoutHour:clock?.hour,
        ...(coverage==="partial"?{limitations:"Business day closeout unverified."}:{})}}};
}

export function reviewDayCount(period: ReviewPeriod) {
  if (!z.iso.date().safeParse(period.from).success || !z.iso.date().safeParse(period.through).success ||
      period.from > period.through) return 0;
  return (Date.parse(period.through)-Date.parse(period.from))/86400000+1;
}

export function windowScope({account,operation,restaurantId,query:{businessDate:_,...filters}}:SourceWindow) {
  return JSON.stringify([account,operation,restaurantId,Object.entries(filters).sort()]);
}

export function completeReviewPeriod(windows:SourceWindow[], period:ReviewPeriod, zone:string, hour:number) {
  const count=reviewDayCount(period);
  return count>0 && windows.length===count && closedPeriod(windows,zone,hour) &&
    windows.every((w,i)=>windowScope(w)===windowScope(windows[0]) &&
      w.query.businessDate===addCalendarDays(period.from,i).replaceAll("-",""));
}

export function dailyObservationMatches(candidate:KnowledgeEvidence, baseline:KnowledgeEvidence, window:SourceWindow) {
  const {measurement:m, windows:dates, calculation, projection}=candidate;
  const base=baseline.measurement;
  const shape=(value:KnowledgeEvidence["projection"])=>value &&
    [value.field??"quantity",[...value.dimensions].sort(),[...(value.eligible??[])].sort()];
  return !!m && !!base && m.coverage==="complete" && !m.assumptions && !m.limitations &&
    m.metric===base.metric && m.unit===base.unit && m.method===base.method && m.grain===base.grain &&
    m.variant===base.variant && m.timezone===base.timezone && m.closeoutHour===base.closeoutHour &&
    !!calculation && calculation.operation==="sum" && !projection?.eligible?.length &&
    JSON.stringify(shape(projection))===JSON.stringify(shape(baseline.projection)) &&
    dates?.length===1 && !!dates[0].projectionFingerprint && dates[0].query.businessDate===window.query.businessDate &&
    windowScope(dates[0])===windowScope(window) && closedPeriod(dates,m.timezone,m.closeoutHour);
}

export function combineDailyObservations(baseline:KnowledgeEvidence, parts:KnowledgeEvidence[], basis:KnowledgeVersion[]):CafeKnowledgeInput|undefined {
  const first=parts[0], last=parts.at(-1);
  if (!first?.measurement || !last?.measurement || !baseline.projection) return;
  const windows=parts.flatMap(p=>p.windows??[]);
  const inputs=parts.flatMap(p=>p.calculation?.inputs??[]);
  const digits=first.calculation?.digits;
  if (!inputs.length || windows.length!==parts.length || parts.some(p=>p.calculation?.digits!==digits)) return;
  const raw=inputs.reduce((sum,i)=>sum+i.quantity,0);
  const amount=digits===undefined ? raw : Number(raw.toFixed(digits));
  if (!Number.isFinite(amount)) return;
  const period=windows[0].query.businessDate+" through "+windows.at(-1)!.query.businessDate;
  const effectiveFrom=windows.reduce((latest,w)=>Date.parse(w.observedAt)>Date.parse(latest)?w.observedAt:latest,windows[0].observedAt);
  const measurement={...first.measurement,amount,period};
  const variants=first.variants && parts.every(p=>p.variants?.length===first.variants!.length &&
    p.variants.every((item,i)=>item.label===first.variants![i].label))
    ? first.variants.map(({label},i)=>({label,amount:parts.reduce((sum,p)=>sum+p.variants![i].amount,0)})) : undefined;
  const eligibleChecks=parts.every(p=>p.eligibleChecks!==undefined)
    ? parts.reduce((sum,p)=>sum+p.eligibleChecks!,0) : undefined;
  const contentDigest=createHash("sha256").update(JSON.stringify(windows.map(w=>w.projectionFingerprint))).digest("hex");
  return {subject:measurement.variant||measurement.metric,topic:measurement.metric+" · "+period,
    lesson:amount+" "+measurement.unit+" · "+period+" · Closed daily observations. Later adjustments unverified.",
    source:windows[0].operation+" · "+windows.length+" closed days",effectiveFrom,status:"proposed",
    evidence:{basis,windows,projection:baseline.projection,measurement,variants,eligibleChecks,contentDigest,
      calculation:{operation:"sum",inputs,digits}}};
}

// An explicit trial uses its approved business dates. Older plans retain
// their matching-weekday behavior. A late webhook cannot move either cutoff.
export function reviewWindows(baseline:KnowledgeEvidence, appliedAt:string, due:number, period?:ReviewPeriod, adoptionDay?:string) {
  const {windows,measurement:m,projection} = baseline;
  if (!windows?.length || !projection || !m?.timezone || m.closeoutHour === undefined ||
      m.coverage !== "complete" || m.limitations || m.assumptions ||
      !closedPeriod(windows,m.timezone,m.closeoutHour)) return;
  const dates = windows.map(w=>w.query.businessDate.replace(/^(....)(..)(..)$/, "$1-$2-$3"));
  const applied = adoptionDay ?? localClock(new Date(appliedAt),m.timezone).today;
  const last = dates.at(-1)!;
  const closed = addCalendarDays(sourceBusinessDay(new Date(due*1000),m.timezone,m.closeoutHour),-1);
  if (period) {
    const count=reviewDayCount(period);
    if (!count || (adoptionDay ? period.from<applied : period.from<=applied) ||
        period.through>closed || last>=period.from ||
        windows.some((w,i)=>windowScope(w)!==windowScope(windows[0]) || dates[i]!==addCalendarDays(dates[0],i))) return;
    return Array.from({length:count},(_,i)=>({...windows[0],query:{...windows[0].query,
      businessDate:addCalendarDays(period.from,i).replaceAll("-","")}}));
  }
  const shift = Math.floor((Date.parse(closed)-Date.parse(last))/(7*86400000))*7;
  if (!Number.isFinite(shift) || shift<=0) return;
  const first=addCalendarDays(dates[0],shift);
  if (last>=applied || (adoptionDay ? first<applied : first<=applied) ||
      windows.some((w,i)=>w.restaurantId!==windows[0].restaurantId || w.account!==windows[0].account ||
        w.operation!==windows[0].operation || dates[i]!==addCalendarDays(dates[0],i))) return;
  return windows.map((w,i)=>({...w,query:{...w.query,businessDate:addCalendarDays(dates[i],shift).replaceAll("-","")}}));
}

// Index source dimensions, never arbitrary subsets that happen to add up to
// the same number. The display can corroborate a source total but cannot
// supply its value, labels, dates or authority. Keep the actual variants.
export function selectObservations(sets:ObservationSet[],results:unknown[],currency?:string|null) {
  const sourceGroups:{windowSet:number;dimensions:string[]}[]=[];
  const observedCalculations:(SelectionCalculation & {windowSet:number})[]=[];
  const reportedAggregates:(Aggregate & {windowSet:number})[]=[];
  const text=JSON.stringify(results).normalize("NFKC").toLowerCase();
  const words=new Set(text.match(/[\p{L}\p{N}]+/gu));
  const mentions=(s:string)=>text.includes(s.normalize("NFKC").toLowerCase());
  const totals=new Map<number,Set<number>>();
  sets.forEach((set,windowSet)=>{
    const buckets=new Map<string,Set<number>>();
    const add=(key:string,id:number)=>{
      const group=buckets.get(key)??new Set<number>();
      group.add(id);
      buckets.set(key,group);
    };
    for(const g of set.selectionGroups){
      add(g.dimension,g.id);
      for(const [i,label] of g.labels.entries()){
        const normalized=label.normalize("NFKC").toLowerCase();
        if(mentions(label))add(JSON.stringify([i===0,normalized]),g.id);
        // Source-derived tokens support shared modifiers across variants.
        for(const token of normalized.match(/[\p{L}\p{N}]+/gu)??[])
          if(words.has(token))add(JSON.stringify([i===0,token]),g.id);
      }
    }
    // Preserve the exact named subset in addition to a whole-store
    // aggregate. Only actual connector labels can supply this grouping.
    // A token match alone cannot establish a recipe, class or equivalence.
    const indexed=new Map<string,Set<string>>();
    for(const g of set.selectionGroups){
      for(const [i,label] of g.labels.entries()){
        const normalized=label.normalize("NFKC").toLowerCase();
        if(!mentions(label))continue;
        const key=JSON.stringify([i===0,normalized]);
        if(indexed.has(key))continue;
        const pattern=normalized.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
        if(!pattern.length)continue;
        const dims=new Set<string>();
        for(const candidate of set.selectionGroups){
          if(candidate.labels.some((name,j)=>{
            if((i===0)!==(j===0))return false;
            const tokens=name.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
            return tokens.some((_,k)=>pattern.every((word,n)=>tokens[k+n]===word));
          }))dims.add(candidate.dimension);
        }
        if(dims.size)indexed.set(key,dims);
      }
    }
    const choices=new Map<string,number[]>();
    for(const group of buckets.values()){
      const ids=[...group];
      choices.set(ids.join(","),ids);
    }
    const groups=[...choices.values()].sort((a,b)=>b.length-a.length);
    const combined=new Set<number>();
    for(const ids of groups){
      // A reported grand total cannot consume its independently reported
      // subgroups. Suppress only redundant individual component records.
      if(ids.length===1 && combined.has(ids[0]))continue;
      const parts=ids.map(id=>set.selectionGroups[id]);
      const sum=parts.reduce((n,g)=>n+g.quantity,0);
      if(ids.length===1 && !parts[0].labels.some(mentions))continue;
      if(!reported(results,sum) && !parts.every(g=>reported(results,g.quantity)))continue;
      if(ids.length===1 && !parts[0].labels.every(mentions) && set.selectionGroups.length>1)continue;
      if(groups.some(other=>other!==ids && other.length===ids.length &&
        other.reduce((n,i)=>n+set.selectionGroups[i].quantity,0)===sum &&
        other.every(i=>set.selectionGroups[i].labels.every(mentions))) &&
        !parts.every(g=>g.labels.every(mentions)))continue;
      ids.forEach(i=>combined.add(i));
      observedCalculations.push({windowSet,reportedComponents:parts.map(g=>({selectionGroupIds:[g.id],reportedQuantity:g.quantity}))});
    }
    const seenGroups=new Set<string>();
    for(const dims of indexed.values()){
      const dimensions=[...dims].sort();
      const key=JSON.stringify(dimensions);
      if(seenGroups.has(key))continue;
      seenGroups.add(key);
      // Avoid unrelated single selections where a more specific grouping
      // contains them. Each component is already pinned in that calculation.
      if(dimensions.length===1 && [...indexed.values()].some(s=>s.size>1 && s.has(dimensions[0])))continue;
      if(dimensions.length===set.selectionGroups.length && indexed.size>1)continue;
      sourceGroups.push({windowSet,dimensions});
    }
    const record=(field:Aggregate["field"],selectedGroupIds:number[]=[],onChecksContainingAnyGroupIds:number[]=[])=>{
      const dimensions=selectedGroupIds.map(i=>set.selectionGroups[i].dimension);
      const eligible=onChecksContainingAnyGroupIds.map(i=>set.selectionGroups[i].dimension);
      const value=project(set,{field,dimensions,eligible},currency);
      if(!value || !reported(results,value.total))return;
      const seen=totals.get(value.total)??new Set<number>();
      seen.add(windowSet);
      totals.set(value.total,seen);
      reportedAggregates.push({field,windowSet,selectedGroupIds,onChecksContainingAnyGroupIds,reportedAmount:value.total});
    };
    for(const field of ["checks","amount","taxAmount","totalAmount","itemRefunds","netSales"] as const)record(field);
    // Enumerate actual co-occurrences among explicitly named dimensions.
    // Require a distinct reported denominator and measured numerator.
    const named=new Map(set.selectionGroups.filter(g=>g.labels.every(mentions)).map(g=>[g.dimension,g]));
    const pairs=new Map<number,Set<number>>();
    for(const check of set.checks){
      const present=new Set(check.selections.flatMap(s=>named.get(s.dimension)??[]));
      for(const selected of present)for(const eligible of present){
        if(selected.item.name===eligible.item.name)continue;
        const ids=pairs.get(selected.id)??new Set<number>();
        ids.add(eligible.id);
        pairs.set(selected.id,ids);
      }
    }
    for(const [selected,eligible] of pairs)for(const condition of eligible){
      const projection={dimensions:[set.selectionGroups[selected].dimension],eligible:[set.selectionGroups[condition].dimension]};
      const paired=project(set,projection);
      if(paired && paired.denominator!==paired.total && paired.total!==set.selectionGroups[selected].quantity &&
        reported(results,paired.denominator) && reported(results,paired.total))
        record("quantity",[selected],[condition]);
    }
    for(const {reportedComponents} of observedCalculations.filter(c=>c.windowSet===windowSet))
      record("price",reportedComponents.flatMap(c=>c.selectionGroupIds));
  });
  return {sourceGroups,observedCalculations,reportedAggregates:reportedAggregates.filter(r=>totals.get(r.reportedAmount)?.size===1)};
}
