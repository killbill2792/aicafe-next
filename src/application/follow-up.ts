import {z} from "zod";
import type {CafeKnowledge} from "../business/workforce-store";
import type {FollowUp} from "./workspace-contract";

export const reportInput=z.object({
  basis:z.object({id:z.uuid().toLowerCase(),revision:z.int().positive()}).strict(),
  revision:z.int().nonnegative(),kind:z.string().trim().min(1),
  date:z.iso.date(),source:z.string().trim().min(1),
  assignment:z.object({member:z.uuid(),request:z.uuid(),reply:z.uuid().optional()}).strict().optional(),
  values:z.record(z.string(),z.union([z.string(),z.number()])),
}).strict();
export type ReportInput=z.infer<typeof reportInput>;

function calculations(row:CafeKnowledge):string[] {
  const e=row.evidence;
  if(row.role || row.retired || row.basis_changed || row.status==="contradicted" || !e)return [];
  if(e.choice?.accepted && row.author==="owner")return ["coverage"];
  if(e.delivery?.state==="sent" && e.delivery.purpose)return [e.delivery.purpose==="order"?"invoice":e.delivery.purpose];
  return [];
}

const quantity=z.number().nonnegative();
const count=z.int().nonnegative();
const currency=z.string().regex(/^[A-Z]{3}$/).refine(s=>Intl.supportedValuesOf("currency").includes(s));
const sales={replies:count,realized:quantity.describe("Recorded revenue"),currency};
const text=z.string().trim().min(1);
const observation=z.object({metric:text,amount:z.number(),unit:text,method:text,period:text}).strict().describe("Add a number yourself");

// Derive rendering and requiredness from the same typed inputs used by the
// arithmetic. An unfamiliar measure uses the original evidence contract.
const formulas={
  coverage:z.object({required:quantity.positive().describe("Required hours"),assigned:quantity.describe("Assigned hours"),
    accepted:quantity.optional().describe("Hours confirmed"),worked:quantity.optional().describe("Hours covered")}).strict().describe("Shift coverage"),
  invoice:z.object({delivered:quantity.describe("Packs received"),invoice:quantity.describe("Invoiced total"),
    shortage:quantity.optional().describe("Hours out of stock")}).strict().describe("Delivery and invoice"),
  event:z.object({...sales,quotes:count,bookings:count}).strict().describe("Catering outcome"),
  outreach:z.object({...sales,visits:count}).strict().describe("Customer response"),
};
export function availableReports(row:CafeKnowledge):FollowUp[]{
  const e=row.evidence;
  if(!e || row.role || row.retired || row.status==="contradicted" || row.basis_changed)return [];
  const kinds=calculations(row);
  if(e.measurement || e.choice?.accepted || e.delivery?.state==="sent")kinds.push("measurement");
  return kinds.map(kind=>{
    const schema=kind==="measurement"?observation:formulas[kind as keyof typeof formulas];
    return {kind,title:schema.description!,assignment:kind==="coverage",fields:Object.entries(schema.shape).map(([key,field])=>{
      const inner=field instanceof z.ZodOptional ? field.unwrap():field;
      const label=field.description??inner.description??key[0].toUpperCase()+key.slice(1);
      const review=schema===observation ? e.review : undefined;
      const initial=review && (key==="metric" || key==="unit" || key==="method") ? review[key]
        : key==="period" && review?.period ? review.period.from+" through "+review.period.through : undefined;
      return {key,label,initial,type:inner instanceof z.ZodNumber?"number" as const:"text" as const,required:!field.isOptional()};
    })};
  });
}

export function ownerMeasurement(input:ReportInput){
  if(input.kind!=="measurement")return;
  const value=observation.parse(input.values);
  return {...value,grain:"Owner observation",coverage:"partial" as const,limitations:"Owner reported. Source coverage unverified."};
}

function clean(value:number){
  if(!Number.isFinite(value) || Math.abs(value)>Number.MAX_SAFE_INTEGER)throw new RangeError();
  return Number(value.toPrecision(14));
}

export function calculateReport(row:CafeKnowledge,input:ReportInput) {
  if(!availableReports(row).some(r=>r.kind===input.kind))return;
  const measurement=ownerMeasurement(input);
  if(measurement)return measurement.metric+" · "+measurement.amount+" "+measurement.unit+" · "+measurement.period+" · "+measurement.method;
  const {kind,values}=input;
    if(kind==="coverage"){
    const {required,assigned,accepted,worked}=formulas.coverage.parse(values);
    if((accepted??0)>assigned)return;
    const plan=required+" hours required, "+assigned+" assigned, "+(accepted??"unknown")+" confirmed. ";
    if(worked===undefined)return plan+"Check time records. Actual coverage unknown.";
    const difference=clean(required-worked);
    const hours=Math.abs(difference);
    return plan+worked+" hours worked. "+hours+(hours===1?" hour":" hours")+
      (difference<0?" above the requirement.":" uncovered.");
  }
  if(kind==="invoice"){
    const terms=row.evidence?.delivery?.terms;
    if(!terms)return;
    const {delivered,invoice,shortage}=formulas.invoice.parse(values);
    return clean(delivered-terms.packs)+" packs vs order. Invoice difference "+clean(invoice-terms.total)+" "+terms.currency+
      ". Stockout hours "+(shortage??"unknown")+".";
  }
  if(kind==="event"){
    const x=formulas.event.parse(values);
    return x.replies+" replies, "+x.quotes+" quotes, "+x.bookings+" bookings. Realized revenue "+x.realized+" "+x.currency+".";
  }
  if(kind==="outreach"){
    const x=formulas.outreach.parse(values);
    return x.replies+" replies, "+x.visits+" visits, "+x.realized+" "+x.currency+" spend. Incremental impact unknown.";
  }
}
