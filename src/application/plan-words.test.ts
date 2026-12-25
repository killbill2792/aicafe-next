import { describe, expect, it } from "vitest";
import { cardFigure, figure, foundWords, goalOf, goalWords, nextWords, replyAnswer, withoutOwnDays } from "./plan-words";
import { namesPlan, planRows, staffDone, staffNotDone, type ReviewEntry } from "./workspace-contract";

const zone = "America/Los_Angeles", at = Date.parse("2026-12-24T01:29:00Z");
const mochas = { metric: "Mocha sold", unit: "mochas", target: 1, direction: "at_least" as const, due: at / 1000 };

describe("a plan in the owner's words", () => {
  it("names the goal, when it counts and what was found", () => {
    expect(goalWords(mochas, zone)).toBe("Mocha sold: at least 1 mocha, by 5:29 PM on Wed, Dec 23");
    expect(goalWords({ ...mochas, metric: "mochas sold", target: 20, period: { from: "2026-12-24", through: "2026-12-28" } }, zone))
      .toBe("Mochas sold: at least 20, from Thu, Dec 24 to Mon, Dec 28");
    const said = { ...mochas, goal: "sell at least 1 mocha." };
    expect(goalWords(said, zone)).toBe("Sell at least 1 mocha by 5:29 PM on Wed, Dec 23");
    // The figure the owner accepts is always the one they read, whatever the sentence said.
    expect(goalWords({ ...said, target: 5 }, zone)).toBe("Sell at least 5 mocha by 5:29 PM on Wed, Dec 23");
    expect(goalWords({ ...said, target: 1500, direction: "at_most", goal: "Spend at least $1,200 on milk" }, zone)).toBe("Spend at most $1,500 on milk by 5:29 PM on Wed, Dec 23");
    for (const goal of ["Sell more mochas", "Sell at least 1 mocha and at least 2 teas"]) expect(goalWords({ ...said, goal }, zone)).toContain("Mocha sold: at least 1 mocha");
    expect(foundWords({ ...mochas, metric: "Mochas sold", target: 20 }, 24)).toBe("Mochas sold: 24. The goal was at least 20.");
    expect([figure(1250, "USD"), figure(-3.5, "$"), figure(12, "percent"), figure(1, "samosas"), figure(2, "samosas")])
      .toEqual(["$1,250", "-$3.5", "12%", "1 samosa", "2 samosas"]);
  });
  it("writes the goal from its pieces, so a source, a date or a record number has no place in it", () => {
    const from = (aim: string, direction: "at_least" | "at_most", target: number, unit: string, found: number) => {
      const measure = { ...goalOf({ aim, direction, target, unit }), direction, target, unit, due: at / 1000 };
      return [measure.metric, goalWords(measure, zone), foundWords(measure, found)];
    };
    expect(from("Sell", "at_least", 2, "Cappuccinos", 0)).toEqual(["Sell Cappuccinos", "Sell at least 2 Cappuccinos by 5:29 PM on Wed, Dec 23", "Found 0 Cappuccinos. Goal: Sell at least 2 Cappuccinos."]);
    // What limits the count stays with it.
    expect(from("sell", "at_least", 1, "cold brews before 11 AM", 1)).toEqual(["sell cold brews before 11 AM", "Sell at least 1 cold brew before 11 AM by 5:29 PM on Wed, Dec 23", "Found 1 cold brew before 11 AM. Goal: Sell at least 1 cold brew before 11 AM."]);
    expect(from("Keep the wait to", "at_most", 4, "minutes", 6.5)).toEqual(["Keep the wait (minutes)", "Keep the wait to at most 4 minutes by 5:29 PM on Wed, Dec 23", "Found 6.5 minutes. Goal: Keep the wait to at most 4 minutes."]);
    expect(from("Spend at most", "at_most", 1430, "$ on milk", 1500)).toEqual(["Spend ($ on milk)", "Spend at most $1,430 on milk by 5:29 PM on Wed, Dec 23", "Found $1,500 on milk. Goal: Spend at most $1,430 on milk."]);
    expect(from("Answer", "at_least", 90, "% of reviews", 92)[2]).toBe("Found 92% of reviews. Goal: Answer at least 90% of reviews.");
    // The owner's changed target is in the result too.
    expect(foundWords({ ...goalOf({ aim: "Sell", direction: "at_least", target: 20, unit: "samosas" }), direction: "at_least", target: 30, unit: "samosas" }, 24)).toBe("Found 24 samosas. Goal: Sell at least 30 samosas.");
  });
  it("says the plan's days once, however the employee wrote what is counted", () => {
    const read = (unit: string, from: string, through = from) => goalWords({ ...goalOf({ aim: "Sell", direction: "at_least", target: 4, unit }), direction: "at_least", target: 4, unit, period: { from, through } }, zone);
    for (const unit of ["samosas on Dec 25", "samosas on Friday, December 25, 2026", "samosas on Fri, Dec 25th", "samosas on 2026-12-25"]) expect(read(unit, "2026-12-25")).toBe("Sell at least 4 samosas on Fri, Dec 25");
    for (const unit of ["samosas from Dec 24 to Dec 28", "samosas across December 24–28"]) expect(read(unit, "2026-12-24", "2026-12-28")).toBe("Sell at least 4 samosas from Thu, Dec 24 to Mon, Dec 28");
    // Anything that is not exactly those days says something of its own, and stays.
    for (const unit of ["samosas before noon", "samosas on Fridays", "samosas on Dec 26", "samosas on Dec 25, 2027", "samosas on Thu, Dec 25", "samosas between 2 and 4 PM", "samosas on Dec 25 before noon"])
      expect(read(unit, "2026-12-25")).toBe("Sell at least 4 " + unit + " on Fri, Dec 25");
    // Beside the number and in the result too, where the app shows the days itself.
    const kept = { ...goalOf({ aim: "Sell", direction: "at_least" as const, target: 4, unit: "samosas on Dec 26" }), direction: "at_least" as const, target: 4, unit: "samosas on Dec 26", period: { from: "2026-12-26", through: "2026-12-26" } };
    expect([cardFigure(4, kept, "at_least"), cardFigure(9, kept, 4)]).toEqual([{ value: "4", note: "samosas or more" }, { value: "9", note: "samosas, goal was 4" }]);
    expect(foundWords(kept, 9)).toBe("Found 9 samosas. Goal: Sell at least 4 samosas.");
    expect(foundWords({ ...kept, goal: undefined }, 9)).toBe("Sell samosas: 9. The goal was at least 4.");
    // A plan moved to later days no longer names the first ones.
    expect(goalWords({ ...withoutOwnDays(kept), period: { from: "2026-12-28", through: "2026-12-28" } }, zone)).toBe("Sell at least 4 samosas on Mon, Dec 28");
    // The saved measure keeps the employee's words.
    expect(goalOf({ aim: "Sell", direction: "at_least", target: 4, unit: "samosas on Dec 25" })).toMatchObject({ goal: "Sell at least 4 samosas on Dec 25" });
  });
  it("always says who does it, whatever words the plan uses", () => {
    const rows = (who: ReviewEntry["who"], doing: string) => Object.fromEntries(planRows({ who, doing } as ReviewEntry));
    expect(rows({ name: "Sam", kind: "staff" }, "Reduce samosa waste")["Who does it"]).toBe("Sam");
    expect(rows({ name: "Sam", kind: "staff" }, "Sam puts up a sign")["Who does it"]).toBe("Sam");
    expect(rows({ name: "Dana", kind: "owner" }, "Put up a sign")["Who does it"]).toBe("You");
    expect(rows(undefined, "Put up a sign")).not.toHaveProperty("Who does it");
  });
  it("says what happens next, and who is told", () => {
    expect(nextWords(at, zone)).toBe("Check the result at 5:29 PM on Wed, Dec 23 and tell you how it went");
    expect(nextWords(at, zone, { name: "Sam", kind: "staff" })).toBe("Message Sam, then check the result at 5:29 PM on Wed, Dec 23 and tell you how it went");
  });
  it("counts a reply only when it is one of the two choices", () => {
    for (const words of [staffDone, "done!", " DONE "]) expect(replyAnswer(words), words).toBe("observed");
    for (const words of [staffNotDone, "Couldn’t do it", "couldnt do it."]) expect(replyAnswer(words), words).toBe("unimplemented");
    for (const words of ["Done tomorrow", "Yes, done", "Not done", "Almost done", "Done with my shift", "Ok", "What sign?", "Done but it fell down", "Done\nBut only for an hour", "Done\nActually, I could not put up the sign.",
      "Couldn't do it at first, it's up now", "", "I", "No", "Do it"]) expect(replyAnswer(words), words).toBe("unknown");
  });
  it("treats a question as being about a plan only when it names the version the owner sees", () => {
    const plan = { id: "p", revision: 3, of: 2 };
    expect([1, 2, 3, 4].map(revision => namesPlan(plan, { id: "p", revision }))).toEqual([false, true, true, false]);
    expect(namesPlan(plan, { id: "other", revision: 3 })).toBe(false);
    expect(namesPlan({ id: "p", revision: 1 }, { id: "p", revision: 2 })).toBe(false);
  });
});

it("gives a decision card one large number with its few words", () => {
  expect(cardFigure(20, { unit: "samosas" }, "at_least")).toEqual({ value: "20", note: "samosas or more" });
  expect(cardFigure(4, { unit: "minutes" }, "at_most")).toEqual({ value: "4", note: "minutes or less" });
  expect(cardFigure(24, { unit: "samosas" }, 20)).toEqual({ value: "24", note: "samosas, goal was 20" });
});
