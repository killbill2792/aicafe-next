import { describe, expect, it } from "vitest";
import { figure, foundWords, goalWords, nextWords, replyAnswer } from "./plan-words";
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
