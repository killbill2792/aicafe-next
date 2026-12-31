/** The one clock. What happens at the café, and everything an employee is told, goes by the café's own time zone (`cafeWords`),
 * never by the server's or the UTC date OpenAI gives its models, which is already tomorrow in a Pacific evening. What is about
 * the person reading, such as a greeting or when they last had a chat, goes by the device in their hand (`deviceWords`). Every
 * screen picks one of the two. What is saved stays an exact moment. */

import type { Due } from "../../lib/luna/workforce/responsibility-library";

export type Moment = Date | number | string;
type Zone = string | null | undefined;
/** Used only while a café's own time zone is not known, or is not one. */
export const fallbackZone = "America/Los_Angeles";

const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: Zone, options: Intl.DateTimeFormatOptions, locale?: string) {
  const key = JSON.stringify([zone, locale, options]);
  let made = formats.get(key);
  if (!made) {
    try { made = new Intl.DateTimeFormat(locale, { ...options, timeZone: zone || fallbackZone }); }
    catch { made = new Intl.DateTimeFormat(locale, { ...options, timeZone: fallbackZone }); }
    formats.set(key, made);
  }
  return made;
}

/** A moment in words on the café's clock. Without a locale it reads the way the person's own device writes dates. */
export const clockWords = (at: Moment, zone: Zone, options: Intl.DateTimeFormatOptions, locale?: string) =>
  format(zone, options, locale).format(new Date(at)).replace(/\s/g, " ");
/** A calendar day, such as "2026-12-27", in words. It is the same day whatever the time zone. */
export const dayWords = (day: string, options: Intl.DateTimeFormatOptions, locale?: string) => clockWords(day + "T12:00:00Z", "UTC", options, locale);

const shortDay = { weekday: "short", month: "short", day: "numeric" } as const, hourMinute = { hour: "numeric", minute: "2-digit" } as const;
/** A date and time on a screen, such as "Dec 27, 2026, 7:36 PM". */
export const dateTime = { month: "short", day: "numeric", year: "numeric", ...hourMinute } as const;

/** "Sun, Dec 27". */
export const cafeDay = (at: Moment, zone: Zone) => clockWords(at, zone, shortDay, "en-US");
/** "5:29 PM on Wed, Dec 23". */
export const momentWords = (at: Moment, zone: Zone) => clockWords(at, zone, hourMinute, "en-US") + " on " + cafeDay(at, zone);
/** When something was noted, for an employee: "Dec 27, 2026, 7:36 PM". */
export const noteTime = (at: Moment, zone: Zone) => clockWords(at, zone, dateTime, "en-US");
/** The whole date and time an employee works by: "Sunday, Dec 27, 2026, 7:28 PM (Pacific Time)". */
export const cafeNow = (at: Moment, zone: Zone) => clockWords(at, zone, { weekday: "long", month: "short", day: "numeric", year: "numeric" }, "en-US")
  + ", " + clockWords(at, zone, hourMinute, "en-US") + " (" + zoneName(at, zone) + ")";
/** "Pacific Time". */
export const zoneName = (at: Moment, zone: Zone, style: "longGeneric" | "short" = "longGeneric") =>
  format(zone, { timeZoneName: style }, "en-US").formatToParts(new Date(at)).find(part => part.type === "timeZoneName")?.value ?? zone ?? fallbackZone;

/** Whether this names a time zone. */
export const isZone = (zone: string) => { try { return !!new Intl.DateTimeFormat("en", { timeZone: zone }); } catch { return false; } };

