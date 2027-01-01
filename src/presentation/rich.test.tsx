import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AssistantRuntimeProvider, useLocalRuntime } from "@assistant-ui/react";
import { renderGenerativeUI } from "@assistant-ui/generative-ui/react";
import { employeeComponentSchemas } from "../application/generative-ui";
import { ActionCard, ComputerRequest, generativeToolkit, ownerAnswers, ownerComponentLibrary, QuestionCard } from "./rich";
import { SignInForm, signInWords } from "./sign-in";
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

const Card = generativeToolkit.request_action.render as unknown as import("react").ComponentType<object>;
const waiting = { status: { type: "requires-action", reason: "tool-calls" }, approval: { id: "action:t:c:v" }, respondToApproval: vi.fn() };
const request = (action: string, services: string[], details: object, rest: object = {}) => ({ request: { action, details }, services, ...rest });
const until = { validFrom: "2026-01-01T00:00:00Z", expiresAt: "2126-01-01T00:00:00Z" };

it("shows an email whole, with Send and Decline, and says sent only on its result", () => {
  const email = request("send_email", ["gmail"], { to: ["a@example.test"], cc: ["b@example.test"], subject: "Menu", body: "Hi\n\nSee you at 8." });
  const render = (props: object) => shown(<Card {...{ toolName: "request_action", args: email, ...waiting, ...props }} />);
  const open = render({});
  for (const text of ["Can I send this email?", "Menu", "<dt>To</dt><dd>a@example.test", "<dt>Cc</dt><dd>b@example.test", "See you at 8.", "Checking…"]) expect(open).toContain(text);
  // Pressing Send is not the email being sent.
  expect(render({ approval: { id: "action:t:c:v", approved: true } })).not.toContain("Email sent");
  const sent = render({ approval: undefined, result: JSON.stringify({ status: "done" }) });
  expect(sent).toContain("Email sent · Menu · a@example.test");
  // The email is a card in the conversation, never a step inside the working-steps group.
  expect(sent).not.toContain("tool-fallback");
  expect(render({ approval: undefined, result: { status: "declined" } })).toContain("Email declined · Menu");
  expect(render({ approval: { id: "action:t:c:v", approved: false } })).toContain("Email declined · Menu");
  expect(render({ approval: undefined, result: { status: "rejected", reason: "The address is wrong" } })).toContain("Email not sent · Menu · The address is wrong");
  expect(render({ approval: { id: "action:t:c:v", resolution: "closed" } })).toContain("Email closed without a decision · Menu");
});

it("shows every photo and all the words of a post to two places on one card, and where it went when only one took it", () => {
  const photos = ["1", "2", "3"].map(n => n.repeat(8) + "-1111-4111-8111-111111111111");
  const args = request("post", ["instagram", "facebook"], { photos, text: "Our new mocha.\n\nTry it this week." }, until);
  const open = shown(<Card {...{ toolName: "request_action", args, ...waiting }} />);
  expect(open).toContain("Can I post this on Instagram and Facebook?");
  expect(open.match(/Loading the picture…/g)).toHaveLength(3);
  for (const text of ["Our new mocha.", "Try it this week.", "Answer by"]) expect(open).toContain(text);
  const result = { status: "partly", places: { instagram: { status: "done" }, facebook: { status: "not done" } } };
  expect(shown(<Card {...{ toolName: "request_action", args, result, status: { type: "complete" } }} />)).toContain("Post published on Instagram only · Our new mocha.");
});

it("says why a yes has to wait", () => {
  const purpose = { type: "order", item: "Milk", packs: 4, packSize: "750 mL", price: 2.46, currency: "USD", expiresAt: until.expiresAt };
  const args = request("send_email", ["gmail"], { purpose, to: ["a@example.test"], subject: "Order", body: "Please deliver" });
  const open = shown(<Card {...{ toolName: "request_action", args, ...waiting }} />);
  // The order's terms are part of the text the owner approves.
  for (const text of ["Can I place this order?", "Maximum total 9.84 USD", "needs an approved plan"]) expect(open).toContain(text);
  expect(open).not.toContain("I verified the supplier");
});

it("shows a routine with its schedule and what it does", () => {
  const args = request("add_routine", ["aicafe"], { name: "Monday oat milk check", expression: "0 8 * * 1", timezone: "America/Los_Angeles", instructions: "Count the oat milk cartons." });
  const html = shown(<Card {...{ toolName: "request_action", args, ...waiting }} />);
  expect(html).toContain("Monday oat milk check");
  expect(html).toMatch(/Mondays at 8:00\sAM P[SD]T/);
  expect(html).toContain("Count the oat milk cartons.");
  const added = shown(<Card {...{ toolName: "request_action", args, result: { status: "done" }, status: { type: "complete" } }} />);
  expect(added).toContain("Routine added · Monday oat milk check");
});

