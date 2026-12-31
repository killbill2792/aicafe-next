import { z } from "zod";
import { ownSystem, sameVersion, type DecisionCheck, type Job, type CafeKnowledge, type CafeKnowledgeInput, type KnowledgeEvidence, type KnowledgeVersion, type ReviewPeriod } from "../business/workforce-store";
import { cut, onlyOutside } from "./learning";
import { addCalendarDays, clockTime, localClock, noteTime } from "./cafe-clock";
import { figure, foundWords, goalWords, replyAnswer } from "./plan-words";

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

/** Whether this reference is to the proposal as it stands. The app may since have added its measure or its proof, never its words. */
export const proposes = (row: CafeKnowledge, ref: KnowledgeVersion) => row.id === ref.id && (row.revision === ref.revision ||
  (row.author === "employee" && row.revision === ref.revision + 1 && (row.evidence?.review?.of === ref.revision || sameVersion(row, ref))));

/** Whether the owner said yes to this decision and has not taken it back. One whose evidence changed since is read as proposed. */
export const acceptedBy = (row: CafeKnowledge, ownerId: string) =>
  row.author === "owner" && row.author_id === ownerId && row.status !== "contradicted" && !!row.evidence?.choice?.accepted;

export type Person = { id: string; name: string; role: string; kind: "employee" | "owner" | "staff" };
/** The one person a plan names, if the app knows them. A name two people share is nobody's. */
export function whoActs(who: Review["who"], people: readonly Person[]) {
  if (!who) return;
  if (who.id) return people.find(person => person.id === who.id);
  const name = who.name.trim().toLowerCase(), named = people.filter(person => person.name.toLowerCase() === name || (person.kind === "owner" && name === "owner"));
  // A first name is enough when only one person has it.
  const first = named.length ? named : people.filter(person => person.kind !== "owner" && person.name.toLowerCase().split(" ")[0] === name);
  return first.length === 1 ? first[0] : undefined;
}

/** Said with a figure that no connected service answered itself. */
const outsideFigure=(check?:DecisionCheck)=>check && check.amount!==null && onlyOutside(check.reads) ? " This figure is an outside report, not read from the source itself." : "";
/** Kept with every figure an employee measured itself. */
export const employeeMeasured = "Measured by the employee, not independently checked.";

/** What the café does under this plan. A plan saved before it had its own words for that says it in its text. */
export const doing = (decision: Pick<CafeKnowledge, "lesson" | "evidence">) => decision.evidence?.review?.doing ?? decision.lesson;
/** What the owner agreed to, in words: the goal and when it counts. */
export const acceptedMeasure = (review:Review, zone:string) => "Goal: "+goalWords(review,zone);

/** What the person a plan was sent to answered. */
export type StaffAnswer = { name: string; words?: string };
/** Whether a plan was put in place, and who said so. The owner's word stands over anyone else's. */
export function planAdoption(decision:CafeKnowledge, related:readonly CafeKnowledge[], staff?:StaffAnswer) {
  const owner = related.find(r=>r.author === "owner" && r.author_id === decision.author_id &&
    !r.role && !r.retired && !r.basis_changed && r.status !== "contradicted" && r.evidence?.implementation &&
    same(r.evidence.implementation.decision,decision));
  const adoption:Adoption = owner?.evidence?.implementation?.adoption ?? (staff?.words ? replyAnswer(staff.words) : "unknown");
  const happened = owner ? "You said "+(adoption === "observed" ? "this was done" : "this wasn't done")+(owner.lesson === adoptionWords(adoption) ? "" : ": "+owner.lesson)
    : staff?.words ? staff.name+" replied: "+staff.words.trim().replace(/\s*\n+\s*/g,". ") : staff ? staff.name+" was asked and hasn't replied yet" : undefined;
  return {adoption,owner,happened};
}
/** What is kept when the owner answers without adding a note. */
export const adoptionWords = (adoption:Adoption) => adoption === "observed" ? "Done" : "Not done";

