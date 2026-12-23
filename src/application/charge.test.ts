import { expect, it, vi } from "vitest";
import { recordCharge } from "./charge";

const waits = vi.hoisted(() => vi.fn(async (_ms: number) => {}));
vi.mock("node:timers/promises", async original => ({ ...await original<object>(), setTimeout: waits }));

it("keeps a paid result and saves its cost once PostgreSQL is back, under the same meter", async () => {
  const recordSpend = vi.fn(async (..._call: unknown[]) => ({ left: 1, total: 1, newest: true })), forgetMeter = vi.fn(async (_id: string) => {});
  recordSpend.mockRejectedValueOnce(new Error("PostgreSQL unavailable")).mockRejectedValueOnce(new Error("PostgreSQL unavailable"));
  await recordCharge({ recordSpend, forgetMeter }, "cafe", "openai", 40_000);
  await vi.waitFor(() => expect(forgetMeter).toHaveBeenCalledOnce());
  expect(recordSpend).toHaveBeenCalledTimes(3);
  expect(new Set(recordSpend.mock.calls.map(call => JSON.stringify(call))).size).toBe(1);
  expect(waits.mock.calls.map(([ms]) => ms)).toEqual([1000, 5000]);
});

it("says so when the cost could not be saved at all", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const forgetMeter = vi.fn(async (_id: string) => {});
  await recordCharge({ recordSpend: vi.fn(async () => { throw new Error("PostgreSQL unavailable"); }), forgetMeter }, "cafe", "openai", 40_000);
  await vi.waitFor(() => expect(log).toHaveBeenCalledWith("aicafe.spend_unrecorded", { kind: "openai", micros: 40_000 }));
  expect(forgetMeter).not.toHaveBeenCalled();
  log.mockRestore();
});