/** The café's day and the minutes since its midnight. */
export function localClock(at: Moment, zone: Zone) {
  const parts = format(zone, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }, "en-CA")
    .formatToParts(new Date(at));
  const get = (name: string) => parts.find(part => part.type === name)?.value ?? "";
  return { today: get("year") + "-" + get("month") + "-" + get("day"), minutes: Number(get("hour")) * 60 + Number(get("minute")), seconds: get("second") };
}
export const addCalendarDays = (day: string, n: number) => new Date(Date.parse(day + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
/** The instant a café's clock shows this time on this day. */
export function clockTime(day: string, hour: number, zone: Zone) {
  const wanted = Date.parse(day + "T00:00:00Z") + hour * 3_600_000;
  let at = wanted;
  // The second pass settles an offset that changes between the first guess and the answer.
  for (let i = 0; i < 2; i++) {
    const local = localClock(at, zone);
    at += wanted - (Date.parse(local.today + "T00:00:00Z") + local.minutes * 60_000);
  }
  return at;
}
/** When something is due that was stated as days, or as what has to happen first, in words. */
export function dueWords(due: Due) {
  const list = (words: string[]) => words.length < 2 ? words.join("") : words.slice(0, -1).join(", ") + " and " + words.at(-1);
  if ("when" in due) return "When " + due.when;
  if ("dates" in due) return "Every year on " + list(due.dates.map(date => dayWords("2000-" + date, { month: "long", day: "numeric" }, "en-US")));
  // The first day of a period needs no words. 2001 began on a Monday.
  const on = due.on?.some(day => day !== 1) ? due.on : [];
  if (!on.length) return "Every " + due.every;
  return due.every === "week" ? "Every " + list(on.map(day => dayWords(addCalendarDays("2001-01-01", day - 1), { weekday: "long" }, "en-US"))) : `Every ${due.every}, from day ${list(on.map(String))}`;
}
/** The café's business day, which ends at its closeout hour. */
export function sourceBusinessDay(at: Moment, zone: Zone, closeoutHour: number) {
  const local = localClock(at, zone);
  return local.minutes < closeoutHour * 60 ? addCalendarDays(local.today, -1) : local.today;
}

/** The zone of the device someone is reading on. */
export const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** On a screen, a moment that is about the person reading. */
export const deviceWords = (at: Moment, options: Intl.DateTimeFormatOptions) => clockWords(at, deviceZone(), options);
/** " PST" when the device's own clock shows another time than the café's, so that nobody takes one for the other. */
export function zoneApart(at: Moment, zone: Zone) {
  const cafe = localClock(at, zone), device = localClock(at, deviceZone());
  return cafe.today === device.today && cafe.minutes === device.minutes ? "" : " " + zoneName(at, zone, "short");
}
/** On a screen, a moment at the café. */
export const cafeWords = (at: Moment, zone: Zone, options: Intl.DateTimeFormatOptions) =>
  clockWords(at, zone, options) + ("hour" in options && !options.timeZoneName ? zoneApart(at, zone) : "");
/** On a screen, a time of day that repeats at the café, such as "6:40 AM". */
export const timeWords = (hour: number, minute: number, zone: Zone) =>
  clockWords(Date.UTC(2000, 0, 1, hour, minute), "UTC", hourMinute) + (zone ? zoneApart(Date.now(), zone) : "");

const saved = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(?:Z|\+00:00)$/, plainDay = /T00:00:00(?:\.0+)?(?:Z|\+00:00)$/;
/** A saved UTC time as the same exact moment written on the café's clock: "2026-12-28T03:36:12.5Z" is
 * "2026-12-27T19:36:12.5-08:00". A plain day is kept as midnight UTC, so that stays as it is, and so does any other text. */
export function inCafeTime(text: string, zone: Zone) {
  const match = saved.exec(text), at = match && !plainDay.test(text) ? Date.parse(text) : NaN;
  if (!Number.isFinite(at)) return text;
  const { today, minutes, seconds } = localClock(at, zone), two = (n: number) => String(n).padStart(2, "0");
  const offset = Math.round((Date.parse(today + "T00:00:00Z") + minutes * 60_000 - Math.floor(at / 60_000) * 60_000) / 60_000), apart = Math.abs(offset);
  return today + "T" + two(Math.floor(minutes / 60)) + ":" + two(minutes % 60) + ":" + seconds + (match![1] ?? "")
    + (offset < 0 ? "-" : "+") + two(Math.floor(apart / 60)) + ":" + two(apart % 60);
}
/** For JSON.stringify: every saved time in a record as the café's own. */
export const cafeTimes = (zone: Zone) => (_key: string, value: unknown) => typeof value === "string" ? inCafeTime(value, zone) : value;
