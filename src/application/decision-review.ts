import { z } from "zod";
import type { CafeKnowledge, CafeKnowledgeInput, KnowledgeEvidence, KnowledgeVersion, ReviewPeriod } from "../business/workforce-store";
import { cut } from "./learning";
import { addCalendarDays, clockTime } from "../integration/business-mcp";

type Review = NonNullable<KnowledgeEvidence["review"]>;
type Adoption = NonNullable<KnowledgeEvidence["outcome"]>["adoption"];
const version = ({id,revision}: CafeKnowledge): KnowledgeVersion => ({id,revision});
const same = (ref:KnowledgeVersion, row:CafeKnowledge) => ref.id === row.id && ref.revision === row.revision;

function measured(row:CafeKnowledge, review:Review) {
  const m = row.evidence?.measurement;
  return !row.role && !row.retired && !row.basis_changed && row.status !== "contradicted" &&
    m?.metric === review.metric && m.unit === review.unit;
}

/** The number of days in a trial period, or 0 when its dates are invalid or out of order. */
export function reviewDayCount(period: ReviewPeriod) {
  if (!z.iso.date().safeParse(period.from).success || !z.iso.date().safeParse(period.through).success ||
      period.from > period.through) return 0;
  return (Date.parse(period.through)-Date.parse(period.from))/86400000+1;
}

/** The days a proposed trial would run if it were agreed today. A first day that has gone moves to the next whole day and
 * the trial keeps its length. Nothing when all of its days are over. */
export function trialDays(period: ReviewPeriod, today: string): ReviewPeriod | undefined {
  const days = reviewDayCount(period);
  if (!days || period.through < today) return undefined;
  if (period.from >= today) return period;
  return { from: addCalendarDays(today, 1), through: addCalendarDays(today, days) };
}
/** When a trial is checked: the morning after its last day, on the café's clock. */
export const reviewAt = (period: ReviewPeriod, zone: string) => Math.floor(clockTime(addCalendarDays(period.through, 1), 10, zone) / 1000);

/** Whether this reference is to the proposal as it stands. The app may since have added its measure, never its words. */
export const proposes = (row: CafeKnowledge, ref: KnowledgeVersion) => row.id === ref.id && (row.revision === ref.revision ||
  (row.author === "employee" && row.revision === ref.revision + 1 && row.evidence?.review?.of === ref.revision));

/** Whether the owner said yes to this decision and has not taken it back. One whose evidence changed since is read as proposed. */
export const acceptedBy = (row: CafeKnowledge, ownerId: string) =>
  row.author === "owner" && row.author_id === ownerId && row.status !== "contradicted" && !!row.evidence?.choice?.accepted;

export type Person = { id: string; name: string; role: string; kind: "employee" | "owner" | "staff" };
/** The one person a plan names, if the app knows them. A name two people share is nobody's. */
export function whoActs(who: Review["who"], people: readonly Person[]) {
  if (!who) return;
  if (who.id) return people.find(person => person.id === who.id);
  const name = who.name.trim().toLowerCase(), named = people.filter(person => person.name.toLowerCase() === name || (person.kind === "owner" && name === "owner"));
  return named.length === 1 ? named[0] : undefined;
}

/** Shown with every figure an employee measured itself. */
export const employeeMeasured = "Measured by the employee, not independently checked.";

const targetOf = (review:Review) => (review.direction === "at_most" ? "at most " : "at least ")+review.target+" "+review.unit;
/** What the owner agreed to, in words: the figure and the days it covers. */
export const acceptedMeasure = (review:Review) => review.metric+": "+targetOf(review)+(review.period ? "\n"+review.period.from+" to "+review.period.through : "");

