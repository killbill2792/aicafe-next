import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AssistantRuntimeProvider, useLocalRuntime } from "@assistant-ui/react";
import { renderGenerativeUI } from "@assistant-ui/generative-ui/react";
import { employeeComponentSchemas } from "../application/generative-ui";
import { generativeToolkit, ownerAnswers, ownerComponentLibrary, QuestionCard } from "./rich";
import { WorkspaceProvider, type Account } from "./workspace-data";
import { NavContext, type Nav } from "./ui";

/** A card where it is shown: in the workspace, with its navigation. Its answer controls appear only in a live
 * conversation, so the browser tests cover them. */
const Conversation = ({ children }: { children: React.ReactNode }) => <AssistantRuntimeProvider runtime={useLocalRuntime({ run: async () => ({ content: [] }) })}>{children}</AssistantRuntimeProvider>;
const shown = (card: React.ReactNode) => renderToStaticMarkup(<Conversation>
  <NavContext.Provider value={{ openPanel: vi.fn(), go: vi.fn(), family: "pantry" } as unknown as Nav}>
    <WorkspaceProvider account={{fetch:vi.fn()} as unknown as Account}>{card}</WorkspaceProvider>
  </NavContext.Provider></Conversation>);

it("renders every component employees are given, and the source card only for an answer saved with one", () => {
  expect(Object.keys(ownerComponentLibrary).sort()).toEqual([...Object.keys(employeeComponentSchemas), "Citation"].sort());
  const html = renderToStaticMarkup(<div data-aui="root">{renderGenerativeUI({ _type: "Citation", title: "Orders guide", url: "https://example.com/orders" }, ownerComponentLibrary, { status: "done" })}</div>);
  expect(html).toContain("Orders guide");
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
  const render = (props: object) => shown(<Card {...{ toolName: "send_email", args: email, status: { type: "complete" }, respondToApproval: vi.fn(), ...props }} />);
  const open = render({ approval: { id: "email:t:c" } });
  for (const text of ["wants to send an email", "Can I send this email?", "Menu", "<dt>To</dt><dd>a@example.test", "<dt>Cc</dt><dd>b@example.test", "Hi", "Checking…"]) expect(open).toContain(text);
  // Pressing Send is not the email being sent.
  expect(render({ approval: { id: "email:t:c", approved: true } })).not.toContain("Email sent");
  const sent = render({ result: JSON.stringify({ status: "sent" }) });
  expect(sent).toContain("Email sent · Menu · a@example.test");
  // The email is a card in the conversation, never a step inside the working-steps group.
  expect(sent).not.toContain("tool-fallback");
  expect(render({ result: { status: "discarded" } })).toContain("Email declined · Menu");
  expect(render({ approval: { id: "email:t:c", approved: false } })).toContain("Email declined · Menu");
  expect(render({ result: { status: "rejected", reason: "The email is incomplete" } })).toContain("Email not sent · Menu · The email is incomplete");
  expect(render({ approval: { id: "email:t:c", resolution: "closed" } })).toContain("Email closed without a decision · Menu");
});

it("holds a plan's answer controls until the saved plan is on screen, and not once it is answered", () => {
  const ask = (proposal?: object) => ({ title: "Pickup shelf", questions: [{ id: "q", prompt: "Shall we try it?", options: [{ id: "yes", label: "Accept", proposal }] }] });
  const render = (args: object, settled = false) => shown(<QuestionCard args={args} id="prompt:c" respond={vi.fn()} settled={settled ? { outcome: "done", line: "Approved" } : undefined} />);
  const plan = ask({ id: "7d4a3a0e-5f0e-4a35-9f0c-0e9a4c1f2b6d", revision: 1 });
  expect(render(plan)).toContain("Loading the saved plan…");
  expect(render(plan)).not.toContain("Accept");
  // The plan speaks for itself on its own card. Beside another question, or other choices, every fact stays.
  const facts = { details: [{ label: "Supplier price", value: "$38 a case" }] }, question = (plan as ReturnType<typeof ask>).questions[0];
  expect(render({ ...plan, ...facts })).not.toContain("$38 a case");
  expect(render({ ...plan, ...facts, questions: [question, { id: "s", prompt: "Which supplier?" }] })).toContain("$38 a case");
  expect(render({ ...plan, ...facts, questions: [{ ...question, options: [...question.options, { id: "no", label: "No" }, { id: "small", label: "Try one shelf" }] }] })).toContain("$38 a case");
  // A question without a plan, and one already answered, read no plan.
  expect(render(plan, true)).toContain("Approved");
  for (const html of [render(ask()), render(plan, true)]) expect(html).not.toContain("Loading the saved plan…");
});

