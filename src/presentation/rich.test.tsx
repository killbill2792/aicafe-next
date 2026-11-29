import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ChartCard, ChoiceCard, DraftCard } from "./rich";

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
