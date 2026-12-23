import { describe, expect, it } from "vitest";
import type { AgentSessionItem } from "../ai/managed-agents";
import type { CafeKnowledge } from "../business/workforce-store";
import { lessonRow, lessonTally, type UniversalLesson } from "./workspace-contract";
import { employeeMeasured } from "./decision-review";
import { cafeResults, closestLessons, inGeneralWords, possibleNames, foundIn, universalLessons, type CafeResult } from "./universal-lessons";

const menu = new Map([["Samosa", "savory snack"], ["Iced Pistachio Latte", "iced or cold drink"], ["Latte", "hot drink"], ["Adeni Tea", "hot drink"]]);
const names = new Map([["Blue Door", "the café"], ["Will", "a staff member"], ["Oakland", "the area"]]);
const call = (id: string, output: unknown, more = {}) => ({ id, type: "mcp_call", name: "list_orders", status: "completed", output: JSON.stringify({ content: [{ type: "text", text: JSON.stringify(output) }] }), ...more }) as unknown as AgentSessionItem;

describe("a lesson one café learned, for every café", () => {
  it("says it in general words, without the café's names, money or contacts", () => {
    expect(inGeneralWords("Will offers samosas with an Adeni Tea for $6.50 at the Blue Door, and will text 415-555-0101", menu, names))
      .toBe("a staff member offers savory snacks with a hot drink for a set amount at the café, and will text (contact)");
    expect(inGeneralWords("Push the Iced pistachio latte or a pistachio-free iced pistachio latte before 11 AM. See https://x.test/a or a@b.co, 5 dollars off", menu, names))
      .toBe("Push the iced or cold drink or a pistachio-free iced or cold drink before 11 AM. See (contact) or (contact) a set amount off");
    expect(possibleNames("Offer a savory snack from Layla's on Friday, or ask Sysco. Then post it")).toEqual(["Layla's", "Sysco"]);
  });

  it("shows where a figure can be found in the reads it names, whatever the tool calls its fields", () => {
    const orders = [call("a", { orders: [{ id: "1", total: 9, items: [{ item: { name: "Samosa" }, quantity: 20 }, { item: { name: "Latte" }, quantity: 4 }] }] }),
      call("b", { orders: [{ id: "2", total: 12, items: [{ item: { name: "Beef Samosa" }, quantity: 13 }] }] }), call("bad", { orders: [{ total: 500 }] }, { status: "failed" })];
    const reads = [{ call: "a", tool: "list_orders" }, { call: "b", tool: "list_orders" }, { call: "bad", tool: "list_orders" }];
    expect(foundIn(33, orders, reads, ["Samosa"])).toEqual(['total of "quantity" over the rows naming it, from list_orders']);
    expect(foundIn(21, orders, reads, [])).toEqual(['total of "total" over every row, from list_orders']);
    expect(foundIn(2, orders, reads, ["Samosa"])).toEqual(["count over the rows naming it, from list_orders"]);
    // An equal figure can be another quantity, so each is named for a person: nine is what these two cost, not how many sold.
    expect(foundIn(9, [call("c", { item: "Samosa", quantity: 2, total: 9, points: 9 })], [{ call: "c", tool: "list_orders" }], ["Samosa"])).toEqual(['total of "total" over the rows naming it, from list_orders', 'total of "points" over the rows naming it, from list_orders']);
    // A tool asked for one item can answer without repeating its name, and an ID can stand for it. The person sees which it was.
    const only = [call("d", { quantity: 33 }, { arguments: JSON.stringify({ filter: { item: "samosa" } }) }), call("e", { quantity: 33 }, { arguments: JSON.stringify({ itemId: "a1" }) })];
    expect(foundIn(33, only, [{ call: "d", tool: "item_sales" }], ["Samosa"])).toEqual(['total of "quantity" over every row of a call that asked for it, from item_sales']);
    expect(foundIn(33, only, [{ call: "e", tool: "item_sales" }], ["Samosa"])).toEqual(['total of "quantity" over every row, though nothing in the call names it, from item_sales']);
    expect(foundIn(37, orders, reads, ["Samosa"])).toEqual(['total of "quantity" over every row, though nothing in the call names it, from list_orders']);
    // The best of several days is a figure in one row, not a total.
    const days = [call("f", { days: [{ item: "Samosa", quantity: 12 }, { item: "Samosa", quantity: 21 }] })], day = [{ call: "f", tool: "daily_sales" }];
    expect(foundIn(21, days, day, ["Samosa"])).toEqual(['one "quantity" among the rows naming it, from daily_sales']);
    expect(foundIn(16.5, days, day, ["Samosa"])).toEqual([]);
    // An invented figure, one from a failed read, one from a read that was not named, and a bare count of everything.
    for (const [amount, used, about] of [[34, reads, ["Samosa"]], [500, reads, []], [33, reads.slice(0, 1), ["Samosa"]], [3, reads, []], [3, reads, ["Samosa"]]] as const) expect(foundIn(amount, orders, used, about), String(amount)).toEqual([]);
  });

  it("counts only a plan the owner accepted that was measured, while the finding stands", () => {
    const row = (id: string, more: object) => ({ id, revision: 1, kind: "decision", author: "owner", status: "confirmed", lesson: "Offer a samosa with tea", role: null, retired: false, recorded_at: "2026-12-01T00:00:00Z", ...more }) as unknown as CafeKnowledge;
    const plan = row("plan", { evidence: { basis: [], choice: { accepted: true }, review: { metric: "samosas sold", unit: "samosas", direction: "at_least", target: 30 } } });
    const finding = (more = {}, result = "met") => row("finding", { kind: "fact", evidence: { basis: [], outcome: { decision: { id: "plan", revision: 1 }, result }, measurement: { amount: 33, method: "Count Samosa lines", limitations: employeeMeasured } }, ...more });
    const read = (...records: CafeKnowledge[]) => cafeResults({ cafe: "c", kinds: ["savory snack", "hot drink", "sweet snack"], records, menu, names }, (_, about) => [...about]);
    expect(read(plan, finding())).toEqual([{ id: "plan", cafe: "c", kinds: ["savory snack"], playbook: undefined, text: "Offer a savory snack with tea", at: "2026-12-01T00:00:00.000Z", met: true, amount: 33,
      metric: "savory snacks sold", reached: 110, atMost: false, how: "Count savory snack lines", byOwner: false, target: "savory snacks sold: at least 30 savory snacks", found: ["Samosa"] }]);
    expect(read(plan, finding({}, "missed"))[0].met).toBe(false);
    for (const records of [[plan, finding({}, "inconclusive")], [plan, finding({ retired: true })], [plan, finding({ basis_changed: true })], [finding()],
      [{ ...plan, revision: 2 }, finding()], [{ ...plan, role: "Finance Manager" }, finding()], [{ ...plan, evidence: { ...plan.evidence!, choice: undefined } }, finding()]]) expect(read(...records as CafeKnowledge[])).toEqual([]);
  });

  it("shows results that read alike together, and shares only what a person confirmed, without any café's own figures", () => {
    const result = (id: string, cafe: string, met = true, more: Partial<CafeResult> = {}): CafeResult => ({ id, cafe, text: "Raise the price of a hot drink", kinds: ["hot drink"], at: "2026-12-0" + id + "T00:00:00Z", met, amount: 4217, metric: "hot drinks sold", atMost: false,
      reached: met ? 110 : 80, target: "hot drinks sold: at least 3834", how: "Count", byOwner: false, found: ["count"], ...more });
    const price = [1, 0], other = [0, 1];
    const offered = (results: CafeResult[], meanings = results.map(() => price), shared = new Set<string>()) => universalLessons(results, meanings, shared);
    const row = (lesson: UniversalLesson, results = lesson.results) => lessonRow(lesson, results as [typeof results[number], ...typeof results]).split("\t");
    expect(lessonTally([])).toEqual({ met: 0, missed: 0, cafes: 0, shared: false, ready: false });
    expect(lessonTally(offered([result("1", "a"), result("2", "b")])[0].results)).toEqual({ met: 2, missed: 0, cafes: 2, shared: false, ready: false });
    expect(lessonTally(offered([result("1", "a"), result("2", "a", false), result("3", "b", false)])[0].results)).toMatchObject({ met: 1, missed: 2, ready: false });
    // One about another kind of item, or that reads differently, stands alone, unless the café tied both to one playbook.
    expect(offered([result("1", "a"), result("2", "b", true, { kinds: ["sweet snack"] }), result("3", "b")]).map(lesson => lesson.results.length)).toEqual([2, 1]);
    expect(offered([result("1", "a"), result("2", "a"), result("3", "a")], [price, price, other]).map(lesson => lesson.results.length)).toEqual([2, 1]);
    expect(offered([result("1", "a", true, { playbook: "p" }), result("2", "a"), result("3", "a", true, { playbook: "p" })], [price, price, other])).toHaveLength(1);
    const [ready] = offered([result("1", "a"), result("2", "b"), result("3", "b"), result("4", "b", false)]);
    expect(lessonTally(ready.results)).toEqual({ met: 3, missed: 1, cafes: 2, shared: false, ready: true });
    expect(row(ready)).toEqual([ready.id, "Raise the price of a hot drink", "Raise the price of a hot drink", "hot drinks sold: 80% to 110% of the target that was set",
      "1 of 4 checks missed the target.", "3 of 4 checks reached the target, several cafés. This does not show the idea caused it."]);
    expect(row(ready).join()).not.toMatch(/4217|3834/);
    // The opposite idea reads almost the same and can come first. What is shared is the idea that was confirmed, never the one left out.
    const lower = { text: "Lower the price of a hot drink" }, [mixed] = offered([result("1", "a", true, lower), result("2", "b"), result("3", "b"), result("4", "a", true, { metric: "milk thrown away", atMost: true, reached: 60 })]);
    const [id, label, summary, expected, limits] = row(mixed, mixed.results.slice(1));
    expect([mixed.text, label, summary]).toEqual([lower.text, "Raise the price of a hot drink", "Raise the price of a hot drink"]);
    expect([id === mixed.id, id === mixed.results[1].id]).toEqual([false, true]);
    // Results measured in different ways are never put under one name.
    expect(expected).toBe("hot drinks sold: 110% to 110% of the target that was set; milk thrown away: 60% to 60% of the limit that was set");
    expect(limits).toBe("None of the checks missed. Few checks so far. 1 more that read alike was left out as another idea or not confirmed.");
    // An average is in no row. A person can still confirm it, and the row says so.
    expect(row(offered([result("1", "a", true, { found: [] }), result("2", "b"), result("3", "b")])[0]).at(-1)).toBe("3 of 3 checks reached the target, several cafés. 1 of the figures was not found in the saved reads and confirmed by a person. This does not show the idea caused it.");
    // Already shared, even when an earlier result joined since.
    expect(lessonTally(offered([result("0", "c"), result("1", "a")], [price, price], new Set([ready.id]))[0].results).shared).toBe(true);
    // One idea being shared does not keep a different one that reads like it from being shared too.
    const beside = offered([result("1", "a", true, lower), result("2", "b"), result("3", "b"), result("4", "b")], [price, price, price, price], new Set([mixed.id]))[0].results;
    expect([beside, beside.slice(1)].map(confirmed => lessonTally(confirmed).shared)).toEqual([true, false]);
  });

  it("brings a search only the few shared lessons close to it, closest first", () => {
    const lesson = (label: string, closeness: number) => ({ record: { label }, meaning: [closeness, 0] });
    expect(closestLessons([1, 0], [lesson("far", 0.3), lesson("near", 0.4), lesson("nearest", 0.6), lesson("third", 0.38), lesson("fourth", 0.36)]).map(record => record.label)).toEqual(["nearest", "near", "third"]);
    expect(closestLessons([1, 0], [])).toEqual([]);
  });
});
