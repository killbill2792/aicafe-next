import { describe, expect, it } from "vitest";
import { grouped, startLabel, withName } from "./responsibilities";
import { hasPicture } from "./card-pictures";
import { libraryCards } from "../../lib/luna/workforce/responsibility-library";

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
  it("gives every library card its own example picture", () => {
    expect(libraryCards.filter(card => !hasPicture(card.id)).map(card => card.id)).toEqual([]);
  });
});
