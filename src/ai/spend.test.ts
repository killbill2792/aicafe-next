import { expect, it } from "vitest";
import { computerSpend, imageSpend, listenSpend, realtimeSpend, savedSpend, sessionSpend, speechSpend } from "./spend";

const usage = (input_tokens: number, cached_tokens: number, output_tokens: number) =>
  ({ input_tokens, output_tokens, total_tokens: input_tokens + output_tokens, input_tokens_details: { cached_tokens } }) as never;

it("prices a session from its tokens, inside the whole cents OpenAI reports", () => {
  // Nothing is known while it runs, which is not the same as free.
  expect(sessionSpend({ usage: null, spend_control: { consumed: null, limit: 300 } } as never)).toBeNull();
  // 60,000 new at $0.125, 40,000 cached at $0.01 and 2,000 written at $0.50 per million.
  expect(sessionSpend({ usage: usage(100_000, 40_000, 2_000), spend_control: { consumed: 0, limit: 300 } } as never)).toBe(8_900);
  expect(sessionSpend({ usage: usage(100_000, 40_000, 2_000), spend_control: { consumed: null, limit: 300 } } as never, "12h")).toBe(16_400);
  // OpenAI's cents win over the estimate in both directions: helpers it paid for, or tokens that cost less.
  expect(sessionSpend({ usage: usage(100_000, 40_000, 2_000), spend_control: { consumed: 7, limit: 300 } } as never)).toBe(70_000);
  expect(sessionSpend({ usage: usage(1_000_000, 0, 0), spend_control: { consumed: 7, limit: 300 } } as never)).toBe(79_999);
  expect(sessionSpend({ usage: null, spend_control: { consumed: 7, limit: 300 } } as never)).toBe(70_000);
});

it("prices the computer, meetings and pictures at their published rates", () => {
  expect(computerSpend(3_600_000, 3_600_000)).toBe(212_800);
  expect([savedSpend(1e9, 730 * 3_600_000), savedSpend(1e9, 7 * 24 * 3_600_000), savedSpend(1e9, -1)]).toEqual([80_000, 18_411, 0]);
  expect(realtimeSpend(1_000_000, 500_000, 100_000)).toBe(570_000);
  expect([listenSpend(60), speechSpend("Good morning")]).toEqual([450, 180]);
  expect(imageSpend({ input_tokens_details: { text_tokens: 100, image_tokens: 1_000 }, output_tokens: 2_000 })).toBe(68_500);
  expect(imageSpend(undefined)).toBe(0);
});
