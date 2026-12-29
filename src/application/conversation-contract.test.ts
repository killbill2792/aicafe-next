import { describe, expect, it } from "vitest";
import { answersColleague, colleaguePrefix, oneQuestion, openOwnerRequests, ownerSaid, planChoice, plansWrittenAbout, promptAnswer, promptControls, promptWords, recordWork, signInPage, type ConversationHistory } from "./conversation-contract";

const plan = "11111111-1111-4111-8111-111111111111";
const proposal = { title: "Mocha sign", questions: [{ id: "go", prompt: "Shall we try it?", options: [{ id: "yes", label: "Yes, put the sign up", proposal: { id: plan, revision: 1 } }] }] };
const choice = { questions: [{ id: "day", prompt: "Which day suits you?", options: [{ id: "mon", label: "Monday", description: "Quiet" }, { id: "tue", label: "Tuesday" }] }] };
const open = { questions: [{ id: "count", prompt: "How many cups are left?" }] };

describe("one tap answers a question", () => {
  it("decides a plan with Assistant UI's own Approve and Decline, whatever the employee called its choices, with an optional note", () => {
    const controls = promptControls(proposal);
    expect(controls).toEqual({ display: "select", prompt: "Shall we try it?", allowFreeform: true, options: [{ id: "yes", kind: "allow-once", label: "Approve" }, { id: "Decline", kind: "reject-once", label: "Decline" }] });
    expect(promptAnswer(proposal, { optionId: "yes" })).toEqual({ answers: { go: { question: "Shall we try it?", optionIds: ["yes"], chosen: ["Yes, put the sign up"] } } });
    expect(promptAnswer(proposal, { optionId: "Decline", text: " Too busy " })).toMatchObject({ answers: { go: { optionIds: ["Decline"], text: "Too busy" } } });
  });
  it("takes yes and no from what the employee marked, never from the words", () => {
    const [question] = proposal.questions, [yes] = question.options, ref = yes.proposal;
    const no = { id: "stay", label: "Stay with our supplier at $62", proposal: { ...ref, accept: false } }, other = { id: "later", label: "Decline for now", description: "$20" };
    const both = { ...question, options: [yes, no] }, several = { ...question, options: [yes, other] }, three = { ...question, options: [yes, other, no] };
    expect(promptControls({ questions: [both] })).toMatchObject({ options: [{ id: "yes", kind: "allow-once", label: "Approve" }, { id: "stay", kind: "reject-once", label: no.label }] });
    expect([planChoice(question, "yes"), planChoice(question, "Decline"), planChoice(both, "stay")]).toEqual([{ ref, accept: true }, { ref, accept: false }, { ref, accept: false }]);
    // What the employee says a no means is on the card too.
    expect(promptControls({ title: "Cups", questions: [{ ...question, options: [yes, { ...no, description: "Same cups, $62 a case" }] }] })).toMatchObject({ options: [{ id: "yes" }, { id: "stay", description: "Same cups, $62 a case" }] });
    // Beside another choice everything is shown as it was offered, and only a marked choice decides the plan.
    expect(promptControls({ questions: [several] })).toMatchObject({ display: "select", allowFreeform: true, options: [{ id: "yes", label: yes.label }, other] });
    expect([planChoice(several, "later"), planChoice(several, "Decline"), planChoice(three, "stay"), planChoice({ ...both, multiple: true }, "yes")]).toEqual([undefined, undefined, { ref, accept: false }, undefined]);
    expect([ownerSaid(question, { optionIds: ["Decline"], text: "Too busy" }), ownerSaid(both, { optionIds: ["stay"] }), ownerSaid(several, { optionIds: ["later"] })])
      .toEqual([["Declined", "Too busy"], [no.label], [other.label]]);
    // One of several questions gets the same two answers.
    expect(promptControls({ questions: [question, ...open.questions] })).toMatchObject({ display: "questions", questions: [{ allowFreeform: true, options: [{ id: "yes", label: "Approve" }, { id: "Decline", label: "Decline" }] }, open.questions[0]] });
  });
  it("saves a choice as it is tapped, and lets the owner type instead", () => {
    expect(promptControls(choice)).toEqual({ display: "select", prompt: "Which day suits you?", dismissible: true, allowFreeform: true,
      options: [{ id: "mon", kind: "_answer", label: "Monday", description: "Quiet" }, { id: "tue", kind: "_answer", label: "Tuesday" }] });
    expect(promptAnswer(choice, { optionId: "tue" })).toMatchObject({ answers: { day: { optionIds: ["tue"], chosen: ["Tuesday"] } } });
    expect(promptAnswer(choice, { text: "Friday" })).toMatchObject({ answers: { day: { text: "Friday" } } });
    expect(promptAnswer(choice, { approved: false })).toEqual({ dismissed: true });
  });
  it("keeps Send only where there is something to fill in", () => {
    const several = { questions: [...choice.questions, ...open.questions] }, many = { questions: [{ ...choice.questions[0], multiple: true }] };
    for (const args of [several, many]) expect(promptControls(args)).toMatchObject({ display: "questions", dismissible: true });
  });
});