/** What came of a plan, when it is checked or when someone later says whether it was put in place. */
export function reviewFinding(decision:CafeKnowledge, related:CafeKnowledge[],
  {invocation,check}:Pick<KnowledgeEvidence,"invocation"|"check">,{zone,staff,unavailable=false,deliveryFailed=false}:
  {zone:string;staff?:StaffAnswer;unavailable?:boolean;deliveryFailed?:boolean}): CafeKnowledgeInput {
  const review = decision.evidence!.review!;
  const basis = [version(decision)];
  const {adoption,owner:implementation} = planAdoption(decision,related,staff);
  if (implementation) basis.push(version(implementation));
  const evidence:KnowledgeEvidence = {basis,invocation,...(check ? {check} : {})};
  const reports=related.filter(row=>row.evidence?.report && row.author==="owner" && row.author_id===decision.author_id &&
    !row.role && !row.retired && !row.basis_changed && row.status!=="contradicted" && row.evidence.basis.some(b=>same(b,decision)));
  const period=review.period;
  const ownerMeasures=period ? reports.filter(row=>row.evidence?.report?.kind==="measurement" && measured(row,review) &&
      row.evidence.measurement!.period===period.from+" through "+period.through &&
      row.evidence.report.date>period.through) : [];
  const assessed=ownerMeasures.length===1 ? ownerMeasures[0] : undefined;
  // The employee read this figure for the check. It is shown whether or not it settles the goal.
  const read=check && check.amount!==null && check.reads.length ? check.amount : undefined;
  if(check && read!==undefined)evidence.measurement={metric:review.metric,amount:read,unit:review.unit,method:check.how,grain:"total",
    period:period ? period.from+" through "+period.through : "until "+noteTime(review.due*1000,zone),coverage:check.coverage,limitations:employeeMeasured};
  // The same number of days right before, as the employee read them. It says what changed, never why.
  const earlier=read!==undefined && !assessed && period && typeof check!.before==="number" ? " "+beforeWords(review,check!.before,reviewDayCount(period),1) : "";
  if(assessed && review.direction){ evidence.measurement=assessed.evidence!.measurement!; basis.push(version(assessed)); }
  const amount=evidence.measurement?.amount;
  const found=amount===undefined ? check ? "The figure couldn't be read." : "There is no figure for this yet." : foundWords(review,amount)+earlier+(assessed ? "" : outsideFigure(check));
  let result:NonNullable<KnowledgeEvidence["outcome"]>["result"] = "inconclusive";
  let comparison:string;
  if (adoption === "unimplemented") {
    result = "unimplemented";
    comparison = "The plan wasn't put in place."+(amount===undefined ? "" : " "+found);
  } else if (deliveryFailed) comparison = "The check couldn't run, so there is no result.";
  // What a plan rested on can change once it runs, often because it was carried out. A figure stands all the same; the
  // change only explains why there is none.
  else if (amount===undefined && decision.basis_changed) comparison = "The information this plan was based on has changed.";
  else if (amount===undefined && unavailable) comparison="The information this plan was based on couldn't be read again.";
  else if (adoption === "unknown") {
    result = "unknown";
    comparison = found;
  } else if (amount===undefined || !review.direction) comparison=found;
  else if (!assessed && evidence.measurement!.coverage==="partial") comparison=found+" Only part of the time could be counted.";
  else {
    result=(review.direction==="at_least" ? amount>=review.target : amount<=review.target) ? "met" : "missed";
    comparison=found;
  }
  // The owner can document an effect independently of the target.
  // A supplier shortage, response count or actual hours is evidence, never
  // an automatic assertion of adoption, savings or attribution.
  for(const row of reports){
    if (assessed===row && review.direction) continue;
    basis.push(version(row));
    comparison+=" "+row.evidence!.report!.date+" · "+row.lesson;
  }
  evidence.outcome = {decision:version(decision),adoption,result,comparison};
  return {subject:decision.subject,topic:"Review · "+review.metric,source:"Scheduled review",
    lesson:doing(decision).replace(/[.\s]+$/,"")+". "+ended(resultWords[result])+" "+comparison,effectiveFrom:new Date().toISOString(),status:"proposed",evidence};
}

const beforeWords=(measure:{unit:string},total:number,days:number,times:number)=>times>1
  ? "The "+times+" times "+days+" days before: "+figure(total/times,measure.unit)+" on average." : "The "+(days===1 ? "day" : days+" days")+" before: "+figure(total,measure.unit)+".";

