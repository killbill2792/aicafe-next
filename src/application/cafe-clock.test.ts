import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { cafeDay, cafeNow, cafeTimes, cafeWords, clockTime, clockWords, dateTime, dayWords, deviceWords, inCafeTime, isZone, localClock, momentWords, noteTime, sourceBusinessDay, timeWords, zoneName } from "./cafe-clock";
import { workingContext } from "./workforce";

// Maya's own evening: 7:28 PM on December 27 in California, when UTC was already December 28.
const evening = "2026-12-28T03:28:00.000Z", pacific = "America/Los_Angeles";

describe("the café's clock", () => {
  it("keeps the café's day in a Pacific evening, when UTC is already on the next one", () => {
    expect(evening.slice(0, 10)).toBe("2026-12-28");
    expect(localClock(evening, pacific)).toEqual({ today: "2026-12-27", minutes: 19 * 60 + 28, seconds: "00" });
    expect(cafeNow(evening, pacific)).toBe("Sunday, Dec 27, 2026, 7:28 PM (Pacific Time)");
    expect(noteTime(evening, pacific)).toBe("Dec 27, 2026, 7:28 PM");
    expect(momentWords(evening, pacific)).toBe("7:28 PM on Sun, Dec 27");
    expect(cafeDay(evening, pacific)).toBe("Sun, Dec 27");
    expect(sourceBusinessDay(evening, pacific, 4)).toBe("2026-12-27");
  });
  it("gives a café in another zone its own day at the same moment", () => {
    expect(cafeNow(evening, "Asia/Aden")).toBe("Monday, Dec 28, 2026, 6:28 AM (Arabian Standard Time)");
    expect(cafeNow(evening, "America/Chicago")).toBe("Sunday, Dec 27, 2026, 9:28 PM (Central Time)");
    expect(inCafeTime(evening, "Asia/Kathmandu")).toBe("2026-12-28T09:13:00.000+05:45");
  });
  it("is right on both days the clocks change", () => {
    // 2027-03-14 has no 2 AM, and 2026-11-01 has 1:30 AM twice.
    expect([ "2027-03-14T09:59:00Z", "2027-03-14T10:00:00Z" ].map(at => cafeNow(at, pacific)))
      .toEqual(["Sunday, Mar 14, 2027, 1:59 AM (Pacific Time)", "Sunday, Mar 14, 2027, 3:00 AM (Pacific Time)"]);
    expect([ "2026-11-01T08:30:00Z", "2026-11-01T09:30:00Z" ].map(at => inCafeTime(at, pacific)))
      .toEqual(["2026-11-01T01:30:00-07:00", "2026-11-01T01:30:00-08:00"]);
    expect(["2027-03-14", "2027-03-15", "2026-11-01", "2026-11-02"].map(day => new Date(clockTime(day, 0, pacific)).toISOString()))
      .toEqual(["2027-03-14T08:00:00.000Z", "2027-03-15T07:00:00.000Z", "2026-11-01T07:00:00.000Z", "2026-11-02T08:00:00.000Z"]);
  });
  it("writes a saved time on the café's clock without moving it, and leaves a plain day and other text alone", () => {
    expect(inCafeTime("2026-12-28T03:36:12.123456+00:00", pacific)).toBe("2026-12-27T19:36:12.123456-08:00");
    expect(Date.parse(inCafeTime(evening, pacific))).toBe(Date.parse(evening));
    // A day alone is kept as midnight UTC: in café time it would read as the day before.
    for (const same of ["2026-12-28T00:00:00.000Z", "2026-12-28", "2026-12-27T19:36:12-08:00", "Opened 2026-12-28T03:36:12Z", "oat milk"])
      expect(inCafeTime(same, pacific)).toBe(same);
    expect(JSON.stringify({ at: new Date(evening), rows: [{ effective_from: "2026-12-27T00:00:00Z", n: 3 }] }, cafeTimes(pacific)))
      .toBe('{"at":"2026-12-27T19:28:00.000-08:00","rows":[{"effective_from":"2026-12-27T00:00:00Z","n":3}]}');
  });
  it("uses one fallback for a zone that is missing or is not one, and reads a calendar day as itself", () => {
    for (const zone of [undefined, null, "", "Nowhere/Else"]) expect(cafeNow(evening, zone)).toBe(cafeNow(evening, pacific));
    expect([isZone(pacific), isZone("Nowhere/Else")]).toEqual([true, false]);
    expect(zoneName(evening, pacific, "short")).toBe("PST");
    expect(dayWords("2026-12-27", { weekday: "short", month: "short", day: "numeric" }, "en-US")).toBe("Sun, Dec 27");
    expect(clockWords(evening, pacific, dateTime, "en-US")).toBe("Dec 27, 2026, 7:28 PM");
  });
});