it("sends the owner's words about a plan without deciding it", () => {
  const written = promptAnswer(proposal, { text: "Make it Friday" });
  expect(plansWrittenAbout(proposal, written)).toEqual([{ id: plan, revision: 1 }]);
  for (const decided of [promptAnswer(proposal, { optionId: "yes", text: "Good" }), promptAnswer(proposal, { approved: false })]) expect(plansWrittenAbout(proposal, decided)).toEqual([]);
  expect(plansWrittenAbout(choice, promptAnswer(choice, { text: "Friday" }))).toEqual([]);
  expect(promptControls(open)).toEqual({ display: "text", prompt: "How many cups are left?", dismissible: true, allowFreeform: true });
});

it("carries an answer to someone who asked the same thing in other words, and never a yes to a plan", () => {
  expect([oneQuestion(choice), oneQuestion(proposal), oneQuestion({ questions: [...choice.questions, ...open.questions] })]).toEqual(["Which day suits you?\nChoices: Monday (Quiet); Tuesday", undefined, undefined]);
  // Two cards in the same words about different things stay different: their facts are part of what is asked.
  const order = (product: string) => oneQuestion({ title: "Milk order", details: [{ label: "Product", value: product }], questions: [{ id: "go", prompt: "Shall we order it?" }] });
  expect(order("Oat, 12 cartons")).toBe("Milk order: Shall we order it?\nProduct: Oat, 12 cartons");
  expect(promptWords(choice, promptAnswer(choice, { optionId: "tue", text: "After ten" }))).toBe('Asked "Which day suits you?", the owner said: Tuesday. After ten');
  expect(promptWords(choice, { dismissed: true })).toBeUndefined();
});

it("knows the same work on a café record tried again from other work", () => {
  const plan = recordWork("propose_plan", { id: "A1", problem: "14 left over" });
  // Refused by one form and saved with another is still the same record.
  expect(recordWork("revise_cafe_knowledge", { id: "a1", revision: 1, replacement: { subject: "Plan" } })).toBe(plan);
  for (const other of [recordWork("propose_plan", { id: "b2" }), recordWork("revise_cafe_knowledge", { id: "a1", revision: 1 })]) expect(other).not.toBe(plan);
  // A message, a look-up or another service's call names no record, so a later one never stands for it.
  for (const [tool, args] of [["message_coworker", { id: "a1" }], ["cafe_knowledge", { search: "sign" }], ["toast/propose_plan", { id: "a1" }], ["propose_plan", {}], ["propose_plan", undefined]] as const)
    expect(recordWork(tool, args)).toBeUndefined();
});

