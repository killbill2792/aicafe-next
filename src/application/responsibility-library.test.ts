import { describe, expect, it } from "vitest";
import { hiddenPrograms, libraryCards } from "../../lib/luna/workforce/responsibility-library";
import { workforceRoster } from "../../lib/luna/workforce/roster";
import { meetingInstructions, ownResponsibilityId, professionalGuidance, programs, responsibilities, responsibilityLibrary, starterId, switchedOnInstructions, switchedOnResponsibilities } from "./workforce";
import { WorkforceStore, type ResponsibilitySwitch } from "../business/workforce-store";

const owner = { businessId: "11111111-1111-4111-8111-111111111111", userId: "22222222-2222-4222-8222-222222222222" };
const starter = (key: string) => ({ id: starterId(owner, key), business_id: owner.businessId, authorized_by: owner.userId });
const on_ = (card_id: string, extra: Partial<ResponsibilitySwitch> = {}): ResponsibilitySwitch =>
  ({ card_id, active: true, title: null, instructions: null, due: null, changed_at: "2026-12-27 10:00:00+00", ...extra });

describe("responsibilities library", () => {
  it("gives every starter employee cards, each with a unique AICAFE ID, owner group, three steps and short instructions", () => {
    const ids = new Set(libraryCards.map(c => c.id));
    expect(ids.size).toBe(libraryCards.length);
    for (const { key } of workforceRoster()) expect(libraryCards.filter(c => c.employee === key).length).toBeGreaterThanOrEqual(6);
    for (const card of libraryCards) {
      expect(card.id).toMatch(/^AICAFE:[a-z0-9-]{1,64}$/);
      expect(card.group.length).toBeGreaterThan(0);
      expect(card.steps).toHaveLength(3);
      expect(card.instructions.length).toBeLessThan(600);
      expect(card.start === "ready" || !!card.needs).toBe(true);
      // Steps name the employee by its current name, never by a starter name or a guessed pronoun.
      expect(card.steps.join(" ")).not.toMatch(/\b(Alex|Leo|Maya|Olivia|Luna|he|she|He|She|his|her)\b/);
    }
    expect(libraryCards.filter(c => c.employee === "growth" && c.group === "Instagram").length).toBeGreaterThanOrEqual(6);
  });

  it("starts every card off and never shows the owner the employee's instructions", () => {
    const library = responsibilityLibrary(starter("growth"), [])!;
    expect(library.cards.length).toBe(libraryCards.filter(c => c.employee === "growth").length);
    expect(library.cards.every(c => !c.active)).toBe(true);
    expect(JSON.stringify(library)).not.toContain(libraryCards.find(c => c.employee === "growth")!.instructions);
    expect(responsibilityLibrary({ id: "33333333-3333-4333-8333-333333333333", business_id: owner.businessId, authorized_by: owner.userId }, [])).toBeUndefined();
  });

  it("promises a post only where the café is connected, and says what to connect for the rest", () => {
    const feature = (connected: Parameters<typeof responsibilityLibrary>[2]) => responsibilityLibrary(starter("growth"), [], connected)!.cards.find(c => c.id === "AICAFE:feature-of-the-week")!;
    expect(feature([])).toMatchObject({ line: expect.stringContaining("posted on Instagram and Facebook,"), posts: { on: [], connect: ["Instagram", "Facebook"] } });
    expect(feature(["instagram"])).toMatchObject({ line: expect.stringContaining("posted on Instagram,"), posts: { on: ["Instagram"], connect: ["Facebook"] } });
    for (const card of libraryCards.filter(c => c.posts)) expect([card.line, ...card.steps, card.instructions].join(" "), card.id).not.toMatch(/Google/);
  });

  it("adds nothing to an employee's instructions while nothing is on", () => {
    expect(switchedOnInstructions(switchedOnResponsibilities(starter("growth"), []))).toBe("");
    expect(switchedOnInstructions(switchedOnResponsibilities(starter("growth"), [on_("AICAFE:google-review-replies", { active: false })]))).toBe("");
  });

  it("gives a switched-on card only to the employee it belongs to", () => {
    const switches = [on_("AICAFE:google-review-replies")];
    const alex = switchedOnInstructions(switchedOnResponsibilities(starter("growth"), switches));
    expect(alex).toContain("AICAFE:google-review-replies Reply to Google reviews");
    expect(alex).toContain(libraryCards.find(c => c.id === "AICAFE:google-review-replies")!.instructions);
    // The same switch saved against another employee never reaches it: only that employee's own cards count.
    expect(switchedOnInstructions(switchedOnResponsibilities(starter("finance"), switches))).toBe("");
  });

  it("gives a meeting turn the same switched-on responsibilities, and the exact words of before when none is on", () => {
    const role = "You are Alex.", snapshot = "Working context.";
    expect(meetingInstructions(role, switchedOnInstructions(switchedOnResponsibilities(starter("growth"), [])), snapshot)).toBe([role, snapshot].join("\n\n"));
    expect(meetingInstructions(role, switchedOnInstructions(switchedOnResponsibilities(starter("growth"), [])), "")).toBe(role + "\n\n");
    const on = meetingInstructions(role, switchedOnInstructions(switchedOnResponsibilities(starter("growth"), [on_("AICAFE:offer-post")])), snapshot);
    expect(on.startsWith(role + "\n\nResponsibilities the owner switched on for you.")).toBe(true);
    expect(on).toContain("AICAFE:offer-post First-visit offer post");
    expect(on.endsWith("\n\n" + snapshot)).toBe(true);
  });

  it("tells a switched-on employee to do what is due in its existing work, and keeps each card's ask-first lines", () => {
    const on = switchedOnInstructions(switchedOnResponsibilities(starter("growth"), [on_("AICAFE:guest-photo-repost"), on_("AICAFE:todays-special-story")]));
    expect(on).toContain("Do everything that is due in your existing working session. Ask for a separate routine only when the time one needs cannot fit there.");
    expect(on).toContain("send it only after the owner's yes");
    expect(on).toContain("prepare one Instagram Story the evening before");
    const hiring = switchedOnInstructions(switchedOnResponsibilities(starter("staffing"), [on_("AICAFE:hiring-help")]));
    expect(hiring).toContain("post it only after the owner's yes");
  });

  it("works the tip tax credit from tips above $5.15 an hour, the rate the credit uses", () => {
    const card = libraryCards.find(c => c.id === "AICAFE:tip-tax-credit")!;
    expect(card.instructions).toContain("$5.15 an hour");
    expect(card.instructions).not.toContain("$7.25");
  });

  it("shows the owner each job once: no dropped loyalty card, and review replies only as the Google card", () => {
    const alex = responsibilities(starter("growth")) || [];
    expect(alex.map(r => r.id)).not.toContain("AICAFE:loyalty");
    expect(alex.map(r => r.id)).not.toContain("AICAFE:reviews");
    expect(alex.map(r => r.id)).toEqual(expect.arrayContaining(["AICAFE:instagram", "AICAFE:catering", "AICAFE:win-back"]));
    expect(libraryCards.some(c => c.id === hiddenPrograms["AICAFE:reviews"] && c.employee === "growth")).toBe(true);
  });

  it("keeps loyalty and review replies in every employee's instructions while the page leaves them out", () => {
    expect(programs().map(p => p.concept_id)).toEqual(expect.arrayContaining(Object.keys(hiddenPrograms)));
    for (const id of Object.keys(hiddenPrograms)) expect(professionalGuidance()).toContain(id);
  });

  it("carries the owner's own responsibility in their words while it's on", () => {
    const id = ownResponsibilityId("44444444-4444-4444-8444-444444444444");
    const own = on_(id, { title: "Check the pastry case", instructions: "At 2 PM ask what is left." });
    expect(switchedOnInstructions(switchedOnResponsibilities(starter("operations"), [own]))).toContain(`${id} Check the pastry case: At 2 PM ask what is left.`);
    expect(switchedOnInstructions(switchedOnResponsibilities(starter("operations"), [{ ...own, active: false }]))).toBe("");
    // When the owner said how often, the employee is told so in whatever language the rest is.
    expect(switchedOnInstructions(switchedOnResponsibilities(starter("operations"), [{ ...own, title: "Revisar la caja", instructions: "Cuenta la caja.", due: { every: "week", on: [1, 5] } }]))).toContain(`${id} Revisar la caja (due every Monday and Friday): Cuenta la caja.`);
  });
});