it("shows every detail of an action the app does not know, and offers no yes the app could not carry out", () => {
  const args = request("set_ad_budget", ["some_service"], { campaign: "Winter", budget: { amount: 40, currency: "USD" }, days: ["Friday", "Saturday"], paused: false, copy: "Line one\nLine two" });
  const said = ["set ad budget", "Winter", "40", "USD", "Friday, Saturday", "No", "Line one\nLine two"];
  const own = shown(<Card {...{ toolName: "request_action", args, ...waiting }} />);
  for (const text of [...said, "AI Cafe can’t do this for you yet."]) expect(own).toContain(text);
  // The platform's own approval of a connected tool has the same card, with every argument, and can be answered.
  const native = shown(<ActionCard conversationId="chat" toolName="some_service/set_ad_budget" args={args.request.details as never} result={undefined} approval={{ id: "native" }} respondToApproval={vi.fn()} />);
  for (const text of said) expect(native).toContain(text);
  expect(native).not.toContain("can’t do this");
});

it("still draws what was asked and answered before there was one form", () => {
  const Old = generativeToolkit.send_email.render as unknown as import("react").ComponentType<object>, Routine = generativeToolkit.request_routine.render as unknown as import("react").ComponentType<object>;
  const email = { to: ["a@example.test"], subject: "Menu", body: "Hi" };
  expect(shown(<Old {...{ toolName: "send_email", args: email, ...waiting, approval: { id: "email:t:c" } }} />)).toContain("Can I send this email?");
  expect(shown(<Old {...{ toolName: "send_email", args: email, result: { status: "discarded" }, status: { type: "complete" } }} />)).toContain("Email declined · Menu");
  expect(shown(<Routine {...{ toolName: "request_routine", args: { schedule: { type: "periodic", name: "Oat milk", expression: "0 8 * * 1", timezone: "UTC", instructions: "Count" } }, result: { status: "created" }, status: { type: "complete" } }} />)).toContain("Routine added · Oat milk");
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

it("lists on a question every colleague who needs the same thing, with what each asked and why, and none of their choices", () => {
  const ask = (prompt: string, why: string, ...labels: string[]) => ({ title: "Till access", details: [{ label: "Why", value: why }], questions: [{ id: "q", prompt, options: labels.map(label => ({ id: label, label })) }] });
  const own = ask("Can you reconnect the till?", "The sandwich readout is blocked", "It is an outage"), other = ask("Can you connect the till for the stock check?", "Nobody can see what ran out", "Leave it disconnected");
  const render = (also?: { name: string; args: object }[]) => shown(<QuestionCard args={own} id="prompt:c" respond={vi.fn()} also={also} />);
  const html = render([{ name: "Mia", args: other }]);
  for (const said of ["Can you reconnect the till?", "The sandwich readout is blocked", "Mia asked too", "Can you connect the till for the stock check?", "Why: Nobody can see what ran out"]) expect(html).toContain(said);
  expect(html).not.toContain("Leave it disconnected");
  expect(render()).not.toContain("asked too");
});

it("keeps owner actions, message receipts and generated answers out of the activity group", () => {
  for (const name of ["prompt_user", "request_action", "request_routine", "send_email", "message_coworker", "present", "render_spec", "render_chart", "show_widget", "document_draft", "create_image"] as const) {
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

it("says what came of a computer request, and names the website it was signed in to", () => {
  const record = (output: object, args: object = { reason: "Sign in to order milk", signIn: "https://shop.example/login" }) =>
    shown(<ComputerRequest args={args as never} result={JSON.stringify(output)} approval={undefined} />);
  expect(record({ status: "signed_in", site: "shop.example" })).toContain("Signed in · shop.example");
  expect(record({ status: "control_returned" })).toContain("You gave the computer back");
  // Its form is only for a request that still waits.
  expect(record({ status: "signed_in", site: "shop.example" })).not.toContain("Password");
});

it("names the one website a password goes to, hides it as it is typed, and warns about an address with unusual letters", () => {
  const form = (site: string) => renderToStaticMarkup(<SignInForm site={site} username="owner@cafe.test" keep action="Sign in" note="Luna never sees it." onSubmit={async () => false} />);
  const html = form("https://shop.example");
  expect(html).toContain("Your password goes only to <b>shop.example</b>.");
  expect(html).toContain("Luna never sees it.");
  expect(html).toContain('type="password"');
  expect(html).toContain('role="switch" aria-checked="true"');
  expect(html).not.toContain("letters that can look like others");
  // On a card the yes is the card's own button, as on every other card, so the form has none.
  expect(html).toContain('type="submit"');
  expect(renderToStaticMarkup(<SignInForm site="https://shop.example" submit={{ current: undefined }} onSubmit={async () => false} />)).not.toContain('type="submit"');
  expect(form("https://\u0430pple.com")).toContain("letters that can look like others");
  // Every way a sign-in can go that leaves the owner something to do has its words.
  for (const outcome of ["refused", "more", "elsewhere", "blocked", "no_form", "unreachable"] as const) expect(signInWords(outcome, "shop.example")).toBeTruthy();
  expect(signInWords("signed_in", "shop.example")).toBeUndefined();
});