it("leaves one card to answer when an employee asks about a corrected plan", () => {
  const card = (call: string, plan: string, revision: number, more: object = {}) => ({ id: call, call_id: call, turn_id: "turn", type: "function_call", name: "prompt_user", status: "completed",
    arguments: { title: "Counter sign", questions: [{ id: "q", prompt: "Approve?", options: [
      { id: "yes", label: "Approve", proposal: { id: plan, revision } }, { id: "no", label: "Decline", proposal: { id: plan, revision, accept: false } }] }] }, ...more });
  const question = { ...card("other", "", 1), arguments: { questions: [{ id: "q", prompt: "When do you open on Friday?" }] } };
  const a = "00000000-0000-4000-8000-00000000000a", b = "00000000-0000-4000-8000-00000000000b";
  const open = (...items: object[]) => openOwnerRequests({ kind: "work", items } as unknown as ConversationHistory).map(item => item.call_id);
  // A corrected plan is asked again: only the later card waits, and it stays that way once that one is answered.
  expect(open(card("first", a, 1), question, card("second", a, 2))).toEqual(["other", "second"]);
  expect(open(card("first", a, 1), card("second", a, 2, { output: "answered" }))).toEqual([]);
  // The same version again, another plan, a plain question and a card that is still being written leave it open: the repeat
  // can be one held back as already asked, which nobody sees.
  expect(open(card("first", a, 1), card("repeat", a, 1))).toEqual(["first", "repeat"]);
  expect(open(card("first", a, 1), card("second", b, 1), question, card("third", a, 2, { status: "in_progress" }))).toEqual(["first", "second", "other"]);
});

describe("who an employee's words are for", () => {
  const input = (text: string) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
  const from = (messageId: string, replyTo?: string) => input(colleaguePrefix + JSON.stringify({ messageId, ...(replyTo ? { replyTo } : {}), message: "Milk?" }));
  const sent = (requestId: string, replyTo?: string) => ({ type: "mcp_call", name: "message_coworker", arguments: JSON.stringify({ requestId, ...(replyTo ? { replyTo } : {}) }) });
  const reads = (...oldestFirst: unknown[]) => answersColleague((async function* () { yield* oldestFirst.toReversed() as never[]; })());
  it("follows an exchange back to whoever started it", async () => {
    expect(await reads(input("How much milk is left?"))).toBe(false);
    expect(await reads(input("How much milk is left?"), from("m1"))).toBe(true);
    // The owner asked, the employee checked with a colleague, and the colleague replied: the owner is waiting.
    expect(await reads(input("How much milk is left?"), sent("m2"), from("m3", "m2"))).toBe(false);
    // A colleague asked, and answered the question that came back: the colleague is waiting.
    expect(await reads(from("m1"), sent("m2", "m1"), from("m3", "m2"))).toBe(true);
    expect(await reads(from("m1"), { type: "function_call_output", call_id: "q" })).toBe(false);
  });
});

it("reads the website a sign-in is for from its real address, and leaves Google to its own connection", () => {
  expect(signInPage({ reason: "Order milk", signIn: "https://shop.example/login" })?.origin).toBe("https://shop.example");
  expect(signInPage(JSON.stringify({ signIn: "https://shop.example/login" }))?.host).toBe("shop.example");
  // The name a look-alike address really has is what the owner is shown.
  expect(signInPage({ signIn: "https://\u0430pple.com/login" })?.host).toBe("xn--pple-43d.com");
  expect(signInPage({ signIn: "https://shop.example.evil.test/login" })?.host).toBe("shop.example.evil.test");
  for (const signIn of ["http://shop.example/login", "https://shop.example@evil.test/", "https://user:pass@shop.example", "javascript:alert(1)", "shop.example", "", 4, undefined,
    "https://accounts.google.com/signin", "https://google.com"]) expect(signInPage({ signIn })).toBeUndefined();
  for (const args of [undefined, null, "not json", { url: "https://shop.example" }]) expect(signInPage(args)).toBeUndefined();
});
