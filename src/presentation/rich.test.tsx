import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { presentationCatalog } from "../application/conversation-contract";
import { ChartCard, ChoiceCard, DraftCard, PresentationHostContext, ResolvedNote, TableCard, presentationComponents } from "./rich";

const context = (fallback: string) => ({ aicafePresentation: { id: "p1", fallback } });

it("shows the readable fallback when a draft or choice lacks what it needs", () => {
  expect(renderToStaticMarkup(<DraftCard props={{ ...context("Approve the supplier email") }} />)).toContain("Approve the supplier email");
  expect(renderToStaticMarkup(<DraftCard props={{ to: "Supplier", body: "Hi", ...context("x") }} />)).toContain("draft-h");
  expect(renderToStaticMarkup(<ChoiceCard props={{ question: "Which?", options: [], ...context("Pick a supplier") }} />)).toContain("Pick a supplier");
});

it("keeps every chart series, as a table when the palette runs out", () => {
  const series = ["A", "B", "C", "D", "E"].map((name, i) => ({ name, values: [i, i + 1] }));
  const html = renderToStaticMarkup(<ChartCard props={{ title: "Mix", categories: ["Mon", "Tue"], series, ...context("Mix") }} />);
  expect(html).toContain("<table");
  expect(html).toContain(">E<");
  const four = renderToStaticMarkup(<ChartCard props={{ title: "Mix", categories: ["Mon", "Tue"], series: series.slice(0, 4), ...context("Mix") }} />);
  expect(four).toContain("<svg");
});

it("keeps negative values visible below the zero line", () => {
  const html = renderToStaticMarkup(<ChartCard props={{ title: "Margin", categories: ["Mon", "Tue"], series: [{ name: "Margin", values: [120, -80] }], ...context("Margin") }} />);
  const labels = [...html.matchAll(/class="tnum"[^>]*>([^<]+)</g)].map((m) => m[1]);
  expect(labels[0]).toMatch(/^-/);
  expect(labels).toContain("0");
  const bars = [...html.matchAll(/<path d="M[\d.]+ ([\d.]+)V([\d.]+)/g)].map((m) => Number(m[2]) - Number(m[1]));
  expect(bars.some((dy) => dy < 0)).toBe(true);
  expect(bars.some((dy) => dy > 0)).toBe(true);
});

it("shows every value as a table when series and categories don't line up", () => {
  const short = renderToStaticMarkup(<ChartCard props={{ title: "Sales", categories: ["Mon", "Tue", "Wed"], series: [{ name: "Sales", values: [3, 4] }], ...context("Sales") }} />);
  expect(short).toContain("<table");
  expect(short).toContain(">Wed<");
  const long = renderToStaticMarkup(<ChartCard props={{ title: "Sales", categories: ["Mon"], series: [{ name: "Sales", values: [3, 41] }], ...context("Sales") }} />);
  expect(long).toContain(">41<");
});

it("shows values that aren't numbers as supplied instead of charting them as zero", () => {
  const mixed = renderToStaticMarkup(<ChartCard props={{ title: "Sales", categories: ["Mon", "Tue"], series: [{ name: "Sales", values: [10, "N/A"] }], ...context("Sales") }} />);
  expect(mixed).toContain("<table");
  expect(mixed).toContain(">N/A<");
  const text = renderToStaticMarkup(<ChartCard props={{ title: "Notes", categories: ["Mon"], series: [{ name: "A", values: [3] }, { name: "B", values: ["closed"] }], ...context("Notes") }} />);
  expect(text).toContain(">closed<");
});

it("keeps every table cell when rows are wider than the headings", () => {
  const html = renderToStaticMarkup(<TableCard props={{ columns: ["Item", "Qty"], rows: [["Milk", 4, "reorder"]], ...context("Stock") }} />);
  expect(html).toContain(">reorder<");
  expect((html.match(/<th[ >]/g) ?? []).length).toBe(3);
});

it("shows a draft its employee settled in the conversation as resolved, not approved", () => {
  const props = { to: "Supplier", body: "Hi", ...context("Draft") };
  const host = { employee: { id: "e1", name: "Maya", accent: "#000" }, family: "pantry", inThread: true, openDocument: () => {}, respond: async () => {},
    answered: () => ({ presentation: "p1", component: "draft", action: "resolved", label: "Sent after the owner confirmed by chat" }) };
  const html = renderToStaticMarkup(<PresentationHostContext.Provider value={host as never}><DraftCard props={props} /></PresentationHostContext.Provider>);
  expect(html).toContain("Sent after the owner confirmed by chat");
  expect(html).not.toContain("Approved");
  expect(html).not.toContain(">Send<");
});

it("renders every component employees are told about", () => {
  expect(Object.keys(presentationComponents).sort()).toEqual(Object.keys(presentationCatalog).sort());
});

it("shows an employee's resolution as a note, with its readable fallback when it has no outcome", () => {
  expect(renderToStaticMarkup(<ResolvedNote props={{ key: "supplier", outcome: "Cheaper supplier chosen", ...context("x") }} />)).toContain("Cheaper supplier chosen");
  expect(renderToStaticMarkup(<ResolvedNote props={{ key: "supplier", ...context("Supplier settled") }} />)).toContain("Supplier settled");
});