export function reviewFinding(decision:CafeKnowledge, related:CafeKnowledge[],
  {invocation,check}:Pick<KnowledgeEvidence,"invocation"|"check">={},unavailable=false,deliveryFailed=false): CafeKnowledgeInput {
  const review = decision.evidence!.review!;
  const basis = [version(decision)];
  const implementation = related.find(r=>r.author === "owner" && r.author_id === decision.author_id &&
    !r.role && !r.retired && !r.basis_changed && r.status !== "contradicted" && r.evidence?.implementation &&
    same(r.evidence.implementation.decision,decision));
  const adoption:Adoption = implementation?.evidence?.implementation?.adoption ?? "unknown";
  if (implementation) basis.push(version(implementation));
  const evidence:KnowledgeEvidence = {basis,invocation,...(check ? {check} : {})};
  const reports=related.filter(row=>row.evidence?.report && row.author==="owner" && row.author_id===decision.author_id &&
    !row.role && !row.retired && !row.basis_changed && row.status!=="contradicted" && row.evidence.basis.some(b=>same(b,decision)));
  const period=review.period;
  const adopted=implementation?.evidence?.implementation?.day;
  const ownerMeasures=period && adopted && adopted<=period.from
    ? reports.filter(row=>row.evidence?.report?.kind==="measurement" && measured(row,review) &&
      row.evidence.measurement!.period===period.from+" through "+period.through &&
      row.evidence.report.date>period.through)
    : [];
  const assessed=ownerMeasures.length===1 ? ownerMeasures[0] : undefined;
  let result:NonNullable<KnowledgeEvidence["outcome"]>["result"] = "inconclusive";
  let comparison = "No single comparable measurement was available.";
  let basisChangedAtReview:true|undefined;
  // The employee read this figure for the check. It is shown whether or not it settles the target.
  const figure=check && check.amount!==null && check.reads.length ? check.amount : undefined;
  const keepFigure=() => {
    if(!check || figure===undefined)return check ? "The figure could not be read"+(check.how ? ": "+check.how : ".") : undefined;
    if(period)evidence.measurement={metric:review.metric,amount:figure,unit:review.unit,method:check.how,grain:"total",
      period:period.from+" through "+period.through,coverage:check.coverage,limitations:employeeMeasured};
    return "The employee measured "+figure+" "+review.unit+(period ? " for "+period.from+" through "+period.through : "")+
      (review.direction ? " against a target of "+targetOf(review) : "")+". Not independently checked.";
  };
  if (adoption === "unimplemented") {
    result = "unimplemented";
    comparison = "The owner reported that the plan was not applied.";
  } else if (deliveryFailed) comparison = "The scheduled review could not be delivered. No measurement was made.";
  else if (decision.basis_changed) {
    comparison = "The original evidence changed or expired.";
    if (invocation) basisChangedAtReview=true;
  } else if (!implementation) {
    result = "unknown";
    comparison = [keepFigure(),"Implementation has not been verified."].filter(Boolean).join(" ");
  } else if (unavailable && !assessed?.evidence?.report) comparison="Could not verify the original evidence.";
  else if (assessed && review.direction) {
    const actual = assessed.evidence!.measurement!;
    evidence.measurement = actual;
    basis.push(version(assessed));
    const met = review.direction === "at_least" ? actual.amount >= review.target : actual.amount <= review.target;
    result = met ? "met" : "missed";
    comparison = "Owner reported "+actual.amount+" "+actual.unit+" against a target of "+
      (review.direction === "at_least" ? "at least " : "at most ")+review.target+
      " "+review.unit+". Source coverage, historical comparison and incremental impact unverified.";
  } else if (check) {
    comparison=keepFigure()!;
    if(figure!==undefined){
      const missing=!review.direction ? "No target direction was agreed." : !period ? "No trial dates were agreed." :
        !adopted ? "The first day in practice has not been reported." :
        adopted>period.from ? "The plan started after the trial began." :
        check.coverage==="partial" ? "The reads cover only part of the trial." : undefined;
      if(missing)comparison+=" "+missing;
      else {
        result=(review.direction==="at_least" ? figure>=review.target : figure<=review.target) ? "met" : "missed";
        comparison+=" Reaching a target does not show what caused it.";
      }
    }
  }
  // The owner can document an effect independently of the target.
  // A supplier shortage, response count or actual hours is evidence, never
  // an automatic assertion of adoption, savings or attribution.
  for(const row of reports){
    if (assessed===row) continue;
    basis.push(version(row));
    comparison+=" "+row.evidence!.report!.date+" · "+row.lesson;
  }
  evidence.outcome = {decision:version(decision),adoption,result,comparison,...(basisChangedAtReview ? {basisChangedAtReview} : {})};
  return {subject:decision.subject,topic:"Review · "+review.metric,source:"Scheduled review",
    lesson:decision.lesson+" · "+result+" · "+comparison,effectiveFrom:new Date().toISOString(),status:"proposed",evidence};
}

/** Saved entries with what came of them: a decision with its finding, a playbook with how often decisions that cite it
 * reached their target. Counted from the findings each time, so there is no tally to keep in step. */