/** What came of an ordinary job whose result was due, by the same measures as a plan: the figure, and what it was before. Nobody
 * set a goal for it, so better than before is what counts, and one time is only one observation. */
export function jobFinding(job:Job,check:DecisionCheck,businessId:string):CafeKnowledgeInput & {evidence:KnowledgeEvidence & {work:NonNullable<KnowledgeEvidence["work"]>}} {
  const review=job.work.review!, days=reviewDayCount(review.period), {amount,before}=check, period=review.period.from+" through "+review.period.through;
  const usual=typeof before==="number" ? before/review.before : undefined, counted=amount!==null && check.coverage==="complete" && usual!==undefined;
  const result=!counted ? "inconclusive" as const : (review.better==="more" ? amount>usual : amount<usual) ? "met" as const : "missed" as const;
  const comparison=amount===null ? review.metric+" couldn't be read." : review.metric+": "+figure(amount,review.unit)+" in "+days+" days."
    +(typeof before==="number" ? " "+beforeWords(review,before,days,review.before) : " What it was before couldn't be read.")+(check.coverage==="partial" ? " Only part of the time could be counted." : "")+outsideFigure(check);
  return {subject:job.work.title,topic:"Result · "+review.metric,source:"Review of a finished job",lesson:[job.work.result ?? job.work.title,comparison].map(ended).join(" "),
    ...(job.work.about?.length ? {links:job.work.about.map(({id})=>({from:{system:ownSystem,scope:businessId,kind:"job",id:job.id},relation:"result for",to:{system:ownSystem,scope:businessId,kind:"thing",id}}))} : {}),
    effectiveFrom:new Date().toISOString(),kind:"fact",status:"proposed",
    evidence:{basis:job.work.method ? [job.work.method] : [],work:{job:job.id,result,comparison},check,
      ...(amount===null ? {} : {measurement:{metric:review.metric,amount,unit:review.unit,method:check.how,period,grain:"total",coverage:check.coverage,limitations:employeeMeasured}})}};
}

/** How sure a way of working is, from results alone. One good result is an observation, never proof. */
export const methodLevel=({met,missed}:{met:number;missed:number})=>met && missed ? "mixed" as const : met || missed ? "observed" as const : "untested" as const;

/** A result in a few words, as every page and message names it. Reaching a goal is not proof the plan caused it. */
export const resultWords:Record<NonNullable<KnowledgeEvidence["outcome"]>["result"],string> = {met:"Goal reached",missed:"Goal not reached",
  unimplemented:"Not done",unknown:"Was this done?",inconclusive:"No clear result"};

/** Whether the figure behind a result is only what a page, a program or another assistant reported. It informs, and proves no way of working. */
const reported=(finding:CafeKnowledge)=>!!finding.evidence?.check && onlyOutside(finding.evidence.check.reads);
/** Whether a result still stands: nobody took it back or put it right, and what it rests on is unchanged. */
const stands=(finding:CafeKnowledge)=>!finding.retired && !finding.basis_changed && finding.status!=="contradicted";
/** Whether it also counts, for a way of working and for how an employee's work turns out: its figure was read at the source. */
export const stillCounts=(finding:CafeKnowledge)=>stands(finding) && !reported(finding);
/** Saved entries with what came of them: a decision with its finding, a playbook with how often plans and ordinary jobs that
 * followed it as it is worded now did what they were for. Counted from the findings each time, so there is no tally to keep in step. */
export function withResults<K extends CafeKnowledge>(rows:K[],records:readonly CafeKnowledge[]):(K & {result?:string;record?:{level:ReturnType<typeof methodLevel>;met:number;missed:number}})[] {
  const findings=new Map(records.flatMap(r=>r.evidence?.outcome && stands(r)
    ? [[r.evidence.outcome.decision.id,{...r.evidence.outcome,reported:reported(r)}] as const] : []));
  const jobs=records.filter(r=>r.evidence?.work && stillCounts(r));
  if(!findings.size && !jobs.length)return rows;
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
    const results=records.flatMap(r=>r.kind==="decision" && r.evidence?.choice?.accepted && r.evidence.basis.some(b=>sameVersion(row,b))
      ? [measured(r)] : []).flatMap(outcome=>outcome && !outcome.reported ? [outcome.result] : []).concat(jobs.flatMap(r=>r.evidence!.basis.some(b=>sameVersion(row,b)) ? [r.evidence!.work!.result] : []));
    const met=results.filter(r=>r==="met").length, missed=results.filter(r=>r==="missed").length;
    return met || missed ? {...row,record:{level:methodLevel({met,missed}),met,missed}} : row;
  });
}

