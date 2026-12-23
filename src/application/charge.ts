import { setTimeout as delay } from "node:timers/promises";
import { waitUntil } from "@vercel/functions";
import type { SpendKind, WorkforceStore } from "../business/workforce-store";

/** Records what one finished call cost, when nothing at the provider can be read again later. Its own meter lets it be
 * tried until it is saved without counting twice, after the answer if need be, so the paid result is never held back. */
export async function recordCharge(store: Pick<WorkforceStore, "recordSpend" | "forgetMeter">, businessId: string, kind: SpendKind, micros: number) {
  const id = "charge:" + crypto.randomUUID(), started = new Date();
  const save = async () => {
    await store.recordSpend(businessId, kind, micros, { id, started, recheckSeconds: null });
    await store.forgetMeter(id).catch(() => {});
  };
  await save().catch(() => waitUntil((async () => {
    for (const seconds of [1, 5, 15, 45, 120]) {
      await delay(seconds * 1000);
      if (await save().then(() => true, () => false)) return;
    }
    console.error("aicafe.spend_unrecorded", { kind, micros });
  })()));
}
