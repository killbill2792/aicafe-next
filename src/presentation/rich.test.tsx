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

it("calls a Gmail draft saved only on Google's result", () => {
  const Card = generativeToolkit["google_gmail/create_draft"]!.render as unknown as React.ComponentType<object>;
  const draft = { to: ["a@example.test"], subject: "Menu", body: "Hi" };
  const render = (props: object) => renderToStaticMarkup(<Card {...{ toolName: "google_gmail/create_draft", args: draft, status: { type: "complete" }, respondToApproval: vi.fn(), ...props }} />);
  expect(render({ approval: { id: "a" } })).toContain("Save to Gmail drafts");
  expect(render({ approval: { id: "a" } })).toContain("a@example.test");
  // An accepted approval is not Google saving the draft.
  expect(render({ approval: { id: "a", approved: true } })).toContain("Saving");
  expect(render({ approval: { id: "a", approved: true }, result: null })).not.toContain("Saved to Gmail drafts");
  // Saved history may not keep Gmail's reply (or a Gmail-side failure): the card claims neither outcome and
  // offers the owner's next step, sending it from Gmail.
  const unavailable = render({ approval: { id: "a", approved: true }, result: null, artifact: "native_result_unavailable" });
  expect(unavailable).not.toContain("Saved to Gmail drafts");
  expect(unavailable).not.toContain("Not saved");
  expect(unavailable).toContain("check your Gmail drafts");
  expect(unavailable).toContain("Check Gmail drafts");
  expect(unavailable).not.toContain('data-outcome="done"');
  expect(render({ result: null, artifact: "native_result_unavailable", isError: true })).toContain("Not saved");
  const saved = render({ result: { id: "r-1", viewUrl: "https://mail.google.com/mail/u/0/#drafts?compose=r-1" } });
  expect(saved).toContain("Saved to Gmail drafts");
  // Saved, it folds to one line; sending from Gmail stays in view.
  // The draft is a card in the conversation, never a step inside the working-steps group.
  expect(saved).not.toContain("tool-fallback");
  expect(saved).toContain("Open in Gmail to send");
});

it("shows a Gmail draft update as changes to the named draft, not a complete email", () => {
  const Card = generativeToolkit["google_gmail/update_draft"]!.render as unknown as React.ComponentType<object>;
  const html = renderToStaticMarkup(<Card {...{ toolName: "google_gmail/update_draft", args: { draftId: "r-1", body: "Revised message" },
    status: { type: "complete" }, approval: { id: "a" }, respondToApproval: vi.fn() }} />);
  expect(html).toContain("Changes to a Gmail draft");
  expect(html).toContain("Draft r-1");
  expect(html).toContain("Revised message");
  // Omitted fields keep the draft's values; Google replaces attachments with what is sent.
  expect(html).toContain("Subject, To, Cc, Bcc");
  expect(html).toContain("Existing attachments are removed");
  expect(html).toContain("Save changes to the draft");
  expect(html).not.toContain("(no subject)");
});

it("shows a routine request as one compact card: its name, its schedule in words, Add routine or Dismiss", () => {
  const Card = generativeToolkit.request_routine!.render as unknown as React.ComponentType<object>;
  const args = { type: "periodic", name: "Monday oat milk check", expression: "0 8 * * 1", timezone: "America/Los_Angeles", instructions: "Count the oat milk cartons and compare to the threshold." };
  const html = renderToStaticMarkup(<Card {...{ toolName: "request_routine", args, status: { type: "requires-action", reason: "tool-calls" }, approval: { id: "routine:t:c" }, respondToApproval: vi.fn() }} />);
  expect(html).toContain("Monday oat milk check");
  expect(html).toMatch(/Mondays at 8:00\sAM P[SD]T/);
  expect(html).toContain("Add routine");
  expect(html).toContain("Dismiss");
  expect(html).not.toContain("Count the oat milk cartons");
  const added = renderToStaticMarkup(<Card {...{ toolName: "request_routine", args: { schedule: args }, result: { status: "created" }, status: { type: "complete" }, respondToApproval: vi.fn() }} />);
  expect(added).toContain("Routine added · Monday oat milk check");
  expect(added).not.toContain("Add routine");
});
