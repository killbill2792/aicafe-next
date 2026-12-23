import { describe, expect, it } from "vitest";
import type { AgentSessionItem } from "../ai/managed-agents";
import type { CafeKnowledge } from "../business/workforce-store";
import { lessonRow, lessonTally, type UniversalLesson } from "./workspace-contract";
import { cafeResults, closestLessons, inGeneralWords, possibleNames, recomputed, universalLessons, type CafeResult } from "./universal-lessons";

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

  it("works a figure out again from the reads it names, whatever the tool calls its fields", () => {
    const orders = [call("a", { orders: [{ id: "1", total: 9, items: [{ item: { name: "Samosa" }, quantity: 20 }, { item: { name: "Latte" }, quantity: 4 }] }] }),
      call("b", { orders: [{ id: "2", total: 12, items: [{ item: { name: "Beef Samosa" }, quantity: 13 }] }] }), call("bad", { orders: [{ total: 500 }] }, { status: "failed" })];
    const reads = [{ call: "a", tool: "list_orders" }, { call: "b", tool: "list_orders" }, { call: "bad", tool: "list_orders" }];
    expect(recomputed(33, orders, reads, ["Samosa"])).toBe("Total of quantity over the rows naming it, from list_orders");
    expect(recomputed(21, orders, reads, [])).toBe("Total of total over every row, from list_orders");
    expect(recomputed(2, orders, reads, ["Samosa"])).toBe("Count over the rows naming it, from list_orders");
    // An invented figure, one from a failed read, one from a read that was not named, and a bare count of everything.
    for (const [amount, used, about] of [[34, reads, ["Samosa"]], [500, reads, []], [33, reads.slice(0, 1), ["Samosa"]], [3, reads, []]] as const) expect(recomputed(amount, orders, used, about), String(amount)).toBeUndefined();
  });

  it("counts only a plan the owner accepted that was measured, while the finding stands", () => {
    const row = (id: string, more: object) => ({ id, revision: 1, kind: "decision", author: "owner", status: "confirmed", lesson: "Offer a samosa with tea", role: null, retired: false, recorded_at: "2026-12-01T00:00:00Z", ...more }) as unknown as CafeKnowledge;
    const plan = row("plan", { evidence: { basis: [], choice: { accepted: true }, review: { metric: "samosas sold", unit: "samosas", direction: "at_least", target: 30 } } });
    const finding = (more = {}, result = "met") => row("finding", { kind: "fact", evidence: { basis: [], outcome: { decision: { id: "plan", revision: 1 }, result }, measurement: { amount: 33 } }, ...more });
    const read = (...records: CafeKnowledge[]) => cafeResults({ cafe: "c", kinds: ["savory snack", "hot drink", "sweet snack"], records, menu, names }, (_, about) => about.join());
    expect(read(plan, finding())).toEqual([{ id: "plan", cafe: "c", kinds: ["savory snack"], playbook: undefined, text: "Offer a savory snack with tea", at: "2026-12-01T00:00:00.000Z", met: true, amount: 33,
      metric: "savory snacks sold", reached: 110, target: "savory snacks sold: at least 30 savory snacks", recomputed: "Samosa" }]);
    expect(read(plan, finding({}, "missed"))[0].met).toBe(false);
    for (const records of [[plan, finding({}, "inconclusive")], [plan, finding({ retired: true })], [plan, finding({ basis_changed: true })], [finding()],
      [{ ...plan, revision: 2 }, finding()], [{ ...plan, role: "Finance Manager" }, finding()], [{ ...plan, evidence: { ...plan.evidence!, choice: undefined } }, finding()]]) expect(read(...records as CafeKnowledge[])).toEqual([]);
  });

  it("shows results that read alike together, counts only the same idea, and gives no café's own figures", () => {
    const result = (id: string, cafe: string, met = true, more: Partial<CafeResult> = {}): CafeResult => ({ id, cafe, text: "Raise the price of a hot drink", kinds: ["hot drink"], at: "2026-12-0" + id + "T00:00:00Z", met, amount: 4217, metric: "hot drinks sold",
      reached: met ? 110 : 80, target: "hot drinks sold: at least 3834", recomputed: "Total", ...more });
    const price = [1, 0], other = [0, 1];
    const offered = (results: CafeResult[], meanings = results.map(() => price), shared = new Set<string>()) => universalLessons(results, meanings, shared);
    const tally = (lesson: UniversalLesson, results = lesson.results.filter(found => found.same)) => { const { checked, ...rest } = lessonTally(results); return { ...rest, checked: checked.length }; };
    expect(tally(offered([result("1", "a"), result("2", "b"), result("3", "b", true, { recomputed: undefined })])[0])).toEqual({ checked: 2, met: 2, missed: 0, unchecked: 1, cafes: 2, ready: false });
    expect(tally(offered([result("1", "a"), result("2", "a", false), result("3", "b", false)])[0])).toMatchObject({ met: 1, missed: 2, ready: false });
    // The opposite idea reads almost the same. It is shown beside it, and counts only if a person says so.
    const [opposite] = offered([result("1", "a"), result("2", "b", true, { text: "Lower the price of a hot drink" }), result("3", "b")]);
    expect(opposite.results.map(({ cafe, same }) => [cafe, same])).toEqual([[1, true], [2, false], [2, true]]);
    expect([tally(opposite).ready, tally(opposite, opposite.results).ready]).toEqual([false, true]);
    // One about another kind of item, or that reads differently, stands alone, unless the café tied both to one playbook.
    expect(offered([result("1", "a"), result("2", "b", true, { kinds: ["sweet snack"] }), result("3", "b")]).map(lesson => lesson.results.length)).toEqual([2, 1]);
    expect(offered([result("1", "a"), result("2", "a"), result("3", "a")], [price, price, other]).map(lesson => lesson.results.length)).toEqual([2, 1]);
    expect(offered([result("1", "a", true, { playbook: "p" }), result("2", "a"), result("3", "a", true, { playbook: "p" })], [price, price, other])).toHaveLength(1);
    const [ready] = offered([result("1", "a"), result("2", "b"), result("3", "b"), result("4", "b", false)]);
    expect(tally(ready)).toMatchObject({ met: 3, missed: 1, cafes: 2, ready: true });
    expect(lessonRow(ready, ready.results).split("\t")).toEqual([ready.id, "Raise the price of a hot drink", "Raise the price of a hot drink", "hot drinks sold: 80% to 110% of the target that was set",
      "1 of 4 checks missed the target.", "3 of 4 checks reached the target, several cafés. This does not show the idea caused it."]);
    expect(lessonRow(ready, ready.results)).not.toMatch(/4217|3834/);
    // Already shared, even when an earlier result joined since.
    expect(offered([result("0", "c"), result("1", "a")], [price, price], new Set([ready.id]))[0].shared).toBe(true);
  });

  it("brings a search only the few shared lessons close to it, closest first", () => {
    const lesson = (label: string, closeness: number) => ({ record: { label }, meaning: [closeness, 0] });
    expect(closestLessons([1, 0], [lesson("far", 0.3), lesson("near", 0.4), lesson("nearest", 0.6), lesson("third", 0.38), lesson("fourth", 0.36)]).map(record => record.label)).toEqual(["nearest", "near", "third"]);
    expect(closestLessons([1, 0], [])).toEqual([]);
  });
});