it("lists on a question every colleague who needs the same thing, with what each asked and why, and only its own choices", () => {
  const ask = (prompt: string, why: string, ...labels: string[]) => ({ title: "Till access", details: [{ label: "Why", value: why }], questions: [{ id: "q", prompt, options: labels.map(label => ({ id: label, label })) }] });
  const own = ask("Can you reconnect the till?", "The sandwich readout is blocked", "It is an outage"), other = ask("Can you connect the till for the stock check?", "Nobody can see what ran out", "Leave it disconnected");
  const render = (also?: { name: string; args: object }[]) => shown(<QuestionCard args={own} id="prompt:c" respond={vi.fn()} also={also} />);
  const html = render([{ name: "Mia", args: other }]);
  for (const said of ["Can you reconnect the till?", "The sandwich readout is blocked", "It is an outage", "Mia asked too", "Can you connect the till for the stock check?", "Why: Nobody can see what ran out"]) expect(html).toContain(said);
  expect(html).not.toContain("Leave it disconnected");
  expect(render()).not.toContain("asked too");
});

it("shows a routine request as one compact card: its name, its schedule in words, yes, no, or a change", () => {
  const Card = generativeToolkit.request_routine!.render as unknown as React.ComponentType<object>;
  const args = { type: "periodic", name: "Monday oat milk check", expression: "0 8 * * 1", timezone: "America/Los_Angeles", instructions: "Count the oat milk cartons and compare to the threshold." };
  const html = shown(<Card {...{ toolName: "request_routine", args, status: { type: "requires-action", reason: "tool-calls" }, approval: { id: "routine:t:c" }, respondToApproval: vi.fn() }} />);
  expect(html).toContain("Monday oat milk check");
  expect(html).toMatch(/Mondays at 8:00\sAM P[SD]T/);
  expect(html).not.toContain("Count the oat milk cartons");
  const added = shown(<Card {...{ toolName: "request_routine", args: { schedule: args }, result: { status: "created" }, status: { type: "complete" }, respondToApproval: vi.fn() }} />);
  expect(added).toContain("Routine added · Monday oat milk check");
  expect(added).not.toContain("Add it");
});

it("keeps owner actions, message receipts and generated answers out of the activity group", () => {
  for (const name of ["prompt_user", "request_routine", "send_email", "message_coworker", "present", "render_spec", "render_chart", "show_widget", "document_draft", "create_image"] as const) {
    expect(generativeToolkit[name]?.display, name).toBe("standalone");
  }
});

it("draws an employee's command as part of the one computer line, never as code in the chat", () => {
  expect(generativeToolkit.shell.render).toBe(generativeToolkit.computer.render);
});

it("opens an answer with the employee's words, the main figure and what is missing", () => {
  const html = shown(<div data-aui="root">{renderGenerativeUI({ _type: "Verdict", status: "unsure", says: "You made a profit", figure: "$2,870", figureNote: "so far",
    catch: { title: "Water bill is missing", detail: "The profit goes down when it comes." } }, ownerComponentLibrary, { status: "done" })}</div>);
  for (const text of ["You made a profit", "$2,870", "so far", "Water bill is missing", "The profit goes down when it comes."]) expect(html).toContain(text);
  expect(html).toContain('data-status="unsure"');
});

it("keeps every number card, and colours a change only when the employee said whether it is good", () => {
  const html = shown(<div data-aui="root">{renderGenerativeUI({ _type: "Card", children: [
    { _type: "Verdict", status: "good", says: "You broke even", figure: "$1,200" },
    { _type: "Fact", label: "Costs", value: "$1,200" },
    { _type: "Fact", label: "Rent", value: "$900", delta: "+8%", trend: "up" },
    { _type: "Fact", label: "Sales", value: "$2,370", delta: "+6%", trend: "up", upIsGood: true },
  ] }, ownerComponentLibrary, { status: "done" })}</div>);
  expect(html.match(/data-aui="fact"/g)).toHaveLength(3);
  const of = (label: string) => html.slice(0, html.indexOf(">" + label + "<")).split("<dl").at(-1)!;
  expect(of("Rent")).toContain("data-unjudged");
  expect(of("Sales")).not.toContain("data-unjudged");
});
