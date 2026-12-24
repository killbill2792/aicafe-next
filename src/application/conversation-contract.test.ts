import { describe, expect, it } from "vitest";
import { noteFirst, oneQuestion, promptAnswer, promptControls, promptWords } from "./conversation-contract";

const plan = "11111111-1111-4111-8111-111111111111";
const proposal = { title: "Mocha sign", questions: [{ id: "go", prompt: "Shall we try it?", options: [{ id: "yes", label: "Yes, put the sign up", proposal: { id: plan, revision: 1 } }, { id: "later", label: "Not now" }] }] };
const choice = { questions: [{ id: "day", prompt: "Which day suits you?", options: [{ id: "mon", label: "Monday", description: "Quiet" }, { id: "tue", label: "Tuesday" }] }] };
const open = { questions: [{ id: "count", prompt: "How many cups are left?" }] };

describe("one tap answers a question", () => {
  it("decides a plan with Assistant UI's own Approve and Decline, whatever the employee called its choices, with an optional note", () => {
    const controls = promptControls(proposal);
    expect(controls).toEqual({ prompt: noteFirst, allowFreeform: true, options: [{ id: "yes", kind: "allow-once", label: "Approve" }, { id: "Decline", kind: "reject-once", label: "Decline" }] });
    expect(promptControls({ questions: proposal.questions })).toMatchObject({ prompt: "Shall we try it?\n" + noteFirst });
    expect(promptAnswer(proposal, { optionId: "yes" })).toEqual({ answers: { go: { question: "Shall we try it?", optionIds: ["yes"], chosen: ["Yes, put the sign up"] } } });
    expect(promptAnswer(proposal, { optionId: "Decline", text: " Too busy " })).toMatchObject({ answers: { go: { optionIds: ["Decline"], text: "Too busy" } } });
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
    for (const args of [several, many, open]) expect(promptControls(args)).toMatchObject({ display: "questions", dismissible: true });
  });
});

it("carries an answer to someone who asked the same thing in other words, and never a yes to a plan", () => {
  expect([oneQuestion(choice), oneQuestion(proposal), oneQuestion({ questions: [...choice.questions, ...open.questions] })]).toEqual(["Which day suits you?\nChoices: Monday (Quiet); Tuesday", undefined, undefined]);
  // Two cards in the same words about different things stay different: their facts are part of what is asked.
  const order = (product: string) => oneQuestion({ title: "Milk order", details: [{ label: "Product", value: product }], questions: [{ id: "go", prompt: "Shall we order it?" }] });
  expect(order("Oat, 12 cartons")).toBe("Milk order: Shall we order it?\nProduct: Oat, 12 cartons");
  expect(promptWords(choice, promptAnswer(choice, { optionId: "tue", text: "After ten" }))).toBe('Asked "Which day suits you?", the owner said: Tuesday. After ten');
  expect(promptWords(choice, { dismissed: true })).toBeUndefined();
});
