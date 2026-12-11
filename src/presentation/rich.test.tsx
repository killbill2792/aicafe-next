import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { renderGenerativeUI } from "@assistant-ui/generative-ui/react";
import { employeeComponentSchemas } from "../application/generative-ui";
import { generativeToolkit, ownerAnswers, ownerComponentLibrary } from "./rich";
import { NavContext, type Nav } from "./ui";

it("renders every component employees are given, and nothing else", () => {
  expect(Object.keys(ownerComponentLibrary).sort()).toEqual(Object.keys(employeeComponentSchemas).sort());
});

it("draws a composed tree with Assistant UI's vocabulary", () => {
  const tree = { _type: "Card", title: "This week", children: [
    { _type: "Fact", label: "Net sales", value: "$2,370", delta: "+8%" },
    { _type: "Table", columns: [{ label: "Item" }, { label: "Qty", format: { kind: "number" } }], rows: [["Milk", 4]] },
  ] };
  const html = renderToStaticMarkup(<div data-aui="root">{renderGenerativeUI(tree, ownerComponentLibrary, { status: "done" })}</div>);
  expect(html).toContain('data-aui="card"');
  expect(html).toContain("Net sales");
  expect(html).toContain("<table");
  expect(html).toContain(">Milk<");
});

it("opens a presented document beside the conversation", () => {
  const openPanel = vi.fn();
  const html = renderToStaticMarkup(
    <NavContext.Provider value={{ openPanel } as unknown as Nav}>
      {renderGenerativeUI({ _type: "Document", title: "Weekly report", byline: "Luna", markdown: "# Sales" }, ownerComponentLibrary, { status: "done" })}
    </NavContext.Provider>,
  );
  expect(html).toContain("Weekly report");
  expect(html).toContain("Open");
});

it("returns every action in a prompt to the employee as the owner's answer", () => {
  const action = { type: "approve", orderId: "48213", $input: { note: "Leave at the door" } };
  expect(ownerAnswers.dispatch(action)).toEqual(action);
  expect(ownerAnswers.has("anything")).toBe(true);
});

it("shows a Gmail draft's text even when it is HTML only, and calls it saved only on Google's result", () => {
  const card = generativeToolkit["google_gmail/create_draft"]!.render as (props: object) => React.ReactNode;
  const draft = { to: ["a@example.test"], subject: "Menu", htmlBody: "<p>Hi &amp; welcome</p><p>New <b>menu</b><br>today</p><script>x()</script>" };
  const render = (props: object) => renderToStaticMarkup(<>{card({ args: draft, status: { type: "complete" }, respondToApproval: vi.fn(), ...props })}</>);
  const waiting = render({ approval: { id: "a" } });
  expect(waiting).toContain("Hi &amp; welcome\n");
  expect(waiting).toContain("New menu\ntoday");
  expect(waiting).not.toContain("<b>menu");
  expect(waiting).not.toContain("x()");
  // An accepted approval is not Google saving the draft.
  expect(render({ approval: { id: "a", approved: true } })).toContain("Email · Saving · a@example.test");
  expect(render({ approval: { id: "a", approved: true }, result: null })).toContain("Not confirmed by Gmail");
  const saved = render({ result: { id: "r-1", viewUrl: "https://mail.google.com/mail/u/0/#drafts?compose=r-1" } });
  expect(saved).toContain("Email · Saved to Gmail drafts · a@example.test");
  expect(saved).toContain("Open in Gmail to send");
});
