// A projection of an already authorized Toast page. Only menu dimensions
// and non-void quantities cross this boundary. No open text or guest fields.
import { z } from "zod";

const flags = { deleted: z.boolean().nullish(), voided: z.boolean().nullish() };
const menu = z.object({
  ...flags, displayName: z.string().trim().min(1).nullish(),
  item: z.object({guid:z.uuid()}).nullish(), selectionType: z.string().nullish(),
  openPrice: z.boolean().nullish(),
});
const orders = z.array(z.object({
  ...flags, guid: z.uuid(), businessDate:z.number().int(), createdInTestMode:z.boolean().nullish(),
  checks:z.array(z.object({...flags, selections:z.array(menu.extend({
    quantity:z.number(), modifiers:z.array(menu).nullish(),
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
  const quantities = new Map<string,number>();
  const orderIds = new Set<string>();
  const dates = new Set<string>();
  for (const order of result.data) {
    if (orderIds.has(order.guid)) return;
    orderIds.add(order.guid);
    dates.add(String(order.businessDate));
    if (!active(order) || order.createdInTestMode) continue;
    for (const check of order.checks.filter(active)) {
      for (const line of check.selections.filter(active)) {
        const item = dimension(line);
        const modifiers = (line.modifiers ?? []).filter(active).map(dimension);
        if (!item || modifiers.some(m => !m) || line.quantity <= 0) return;
        // One parent selection contributes once even with multiple modifiers.
        const key = JSON.stringify({item, modifiers:modifiers.sort((a,b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)))});
        quantities.set(key, (quantities.get(key) ?? 0) + line.quantity);
      }
    }
  }
  return {quantities,orderIds,dates};
}