describe("whose time a screen shows", () => {
  const options = { hour: "numeric", minute: "2-digit" } as const;
  const on = (timeZone: string) => vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);
  it("is the device's for what is about the reader, and the café's, with its zone, for what happens at the café", () => {
    onTestFinished(() => { vi.restoreAllMocks(); });
    on("Asia/Tokyo");
    expect(deviceWords(evening, options)).toBe("12:28 PM");
    expect(cafeWords(evening, pacific, options)).toBe("7:28 PM PST");
    expect(cafeWords(evening, pacific, { month: "short", day: "numeric" })).toBe("Dec 27");
    expect(timeWords(6, 40, pacific)).toMatch(/^6:40 AM P[SD]T$/);
    // Where both clocks show the same, there is nothing to tell apart. (Not Vancouver: British Columbia stays on summer time all year since 2026.)
    for (const same of [pacific, "America/Tijuana"]) { on(same); expect(cafeWords(evening, pacific, options)).toBe("7:28 PM"); }
    expect(deviceWords(evening, options)).toBe("7:28 PM");
    expect(timeWords(6, 40, undefined)).toBe("6:40 AM");
  });
});

describe("what an employee's session starts with", () => {
  const at = Date.parse(evening), note = { path: "learned/toast.md", content: "Read access is on", updated_at: at / 1000 - 3600 };
  const entry = { id: "1", kind: "fact", status: "proposed", role: null, subject: "Toast", lesson: "On", recorded_at: "2026-12-28T03:20:00.000Z", effective_from: "2026-12-27T00:00:00.000Z" };
  const opening = (zone?: string) => workingContext([note], [entry] as never, "Any role", at, 12_000, [], [], [{ at: at / 1000 - 60, text: "Which milk?", by: "you" }] as never, [], zone);
  it("says the café's date, time and zone, and dates its notes, questions and knowledge the same way", () => {
    const words = opening(pacific);
    expect(words).toContain("Loaded Sunday, Dec 27, 2026, 7:28 PM (Pacific Time), café time. The café's time zone is America/Los_Angeles");
    expect(words).toContain("your note learned/toast.md (updated Dec 27, 2026, 6:28 PM)");
    expect(words).toContain("a question you asked (Dec 27, 2026, 7:27 PM)");
    expect(words).toContain('"recorded_at":"2026-12-27T19:20:00.000-08:00","effective_from":"2026-12-27T00:00:00.000Z"');
    expect(words).not.toContain("Dec 28");
    expect(words).not.toContain("2026-12-28");
    expect(opening("Asia/Aden")).toContain("Loaded Monday, Dec 28, 2026, 6:28 AM (Arabian Standard Time)");
  });
  it("says it to an employee with nothing saved yet too", () => {
    expect(workingContext([], [], "Any role", at)).toMatch(/^Loaded Sunday, Dec 27, 2026, 7:28 PM \(Pacific Time\)/);
  });
});

it("has no other clock: every date and time in the app is worked out here", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
    .flatMap(file => file.isDirectory() ? files(join(dir, file.name)) : /\.tsx?$/.test(file.name) && !/\.test\.tsx?$/.test(file.name) ? [join(dir, file.name)] : []);
  const own = /toLocale(?:Date|Time)String|DateTimeFormat(?!Options)|new Date\([^()]*\)\.toLocaleString|\.get(?:Hours|Minutes|Date|Day|Month|FullYear)\(/;
  const found = [...files("src"), ...files("app")].flatMap(file => readFileSync(file, "utf8").split("\n").filter(line => own.test(line)).map(line => file.split("\\").join("/") + ": " + line.trim()));
  // The chat list is Assistant UI's own file. It groups chats by the device's days, as it came, and words no time.
  const chatList = "src/presentation/assistant-ui/elements/thread-list.aui.tsx: ";
  expect(found.filter(line => !line.startsWith("src/application/cafe-clock.ts: ") && !line.startsWith(chatList))).toEqual([]);
  // A screen says whose time it shows, the café's (cafeWords) or the reader's (deviceWords), so it never uses the plain one.
  expect(files("src/presentation").filter(file => /\bclockWords\b/.test(readFileSync(file, "utf8")))).toEqual([]);
});