/** One long entry is shown cut, so it never takes the place of the others. The full text stays in its own record. */
const entryShown=200;

/** One employee's own record: what it suggested, what came of it, and what the owner said about its replies. Newest first. */
export function resultsNote(employeeId:string,records:readonly CafeKnowledge[],
  ratings:readonly {rating:"positive"|"negative";comment:string;at:Date}[],limit:number,zone:string) {
  const lines=[
    ...withResults(records.filter(r=>r.kind==="decision" && r.contributor_id===employeeId && !r.retired && r.evidence?.choice),records).flatMap(r=>{
      const accepted=r.evidence!.choice!.accepted;
      return accepted && !r.result ? [] : [{at:new Date(r.recorded_at),text:cut(r.lesson,entryShown)+" · "+(accepted ? cut(r.result!,entryShown) : "declined by the owner")}];
    }),
    ...records.filter(r=>r.evidence?.work && r.contributor_id===employeeId && stands(r)).map(r=>({at:new Date(r.recorded_at),text:cut(r.lesson,entryShown*2)+(reported(r) ? " · only an outside report" : "")})),
    ...ratings.map(r=>({at:r.at,text:"The owner rated a reply "+(r.rating==="positive" ? "good" : "bad")+": "+cut(r.comment,entryShown)})),
  ].sort((a,b)=>b.at.getTime()-a.at.getTime());
  if(!lines.length)return;
  let note="What came of my suggestions and work\nFor: deciding what to suggest or do next";
  for(const {at,text} of lines){
    const line="\n- "+localClock(at,zone).today+" · "+text.replace(/\s+/g," ").trim();
    if(note.length+line.length>limit)break;
    note+=line;
  }
  return note;
}

const ended=(text:string)=>/[.!?…]$/.test(text.trim()) ? text.trim() : text.trim()+".";

// Preserve the period the source actually measured. Never add income,
// changes in sales and owner estimates into one alleged savings figure.
export function dailySummary(rows:CafeKnowledge[],day:string,zone:string){
  const dayOf=(at:number|string)=>localClock(at,zone).today;
  const basis=new Map<string,KnowledgeVersion>();
  const current=rows.filter(r=>!r.role && !r.retired && !r.basis_changed && r.status!=="contradicted" &&
    !r.evidence?.daily);
  const conclusions=new Set(current.flatMap(r=>r.evidence?.outcome ? [r.evidence.outcome.decision.id]:[]));
  const lines:string[]=[];
  const include=(row:KnowledgeVersion)=>basis.set(row.id,{id:row.id,revision:row.revision});
  for(const row of current){
    const e=row.evidence;
    if(!e)continue;
    const today=dayOf(e.outcome && e.invocation ? row.effective_from : row.recorded_at)===day;
    if(e.choice?.accepted && e.review && !conclusions.has(row.id)){
      lines.push("In progress: "+ended(doing(row))+" Checked "+dayOf(e.review.due*1000)+".");
    }else if(today && e.implementation && conclusions.has(e.implementation.decision.id)){
      // The result says it already.
    }else if(today && (e.outcome || e.report || e.implementation || e.mail || e.delivery || e.work)){
      lines.push(e.outcome || e.work ? ended(row.lesson) : row.subject+": "+ended(row.lesson));
    }else if(e.review && !e.choice && row.kind==="decision" &&
      (!row.effective_until || Date.parse(row.effective_until)>Date.now())){
      lines.push("Needs your yes or no: "+ended(doing(row)));
    }else continue;
    include(row);
  }
  // A quiet day still has a brief: saved knowledge requires a non-empty lesson.
  if(!lines.length)lines.push("Nothing new to report.");
  return {lesson:[...new Set(lines)].join(" "),basis:[...basis.values()].sort((a,b)=>a.id.localeCompare(b.id))};
}
