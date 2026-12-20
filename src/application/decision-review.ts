import type { BriefObservation } from "./workspace-contract";
import type { CafeKnowledge, CafeKnowledgeInput, KnowledgeEvidence, KnowledgeVersion } from "../business/workforce-store";

type Review = NonNullable<KnowledgeEvidence["review"]>;
type Adoption = NonNullable<KnowledgeEvidence["outcome"]>["adoption"];
const version = ({id,revision}: CafeKnowledge): KnowledgeVersion => ({id,revision});
const same = (ref:KnowledgeVersion, row:CafeKnowledge) => ref.id === row.id && ref.revision === row.revision;

function measured(row:CafeKnowledge, review:Review) {
  const m = row.evidence?.measurement;
  return !row.role && !row.retired && !row.basis_changed && row.status !== "contradicted" &&
    m?.metric === review.metric && m.unit === review.unit;
}

// A signed page proves provenance only. Keep the result a reported
// comparison. Never infer a direction, a date range or causal impact.
function comparable(before:CafeKnowledge, after:CafeKnowledge, applied:CafeKnowledge) {
  const a = before.evidence!.measurement!, b = after.evidence!.measurement!;
  if (a.coverage !== "complete" || b.coverage !== "complete" || a.assumptions || b.assumptions ||
      a.limitations || b.limitations || a.period === b.period || a.variant !== b.variant ||
      a.method !== b.method || a.grain !== b.grain || !a.timezone || a.timezone !== b.timezone ||
      a.closeoutHour === undefined || a.closeoutHour !== b.closeoutHour) return false;
  if (before.evidence!.projection && (!after.evidence!.projection || scope(before)!==scope(after))) return false;
  const original = before.evidence!.windows, actual = after.evidence!.windows;
  if (!original?.length || actual?.length !== original.length) return false;
  let local: Intl.DateTimeFormat;
  try { local = new Intl.DateTimeFormat("sv-SE",{timeZone:a.timezone,hour:"2-digit",hourCycle:"h23",year:"numeric",month:"2-digit",day:"2-digit"}); }
  catch { return false; }
  const localDay = (at:string) => local.format(new Date(at)).slice(0,10).replaceAll("-","");
  const adoptionDate = localDay(applied.recorded_at);
  const day = (date:string) => Date.parse(date.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"));
  const offset = day(actual[0].query.businessDate ?? "") - day(original[0].query.businessDate ?? "");
  if (!(offset > 0) || offset % (7*86400000) !== 0) return false;
  const dates = new Set<string>();
  return original.every((window,i)=>{
    const next = actual[i];
    const {businessDate:start,...filters} = window.query, {businessDate:end,...nextFilters} = next.query;
    if (!/^\d{8}$/.test(start) || !/^\d{8}$/.test(end) || dates.has(end) ||
        end <= adoptionDate || start >= adoptionDate || day(end)-day(start) !== offset) return false;
    const observed = localDay(next.observedAt);
    if (observed <= end || (day(observed)-day(end) === 86400000 &&
        Number(local.formatToParts(new Date(next.observedAt)).find(part=>part.type==="hour")?.value) < a.closeoutHour!)) return false;
    dates.add(end);
    return window.complete && next.complete && window.account === next.account &&
      window.restaurantId === next.restaurantId && window.operation === next.operation &&
      JSON.stringify(Object.entries(filters).sort()) === JSON.stringify(Object.entries(nextFilters).sort());
  });
}

export function reviewFinding(decision:CafeKnowledge, related:CafeKnowledge[], invocation?:string,unavailable=false): CafeKnowledgeInput {
  const review = decision.evidence!.review!;
  const basis = [version(decision)];
  const implementation = related.find(r=>r.author === "owner" && r.author_id === decision.author_id &&
    !r.role && !r.retired && r.status !== "contradicted" && r.evidence?.implementation &&
    same(r.evidence.implementation.decision,decision));
  const adoption:Adoption = implementation?.evidence?.implementation?.adoption ?? "unknown";
  if (implementation) basis.push(version(implementation));
  const evidence:KnowledgeEvidence = {basis,invocation};
  const baseline = related.filter(r=>measured(r,review) && decision.evidence!.basis.some(ref=>same(ref,r)));
  const results = related.filter(r=>!r.evidence?.report && !r.evidence?.outcome && measured(r,review) && r.evidence?.basis.some(ref=>same(ref,decision)));
  let result:NonNullable<KnowledgeEvidence["outcome"]>["result"] = "inconclusive";
  let comparison = "No single comparable measurement was available.";
  if (adoption === "unimplemented") {
    result = "unimplemented";
    comparison = "The owner reported that the plan was not applied.";
  } else if (decision.basis_changed) comparison = "The original evidence changed or expired.";
  else if (!implementation) {
    result = "unknown";
    comparison = "Implementation has not been verified.";
  } else if (unavailable) comparison="Could not verify the original source or collect the review period.";
  else if (baseline.length === 1 && results.length === 1 && review.direction &&
             comparable(baseline[0],results[0],implementation)) {
    const actual = results[0].evidence!.measurement!;
    evidence.measurement = actual;
    basis.push(version(results[0]));
    const met = review.direction === "at_least" ? actual.amount >= review.target : actual.amount <= review.target;
    result = met ? "met" : "missed";
    comparison = "Reported "+actual.amount+" "+actual.unit+" against a target of "+
      (review.direction === "at_least" ? "at least " : "at most ")+review.target+
      " "+review.unit+". Previous period was "+baseline[0].evidence!.measurement!.amount+" "+actual.unit+". Cause unverified.";
  }
  if(evidence.measurement && results[0].evidence?.projection?.eligible?.length){
    const describe=(row:CafeKnowledge)=>{
      const {eligibleChecks,lineSales}=row.evidence!;
      return [eligibleChecks===undefined ? "Eligible checks unknown" : eligibleChecks+" eligible checks",
        lineSales ? lineSales.amount+" "+lineSales.currency+" in recorded line sales" : "line sales unknown"].join(", ");
    };
    comparison+=" Review period "+describe(results[0])+". Baseline "+describe(baseline[0])+
      ". Incremental revenue and profit are unverified.";
  }
  // The owner can document an effect independently of the target.
  // A supplier shortage, response count or actual hours is evidence, never
  // an automatic assertion of adoption, savings or attribution.
  for(const row of related){
    const e=row.evidence;
    if(!e?.report || row.author!=="owner" || row.author_id!==decision.author_id || row.role ||
      row.retired || row.basis_changed || row.status==="contradicted" || !e.basis.some(b=>same(b,decision)))continue;
    basis.push(version(row));
    comparison+=" "+e.report.date+" · "+row.lesson;
  }
  evidence.outcome = {decision:version(decision),adoption,result,comparison};
  return {subject:decision.subject,topic:"Review · "+review.metric,source:"Scheduled review",
    lesson:decision.lesson+" · "+result+" · "+comparison,effectiveFrom:new Date().toISOString(),status:"proposed",evidence};
}

export function priorPeriod(row:CafeKnowledge) {
  const {windows,measurement:m,projection}=row.evidence??{};
  if(!windows?.length || !m?.timezone || !projection || m.closeoutHour===undefined ||
    m.assumptions || m.limitations || m.coverage!=="complete" || row.basis_changed || row.role || row.retired)return;
  const day=86400000;
  const offset=7*Math.ceil(windows.length/7)*day;
  const dates=windows.map(w=>Date.parse(w.query.businessDate?.replace(/^(....)(..)(..)$/,"$1-$2-$3")));
  if(windows.some((w,i)=>!w.complete || w.operation!==windows[0].operation || w.account!==windows[0].account ||
    w.restaurantId!==windows[0].restaurantId || !/^\d{8}$/.test(w.query.businessDate) ||
    !Number.isFinite(dates[i]) || dates[i]!==dates[0]+i*day))return;
  return windows.map((w,i)=>({...w,query:{...w.query,businessDate:new Date(dates[i]-offset).toISOString().slice(0,10).replaceAll("-","")}}));
}

function scope(row:CafeKnowledge) {
  const {projection:p,measurement:m,windows:w}=row.evidence!;
  return JSON.stringify([p?.field??"quantity",p?.dimensions,p?.eligible??[],m?.metric,m?.method,m?.variant,
    m?.grain,m?.unit,m?.timezone,m?.closeoutHour,w?.map(({account,operation,restaurantId,query:{businessDate:_,...filters}})=>[account,operation,restaurantId,Object.entries(filters).sort()])]);
}

// A read-only projection of saved observations. No implicit provider reads,
// session scan or second report store. Never combine different locations.
export function briefObservations(records:CafeKnowledge[],date:Intl.DateTimeFormat) {
  const rows=records.filter(r=>!r.role && !r.retired && r.status!=="contradicted" && r.evidence?.projection &&
    r.evidence.measurement && r.evidence.windows?.length).sort((a,b)=>Date.parse(b.recorded_at)-Date.parse(a.recorded_at));
  const latest = new Map<string,CafeKnowledge>();
  const key=(row:CafeKnowledge,period:string)=>JSON.stringify([scope(row),period]);
  for (const row of rows) {
    const id=key(row,row.evidence!.measurement!.period);
    if (!latest.has(id)) latest.set(id,row);
  }
  const result:BriefObservation[]=[];
  for (const row of latest.values()) {
    const {measurement,windows,eligibleChecks,lineSales}=row.evidence!;
    const m=measurement!;
    const status=row.basis_changed ? "Needs recheck" : m.coverage==="complete" ? "Closed" : "Partial";
    const entry:BriefObservation={...version(row),employeeId:row.contributor_id,
      day:date.format(new Date(row.recorded_at)),label:[m.metric,m.variant].filter(Boolean).join(" · "),
      period:m.period,amount:m.amount,unit:m.unit,status,detail:[m.method,m.limitations,
        lineSales && lineSales.amount+" "+lineSales.currency+" in line sales",
        eligibleChecks===undefined || row.source.includes(eligibleChecks+" eligible checks") ? undefined : eligibleChecks+" eligible checks",row.source].filter(Boolean).join(" · ")};
    if (status==="Closed") {
      const requested=priorPeriod(row);
      const previous=requested?.map(w=>w.query.businessDate)??[];
      const prior=latest.get(key(row,previous[0]+" through "+previous.at(-1)));
      const base=prior?.evidence?.measurement;
      if (prior && base?.coverage==="complete" && !prior.basis_changed && !base.limitations && !m.limitations &&
          !m.assumptions && !base.assumptions && previous.at(-1)! < windows![0].query.businessDate &&
          previous.every((d,i)=>d && prior.evidence!.windows![i].query.businessDate===d)) {
        const delta=Number((m.amount-base.amount).toPrecision(12));
        entry.previous=version(prior);
        entry.comparison=(delta>0?"+":"")+delta+" "+m.unit+" vs "+base.amount+" "+m.unit+" ("+base.period+"). Holidays and other changes may affect this comparison.";
      } else {
        entry.comparison="No comparable closed period saved for the preceding weekdays.";
        if(requested && !prior && row.author==="employee")entry.canCompare=true;
      }
    }
    if (row.evidence!.calculation?.digits!==undefined)
      entry.detail+=" · Recorded amounts alone cannot establish profit. Costs and later adjustments are unverified.";
    result.push(entry);
  }
  return result;
}

// Preserve the period the source actually measured. Never add income,
// changes in sales and owner estimates into one alleged savings figure.
export function dailySummary(rows:CafeKnowledge[],day:string,date:Intl.DateTimeFormat,owner:string){
  const prior=new Date(day+"T00:00:00Z");
  prior.setUTCDate(prior.getUTCDate()-1);
  const yesterday=prior.toISOString().slice(0,10).replaceAll("-","");
  const basis=new Map<string,KnowledgeVersion>();
  const current=rows.filter(r=>!r.role && !r.retired && !r.basis_changed && r.status!=="contradicted" &&
    !r.evidence?.daily && (!r.evidence?.suggestion || r.evidence.suggestion.owner===owner));
  const conclusions=new Set(current.flatMap(r=>r.evidence?.outcome ? [r.evidence.outcome.decision.id]:[]));
  const measures=briefObservations(current,date);
  const lines:string[]=[];
  const include=(row:KnowledgeVersion)=>basis.set(row.id,{id:row.id,revision:row.revision});
  for(const item of measures){
    if(item.period!==yesterday+" through "+yesterday || item.status!=="Closed")continue;
    include(item);
    if(item.previous)include(item.previous);
    lines.push(item.label+" · "+item.amount+" "+item.unit+". "+item.comparison);
  }
  if(!lines.length)lines.push("No closed figures for yesterday.");
  for(const row of current){
    const e=row.evidence;
    if(!e)continue;
    const today=date.format(new Date(e.outcome && e.invocation ? row.effective_from : row.recorded_at))===day;
    if(e.choice?.accepted && e.review && !conclusions.has(row.id)){
      lines.push(row.subject+" · review due "+date.format(new Date(e.review.due*1000))+".");
    }else if(today && (e.outcome || e.report || e.implementation || e.mail || e.delivery)){
      lines.push(row.subject+" · "+row.lesson);
    }else if((e.suggestion || e.review) && !e.choice && row.kind==="decision" &&
      (!row.effective_until || Date.parse(row.effective_until)>Date.now())){
      lines.push(row.subject+" · awaiting your decision.");
    }else continue;
    include(row);
  }
  return {lesson:[...new Set(lines)].join(" "),basis:[...basis.values()].sort((a,b)=>a.id.localeCompare(b.id))};
}

// A pattern requires independent, comparable observations of the same
// accepted action. Similar prose, a new location or another measured cohort
// alone cannot carry a rule forward.
export function repeatedReviews(rows:CafeKnowledge[],employee:string,owner:string){
  const records=new Map(rows.filter(r=>!r.retired && !r.role && !r.basis_changed &&
    r.status!=="contradicted").map(r=>[r.id,r]));
  const groups=new Map<string,Map<string,CafeKnowledge>>();
  for(const row of records.values()){
    const e=row.evidence;
    const outcome=e?.outcome;
    if(!e?.invocation || !outcome || outcome.adoption!=="observed" ||
        !["met","missed"].includes(outcome.result) || e.measurement?.coverage!=="complete" ||
        row.author!=="employee" || row.author_id!==employee)continue;
    const decision=records.get(outcome.decision.id);
    const review=decision?.evidence?.review;
    if(!decision || !review || !same(outcome.decision,decision) || decision.author_id!==owner ||
      !decision.evidence?.choice?.accepted || review.employeeId!==employee)continue;
    const actual=e.basis.map(v=>records.get(v.id)).find(r=>r?.evidence?.windows?.length &&
      r.evidence.measurement?.period===e.measurement!.period && e.basis.some(b=>same(b,r)));
    if(!actual?.evidence?.projection)continue;
    const key=JSON.stringify([decision.subject,decision.lesson,scope(actual),review.method,review.target,review.direction]);
    const periods=groups.get(key)??new Map();
    periods.set(e.measurement.period,row);
    groups.set(key,periods);
  }
  return [...groups].flatMap(([key,periods])=>{
    if(periods.size<2)return [];
    const history=[...periods.values()].sort((a,b)=>a.evidence!.measurement!.period.localeCompare(b.evidence!.measurement!.period));
    const latest=history.at(-1)!;
    const plan=records.get(latest.evidence!.outcome!.decision.id)!;
    const met=history.filter(r=>r.evidence!.outcome!.result==="met").length;
    const lesson=plan.lesson+" · Target met in "+met+" of "+history.length+" measured periods. Latest result "+
      latest.evidence!.outcome!.result+". "+(met===history.length?"Repeated association.":"Results do not support consistent success.")+
      " Causation unverified.";
    return [{key,subject:plan.subject,lesson,basis:history.map(version)}];
  });
}
