import {z} from "zod";
import type {CafeKnowledge} from "../business/workforce-store";
import {followUps,reportSources,type FollowUp} from "./workspace-contract";

export const reportInput=z.object({
  basis:z.object({id:z.uuid().toLowerCase(),revision:z.int().positive()}).strict(),
  revision:z.int().nonnegative(),kind:z.enum(Object.keys(followUps) as FollowUp[]),
  date:z.iso.date(),source:z.enum(reportSources),
  assignment:z.object({member:z.uuid(),request:z.uuid(),reply:z.uuid().optional()}).strict().optional(),
  values:z.record(z.string(),z.union([z.string(),z.number()])),
}).strict();
export type ReportInput=z.infer<typeof reportInput>;

export function availableReports(row:CafeKnowledge):FollowUp[] {
  const e=row.evidence;
  if(row.role || row.retired || row.basis_changed || row.status==="contradicted" || !e)return [];
  if(e.projection && e.windows?.length && e.measurement?.coverage==="complete"){
    const field=e.projection.field??"quantity";
    if(field==="quantity" && e.projection.dimensions.length && !e.projection.eligible?.length)return ["inventory","supply"];
    if(field==="amount" && !e.projection.dimensions.length && !e.projection.eligible?.length)return ["margin"];
  }
  if(e.choice?.accepted && row.author==="owner")return ["coverage"];
  if(e.delivery?.state==="sent" && e.delivery.purpose)return [e.delivery.purpose==="order"?"invoice":e.delivery.purpose];
  return [];
}

const quantity=z.number().nonnegative();
const count=z.int().nonnegative();
const unit=z.string().trim().regex(/^[\p{L}µ°]+(?:[ /][\p{L}]+)*$/u).max(24);
const currency=z.string().regex(/^[A-Z]{3}$/).refine(s=>Intl.supportedValuesOf("currency").includes(s));
const stock=z.object({opening:quantity,received:quantity,moves:z.number(),closing:quantity,other:quantity}).strict();
const sales={replies:count,realized:quantity,currency};
function clean(value:number){
  if(!Number.isFinite(value) || Math.abs(value)>Number.MAX_SAFE_INTEGER)throw new RangeError();
  return Number(value.toPrecision(14));
}

// Only the signed calculation supplies quantities. Yield ranges are explicit
// assumptions. A variant index is meaningful solely for this pinned revision.
export function variantInputs(row:CafeKnowledge) {
  const e=row.evidence;
  if(!e?.projection || (e.projection.field??"quantity")!=="quantity" || e.projection.eligible?.length)return;
  const groups=e.variants??(!e.projection.field ? e.calculation?.inputs.map(g=>({label:g.labels.join(" / "),amount:g.quantity})):undefined);
  if(!groups || groups.length<2 || groups.length!==e.projection.dimensions.length ||
      groups.some(g=>g.amount<0) || clean(groups.reduce((n,g)=>n+g.amount,0))!==clean(e.measurement!.amount))return;
  return groups;
}

export function calculateReport(row:CafeKnowledge,input:ReportInput) {
  if(!availableReports(row).includes(input.kind))return;
  const {kind,values}=input;
  const m=row.evidence?.measurement;
  const sold=m?.amount;
  if(kind==="inventory" && sold!==undefined && sold>=0) {
    const variants=variantInputs(row);
    const fields={...values};
    let min=0,max=0;
    if(variants && ("low0" in fields || "high0" in fields)){
      for(const [i,group] of variants.entries()){
        const low=quantity.parse(fields["low"+i]),high=quantity.parse(fields["high"+i]);
        if(high<low)return;
        min+=low*group.amount;
        max+=high*group.amount;
        delete fields["low"+i];delete fields["high"+i];
      }
    } else {
      const low=quantity.parse(fields.low),high=quantity.parse(fields.high);
      if(high<low)return;
      min=sold*low;max=sold*high;
      delete fields.low;delete fields.high;
    }
    const {unit:u,...counts}=z.object({unit,...stock.partial().shape}).strict().parse(fields);
    const summary="Modeled use "+clean(min)+"–"+clean(max)+" "+u+" for "+sold+" sold. ";
    const actual=stock.safeParse(counts);
    if(!actual.success) {
      const next=Object.keys(stock.shape).find(k=>values[k]===undefined)! as keyof typeof stock.shape;
      return summary+"Depletion and losses unknown. Record "+followUps.inventory.fields[next].toLowerCase()+" in "+u+".";
    }
    const {opening,received,moves,closing,other}=actual.data;
    const depletion=clean(opening+received+moves-closing);
    return summary+"Depletion "+depletion+" "+u+", including "+other+" "+u+" non-sale use. Unexplained difference "+
      clean(depletion-other-max)+"–"+clean(depletion-other-min)+" "+u+". Check counts, timing and yields before attributing waste.";
  }
  if(kind==="supply" && sold!==undefined && sold>=0) {
    const {usage,buffer,offset,pack,price,currency:c,unit:u}=z.object({usage:quantity.positive(),buffer:quantity,offset:quantity.optional(),
      pack:quantity.positive(),price:quantity.optional(),currency:currency.optional(),unit}).strict().parse(values);
    const needed=clean(sold*usage*(1+buffer/100));
    const estimate="Modeled requirement "+needed+" "+u+" including "+buffer+"% allowance. ";
    if(offset===undefined)return estimate+"Count available stock before ordering.";
    const packs=Math.ceil(clean(Math.max(0,needed-offset)/pack));
    return estimate+clean(packs)+" packs of "+pack+" "+u+" after "+offset+" "+u+" available. "+
      (price!==undefined && c?"Estimate "+clean(price*packs)+" "+c+".":"Confirm price and currency.")+" No purchase authorized.";
  }
  if(kind==="margin" && m){
    const {adjustments,costs}=z.object({adjustments:z.number(),costs:quantity}).strict().parse(values);
    return "Recorded margin "+clean(m.amount+adjustments-costs)+" "+m.unit+" after "+adjustments+" adjustments and "+costs+" costs. Profit depends on cost and adjustment completeness.";
  }
  if(kind==="coverage"){
    const {required,assigned,accepted,worked}=z.object({required:quantity.positive(),assigned:quantity,accepted:quantity.optional(),worked:quantity.optional()}).strict().parse(values);
    if((accepted??0)>assigned || (worked??0)>required)return;
    return required+" hours required, "+assigned+" assigned, "+(accepted??"unknown")+" confirmed. "+
      (worked===undefined?"Check time records. Actual coverage unknown.":worked+" hours worked. "+clean(required-worked)+" hours uncovered.");
  }
  if(kind==="invoice"){
    const terms=row.evidence?.delivery?.terms;
    if(!terms)return;
    const {delivered,invoice,shortage}=z.object({delivered:quantity,invoice:quantity,shortage:quantity.optional()}).strict().parse(values);
    return clean(delivered-terms.packs)+" packs vs order. Invoice difference "+clean(invoice-terms.total)+" "+terms.currency+
      ". Stockout hours "+(shortage??"unknown")+".";
  }
  if(kind==="event"){
    const x=z.object({...sales,quotes:count,bookings:count}).strict().parse(values);
    return x.replies+" replies, "+x.quotes+" quotes, "+x.bookings+" bookings. Realized revenue "+x.realized+" "+x.currency+".";
  }
  if(kind==="outreach"){
    const x=z.object({...sales,visits:count}).strict().parse(values);
    return x.replies+" replies, "+x.visits+" visits, "+x.realized+" "+x.currency+" spend. Incremental impact unknown.";
  }
}
