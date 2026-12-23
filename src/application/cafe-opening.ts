import { z } from "zod";
import { bearer, json } from "./http";
import { adminAuth } from "./staff-http";
import { AccessError, configuredWorkforce } from "./workforce";
import type { CafeOpening } from "./workspace-contract";

const label = z.string().trim().min(1).max(80);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const hours = z.array(z.tuple([clock, clock]).refine(([from, until]) => from !== until)).max(4);
const zone = z.string().max(64).refine(value => {
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
});
const zip = z.string().trim().regex(/^\d{5}(-\d{4})?$/);
/** What an owner says about the café on the sign-up page. A day without hours is a closed day. */
const details = z.object({
  name: label, address: z.string().trim().min(1).max(120), suite: z.string().trim().max(40), city: label, region: label, postalCode: zip, timezone: zone,
  openHours: z.object({ mon: hours, tue: hours, wed: hours, thu: hours, fri: hours, sat: hours, sun: hours }).strict(),
}).strict() satisfies z.ZodType<CafeOpening>;

/** Opens the signed-in account's café, once. The account comes from Supabase Auth, never from the request. */
export async function openCafe(request: Request) {
  const { membership } = configuredWorkforce();
  const user = await membership.user(bearer(request));
  if (!user) throw new AccessError(401, "Sign in to continue.");
  const cafe = details.safeParse(await request.json().catch(() => null));
  if (!cafe.success) throw new AccessError(400, "Check the café's name, address, time zone and opening hours.");
  const { name, address, suite, city, region, postalCode, timezone, openHours } = cafe.data;
  const { error } = await adminAuth().rpc("open_owner_cafe", { p_owner: user.id, p_name: name, p_timezone: timezone,
    p_address: address, p_suite: suite, p_city: city, p_region: region, p_postal_code: postalCode, p_open_hours: openHours });
  if (error?.code === "42501") throw new AccessError(403, "This account belongs to a café's staff. Use another email to open your own café.");
  if (error?.code === "22023") throw new AccessError(400, "Check the café's name, address, time zone and opening hours.");
  if (error) throw error;
  return json({ opened: true }, 201);
}
