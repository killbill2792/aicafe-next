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
  if(e.projection && e.windows?.length && e.measurement?.coverage==="complete"){
    const field=e.projection.field??"quantity";
    if(field==="quantity" && e.projection.dimensions.length && !e.projection.eligible?.length)return ["inventory","supply"];
    if((field==="amount" || field==="netSales") && !e.projection.dimensions.length && !e.projection.eligible?.length)return ["margin"];
  }
  if(e.choice?.accepted && row.author==="owner")return ["coverage"];
  if(e.delivery?.state==="sent" && e.delivery.purpose)return [e.delivery.purpose==="order"?"invoice":e.delivery.purpose];
  return [];
}

const quantity=z.number().nonnegative();
const count=z.int().nonnegative();
const unit=z.string().trim().regex(/^[\p{L}µ°]+(?:[ /][\p{L}]+)*$/u).max(24);
const currency=z.string().regex(/^[A-Z]{3}$/).refine(s=>Intl.supportedValuesOf("currency").includes(s));
const stock=z.object({opening:quantity.describe("Opening count"),received:quantity.describe("Received"),
  moves:z.number().describe("Net transfers in (+ or −)"),closing:quantity.describe("Closing count including open stock"),
  other:quantity.describe("Known non-sale use")}).strict();
const sales={replies:count,realized:quantity.describe("Recorded revenue"),currency};
const text=z.string().trim().min(1);
const observation=z.object({metric:text,amount:z.number(),unit:text,method:text,period:text}).strict().describe("Record a measurement");

// Derive rendering and requiredness from the same typed inputs used by the
// arithmetic. An unfamiliar measure uses the original evidence contract.
const formulas={
  supply:z.object({usage:quantity.positive().describe("Use per sold unit"),unit:unit.describe("Stock unit"),
    buffer:quantity.describe("Extra allowance (%)"),offset:quantity.optional().describe("Available stock"),
    pack:quantity.positive().describe("Stock units per pack"),price:quantity.optional().describe("Price per pack"),
    currency:currency.optional()}).strict().describe("Replenishment estimate"),
  margin:z.object({adjustments:z.number().describe("Remaining adjustments (+ or −, including refunds missing from check amounts)"),
    costs:quantity.describe("Recorded costs")}).strict().describe("Period costs"),
  coverage:z.object({required:quantity.positive().describe("Required hours"),assigned:quantity.describe("Assigned hours"),
    accepted:quantity.optional().describe("Hours confirmed"),worked:quantity.optional().describe("Hours covered")}).strict().describe("Shift coverage"),
  invoice:z.object({delivered:quantity.describe("Packs received"),invoice:quantity.describe("Invoiced total"),
    shortage:quantity.optional().describe("Hours out of stock")}).strict().describe("Delivery and invoice"),
  event:z.object({...sales,quotes:count,bookings:count}).strict().describe("Catering outcome"),
  outreach:z.object({...sales,visits:count}).strict().describe("Customer response"),
};
function recipe(row:CafeKnowledge) {
  const yields:Record<string,z.ZodNumber>={};
  for(const [i,entry] of (variantInputs(row)??[undefined]).entries()){
    const suffix=entry?String(i):"";
    const prefix=entry?entry.label+" ("+entry.amount+" sold) · ":"";
    yields["low"+suffix]=quantity.describe(prefix+"Minimum use per sold unit");
    yields["high"+suffix]=quantity.describe(prefix+"Maximum use per sold unit");
  }
  return z.object({unit:unit.describe("Stock unit"),...yields,...stock.partial().shape}).strict().describe("Stock and recipe");
}

export function availableReports(row:CafeKnowledge):FollowUp[]{
  const e=row.evidence;
  if(!e || row.role || row.retired || row.status==="contradicted" || row.basis_changed)return [];
  const kinds=calculations(row);
  if(e.measurement || e.choice?.accepted || e.delivery?.state==="sent")kinds.push("measurement");
  return kinds.map(kind=>{
    const schema=kind==="measurement"?observation:kind==="inventory"?recipe(row):formulas[kind as keyof typeof formulas];
    return {kind,title:schema.description!,assignment:kind==="coverage",fields:Object.entries(schema.shape).map(([key,field])=>{
      const inner=field instanceof z.ZodOptional ? field.unwrap():field;
      const label=kind==="margin" && key==="adjustments" && e.projection?.field==="netSales"
        ? "Remaining adjustments (+ or −, exclude item refunds already counted)"
        : field.description??inner.description??key[0].toUpperCase()+key.slice(1);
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
  if(!availableReports(row).some(r=>r.kind===input.kind))return;
  const measurement=ownerMeasurement(input);
  if(measurement)return measurement.metric+" · "+measurement.amount+" "+measurement.unit+" · "+measurement.period+" · "+measurement.method;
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
    const {unit:u,opening,received,moves,closing,other}=z.object({unit,...stock.partial().shape}).strict().parse(fields);
    const summary="Modeled use "+clean(min)+"–"+clean(max)+" "+u+" for "+sold+" sold"+(m?.period?" in "+m.period:"")+". ";
    if(opening===undefined || received===undefined || moves===undefined || closing===undefined) {
      const next=Object.keys(stock.shape).find(k=>values[k]===undefined)! as keyof typeof stock.shape;
      return summary+"Depletion and losses unknown. Record "+stock.shape[next].description!.toLowerCase()+" in "+u+".";
    }
    const depletion=clean(opening+received+moves-closing);
    if(other===undefined)return summary+"Depletion "+depletion+" "+u+". Unexplained difference and losses unknown. Record "+
      stock.shape.other.description!.toLowerCase()+" in "+u+".";
    return summary+"Depletion "+depletion+" "+u+", including "+other+" "+u+" non-sale use. Unexplained difference "+
      clean(depletion-other-max)+"–"+clean(depletion-other-min)+" "+u+". Check counts, timing and yields before attributing waste.";
  }
  if(kind==="supply" && sold!==undefined && sold>=0) {
    const {usage,buffer,offset,pack,price,currency:c,unit:u}=formulas.supply.parse(values);
    const needed=clean(sold*usage*(1+buffer/100));
    const estimate="Modeled requirement "+needed+" "+u+" including "+buffer+"% allowance. ";
    if(offset===undefined)return estimate+"Count available stock before ordering.";
    const packs=Math.ceil(clean(Math.max(0,needed-offset)/pack));
    return estimate+clean(packs)+" packs of "+pack+" "+u+" after "+offset+" "+u+" available. "+
      (price!==undefined && c?"Estimate "+clean(price*packs)+" "+c+".":"Confirm price and currency.")+" No purchase authorized.";
  }
  if(kind==="margin" && m){
    const {adjustments,costs}=formulas.margin.parse(values);
    const salesBasis=row.evidence?.projection?.field==="netSales"?"sales after recorded item refunds":"recorded check amounts";
    return "Recorded margin "+clean(m.amount+adjustments-costs)+" "+m.unit+" after "+adjustments+" remaining adjustments and "+costs+
      " costs. Based on "+m.amount+" "+m.unit+" in "+salesBasis+(m.period?" for "+m.period:"")+". Profit depends on cost and adjustment completeness.";
  }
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