describe("before the responsibilities table exists", () => {
  const missing = Object.assign(new Error('relation "aicafe_workforce.responsibility_switches" does not exist'), { code: "42P01" });
  it("reads no switches inside a transaction, so every employee is sent what it was sent before", async () => {
    const store = new WorkforceStore("postgres://user:pass@127.0.0.1:1/db");
    const sent: string[] = [];
    const connection = { query: async (sql: string) => { sent.push(sql.trim().split(/\s+/).slice(0, 3).join(" ")); if (sql.includes("from aicafe_workforce.responsibility_switches")) throw missing; return { rows: [] }; } };
    expect(await store.responsibilitySwitches(owner.businessId, starter("growth").id, connection as never)).toEqual([]);
    // The failed read is rolled back to its savepoint, so the caller's transaction goes on.
    expect(sent).toEqual(["savepoint responsibility_switches", "select card_id, active,", "rollback to savepoint"]);
  });
  it("still reports any other database failure", async () => {
    const store = new WorkforceStore("postgres://user:pass@127.0.0.1:1/db");
    const connection = { query: async (sql: string) => { if (sql.startsWith("savepoint")) return { rows: [] }; throw Object.assign(new Error("timeout"), { code: "57014" }); } };
    await expect(store.responsibilitySwitches(owner.businessId, starter("growth").id, connection as never)).rejects.toThrow("timeout");
  });
});
