import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { renderGenerativeUI } from "@assistant-ui/generative-ui/react";
import { employeeComponentSchemas } from "../application/generative-ui";
import { generativeToolkit, ownerAnswers, ownerComponentLibrary, PromptContext } from "./rich";
import { WorkspaceProvider, type Account } from "./workspace-data";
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

it("renders a Markdown part's emphasis instead of printing its source", () => {
  const html = renderToStaticMarkup(<div data-aui="root">{renderGenerativeUI(
    { _type: "Markdown", value: "**Caption**\n\nA little pause in the middle of the city." }, ownerComponentLibrary, { status: "done" })}</div>);
  expect(html).toContain("<strong");
  expect(html).toContain("Caption");
  expect(html).not.toContain("**Caption**");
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

it("shows an employee's email with Send and Discard, and says sent only on the send result", () => {
  const Card = generativeToolkit.send_email!.render as unknown as React.ComponentType<object>;
  const email = { to: ["a@example.test"], cc: ["b@example.test"], subject: "Menu", body: "Hi" };
  const render = (props: object) => renderToStaticMarkup(
    <WorkspaceProvider account={{fetch:vi.fn()} as unknown as Account}>
      <Card {...{ toolName: "send_email", args: email, status: { type: "complete" }, respondToApproval: vi.fn(), ...props }} />
    </WorkspaceProvider>);
  const open = render({ approval: { id: "email:t:c" } });
  for (const text of ["wants to send an email", "Menu", "a@example.test", "b@example.test", "Hi", "Checking sender…", ">Discard<"]) expect(open).toContain(text);
  // The browser test verifies Send once the current account check finishes.
  expect(open).not.toContain(">Send<");
  // Pressing Send is not the email being sent.
  expect(render({ approval: { id: "email:t:c", approved: true } })).not.toContain("Email sent");
  const sent = render({ result: JSON.stringify({ status: "sent" }) });
  expect(sent).toContain("Email sent · Menu · a@example.test");
  // The email is a card in the conversation, never a step inside the working-steps group.
  expect(sent).not.toContain("tool-fallback");
  expect(render({ result: { status: "discarded" } })).toContain("Email discarded · Menu");
  expect(render({ approval: { id: "email:t:c", approved: false } })).toContain("Email discarded · Menu");
  expect(render({ result: { status: "rejected", reason: "The email is incomplete" } })).toContain("Email not sent · Menu · The email is incomplete");
  expect(render({ approval: { id: "email:t:c", resolution: "closed" } })).toContain("Email closed without a decision · Menu");
});

it("holds a plan's answer controls until the saved plan is on screen, and not once it is answered", () => {
  const ask = (proposal?: object) => ({ title: "Pickup shelf", questions: [{ id: "q", prompt: "Shall we try it?", options: [{ id: "yes", label: "Accept", proposal }] }] });
  const render = (args: object, settled = false) => renderToStaticMarkup(
    <WorkspaceProvider account={{fetch:vi.fn()} as unknown as Account}>
      <PromptContext args={args} settled={settled}><button>Send</button></PromptContext>
    </WorkspaceProvider>);
  const plan = ask({ id: "7d4a3a0e-5f0e-4a35-9f0c-0e9a4c1f2b6d", revision: 1 });
  expect(render(plan)).toContain("Loading the saved plan…");
  expect(render(plan)).not.toContain("Send");
  // The plan speaks for itself on its own card. Beside another question, or other choices, every fact stays.
  const facts = { details: [{ label: "Supplier price", value: "$38 a case" }] }, question = (plan as ReturnType<typeof ask>).questions[0];
  expect(render({ ...plan, ...facts })).not.toContain("$38 a case");
  expect(render({ ...plan, ...facts, questions: [question, { id: "s", prompt: "Which supplier?" }] })).toContain("$38 a case");
  expect(render({ ...plan, ...facts, questions: [{ ...question, options: [...question.options, { id: "no", label: "No" }, { id: "small", label: "Try one shelf" }] }] })).toContain("$38 a case");
  // A question without a plan, and one already answered, read no plan.
  for (const html of [render(ask()), render(plan, true)]) {
    expect(html).toContain("Send");
    expect(html).not.toContain("Loading the saved plan…");
  }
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

it("keeps owner actions, message receipts and generated answers out of the activity group", () => {
  for (const name of ["prompt_user", "request_routine", "send_email", "message_coworker", "present", "render_spec", "render_chart", "show_widget", "document_draft", "create_image"] as const) {
    expect(generativeToolkit[name]?.display, name).toBe("standalone");
  }
});

it("draws an employee's command as part of the one computer line, never as code in the chat", () => {
  expect(generativeToolkit.shell.render).toBe(generativeToolkit.computer.render);
});
