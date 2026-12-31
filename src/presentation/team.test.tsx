import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { renderToStaticMarkup } from "react-dom/server";
import { HowItGoes, methodWords, presentedDocuments, responsibilityDays } from "./team";
import { hashToView, viewToHash } from "./ui";

const call = (name: string, args: unknown) => ({ type: "mcp_call", server_label: "aicafe", name, arguments: args });

describe("documents an employee showed the owner", () => {
  it("reads a Document element from a render_spec spec", () => {
    const spec = { spec: { root: "card", elements: {
      card: { type: "Card", props: { title: "Plan" }, children: ["doc"] },
      doc: { type: "Document", props: { title: "Weekly plan", byline: "Luna", markdown: "# Plan" } },
    } } };
    expect(presentedDocuments(call("render_spec", spec))).toEqual([{ title: "Weekly plan", byline: "Luna", markdown: "# Plan" }]);
  });
  it("still reads a Document from a saved call of the retired present tool", () => {
    const tree = { _type: "Col", children: [{ _type: "Document", title: "Brief", markdown: "Body" }] };
    expect(presentedDocuments(call("present", tree))).toEqual([{ title: "Brief", markdown: "Body" }]);
  });
  it("ignores other tools and other servers", () => {
    expect(presentedDocuments(call("render_chart", { spec: {} }))).toEqual([]);
    expect(presentedDocuments({ ...call("render_spec", {}), server_label: "toast" })).toEqual([]);
    // One the app refused was never shown.
    expect(presentedDocuments({ ...call("present", { root: { $type: "Document", props: { title: "Brief", markdown: "Body" } } }), status: "incomplete" })).toEqual([]);
  });
});

it("keeps a profile's inner screen in the app's own address, one level under the employee", () => {
  const id = "c0431000-0000-4000-8000-000000000001";
  for (const view of [{ name: "employee", id }, { name: "employee", id, section: "routines" }, { name: "employee", id, section: "AICAFE:waste" },
    { name: "thread", id: "session_1" }, { name: "team" }] as const) expect(hashToView("#" + viewToHash(view))).toEqual(view);
});

it("keeps whether work could run, was finished and helped apart, with what doesn't count against the employee", () => {
  const html = renderToStaticMarkup(<HowItGoes name="Leo" measures={{ employeeId: "a", ran: [22, 28], finished: [14, 16], worked: [0, 0] }} />);
  expect(html).toMatch(/Could run[\s\S]*22 of 28[\s\S]*Finished[\s\S]*14 of 16[\s\S]*Worked[\s\S]*Not measured yet/);
  expect(html).toContain("don&#x27;t count against Leo");
  expect(renderToStaticMarkup(<HowItGoes name="Leo" />)).toBe("");
});

it("says how sure a way of working is with its count, and never that it is proven", () => {
  expect([{ level: "untested" as const, met: 0, missed: 0 }, { level: "observed" as const, met: 1, missed: 0 }, { level: "mixed" as const, met: 2, missed: 1 }].map(methodWords))
    .toEqual(["Untested", "Observed · worked 1 of 1", "Mixed · worked 2 of 3"]);
});

describe("a responsibility's daily log", () => {
  const entry = (over: object) => ({ id: "a", revision: 1, kind: "fact", status: "proposed", lesson: "Found 10 wasted drinks",
    concept_ids: ["AICAFE:waste"], effective_from: "2026-12-12T00:00:00.000Z", retired: false, ...over });
  const now = Date.parse("2026-12-20T12:00:00Z");
  it("groups results by café day, newest first", () => {
    const late = entry({ id: "b", effective_from: "2026-12-14T05:30:00.000Z", lesson: "Found 3" });
    expect(responsibilityDays([entry({}), late, entry({ id: "c" })], "AICAFE:waste", "America/Los_Angeles", now)
      .map(d => [d.day, d.results.map(r => r.id)])).toEqual([["2026-12-13", ["b"]], ["2026-12-12", ["a", "c"]]]);
  });
  it("counts today's result from the start of the café's own day, not UTC's", () => {
    const today = [entry({ effective_from: "2026-12-22T00:00:00.000Z" })];
    const at = (time: string, zone: string) => responsibilityDays(today, "AICAFE:waste", zone, Date.parse(time)).map(d => d.day);
    expect(at("2026-12-21T22:30:00Z", "Asia/Aden")).toEqual(["2026-12-22"]);
    expect(at("2026-12-21T20:30:00Z", "Asia/Aden")).toEqual([]);
    expect(at("2026-12-22T03:00:00Z", "America/Los_Angeles")).toEqual([]);
  });
  it("leaves out other responsibilities and anything that is not a current result", () => {
    expect(responsibilityDays([entry({ concept_ids: ["AICAFE:stockouts"] }), entry({ retired: true }), entry({ status: "contradicted" }),
      entry({ kind: "decision" }), entry({ effective_from: "2026-12-25T00:00:00.000Z" })], "AICAFE:waste", "UTC", now)).toEqual([]);
  });
});