export function withResults<K extends CafeKnowledge>(rows:K[],records:readonly CafeKnowledge[]):(K & {result?:string;record?:{met:number;missed:number}})[] {
  const findings=new Map(records.flatMap(r=>r.evidence?.outcome && !r.retired && !r.basis_changed && r.status!=="contradicted"
    ? [[r.evidence.outcome.decision.id,r.evidence.outcome] as const] : []));
  if(!findings.size)return rows;
  // A finding belongs to the exact revision it measured, not to an earlier proposal or a later change.
  const measured=(decision:CafeKnowledge)=>{
    const outcome=findings.get(decision.id);
    return outcome?.decision.revision===decision.revision ? outcome : undefined;
  };
  return rows.map(row=>{
    if(row.kind==="decision"){
      const outcome=measured(row);
      return outcome ? {...row,result:outcome.result+": "+outcome.comparison} : row;
    }
    if(row.kind!=="playbook")return row;
    const results=records.flatMap(r=>r.kind==="decision" && r.evidence?.choice?.accepted && r.evidence.basis.some(b=>b.id===row.id)
      ? [measured(r)?.result] : []);
    const met=results.filter(r=>r==="met").length, missed=results.filter(r=>r==="missed").length;
    return met || missed ? {...row,record:{met,missed}} : row;
  });
}

/** One long entry is shown cut, so it never takes the place of the others. The full text stays in its own record. */
const entryShown=200;

/** One employee's own record: what it suggested, what came of it, and what the owner said about its replies. Newest first. */
export function resultsNote(employeeId:string,records:readonly CafeKnowledge[],
  ratings:readonly {rating:"positive"|"negative";comment:string;at:Date}[],limit:number) {
  const lines=[
    ...withResults(records.filter(r=>r.kind==="decision" && r.contributor_id===employeeId && !r.retired && r.evidence?.choice),records).flatMap(r=>{
      const accepted=r.evidence!.choice!.accepted;
      return accepted && !r.result ? [] : [{at:new Date(r.recorded_at),text:cut(r.lesson,entryShown)+" · "+(accepted ? cut(r.result!,entryShown) : "declined by the owner")}];
    }),
    ...ratings.map(r=>({at:r.at,text:"The owner rated a reply "+(r.rating==="positive" ? "good" : "bad")+": "+cut(r.comment,entryShown)})),
  ].sort((a,b)=>b.at.getTime()-a.at.getTime());
  if(!lines.length)return;
  let note="What came of my suggestions\nFor: deciding what to suggest next";
  for(const {at,text} of lines){
    const line="\n- "+at.toISOString().slice(0,10)+" · "+text.replace(/\s+/g," ").trim();
    if(note.length+line.length>limit)break;
    note+=line;
  }
  return note;
}

// Preserve the period the source actually measured. Never add income,
// changes in sales and owner estimates into one alleged savings figure.
export function dailySummary(rows:CafeKnowledge[],day:string,date:Intl.DateTimeFormat){
  const basis=new Map<string,KnowledgeVersion>();
  const current=rows.filter(r=>!r.role && !r.retired && !r.basis_changed && r.status!=="contradicted" &&
    !r.evidence?.daily);
  const conclusions=new Set(current.flatMap(r=>r.evidence?.outcome ? [r.evidence.outcome.decision.id]:[]));
  const lines:string[]=[];
  const include=(row:KnowledgeVersion)=>basis.set(row.id,{id:row.id,revision:row.revision});
  for(const row of current){
    const e=row.evidence;
    if(!e)continue;
    const today=date.format(new Date(e.outcome && e.invocation ? row.effective_from : row.recorded_at))===day;
    if(e.choice?.accepted && e.review && !conclusions.has(row.id)){
      lines.push(row.subject+" · review due "+date.format(new Date(e.review.due*1000))+".");
    }else if(today && (e.outcome || e.report || e.implementation || e.mail || e.delivery)){
      lines.push(row.subject+" · "+row.lesson);
    }else if(e.review && !e.choice && row.kind==="decision" &&
      (!row.effective_until || Date.parse(row.effective_until)>Date.now())){
      lines.push(row.subject+" · awaiting your decision.");
    }else continue;
    include(row);
  }
  // A quiet day still has a brief: saved knowledge requires a non-empty lesson.
  if(!lines.length)lines.push("Nothing new to report.");
  return {lesson:[...new Set(lines)].join(" "),basis:[...basis.values()].sort((a,b)=>a.id.localeCompare(b.id))};
}
