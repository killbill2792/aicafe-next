import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CardPrice, grouped, measureWords, startLabel, withName } from "./responsibilities";

describe("the Responsibilities screen", () => {
  it("keeps each employee's cards in owner groups, in the library's order", () => {
    const cards = [{ id: "a", group: "Google" }, { id: "b", group: "Instagram" }, { id: "c", group: "Google" }];
    expect(grouped(cards)).toEqual([["Google", [cards[0], cards[2]]], ["Instagram", [cards[1]]]]);
  });
  it("writes a card's steps with the employee's current name", () => {
    expect(withName("{name} drafts a reply. Replies go out after your yes, {name} says.", "Sam")).toBe("Sam drafts a reply. Replies go out after your yes, Sam says.");
  });
  it("says in plain words what a card waits for", () => {
    expect([startLabel({ start: "ready" }), startLabel({ start: "sign-in" }), startLabel({ start: "needs" })])
      .toEqual(["Ready today", "One sign-in", "Needs info"]);
  });
  it("says when a card is due and how it is judged, and nothing for one without times", () => {
    expect(measureWords({ every: "week", result: { metric: "Units sold of the item", unit: "units", better: "more", days: 7, before: 4 } }))
      .toBe("Every week. Units sold of the item for 7 days after, compared with the 4 times 7 days before.");
    expect([measureWords({ every: "month" }), measureWords({}), measureWords(undefined)]).toEqual(["Every month.", "", ""]);
  });
  it("shows a card's price as a discount to free, and says it in words for a screen reader", () => {
    const html = renderToStaticMarkup(createElement(CardPrice));
    expect(html).toMatch(/<s aria-hidden="true">\$5<\/s><span[^>]*aria-hidden="true">Free<\/span>/);
    expect(html).toContain('<span class="sr-only">Price $5, free now</span>');
  });
});
