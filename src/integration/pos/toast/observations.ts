// A projection of an already authorized Toast page. Only menu dimensions
// and non-void quantities cross this boundary. No open text or guest fields.
import { z } from "zod";

const discount=z.object({nonTaxDiscountAmount:z.number().nullish()});
const selection=z.object({salesCategory:z.object({name:z.string().nullish()}).nullish(),displayName:z.string().nullish(),item:z.object({guid:z.uuid()}).nullish(),
  quantity:z.number(),price:z.number(),voided:z.boolean().nullish(),
  modifiers:z.array(z.object({displayName:z.string().nullish(),item:z.object({guid:z.uuid()}).nullish()})).nullish(),
  refundDetails:z.object({refundAmount:z.number().nullish()}).nullish(),
  appliedDiscounts:z.array(discount).nullish()});
export const financialCheck=z.object({amount:z.number(),taxAmount:z.number(),paymentStatus:z.string(),
  closedDate:z.string().nullish(),appliedDiscounts:z.array(discount).nullish(),
  appliedServiceCharges:z.array(z.unknown()).nullish(),
  selections:z.array(selection),payments:z.array(z.object({
    tipAmount:z.number().nullish(),refundStatus:z.string().nullish(),
    refund:z.object({refundAmount:z.number().nullish(),tipRefundAmount:z.number().nullish()}).nullish()}))});

export function roundedCents(value:number) {
  if(!Number.isFinite(value))return;
  // Round half away from zero; sub-cent provider values must not abort a day.
  const cents=Math.sign(value)*Math.round(Math.abs(value)*100+1e-9);
  if(!Number.isSafeInteger(cents))return;
  return cents;
}
const cents=(v:number|null|undefined)=>{
  const amount=roundedCents(v??0);
  if(amount===undefined)throw new RangeError();
  return amount;
};
// Reuse the connector's normalization for signed pages. A payment
// refund and the corresponding item refund describe the same effect.
// A missing split does not justify allocating the payment across items.
export function closedCheckAmounts(raw:unknown) {
  const parsed=financialCheck.safeParse(raw);
  if(!parsed.success)return;
  const c=parsed.data;
  if(c.paymentStatus!=="CLOSED" || !c.closedDate || c.appliedServiceCharges?.length ||
      c.selections.some(s=>s.voided))return;
  const refunds=c.selections.reduce((sum,line)=>sum+cents(line.refundDetails?.refundAmount),0);
  if(refunds<0 || refunds>cents(c.amount) ||
      c.payments.some(p=>p.refundStatus && p.refundStatus!=="NONE" && !refunds))return;
  const payments=c.payments.reduce((sum,p)=>sum+cents(p.refund?.refundAmount),0);
  if(payments && payments!==refunds)return;
  return {netSales:(cents(c.amount)-refunds)/100,itemRefunds:refunds/100};
}
const flags = { deleted: z.boolean().nullish(), voided: z.boolean().nullish() };
const menu = z.object({
  ...flags, displayName: z.string().trim().min(1).nullish(),
  item: z.object({guid:z.uuid()}).nullish(), selectionType: z.string().nullish(),
  openPrice: z.boolean().nullish(),
});
const orders = z.array(z.object({
  ...flags, guid: z.uuid(), businessDate:z.number().int(), createdInTestMode:z.boolean().nullish(),
  checks:z.array(z.object({...flags, guid:z.uuid().nullish(), amount:z.number().nullish(),
    taxAmount:z.number().nullish(), totalAmount:z.number().nullish(), paymentStatus:z.string().nullish(),
    selections:z.array(menu.extend({
    quantity:z.number(), price:z.number().nullish(), modifiers:z.array(menu).nullish(),
  }))})),
}));
type Menu = z.infer<typeof menu>;
const active = (row: Pick<Menu,"deleted"|"voided">) => !row.deleted && !row.voided;
function dimension(row: Menu) {
  if (!row.displayName || row.openPrice || (row.selectionType && row.selectionType !== "NONE")) return;
  return {name:row.displayName, id:row.item?.guid};
}

export function toastQuantities(operation: string, payload: unknown) {
  if (operation !== "orders/v2/ordersBulk") return;
  const result = orders.safeParse(payload);
  if (!result.success) return;
  const checks: {id?:string; fields:Record<string,number>; selections:{dimension:string;quantity:number;price?:number}[]}[] = [];
  const quantities = new Map<string,number>();
  const orderIds = new Set<string>();
  const dates = new Set<string>();
  for (const [index,order] of result.data.entries()) {
    if (orderIds.has(order.guid)) return;
    orderIds.add(order.guid);
    dates.add(String(order.businessDate));
    if (!active(order) || order.createdInTestMode) continue;
    for (const [position,check] of order.checks.entries()) {
      if(!active(check))continue;
      const selections:typeof checks[number]["selections"] = [];
      const fields:Record<string,number> = {};
      for (const key of ["amount","taxAmount","totalAmount"] as const) {
        const amount = check[key];
        if (typeof amount === "number") fields[key] = amount;
      }
      // These remain sales-date observations. Never move a refund to
      // another business date or infer cash settlement from an order.
      const raw=Array.isArray(payload)?payload[index]?.checks?.[position]:undefined;
      if(!check.selections.some(s=>s.deleted) && raw?.closedDate){
        try{Object.assign(fields,closedCheckAmounts(raw));}catch{ /* incomplete monetary evidence */ }
      }
      checks.push({id:check.guid ?? undefined,fields,selections});
      for (const line of check.selections.filter(active)) {
        const item = dimension(line);
        const modifiers = (line.modifiers ?? []).filter(active).map(dimension);
        if (!item || modifiers.some(m => !m) || line.quantity <= 0) return;
        // One parent selection contributes once even with multiple modifiers.
        const key = JSON.stringify({item, modifiers:modifiers.sort((a,b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)))});
        selections.push({dimension:key,quantity:line.quantity,price:line.price ?? undefined});
        quantities.set(key, (quantities.get(key) ?? 0) + line.quantity);
      }
    }
  }
  return {quantities,orderIds,dates,checks};
}
