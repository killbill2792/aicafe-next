import type { AgentSession } from "./managed-agents";

/** Millionths of a dollar: most single answers cost less than a cent. */
export type Micros = number;

/** Published prices, in dollars per million tokens, which is the same as micros per token
 * (https://developers.openai.com/api/docs/pricing/, read Dec 23, 2026). */
const luna = { input: 0.1, cached: 0.01, output: 0.5, write: { "30m": 0.125, "12h": 0.25 } };
const image = { text: 5, image: 8, output: 30 };
const realtime = { input: 0.6, cached: 0.06, output: 2.4 };
/** Vercel Sandbox: $0.128 per hour of active CPU, $0.0212 per GB-hour and $0.08 a month per saved GB
 * (https://vercel.com/docs/vercel-sandbox/pricing). */
const computer = { cpuHour: 128_000, gigabyteHour: 21_200, gigabytes: 4, savedGigabyteMonth: 80_000 };
/** .wave transcription: $0.00045 a minute (https://dotwave.ai/docs/pricing-and-limits/). */
const listenMinute = 450;
/** The speaking service publishes no price. This is a middle published text-to-speech price, $15 per million characters. */
const spokenCharacter = 15;

/** What an OpenAI session has cost so far, or null while it runs. OpenAI's own figure is exact but in whole cents
 * rounded down, so the tokens fill in the part of a cent. New input is priced as written to the prompt cache, which
 * is what OpenAI charges for it. */
export function sessionSpend({ usage, spend_control }: Pick<AgentSession, "spend_control" | "usage">, cache: "30m" | "12h" = "30m"): Micros | null {
  const consumed = spend_control?.consumed == null ? null : spend_control.consumed * 10_000;
  if (!usage) return consumed;
  const cached = usage.input_tokens_details?.cached_tokens ?? 0;
  const priced = Math.ceil((usage.input_tokens - cached) * luna.write[cache] + cached * luna.cached + usage.output_tokens * luna.output);
  return consumed === null ? priced : Math.min(Math.max(priced, consumed), consumed + 9_999);
}

type TextUsage = { input_tokens?: number; output_tokens?: number } | null | undefined;
export const decisionSpend = (usage: TextUsage): Micros =>
  Math.ceil((usage?.input_tokens ?? 0) * luna.input + (usage?.output_tokens ?? 0) * luna.output);

export const realtimeSpend = (input: number, cached: number, output: number): Micros =>
  Math.ceil((input - cached) * realtime.input + cached * realtime.cached + output * realtime.output);

export const imageSpend = (usage: { input_tokens_details: { image_tokens: number; text_tokens: number }; output_tokens: number } | undefined): Micros =>
  usage ? Math.ceil(usage.input_tokens_details.text_tokens * image.text + usage.input_tokens_details.image_tokens * image.image
    + usage.output_tokens * image.output) : 0;

export const computerSpend = (activeCpuMs: number, runningMs: number): Micros =>
  Math.ceil((activeCpuMs * computer.cpuHour + runningMs * computer.gigabytes * computer.gigabyteHour) / 3_600_000);
/** What a saved copy of the computer's disk has cost since it was made. */
export const savedSpend = (bytes: number, ms: number): Micros =>
  Math.ceil(bytes / 1e9 * computer.savedGigabyteMonth * Math.max(ms, 0) / (730 * 3_600_000));

export const listenSpend = (seconds: number): Micros => Math.ceil(seconds * listenMinute / 60);
export const speechSpend = (text: string): Micros => text.length * spokenCharacter;
