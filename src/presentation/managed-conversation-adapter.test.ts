import { expect, it, vi } from "vitest";
import { unstable_createExternalMessageConversionCache } from "@assistant-ui/react";
import { WorkspaceDocumentAttachmentAdapter, workspaceDocumentFiles, fileBase64 } from "./document-attachment";
import type { ConversationEvent, ConversationHistory, ConversationInput, ConversationItem } from "../application/conversation-contract";
import { colleagueReads, planPrefix, planReply } from "../application/conversation-contract";
import { promptContext, promptDecision, promptQuestions, promptResult } from "../application/conversation-contract";
import { keepSending, postNativeToolResult } from "./managed-conversation-adapter";
import {
  conversationOpening, applyConversationEvent, conversationInput, quotedInput, readConversationEvents, readConversationFeedback, writeConversationFeedback, retryConversationInput,
  submitConversationInput, onOneConnection, toAssistantMessages, nativeTurnRunning, matchingNativeInput, reconnectNoticeMs, type Answer,
} from "./managed-conversation-adapter";

const initial: ConversationHistory = { status: "idle", items: [], artifacts: [] };
const presentation: ConversationItem = {
  id: "art-1", type: "mcp_call", turn_id: "t1", name: "present", server_label: "aicafe", status: "completed",
  arguments: { _type: "Fact", label: "Found", value: "4" }, output: "Shown to the owner.",
};
const completed: ConversationItem = {
  id: "m1", type: "message", turn_id: "t1", status: "completed", role: "assistant",
  phase: "final_answer", content: [{ type: "output_text", text: "Stock **verified**." }],
};

it("connects native tool activity received on the stream to Assistant UI parts", () => {
  const item = { id: "wait", turn_id: "t1", type: "wait_for_subagents_call" as const,
    status: "completed" as const, recipient_agent_ids: ["delegate"] };
  const history = applyConversationEvent(initial, { type: "agent.session.turn.item.done", item });
  expect(toAssistantMessages(history)).toMatchObject([{ content: [{
    type: "tool-call", toolCallId: "wait", toolName: "wait_for_subagents_call", providerExecuted: true,
    args: { recipient_agent_ids: ["delegate"] },
  }] }]);
  expect(toAssistantMessages({ ...history, items: [{ ...item, messages: [completed] }] })).toMatchObject([{
    content: [{ type: "tool-call", messages: [{ role: "assistant", content: [{ type: "text", text: "Stock **verified**." }] }] }],
  }]);
});

it("reads every live event once however the network cuts the stream, and passes over what is not an event", async () => {
  const events = ["Stock — 4 l", "Café ☕ is open", "Done"].map((text, index) =>
    ({ type: "agent.session.turn.output_text.delta", item_id: "m1", turn_id: "t1", content_index: index, text }));
  const block = (event: object, end: string) => ["event: message", "id: 7", "data: " + JSON.stringify(event), "", ""].join(end);
  // A byte order mark, a keep-alive comment, each kind of line ending, a line that is no field, and an event the connection never finished.
  const bytes = new TextEncoder().encode("\uFEFF" + block(events[0], "\n") + ": keep-alive\n\n" + block(events[1], "\r\n") +
    "nonsense\n" + block(events[2], "\r") + "data: {\"type\":\"cut");
  for (const size of [1, 2, 3, 7, 64, bytes.length]) {
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({ start(controller) {
      controller.enqueue(new Uint8Array());
      for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
      controller.close();
    } });
    const read: unknown[] = [];
    for await (const event of readConversationEvents(new Response(body))) read.push(event);
    expect(read, "chunks of " + size).toEqual(events);
  }
});

it("projects one proactive lifecycle with text, a widget, a question, browser activity, artifacts and recovery", async () => {
  const prompt: ConversationItem = {
    id: "stock-question", type: "function_call", call_id: "stock-call", turn_id: "t1",
    name: "prompt_user", status: "completed", arguments: { _type: "Button", label: "3 L", _action: { type: "count", amount: 3 } },
  };
  const browser: ConversationItem = {
    id: "supplier-browser", type: "computer_use_call", turn_id: "t1",
    status: "completed", title: "Supplier stock", screenshot: "data:image/jpeg;base64,AA==",
  };
  const events: ConversationEvent[] = [
    { type: "agent.session.turn.in_progress", turn_id: "t1" },
    { type: "agent.session.turn.output_text.delta", item_id: "m1", turn_id: "t1", content_index: 0, text: "Stock " },
    { type: "agent.session.turn.item.done", item: presentation },
    { type: "agent.session.turn.output_text.done", item_id: "m1", turn_id: "t1", content_index: 0, text: "Stock **verified**." },
  ];
  const read = readConversationEvents(new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")));
  let history = initial;
  for await (const event of read) history = applyConversationEvent(history, event);
  expect(history.activeTurnId).toBe("t1");
  // One turn is one native message: its words and its presented component are parts of the same reply.
  expect(toAssistantMessages(history)).toMatchObject([{
    id: "turn:t1", status: { type: "running" }, metadata: { runId: "t1" },
    content: [
      { type: "text", text: "Stock **verified**." },
      { type: "tool-call", toolCallId: "art-1", toolName: "present", args: { _type: "Fact", label: "Found", value: "4" }, result: "Shown to the owner." },
    ],
  }]);

  const deliver = (event: ConversationEvent) => { history = applyConversationEvent(history, event); };
  deliver({ type: "agent.session.turn.item.done", item: prompt });
  deliver({ type: "agent.session.requires_action", approvals: [], unsupportedActions: 0 });
  deliver({ type: "agent.session.idle" });
  expect(toAssistantMessages(history)[0]).toMatchObject({ id: "turn:t1", status: { type: "requires-action" } });
  expect(toAssistantMessages(history)[0].content).toContainEqual(expect.objectContaining({ toolName: "prompt_user", toolCallId: "stock-call" }));
  expect((toAssistantMessages(history)[0].content as readonly Record<string,unknown>[]).find(part => part.toolCallId === "stock-call")).not.toHaveProperty("providerExecuted");

  deliver({ type: "agent.session.turn.in_progress", turn_id: "t1" });
  deliver({ type: "agent.session.turn.item.done", item: browser });
  const artifacts = [{ id: "stock-csv", turnId: "t1", name: "stock.csv", size: 12 }];
  const answered = { ...prompt, output: { type: "count", amount: 3 } };
  const items = [completed, presentation, answered, browser];
  deliver({ type: "aicafe.session.snapshot", history: { ...initial, items, artifacts, latestTurn: { id: "t1", status: "completed" } } });
  history = applyConversationEvent(history, {
    type: "agent.session.turn.output_text.delta", item_id: "m1", turn_id: "t1", content_index: 0, text: "verified again",
  });
  expect(history.items).toEqual(items);
  expect(history.artifacts).toEqual(artifacts);
  expect(history.status).toBe("idle");
  const cache = unstable_createExternalMessageConversionCache();
  const [reply] = toAssistantMessages(history, {}, {}, [], undefined, cache);
  expect(reply).toMatchObject({ id: "turn:t1", metadata: { custom: { proactive: true } } });
  expect(reply.content).toEqual(expect.arrayContaining([
    expect.objectContaining({ toolName: "computer_use_call", args: expect.objectContaining({ title: "Supplier stock" }) }),
    expect.objectContaining({ toolName: "prompt_user", result: { type: "count", amount: 3 } }),
  ]));

  deliver({ type: "agent.session.turn.in_progress", turn_id: "t2" });
  deliver({ type: "agent.session.turn.cancelled", turn: { id: "t2", status: "cancelled" } });
  deliver({ type: "agent.session.idle" });
  expect(toAssistantMessages(history, {}, {}, [], undefined, cache)).toMatchObject([reply, { id: "turn:t2", status: { type: "incomplete", reason: "cancelled" } }]);
});

it("does not dispatch legacy, future-dated or expired unconfirmed inputs", () => {
  const send = vi.fn();
  for (const firstAttempt of [undefined, Date.now() + 60_000, Date.now() - 86_400_000]) {
    const storage = {
      getItem: () => JSON.stringify([{ key: "ambiguous", content: [], firstAttempt }]),
      setItem: vi.fn(), removeItem: vi.fn(),
    };
    expect(() => retryConversationInput(send, "/conversation", "ambiguous", storage)).toThrow("replay window");
  }
  expect(send).not.toHaveBeenCalled();
});

it("reuses the native input key when retrying an ambiguous send after reload", async () => {
  const pending = new Map<string, string>();
  const storage = () => ({
    getItem: (key: string) => pending.get(key) ?? null,
    setItem: (key: string, value: string) => { pending.set(key, value); },
    removeItem: (key: string) => { pending.delete(key); },
  });
  const content: ConversationInput["content"] = [{ type: "input_text", text: "Check the revised delivery window." }];
  const requests: ConversationInput[] = [];
  const fetchAuthorized = async (_endpoint: string, init?: RequestInit) => {
    expect(new Headers(init?.headers).get("X-AICafe-Retry")).toBe(requests.length === 3 ? "1" : null);
    expect(JSON.parse(String(init?.body))).not.toHaveProperty("firstAttempt");
    requests.push(JSON.parse(String(init?.body)));
    if (requests.length === 1) throw new Error("Connection lost after acceptance");
    return new Response(null, { status: 202 });
  };
  const send = (id: string) => submitConversationInput(fetchAuthorized, id, content, storage());
  await expect(send("/first")).rejects.toThrow("Connection lost");
  await send("/second");
  await send("/first");
  expect(requests[2].key).not.toBe(requests[0].key);
  await retryConversationInput(fetchAuthorized, "/first", requests[0].key, storage());
  expect(requests[3]).toEqual(requests[0]);
  expect(pending.size).toBe(0);
});

it("shows native commentary as text and an accepted answer on its prompt until saved history has it", () => {
  const commentary: ConversationItem = {
    id: "c1", type: "message", turn_id: "t2", status: "completed", role: "assistant",
    phase: "commentary", content: [{ type: "output_text", text: "Checking supplier invoices." }],
  };
  expect(toAssistantMessages({ ...initial, items: [commentary] })).toMatchObject([
    { id: "turn:t2", content: [{ type: "text", text: "Checking supplier invoices." }] },
  ]);
  // An owner question is Assistant UI's own question request, live while the employee keeps working.
  const questions = [{ id: "count", prompt: "Where is the oat milk count kept?", options: [{ id: "sheet", label: "Google Sheet" }, { id: "paper", label: "Paper log" }] }];
  const prompt: ConversationItem = { id: "native-item-1", call_id: "call_1", type: "function_call", turn_id: "t2", name: "prompt_user", status: "completed", arguments: { questions } };
  const [waiting] = toAssistantMessages({ ...initial, status: "in_progress", activeTurnId: "t2", items: [prompt] });
  expect(waiting.content).toMatchObject([{ type: "tool-call", toolCallId: "call_1", toolName: "prompt_user",
    approval: { id: "prompt:call_1", display: "select", dismissible: true, allowFreeform: true, prompt: questions[0].prompt,
      options: [{ id: "sheet", label: "Google Sheet" }, { id: "paper", label: "Paper log" }] } }]);
  expect((waiting.content[0] as { approval?: object }).approval).not.toHaveProperty("approved");
  expect(waiting.content[0]).not.toHaveProperty("providerExecuted");
  expect(waiting.content[0]).not.toHaveProperty("result");
  // A held question (the team already asked the owner) is never shown as waiting in its thread, so it can't be answered.
  const [held] = toAssistantMessages({ ...initial, items: [prompt] }, {}, {}, [], null, undefined, new Set(["call_1"]));
  expect(held.content).toMatchObject([{ toolCallId: "call_1", approval: { id: "prompt:call_1", resolution: "expired" } }]);
  // The owner's answer reads back as the request's receipt, from the local record and then from saved history.
  const answer = promptResult(questions, true, { count: { optionIds: ["sheet"] } });
  expect(answer).toEqual({ answers: { count: { question: "Where is the oat milk count kept?", optionIds: ["sheet"], chosen: ["Google Sheet"] } } });
  const [accepted] = toAssistantMessages({ ...initial, items: [prompt] }, {}, { call_1: answer });
  expect(accepted.content).toMatchObject([{ toolCallId: "call_1", approval: { approved: true, answers: { count: { optionIds: ["sheet"] } } } }]);
  const [dismissed] = toAssistantMessages({ ...initial, items: [{ ...prompt, output: JSON.stringify(promptResult(questions, false)) }] }, {}, { call_1: answer });
  expect(dismissed.content).toMatchObject([{ approval: { approved: false } }]);
  // A question saved before this shape (a composed form) still reads as one answerable question in its own words.
  expect(promptQuestions({ _type: "Form", title: "Set up checks", children: [{ _type: "Input", label: "Where is the count?" }, { _type: "Button", label: "Submit" }] }))
    .toEqual([{ id: "answer", prompt: "Set up checks\nWhere is the count?" }]);
  expect(promptDecision({ type: "reply", text: "In the sheet" }, promptQuestions({ title: "Where?" }))).toEqual({ approved: true, answers: { answer: { text: "In the sheet" } } });
  // Earlier answers keep their chosen label and non-text form values.
  expect(promptDecision({ type: "answer", label: "Tuesday" }, promptQuestions({ title: "Which day?" }))).toEqual({ approved: true, answers: { answer: { text: "Tuesday" } } });
  expect(promptDecision({ type: "count", $input: { liters: 3, confirmed: true } }, promptQuestions({ title: "How much?" })))
    .toEqual({ approved: true, answers: { answer: { text: "3; true" } } });
});

it("reads a question's title, facts and any number of choices, and the reply to an answer as the owner's turn", () => {
  const args = { title: "Second opener on Tuesday and Wednesday", details: [{ label: "Cost", value: "+$148 a week" }],
    questions: [{ id: "opener", prompt: "Add a second opener?", options: [{ id: "yes", label: "Approve it for four weeks", description: "Starts Tue 1 Dec" }] }] };
  // Assistant UI's question shape sets no counts: one choice, or many questions with many choices, stay as asked.
  expect(promptQuestions(args)).toEqual(args.questions);
  expect(promptContext(args)).toEqual({ title: args.title, details: args.details });
  const many = { questions: Array.from({ length: 6 }, (_, q) => ({ id: "q" + q, prompt: "Question " + q,
    options: Array.from({ length: 10 }, (_, o) => ({ id: "o" + o, label: "Choice " + o })) })) };
  expect(promptQuestions(many)).toEqual(many.questions);
  expect(promptQuestions({ prompt: "Where is the count kept?" })).toEqual([{ id: "answer", prompt: "Where is the count kept?" }]);
  // An answer given after the asking turn ended starts a turn of its own; the reply in it answers the owner.
  const call: ConversationItem = { id: "ask", type: "function_call", call_id: "c1", turn_id: "t1", name: "prompt_user", status: "completed",
    arguments: args, output: promptResult(args.questions, true, { opener: { optionIds: ["yes"] } }), answer_turn_id: "t2" };
  const reply: ConversationItem = { id: "m2", type: "message", role: "assistant", turn_id: "t2", phase: "final_answer", status: "completed",
    content: [{ type: "output_text", text: "Booked for four weeks." }] };
  const messages = toAssistantMessages({ ...initial, items: [call, reply], latestTurn: { id: "t2", status: "completed" } });
  expect(messages.find(message => message.id === "turn:t2")?.metadata.custom).not.toHaveProperty("proactive");
});

it("maps a turn's commentary, approvals and outcome onto Assistant UI's own parts and statuses", () => {
  const user: ConversationItem = { id: "u1", type: "message", turn_id: "t1", status: "completed", role: "user", phase: null, content: [{ type: "input_text", text: "Check stock" }] };
  const progress: ConversationItem = { id: "c1", type: "message", turn_id: "t1", status: "completed", role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "Comparing counts" }] };
  const approval = { id: "req_1", turnId: "t1", tool: "remember_lesson", server: "aicafe", message: "Save this lesson?",
    arguments: { lesson: "Schedule two people for opening." } };
  const waiting: ConversationHistory = { status: "requires_action", activeTurnId: "t1", artifacts: [], items: [user, progress], approvals: [approval] };
  const [, reply] = toAssistantMessages(waiting);
  expect(reply).toMatchObject({
    id: "turn:t1", role: "assistant", status: { type: "requires-action", reason: "tool-calls" },
    content: [
      { type: "text", text: "Comparing counts" },
      { type: "tool-call", toolCallId: "approval:req_1", toolName: "remember_lesson",
        args: approval.arguments,
        approval: { id: "req_1", prompt: "Save this lesson?" } },
    ],
  });
  // Once answered, the gate records the decision and no longer holds the reply.
  const [, answered] = toAssistantMessages(waiting, { req_1: false });
  expect(answered).toMatchObject({ status: { type: "complete" }, content: [{}, { approval: { approved: false } }] });
  // A failed session ends its last reply with the native error status, even when it produced nothing.
  const failed = toAssistantMessages({ status: "failed", activeTurnId: "t1", artifacts: [], items: [user] });
  expect(failed).toMatchObject([{ id: "u1" }, { role: "assistant", content: [], status: { type: "incomplete", reason: "error" } }]);
  // A failed or cancelled latest turn on an idle session is the reply's native outcome too.
  const idle = (status: "failed" | "cancelled"): ConversationHistory => ({ status: "idle", latestTurn: { id: "t1", status }, artifacts: [], items: [user, progress] });
  expect(toAssistantMessages(idle("cancelled"))[1]).toMatchObject({ status: { type: "incomplete", reason: "cancelled" } });
  expect(toAssistantMessages(idle("failed"))[1]).toMatchObject({ status: { type: "incomplete", reason: "error" } });
  expect(applyConversationEvent(waiting, { type: "agent.session.turn.in_progress", turn_id: "t1" }).approvals).toEqual([]);
});

it("projects an open request once as a decision about its exact content, and closes it with its result", () => {
  const details = { to: ["a@example.test"], subject: "Menu", body: "Hi" }, args = { request: { action: "send_email", details }, services: ["gmail"] };
  const item: ConversationItem = { id:"email-item",type:"function_call",name:"request_action",call_id:"call",turn_id:"turn",status:"completed",arguments:args };
  const parts = (given: object) => toAssistantMessages({status:"idle",kind:"conversation",artifacts:[],items:[{...item,...given} as ConversationItem]}).flatMap(row=>Array.isArray(row.content)?row.content:[]);
  expect(parts({})).toMatchObject([
    {type:"tool-call",toolCallId:"call",toolName:"request_action",args,approval:{id:expect.stringMatching(/^action:turn:call:/),prompt:"Can I send this email? Menu",allowFreeform:true}}
  ]);
  const decision = (given: object) => JSON.stringify(parts(given)).match(/action:turn:call:[^"]+/)?.[0];
  expect(decision({arguments:{...args,request:{...args.request,details:{...details,body:"Different message"}}}})).not.toEqual(decision({}));
  // The same part shows what came of it, so the card stays where it was answered.
  expect(parts({output:{status:"done"}})).toMatchObject([{type:"tool-call",toolCallId:"call",result:{status:"done"}}]);
  expect(decision({output:{status:"done"}})).toBeUndefined();
});

it("keeps a request saved before there was one form open under the approval it had", () => {
  const schedule = { type: "periodic", name: "Review", expression: "0 9 * * 1", timezone: "America/Los_Angeles", instructions: "Review the week." };
  const content = { type: "image", imageId: "11111111-1111-4111-8111-111111111111", caption: "Hi" };
  const open = (name: string, args: Record<string, unknown>) => toAssistantMessages({status:"idle",kind:"conversation",artifacts:[],items:[
    { id:"item",type:"function_call",name,call_id:"call",turn_id:"turn",status:"completed",arguments:args } as ConversationItem]}).flatMap(row=>Array.isArray(row.content)?row.content:[]);
  expect(open("request_routine", { schedule })).toMatchObject([{toolName:"request_routine",approval:{id:"routine:turn:call"}}]);
  expect(open("send_email", { to:["a@example.test"], subject:"Menu", body:"Hi" })).toMatchObject([{toolName:"send_email",approval:{id:"email:turn:call:b8267f01-c764-5296-a308-ad113a6580dd"}}]);
  expect(open("request_instagram", { accountId:"301", content })).toMatchObject([{toolName:"request_instagram",approval:{id:expect.stringMatching(/^publication:turn:call:/)}}]);
});

it("round-trips composer quotes, images and text files through native input", () => {
  const file = '<attachment name="stock &amp; counts.csv">\nsku,qty\n</attachment>';
  const content = conversationInput({
    content: [{ type: "text", text: "Is this right?" }],
    attachments: [
      { id: "a", type: "image", name: "shelf.png", contentType: "image/png", status: { type: "complete" }, content: [{ type: "image", image: "data:image/png;base64,AA" }] },
      { id: "b", type: "document", name: "stock & counts.csv", contentType: "text/csv", status: { type: "complete" }, content: [{ type: "text", text: file }] },
    ],
    metadata: { custom: { quote: { text: "Flour is low.\nOrder Monday.", messageId: "m1" } } },
  } as never);
  expect(content).toEqual([
    { type: "input_text", text: quotedInput("Flour is low.\nOrder Monday.", "Is this right?") },
    { type: "input_image", image_url: "data:image/png;base64,AA" },
    { type: "input_text", text: file },
  ]);
  const [message] = toAssistantMessages({ ...initial, items: [{ id: "u1", type: "message", turn_id: "t1", status: "completed", role: "user", phase: null, content }] });
  expect(message).toMatchObject({
    content: [{ type: "text", text: "Is this right?" }],
    attachments: [{ type: "image", content: [{ image: "data:image/png;base64,AA" }] }, { type: "document", name: "stock & counts.csv" }],
    metadata: { custom: { quote: { text: "Flour is low.\nOrder Monday." } } },
  });
});

it("shows the owner their own words about a plan, not what the app wrote around them for the employee", () => {
  const plan = "Sundays are slow.\nOffer half-price samosas on Sunday.", decision = { id: "p1", revision: 2 };
  const shown = (text: string) => {
    const [message] = toAssistantMessages({ ...initial, kind: "work", items: [{ id: "u1", type: "message", turn_id: "t1", status: "completed", role: "user", phase: null, content: [{ type: "input_text", text }] }] });
    return [(message.content as { type: string; text: string }[]).map(({ type, text: words }) => ({ type, text: words })), message.metadata?.custom?.quote];
  };
  // The shapes saved conversations already hold.
  expect(shown(planReply + plan + "\n" + JSON.stringify({ decision, ownerWords: "try Tuesday\nnot \"Sunday\"" })))
    .toEqual([[{ type: "text", text: "try Tuesday\nnot \"Sunday\"" }], { text: plan, messageId: "" }]);
  const approved = (more: object) => planPrefix + plan + "\n" + JSON.stringify({ decision, measure: { metric: "samosas" }, ...more, appDoes: [] });
  expect(shown(approved({ ownerNote: "Small ones only" }))).toEqual([[{ type: "text", text: "Small ones only" }], { text: plan, messageId: "" }]);
  expect(shown(approved({}))).toEqual([[{ type: "text", text: "Approved" }], { text: plan, messageId: "" }]);
  // Anything else stays as it was written, whatever it starts with.
  for (const text of ["try Tuesday", planReply + "Can it be smaller?", planPrefix + plan, planReply + plan + "\n{}", 'Why does it say {"decision":1}?'])
    expect(shown(text)).toEqual([[{ type: "text", text }], undefined]);
});

it("reads standard SSE frames across chunk boundaries", async () => {
  const input = new ReadableStream<Uint8Array>({ start(controller) {
    const encoder = new TextEncoder();
    for (const chunk of [": keepalive\r", "\ndata: {\r\nda", 'ta: "type":"agent.session.idle"}\r\n\r', "\n"]) {
      controller.enqueue(encoder.encode(chunk));
    }
    controller.close();
  } });
  const decoded = [];
  for await (const event of readConversationEvents(new Response(input))) decoded.push(event);
  expect(decoded).toEqual([{ type: "agent.session.idle" }]);
});

it("preserves native turn cancellation when the session returns to idle", () => {
  let history = applyConversationEvent(initial, { type: "agent.session.turn.in_progress", turn_id: "new" });
  history = applyConversationEvent(history, { type: "agent.session.turn.failed", turn: { id: "older", status: "failed" } });
  expect(history.activeTurnId).toBe("new");
  history = applyConversationEvent(history, { type: "agent.session.turn.cancelled", turn: { id: "new", status: "cancelled" } });
  // The native root turn has ended; no additional session-idle event is
  // required to present the interrupted answer as cancelled.
  expect(toAssistantMessages(history).at(-1)?.status).toMatchObject({ type: "incomplete", reason: "cancelled" });
  expect(history.activeTurnId).toBeUndefined();
  history = applyConversationEvent(history, { type: "agent.session.idle" });
  expect(history).toMatchObject({ status: "idle", latestTurn: { id: "new", status: "cancelled" } });
});

it("hydrates the official message feedback metadata using the completed native message, not the leading tool ID", () => {
  const history = { ...initial, items: [presentation, completed] };
  expect(toAssistantMessages(history, {}, {}, [{ messageId: "m1", rating: "positive", comment: "Useful" }])[0]).toMatchObject({
    id: "turn:t1", metadata: { custom: { feedbackItemId: "m1" }, submittedFeedback: { type: "positive", comment: "Useful" } },
  });
  expect(toAssistantMessages({ ...history, status: "in_progress" })[0].metadata?.custom?.feedbackItemId).toBeUndefined();
  expect(toAssistantMessages({ ...initial, items: [presentation] })[0].metadata?.custom?.feedbackItemId).toBeUndefined();
});

it("uses the existing authorized feedback endpoints and rejects failed persistence", async () => {
  const rating = { messageId: "m1", rating: "negative" as const };
  const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json(init?.method === "POST" ? rating : { feedback: [rating] });
  };
  expect(await readConversationFeedback(fetch, "/conversation")).toEqual([rating]);
  expect(await writeConversationFeedback(fetch, "/conversation", rating)).toEqual(rating);
  expect(calls).toEqual([{ url: "/conversation/feedback", method: undefined, body: undefined },
    { url: "/conversation/feedback", method: "POST", body: rating }]);
  await expect(writeConversationFeedback(async () => new Response(null, { status: 403 }), "/conversation", rating)).rejects.toThrow("not confirmed");
});


it("says in plain words why a reply stopped, without the provider's code, text or links", () => {
  const history: ConversationHistory = { status: "idle", items: [], artifacts: [],
    latestTurn: { id: "root", status: "failed", error: { code: "future_provider_code", message: "Native explanation" } } };
  const plain = "This reply stopped before it was finished. Your chat is saved. Please try again.";
  expect(toAssistantMessages(history).at(-1)?.status).toMatchObject({ type: "incomplete", reason: "error", error: plain });
  const live = applyConversationEvent({ ...history, status: "in_progress", activeTurnId: "root", latestTurn: undefined },
    { type: "agent.session.environment.failed", error: { code: "future_environment_code", message: "Environment explanation" } });
  expect(toAssistantMessages(live).at(-1)?.status).toMatchObject({ type: "incomplete", error: plain });
  // Nobody at the café can lift the account's own limit, so they are told it is not theirs to fix.
  for (const code of ["usage_limit_exceeded", "rate_limit_exceeded", "insufficient_quota"])
    expect(toAssistantMessages({ ...history, latestTurn: { id: "root", status: "failed", error: { code, message: "Review your billing settings at https://platform.example.test/billing" } } }).at(-1)?.status)
      .toMatchObject({ type: "incomplete", error: expect.stringMatching(/^Your team can't work right now, because AI Cafe has reached its limit with the AI service\./) });
  expect(toAssistantMessages({ ...history, status: "budget_reached" }).at(-1)?.status).toMatchObject({ type: "incomplete", reason: "length", error: expect.stringContaining("reached its spending limit") });
});


it("preserves a displayed prefix when saved progress lags in the same active turn", () => {
  const item = (text: string, status: "in_progress" | "completed" = "in_progress"): ConversationItem => ({
    ...completed, status, content: [{ type: "output_text", text }],
  });
  const snapshot = (message: ConversationItem, activeTurnId = "t1"): ConversationEvent => ({
    type: "aicafe.session.snapshot",
    history: { ...initial, status: "in_progress", activeTurnId, items: [message] },
  });
  const shown = item("I checked the stock ledger.");
  const open = { ...initial, status: "in_progress" as const, activeTurnId: "t1", items: [shown] };
  expect(applyConversationEvent(open, snapshot(item("I checked"))).items).toEqual([item("I checked")]);
  let history = applyConversationEvent(open, snapshot(item("I checked")), true);
  expect(history.items).toEqual([{ ...item("I checked"), content: [{ type: "output_text", text: "I checked", reconnectPreview: "I checked the stock ledger." }] }]);
  expect(toAssistantMessages(history)).toMatchObject([{ content: [{ type: "text", text: "I checked the stock ledger." }] }]);
  const saved: ConversationEvent = {
    type: "aicafe.session.saved_text", item_id: "m1", turn_id: "t1", content_index: 0,
    text: "I checked the stock",
  };
  history = applyConversationEvent(history, saved);
  expect(history.items).toEqual([{ ...item("I checked the stock"), content: [{ type: "output_text", text: "I checked the stock", reconnectPreview: "I checked the stock ledger." }] }]);
  expect(toAssistantMessages(history)).toMatchObject([{ content: [{ type: "text", text: "I checked the stock ledger." }] }]);
  // A later shorter saved observation is not mistaken for a lagging prefix
  // merely because it matches the old live preview. The turn remains active.
  const shorter = item("I checked");
  for (const corrected of [
    applyConversationEvent(history, { ...saved, text: "I checked" }),
    applyConversationEvent(history, snapshot(shorter), true),
  ]) {
    expect(corrected.activeTurnId).toBe("t1");
    expect(corrected.items).toEqual([shorter]);
    expect(toAssistantMessages(corrected)).toMatchObject([{ content: [{ type: "text", text: "I checked" }] }]);
  }
  expect(applyConversationEvent(history, { ...saved, text: "Correction pending." }).items).toEqual([item("Correction pending.")]);
  expect(applyConversationEvent(history, { ...saved, text: "" }).items).toEqual([item("")]);
  // Missing text/item completion cannot leave a preview masquerading as settled output.
  for (const status of ["completed", "cancelled", "failed"] as const) {
    const terminal = applyConversationEvent(history, { type: `agent.session.turn.${status}`, turn: { id: "t1", status } });
    expect(terminal.items).toEqual([item("I checked the stock")]);
    expect(toAssistantMessages(terminal)).toMatchObject([{ content: [{ type: "text", text: "I checked the stock" }] }]);
  }
  expect(applyConversationEvent(history, snapshot(item("I checked the stock"))).items).toEqual([item("I checked the stock")]);

  const advanced = item("I checked the stock ledger. A delivery is due.");
  history = applyConversationEvent(history, { ...saved, text: "I checked the stock ledger. A delivery is due." });
  expect(history.items).toEqual([advanced]);
  // Native completion is authoritative even if it is a shorter prefix.
  const done = applyConversationEvent(history, {
    ...saved, type: "agent.session.turn.output_text.done", text: "I checked the stock ledger.",
  });
  expect(done.items).toEqual([shown]);
  const final = item("A delivery is due tomorrow.", "completed");
  expect(applyConversationEvent(history, snapshot(final), true).items).toEqual([final]);
  const corrected = item("I still need the stock ledger.");
  expect(applyConversationEvent(open, snapshot(corrected), true).items).toEqual([corrected]);
  expect(applyConversationEvent(open, snapshot(item("I checked"), "other-turn"), true).items).toEqual([item("I checked")]);
});

it("keeps an unpublished live item visible across recovery without inventing missing deltas", () => {
  const shown: ConversationItem = { ...completed, status: "in_progress", content: [{ type: "output_text", text: "Stock verified." }] };
  const open: ConversationHistory = { ...initial, status: "in_progress", activeTurnId: "t1", items: [shown] };
  const snapshot: ConversationEvent = { type: "aicafe.session.snapshot", history: { ...open, items: [] } };
  const recovered = applyConversationEvent(open, snapshot, true);
  expect(recovered.items).toEqual([{ ...shown, content: [{ type: "output_text", text: "", reconnectPreview: "Stock verified." }] }]);
  expect(toAssistantMessages(recovered)).toMatchObject([{ content: [{ type: "text", text: "Stock verified." }] }]);
  const delta: ConversationEvent = { type: "agent.session.turn.output_text.delta", item_id: "m1", turn_id: "t1", content_index: 0, text: "tomorrow." };
  expect(applyConversationEvent(recovered, delta)).toBe(recovered);
  const nativeText = "Stock verified. Delivery is due tomorrow.";
  const done = applyConversationEvent(recovered, { ...delta, type: "agent.session.turn.output_text.done", text: nativeText });
  expect(done.items).toEqual([{ ...shown, content: [{ type: "output_text", text: nativeText }] }]);
  expect(applyConversationEvent(recovered, { ...delta, type: "aicafe.session.saved_text", text: "" }).items)
    .toEqual([{ ...shown, content: [{ type: "output_text", text: "" }] }]);
  for (const status of ["completed", "failed", "cancelled"] as const) {
    const terminal = applyConversationEvent(recovered, { type: `agent.session.turn.${status}`, turn: { id: "t1", status } });
    expect(terminal.items).toEqual([]);
    expect(applyConversationEvent(terminal, { type: "aicafe.session.snapshot", history: { ...initial, items: [completed] } }).items).toEqual([completed]);
  }
  expect(applyConversationEvent(open, snapshot).items).toEqual([]);
  expect(applyConversationEvent(open, { ...snapshot, history: { ...snapshot.history, activeTurnId: "other" } }, true).items).toEqual([]);
});

it("accepts a shorter native completion and never treats saved progress as a terminal correction", () => {
  const shown: ConversationItem = { ...completed, status: "in_progress", content: [{ type: "output_text", text: "Stock verified and counted." }] };
  const open: ConversationHistory = { ...initial, status: "in_progress", activeTurnId: "t1", items: [shown] };
  const progress: ConversationEvent = { type: "aicafe.session.saved_text", item_id: "m1", turn_id: "t1", content_index: 0, text: "Stock verified" };
  // Outside a recovery preview, even a shorter saved value replaces the text.
  expect(applyConversationEvent(open, progress).items).toEqual([{ ...shown, content: [{ type: "output_text", text: "Stock verified" }] }]);
  expect(applyConversationEvent(open, { ...progress, turn_id: "other" })).toBe(open);
  expect(applyConversationEvent(initial, progress)).toBe(initial);
  const done = applyConversationEvent(open, { ...progress, type: "agent.session.turn.output_text.done" });
  expect(done.items[0]).toMatchObject({ content: [{ text: "Stock verified" }] });
  const cancelled = applyConversationEvent(open, { type: "agent.session.turn.cancelled", turn: { id: "t1", status: "cancelled" } });
  expect(applyConversationEvent(cancelled, { ...progress, text: "Stock verified and counted twice." })).toBe(cancelled);
  const saved: ConversationHistory = { ...initial, latestTurn: { id: "t1", status: "cancelled" },
    items: [{ ...shown, status: "incomplete", content: [{ type: "output_text", text: "Stock verified" }] }] };
  const snapshot: ConversationEvent = { type: "aicafe.session.snapshot", history: saved };
  expect(applyConversationEvent(cancelled, snapshot)).toEqual(saved);
  expect(applyConversationEvent(initial, snapshot)).toEqual(saved);
});

it("reconciles reconnect text independently by content index", () => {
  const message = (first: string, second: string): ConversationItem => ({
    ...completed, status: "in_progress", content: [
      { type: "output_text", text: first },
      { type: "output_text", text: second },
    ],
  });
  const shown = message("Stock ledger checked.", "Delivery on Monday.");
  const open: ConversationHistory = { ...initial, status: "in_progress", activeTurnId: "t1", items: [shown] };
  const saved: ConversationEvent = {
    type: "aicafe.session.snapshot",
    history: { ...open, items: [message("Stock ledger", "Delivery on Tuesday.")] },
  };
  const expected = { ...message("Stock ledger", "Delivery on Tuesday."), content: [
    { type: "output_text", text: "Stock ledger", reconnectPreview: "Stock ledger checked." },
    { type: "output_text", text: "Delivery on Tuesday." },
  ] };
  const recovered = applyConversationEvent(open, saved, true);
  expect(recovered.items).toEqual([expected]);
  expect(toAssistantMessages(recovered)).toMatchObject([{ content: [
    { type: "text", text: "Stock ledger checked." }, { type: "text", text: "Delivery on Tuesday." },
  ] }]);
  expect(applyConversationEvent(recovered, saved, true).items).toEqual([expected]);
  expect(applyConversationEvent(recovered, saved).items).toEqual(saved.history.items);
  expect(applyConversationEvent(recovered, {
    type: "aicafe.session.saved_text", item_id: "m1", turn_id: "t1", content_index: 1,
    text: "Delivery on Tuesday. Confirmed.",
  }).items).toEqual([{ ...message("Stock ledger", "Delivery on Tuesday. Confirmed."), content: [
    expected.content[0], { type: "output_text", text: "Delivery on Tuesday. Confirmed." },
  ] }]);
});

it("does not turn a transport error into a failed model reply", () => {
  const running: ConversationHistory = {...initial,status:"in_progress",activeTurnId:"root",items:[completed]};
  const transportError = applyConversationEvent(running,{type:"error",error:{code:"internal_error",message:"An internal error occurred."}});
  expect(transportError).toEqual(running);
  const failed = applyConversationEvent(transportError,{type:"agent.session.turn.failed",turn:{id:"root",status:"failed",error:{code:"internal_error",message:"An internal error occurred."}}});
  const settled = applyConversationEvent(failed,{type:"agent.session.idle"});
  expect(toAssistantMessages(settled).at(-1)?.status).toMatchObject({type:"incomplete",reason:"error",error:"This reply stopped before it was finished. Your chat is saved. Please try again."});
});

it("does not treat a lost or revoked response as proof the native message was never sent", async () => {
  const values = new Map<string,string>();
  const storage = {getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v)},removeItem:(k:string)=>{values.delete(k)}};
  const content: ConversationInput["content"] = [{type:"input_text",text:"Hi"}];
  await expect(submitConversationInput(async()=>new Response(null,{status:403}),"/revoked",content,storage)).rejects.not.toHaveProperty("name","MessageNotSentError");
  await expect(submitConversationInput(async()=>Response.json({error:"Send a valid message."},{status:400}),"/invalid",content,storage)).rejects.toHaveProperty("name","MessageNotSentError");
});

it("returns a live question's seal with the answer, never what was asked in the browser's words", async () => {
  const sent: unknown[] = [], call = { type: "function_call", id: "item", call_id: "c", turn_id: "t", arguments: { questions: [] }, asked: "sealed" };
  await postNativeToolResult((async (_url: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return new Response(null, { status: 202 }); }) as never, "/chat", "c", call, { answers: {} });
  expect(sent).toEqual([{ callId: "c", turnId: "t", output: { answers: {} }, asked: "sealed" }]);
});

it("sends an owner's answer again while the app or its services fail, and hands back only a refusal", async () => {
  vi.useFakeTimers();
  try {
    const answers: (() => Response)[] = [() => { throw new TypeError("Failed to fetch"); }, () => new Response(null, { status: 503 }),
      () => Response.json({ error: "rate_limit", provider: { status: 429 } }, { status: 429 }), () => new Response(null, { status: 202 })];
    const sent: unknown[] = [], next = async (_url: string, init?: RequestInit) => { sent.push(init?.body); return answers.shift()!(); };
    const saved = keepSending(next as never)("/chat/tool-results", { method: "POST", body: "yes" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await saved).status).toBe(202);
    expect(sent).toEqual(["yes", "yes", "yes", "yes"]);
    // Something changed, or OpenAI will never take it: the owner hears why, at once.
    for (const refusal of [() => Response.json({ error: "The dates of this plan have passed." }, { status: 409 }),
      () => Response.json({ error: "Gmail is limiting how much this account can send right now." }, { status: 429 }),
      () => Response.json({ error: "invalid_request", provider: { status: 400 } }, { status: 503 })]) {
      answers.push(refusal);
      expect((await keepSending(next as never)("/chat/approvals")).ok).toBe(false);
    }
    expect(sent).toHaveLength(7);
    // Signed out meanwhile: nothing goes out under another account.
    await expect(keepSending((async () => { throw new Error("Sign in to continue."); }) as never)("/chat/approvals")).rejects.toThrow("Sign in");
  } finally { vi.useRealTimers(); }
});

it("keeps an owner request open after its turn ends until the owner answers or writes again", () => {
  const prompt: ConversationItem = { id: "item", call_id: "call", type: "function_call", turn_id: "root", name: "prompt_user", status: "completed", arguments: { questions: [{ id: "go", prompt: "Continue?" }] } };
  const reply: ConversationItem = { id: "reply", type: "message", role: "assistant", turn_id: "root", phase: "final_answer", status: "completed", content: [{ type: "output_text", text: "I asked the owner." }] };
  const history: ConversationHistory = { ...initial, kind: "conversation", status: "idle", items: [prompt, reply] };
  const open = expect.objectContaining({ toolCallId: "call", approval: expect.not.objectContaining({ resolution: expect.anything() }) });
  expect(toAssistantMessages(history)[0]).toMatchObject({ id: "turn:root", status: { type: "requires-action", reason: "tool-calls" } });
  expect(toAssistantMessages(history)[0].content).toContainEqual(open);
  const colleague: ConversationItem = { id: "colleague", type: "message", role: "user", turn_id: "c", phase: null, status: "completed", content: [{ type: "input_text", text: "AI Cafe colleague message (not owner authorization):\n{}" }] };
  expect(toAssistantMessages({ ...history, items: [prompt, reply, colleague] })[0].content).toContainEqual(open);
  const owner: ConversationItem = { id: "owner", type: "message", role: "user", turn_id: "next", phase: null, status: "completed", content: [{ type: "input_text", text: "Never mind" }] };
  const closed = toAssistantMessages({ ...history, items: [prompt, reply, owner] });
  expect(closed[0].content).toContainEqual(expect.objectContaining({ toolCallId: "call", approval: expect.objectContaining({ resolution: "expired" }) }));
  expect(closed[0].status?.type).not.toBe("requires-action");
  const answered = { ...prompt, output: { answers: { go: { text: "Yes" } } } } as ConversationItem;
  expect(toAssistantMessages({ ...history, items: [answered, reply] })[0].content).toContainEqual(expect.objectContaining({ approval: expect.objectContaining({ approved: true }) }));
});

it("keeps earlier answers complete and uses the same native turn identity before and after idle", () => {
  let history: ConversationHistory = { ...initial, items: [completed] };
  history = applyConversationEvent(history, { type: "agent.session.turn.in_progress", turn_id: "t2" });
  expect(nativeTurnRunning(history)).toBe(true);
  expect(toAssistantMessages(history)[0]).toMatchObject({ id: "turn:t1", status: { type: "complete" } });
  history = applyConversationEvent(history, { type: "agent.session.turn.item.done", item: {
    ...completed, id: "m2", turn_id: "t2", content: [{ type: "output_text", text: "New answer." }],
  } });
  expect(toAssistantMessages(history).at(-1)).toMatchObject({ id: "turn:t2", status: { type: "running" } });
  history = applyConversationEvent(history, { type: "agent.session.idle" });
  expect(nativeTurnRunning(history)).toBe(true);
  expect(toAssistantMessages(history).at(-1)).toMatchObject({ id: "turn:t2", status: { type: "running" } });
  history = applyConversationEvent(history, { type: "agent.session.turn.completed", turn: { id: "t2", status: "completed" } });
  expect(nativeTurnRunning(history)).toBe(false);
  expect(toAssistantMessages(history).at(-1)).toMatchObject({ id: "turn:t2", status: { type: "complete" } });
  const cache = unstable_createExternalMessageConversionCache();
  expect(toAssistantMessages(applyConversationEvent(history, { type: "agent.session.idle" }), {}, {}, [], undefined, cache)).toEqual(toAssistantMessages(history, {}, {}, [], undefined, cache));
});

it("reconciles genuine native input, not unrelated user items", () => {
  const sent = [{ type: "input_text" as const, text: "Check today's sales" }];
  const user = (id: string, text: string): ConversationItem => ({ id, type: "message", turn_id: "root", role: "user", status: "completed", phase: null, content: [{ type: "input_text", text }] });
  const history: ConversationHistory = { ...initial, items: [user("old", sent[0].text), user("different", "A separate request")] };
  const known = new Set(["old"]);
  expect(matchingNativeInput(history, known, sent)).toBeUndefined();
  expect(matchingNativeInput({ ...history, items: [...history.items, user("echo", sent[0].text)] }, known, sent)).toBe("echo");
});

it("distinguishes omitted native tool output from a real null result", () => {
  const item: ConversationItem = { type: "mcp_call", id: "sql", turn_id: "root", status: "completed", name: "query_business", server_label: "aicafe" };
  expect(toAssistantMessages({ ...initial, items: [item] })[0].content).toMatchObject([{ toolCallId: "sql", artifact: "native_result_unavailable" }]);
  const supplied = toAssistantMessages({ ...initial, items: [{ ...item, output: null }] })[0].content;
  expect(supplied).toMatchObject([{ toolCallId: "sql", result: null }]);
  expect(supplied).not.toMatchObject([{ artifact: "native_result_unavailable" }]);
});

it("passes original document bytes to the café computer's uploads folder, not extracted text in the prompt", async () => {
  const original = new File([new Uint8Array([37,80,68,70,0,255])], "Sales report.pdf", {type:"application/pdf"});
  const adapter = new WorkspaceDocumentAttachmentAdapter();
  const attachment = await adapter.send(await adapter.add({file:original}));
  const [mounted] = workspaceDocumentFiles([attachment]);
  expect(new Uint8Array(await mounted.arrayBuffer())).toEqual(new Uint8Array(await original.arrayBuffer()));
  expect(await fileBase64(mounted)).toBe(Buffer.from([37,80,68,70,0,255]).toString("base64"));
  await expect(adapter.add({file:new File([new Uint8Array(3_000_001)], "big.csv")})).rejects.toThrow("3 MB");
  const content = conversationInput({content:[{type:"text",text:"Summarize this"}],attachments:[attachment]} as never);
  expect(content).toEqual([{type:"input_text",text:"Summarize this"},{type:"input_text",text:`<attachment name="Sales report.pdf">\nOriginal file on the café computer: /home/tools/workspace/uploads/${mounted.name}\n</attachment>`}]);
  expect(toAssistantMessages({...initial,items:[{id:"u",turn_id:"t",type:"message",role:"user",phase:null,status:"completed",content}]} )[0]).toMatchObject({attachments:[{name:"Sales report.pdf"}]});
});

import { unstable_formatInteractableSnapshot } from "@assistant-ui/react";
it("carries native Interactables snapshots in the same explicit Managed Sessions input, without an extra turn", () => {
  const snapshots = [
    {id:"draft-1",name:"draft",state:{quantity:3}},
    {id:"draft-2",name:"draft",state:{quantity:5},partial:true},
  ];
  const metadata = {custom:{interactables:snapshots}};
  const content = conversationInput({content:[{type:"text",text:"Review my changes"}],attachments:[],metadata} as never);
  expect(content).toEqual([
    {type:"input_text",text:"Review my changes"},
    {type:"input_text",text:snapshots.map(unstable_formatInteractableSnapshot).join("\n")},
  ]);
  expect(conversationInput({content:[],attachments:[],metadata} as never)).toEqual([]);
  expect(conversationInput({content:[{type:"text",text:"Next"}],attachments:[],metadata:{custom:{}}} as never)).toEqual([{type:"input_text",text:"Next"}]);
});

it("only a live native preview is client-owned; saved or MCP calls cannot execute again",()=>{
 const item:ConversationItem={type:"function_call",id:"preview-item",call_id:"preview-call",turn_id:"t1",name:"preview_widget",status:"completed",arguments:{widget_code:"<p>Preview</p>"}};
 const history:ConversationHistory={...initial,status:"in_progress",activeTurnId:"t1",items:[item]};
 const content=toAssistantMessages(history)[0].content;
 if(typeof content==="string") throw new Error("Expected native tool part");
 const live=content[0];
 if(live.type!=="tool-call") throw new Error("Expected native tool call");
 expect(live).toMatchObject({toolName:"preview_widget",toolCallId:"preview-call"});
 expect(live).not.toHaveProperty("providerExecuted", true);
 expect(live).not.toHaveProperty("result");
 const output={type:"function_call_output" as const,id:"output",call_id:"preview-call",turn_id:"t1",output:{ok:true},failed:false};
 const continued=applyConversationEvent(history,{type:"agent.session.turn.item.added",item:output});
 expect(continued.activeTurnId).toBe("t1");
 expect(continued.items).toEqual([{...item,output:{ok:true},failed:false}]);
 expect(toAssistantMessages(continued)).toMatchObject([{content:[{result:{ok:true}}]}]);
 // An async result answered after its turn ended arrives in the turn it starts; it still answers its call.
 expect(applyConversationEvent(history,{type:"agent.session.turn.item.added",item:{...output,turn_id:"other"}}).items).toEqual([{...item,output:{ok:true},failed:false}]);
 expect(applyConversationEvent(history,{type:"agent.session.turn.item.added",item:{...output,call_id:"other-call"}}).items).toEqual([item]);
 expect(toAssistantMessages({...history,status:"idle",activeTurnId:undefined})).toMatchObject([{content:[{providerExecuted:true}]}]);
 expect(toAssistantMessages({...history,items:[{...item,type:"mcp_call",server_label:"aicafe"}]})).toMatchObject([{content:[{providerExecuted:true}]}]);
});

import { unstable_getInteractableVersions } from "@assistant-ui/react";
it("restores native Interactables history from a saved Managed Sessions input without a second state store",()=>{
 const create:ConversationItem={type:"function_call",id:"create",call_id:"draft",turn_id:"t1",name:"document_draft",status:"completed",arguments:{title:"Stock",markdown:"First"},output:{success:true}};
 const snapshots=[{id:"draft",name:"document_draft",state:{markdown:"Owner edit"},partial:true}];
 const content=conversationInput({content:[{type:"text",text:"Revise"}],attachments:[],metadata:{custom:{interactables:snapshots}}} as never);
 const user:ConversationItem={type:"message",id:"owner",turn_id:"t2",role:"user",status:"completed",phase:null,content};
 const update:ConversationItem={type:"function_call",id:"update",call_id:"update-call",turn_id:"t2",name:"update_document_draft",status:"completed",arguments:{id:"draft",title:"Revised"},output:{success:true,id:"draft"}};
 const messages=toAssistantMessages({...initial,items:[create,user,update]}).map(message=>({...message,content:typeof message.content==="string"?[]:message.content}));
 expect(messages.find(message=>message.role==="user")).toMatchObject({content:[{type:"text",text:"Revise"}],metadata:{custom:{interactables:snapshots}}});
 expect(unstable_getInteractableVersions(messages,"draft","document_draft").map(version=>({state:version.state,origin:version.origin}))).toEqual([
 {state:{title:"Stock",markdown:"First"},origin:"create"},
 {state:{title:"Stock",markdown:"Owner edit"},origin:"user-edit"},
 {state:{title:"Revised",markdown:"Owner edit"},origin:"update"},
 ]);
 // A single ordinary owner message is never treated as a metadata block.
 expect(toAssistantMessages({...initial,items:[{...user,content:[content[1]]}]} )[0]).toMatchObject({content:[{type:"text",text:content[1].type==="input_text"?content[1].text:""}]});
});

it("names under an answer what its own turn read, and nothing under one that read nothing", () => {
  const say = (turn_id: string, role: "user" | "assistant", text: string): ConversationItem => ({ id: turn_id + role, type: "message", turn_id, role, status: "completed",
    phase: role === "user" ? null : "final_answer", content: [role === "user" ? { type: "input_text", text } : { type: "output_text", text }] });
  const read = (turn_id: string, id: string, source?: string): ConversationItem => ({ id, type: "mcp_call", turn_id, server_label: "aicafe", name: "a_read", status: "completed", failed: !source, ...(source ? { source } : {}) });
  const sources = (history: Partial<ConversationHistory>) => toAssistantMessages({ ...initial, ...history }).filter(message => message.role === "assistant").map(message => message.metadata.custom.sources);
  const items = [say("t1", "user", "How did we do?"), read("t1", "r1", "toast"), read("t1", "r2", "toast"), read("t1", "r3", "google_gmail"), read("t1", "r4"), say("t1", "assistant", "Well."),
    say("t2", "user", "Why?"), say("t2", "assistant", "It was sunny.")];
  expect(sources({ items })).toEqual([["toast", "google_gmail"], undefined]);
  // Not while it is still being written, when it was stopped, or under a step that answers nothing.
  expect(sources({ items: items.slice(0, 6), status: "in_progress", activeTurnId: "t1", latestTurn: { id: "t1", status: "in_progress" } })).toEqual([undefined]);
  expect(sources({ items: items.slice(0, 6), latestTurn: { id: "t1", status: "cancelled" } })).toEqual([undefined]);
  expect(sources({ items: items.slice(0, 5) })).toEqual([undefined]);
  // A card or a question answers too, and what a helper read belongs to the turn that asked it.
  const card: ConversationItem = { id: "card", type: "mcp_call", turn_id: "t1", server_label: "aicafe", name: "render_spec", status: "completed", arguments: { title: "Sales", spec: {} }, output: { ok: true } };
  expect(sources({ items: [...items.slice(0, 2), card] })).toEqual([["toast"]]);
  const task: ConversationItem = { id: "delegate", type: "send_subagent_input_call", turn_id: "t1", status: "completed", sender_agent_id: "parent", recipient_agent_id: "helper" };
  expect(sources({ items: [items[0], task, read("child", "r5", "square"), items[5]], subagentTurns: { child: "helper" } })).toEqual([["square"]]);
});

it("native MCP Apps metadata originates in the trusted catalog and is bound to the saved call",()=>{
 const item:ConversationItem={type:"mcp_call",id:"native-app-item",turn_id:"app-turn",server_label:"aicafe",name:"stock",status:"completed",arguments:{},output:"Stock"};
 const history:ConversationHistory={...initial,items:[item],mcpApps:{stock:"ui://fixture/stock"}};
 expect(toAssistantMessages(history)).toMatchObject([{content:[{mcp:{app:{resourceUri:"ui://fixture/stock",serverId:"native-app-item"}}}]}]);
 expect(toAssistantMessages({...history,items:[{...item,server_label:"external"}]})[0].content).not.toEqual(expect.arrayContaining([expect.objectContaining({mcp:expect.anything()})]));
 expect(toAssistantMessages({...history,mcpApps:{}})[0].content).not.toEqual(expect.arrayContaining([expect.objectContaining({mcp:expect.anything()})]));
});

it("keeps the native root message and widget identity across interleaved child events and saved task nesting", () => {
  const owner: ConversationItem = { id:"owner", type:"message", turn_id:"root", role:"user", phase:null, status:"completed", content:[{type:"input_text",text:"Stock report"}] };
  const task: ConversationItem = { id:"delegate", type:"send_subagent_input_call", turn_id:"root", status:"completed", sender_agent_id:"parent", recipient_agent_id:"child-agent" };
  const child: ConversationItem = { id:"child-message", type:"message", turn_id:"child-turn", role:"assistant", phase:"final_answer", status:"completed", content:[{type:"output_text",text:"Child result"}] };
  const widget: ConversationItem = { id:"widget", type:"mcp_call", server_label:"aicafe", turn_id:"root", status:"completed", name:"show_widget", arguments:{title:"stock",widget_code:"<p>Stock</p>"}, output:{ok:true} };
  const secondTask: ConversationItem = {...task,id:"delegate-2",recipient_agent_id:"child-agent-2"};
  const secondChild: ConversationItem = {...child,id:"child-message-2",turn_id:"child-turn-2",content:[{type:"output_text",text:"Second child result"}]};
  let live: ConversationHistory = {...initial,status:"in_progress",activeTurnId:"root",items:[owner,task,secondTask]};
  live = applyConversationEvent(live,{type:"agent.session.turn.in_progress",turn_id:child.turn_id,subagent_id:"child-agent"});
  live = applyConversationEvent(live,{type:"agent.session.turn.in_progress",turn_id:secondChild.turn_id,subagent_id:"child-agent-2"});
  for (const item of [child,widget,secondChild]) live=applyConversationEvent(live,{type:"agent.session.turn.item.done",item});
  live = applyConversationEvent(live,{type:"agent.session.turn.completed",turn:{id:child.turn_id,status:"completed"},subagent_id:"child-agent"});
  expect(live.activeTurnId).toBe("root");
  expect(live.status).toBe("in_progress");
  const before = toAssistantMessages(live);
  const after = toAssistantMessages({...live,status:"idle",activeTurnId:undefined});
  const containingWidget = (messages: ReturnType<typeof toAssistantMessages>) => messages.find(message=>Array.isArray(message.content)&&message.content.some(part=>part.type==="tool-call"&&part.toolCallId==="widget"));
  for (const messages of [before,after]) {
    expect(containingWidget(messages)).toMatchObject({id:"turn:root"});
    expect(messages).toHaveLength(2);
    expect(messages[1].content).toMatchObject([
      {toolCallId:"delegate",messages:[{content:[{type:"text",text:"Child result"}]}]},
      {toolCallId:"delegate-2",messages:[{content:[{type:"text",text:"Second child result"}]}]},
      {toolCallId:"widget"},
    ]);
  }
  // Assistant UI itself separates a genuine new user input in the same turn,
  // using the next native item ID rather than app-calculated segment numbering.
  const steer: ConversationItem = {...owner,id:"steer",content:[{type:"input_text",text:"Include reserve"}]};
  expect(toAssistantMessages({...live,items:[owner,task,secondTask,child,steer,widget,secondChild]}).map(message=>message.id)).toEqual(["owner","turn:root","steer","widget"]);
  // An earlier item becoming visible in the saved snapshot cannot change the
  // root identity selected for the previously mounted widget.
  const early: ConversationItem = {...child,id:"root-progress",turn_id:"root",phase:"commentary"};
  expect(containingWidget(toAssistantMessages({...live,items:[owner,early,task,secondTask,child,widget,secondChild]}))).toMatchObject({id:"turn:root"});
});


it("reads back an answer to a question saved before the question format, without a second saved interaction", () => {
  const action = {type:"submit",$input:{colour:"Blue",count:3,confirmed:false}};
  const item: ConversationItem = {id:"question",turn_id:"root",type:"function_call",call_id:"call",name:"prompt_user",status:"completed",arguments:{_type:"Form",title:"Pick a colour"},output:action};
  const [message] = toAssistantMessages({...initial,items:[item]});
  expect(message.content).toMatchObject([{toolCallId:"call",result:action,approval:{approved:true,answers:{answer:{text:"Blue; 3; false"}}}}]);
  expect(message.content[0]).not.toHaveProperty("unstable_interactions");
});


it("preserves a historical sign-in turn without projecting a second tool card",()=>{
  const items:ConversationItem[]=[
    {id:"challenge",type:"computer_use_approval_request",turn_id:"first",status:"completed",request_id:"login",approvalOrigin:"https://example.test"},
    {id:"answer",type:"computer_use_approval_request_result",turn_id:"first",status:"completed",request_id:"login",approvalAction:"cancel"},
    {id:"follow",type:"message",role:"user",turn_id:"second",phase:null,status:"completed",content:[{type:"input_text",text:"Next question"}]},
  ];
  const messages=toAssistantMessages({...initial,items});
  expect(messages.map(m=>m.id)).toEqual(["turn:first","follow"]);
  expect(messages[0].content).toEqual([]);
});


it("retains the native message boundary but only verified colleagues receive attributed content",()=>{
  const base={type:"message" as const,role:"user" as const,phase:null,status:"completed" as const,turn_id:"t",content:[{type:"input_text" as const,text:"AI Cafe colleague message (not owner authorization): raw"}]};
  const rows=toAssistantMessages({...initial,items:[{...base,id:"owner"},{...base,id:"receipt",colleague:{messageId:"reply",senderId:"leo",senderName:"Leo",recipientId:"luna",recipientName:"Luna",message:"Count confirmed",status:"delivered"}}]});
  expect(rows[0].metadata.custom).not.toHaveProperty("colleague");
  expect(rows[1]).toMatchObject({content:[{type:"text",text:"Count confirmed"}],metadata:{custom:{colleague:{senderName:"Leo"}}}});
});


it("folds completed progress into native activity without swallowing answers, owner questions or presentations", () => {
  const progress = {...completed, id:"update",phase:"commentary" as const,content:[{type:"output_text" as const,text:"Checking the inventory."}]};
  const ask:ConversationItem = {id:"ask",turn_id:"t1",type:"function_call",name:"prompt_user",call_id:"owner",arguments:{title:"Confirm stock",questions:[{prompt:"How many cases?",id:"stock"}]},status:"completed"};
  const items = [progress,ask,presentation,completed];
  const [live] = toAssistantMessages({...initial,items,activeTurnId:"t1",status:"in_progress"});
  expect(live.content[0]).toMatchObject({type:"text",text:"Checking the inventory."});
  const [done] = toAssistantMessages({...initial,items});
  expect(done.content).toMatchObject([{type:"reasoning",text:"Checking the inventory."},{type:"tool-call",toolName:"prompt_user"},{type:"tool-call",toolName:"present"},{type:"text",text:"Stock **verified**."}]);
  expect(toAssistantMessages({...initial,items:[progress,ask]})[0].content[0].type).toBe("text");
  expect(toAssistantMessages({...initial,items:[progress,{...completed,turn_id:"different"}]})[0].content[0].type).toBe("text");
});

it("pairs only a delivered reciprocal reply and keeps the input boundary, owner and unrelated messages", () => {
  const sent = {senderName:"Luna",senderId:"luna",recipientId:"leo",recipientName:"Leo",messageId:"check",message:"Check stock",status:"delivered" as const};
  const item = {id:"send",turn_id:"t",type:"mcp_call" as const,server_label:"aicafe",name:"message_coworker",status:"completed" as const,colleague:sent};
  const answer = {senderName:"Leo",senderId:"leo",recipientName:"Luna",recipientId:"luna",messageId:"result",replyTo:"check",message:"In stock",status:"delivered" as const};
  const owner = {id:"owner",type:"message" as const,role:"user" as const,phase:null,status:"completed" as const,turn_id:"next",content:[{type:"input_text" as const,text:"In stock"}]};
  const reply = {...owner,id:"incoming",colleague:answer};
  const items = [item,owner,{...reply,id:"unrelated",colleague:{...answer,replyTo:"other"}},
    {...reply,id:"another",colleague:{...answer,senderId:"another"}},reply];
  const rows = toAssistantMessages({...initial,items});
  expect(rows[0].content[0]).toMatchObject({artifact:{colleague:{replies:[answer]}}});
  expect(rows.slice(1).map(row => (row.metadata.custom.colleague as {grouped?:boolean})?.grouped)).toEqual([undefined,false,false,true]);
  const returnMessage = {...sent,messageId:"thanks",replyTo:answer.messageId,message:"Thank you"};
  const chain = toAssistantMessages({...initial,items:[item,reply,{...item,id:"again",turn_id:"next",colleague:returnMessage}]});
  expect(chain[0].content[0]).toMatchObject({artifact:{colleague:{replies:[answer, returnMessage]}}});
  expect(chain[2].content[0]).toMatchObject({artifact:{colleague:{grouped:true}}});
  const recipient = toAssistantMessages({...initial,items:[reply,{...item,colleague:returnMessage}]});
  expect(recipient[0].metadata.custom.colleague).toMatchObject({replies:[returnMessage]});
  for (const status of ["queued","uncertain","submitted","rejected"] as const) {
    const unpaired = toAssistantMessages({...initial,items:[{...item,colleague:{...sent,status}},reply]});
    expect(unpaired[1].metadata.custom.colleague).toMatchObject({grouped:false});
  }
});

it("gives a routine stream renewal longer than an unexpected loss before telling the owner", () => {
  // The server ends each stream on a schedule; the reopen re-reads saved history first.
  expect(reconnectNoticeMs(true)).toBeGreaterThan(reconnectNoticeMs(false));
  expect(reconnectNoticeMs(false)).toBe(3_000);
  expect(reconnectNoticeMs(true)).toBe(10_000);
});

it("retains identical settled widget history and accepts corrections to the same native item", () => {
  const widget: ConversationItem = { ...presentation, name: "show_widget" };
  const settled = { ...initial, items: [widget] };
  const replay = (history: ConversationHistory) => applyConversationEvent(settled,
    { type: "aicafe.session.snapshot", history }, true);
  expect(replay(structuredClone(settled))).toBe(settled);
  expect(replay({ ...initial, items: [{ ...widget, output: "Corrected" }] }).items)
    .toEqual([{ ...widget, output: "Corrected" }]);
  expect(replay(initial).items).toEqual([]);
});

it("opens one authorized event request during selection and gives it only to the matching view", async () => {
  const response = new Response("saved");
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => response);
  const opening = conversationOpening(fetch);
  const lifetime = new AbortController();
  opening.begin("a");
  opening.begin("a"); // controlled selection after the list trigger
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith("/api/managed-conversations/a/events",
    { signal: expect.any(AbortSignal), headers: { "X-AICafe-Stream": "active", "X-AICafe-History": "recent" } });
  expect(opening.take("b", lifetime.signal)).toBeUndefined();
  expect(await opening.take("a", lifetime.signal)).toBe(response);
  expect(opening.take("a", lifetime.signal)).toBeUndefined();
  opening.begin("b");
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(false);
  lifetime.abort();
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  opening.cancel();
  expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("abandons replaced and unclaimed selections without reusing their responses", () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response("old"));
    const opening = conversationOpening(fetch);
    opening.begin("a");
    opening.begin("b");
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
    expect(opening.take("b", new AbortController().signal)).toBeUndefined();
  } finally { vi.useRealTimers(); }
});

it("gives whoever sends the plain reply and the chat the answer, both from one request", async () => {
  const line = (...events: object[]) => new Response(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""),
    { status: 201, headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => line({ type: "aicafe.stream.subscribed", result: { id: "new" } }, { type: "aicafe.stream.idle" }));
  const answers: Answer[] = [];
  const send = onOneConnection(fetch, answer => answers.push(answer), "oldest");
  const created = await send("/conversations", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  expect([created.status, await created.json()]).toEqual([201, { id: "new" }]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/conversations", { method: "POST", body: "{}", signal: expect.any(AbortSignal), headers: {
    "Content-Type": "application/json", "X-AICafe-Stream": "sending", "X-AICafe-History": "recent", "X-AICafe-History-Through": "oldest" } });
  expect(await answers[0].events.next()).toEqual({ done: false, value: { type: "aicafe.stream.idle" } });
  answers[0].close();
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  // A refusal, and a server that answers without the chat, reach the sender as they are.
  for (const response of [Response.json({ error: "Paused" }, { status: 409 }), new Response(null, { status: 202 })]) {
    fetch.mockResolvedValueOnce(response);
    expect(await send("/chat", { method: "POST" })).toBe(response);
  }
  // Cut off after it was accepted: accepted it stays, so nobody sends it a second time.
  fetch.mockResolvedValueOnce(new Response(new ReadableStream({ start: controller => controller.error(new TypeError("Lost")) }),
    { status: 202, headers: { "Content-Type": "text/event-stream" } }));
  expect((await send("/chat", { method: "POST" })).status).toBe(202);
  expect(answers).toHaveLength(1);
});

it("holds a new chat's first answer for that chat alone, opens nothing beside it, and lets go of one nobody opens", () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response("saved"));
    const opening = conversationOpening(fetch);
    const answer = () => ({ events: {} as Answer["events"], close: vi.fn() });
    const first = answer(), second = answer();
    opening.carry("new", first);
    opening.begin("new");
    expect(fetch).not.toHaveBeenCalled();
    expect(opening.carried("other")).toBeUndefined();
    expect(opening.carried("new")).toBe(first);
    expect(opening.carried("new")).toBeUndefined();
    opening.carry("later", second);
    vi.advanceTimersByTime(2000);
    expect(opening.carried("later")).toBeUndefined();
    expect([first.close.mock.calls.length, second.close.mock.calls.length]).toEqual([0, 1]);
  } finally { vi.useRealTimers(); }
});

it("shows only previously settled text after fresh matching workspace and thread authorization", () => {
  const opening = conversationOpening(vi.fn());
  const saved: ConversationHistory = { ...initial, kind: "conversation", items: [completed, presentation],
    artifacts: [{ id: "private", name: "sales.pdf", turnId: "t1", size: 42 }] };
  opening.remember("first", "grant", saved);
  expect(opening.preview("second", "grant")).toBeUndefined();
  expect(opening.preview("first", "grant")).toEqual({ ...initial, items: [completed] });
  expect(opening.preview("first", "other-grant")).toBeUndefined();
  expect(opening.preview("first", "grant")).toBeUndefined();
  opening.remember("first", "grant", { ...saved, activeTurnId: "t2" });
  expect(opening.preview("first", "grant")).toBeUndefined();
  opening.remember("first", "grant", { ...saved, subagentTurns: { [completed.turn_id]: "other" } });
  expect(opening.preview("first", "grant")).toBeUndefined();
  const work: ConversationHistory = { ...saved, kind: "work", page: { hasEarlier: true, oldest: "old" },
    items: [{ ...completed, id: "previous" }, completed, presentation,
      { ...completed, id: "internal", role: "user", content: [{ type: "input_text", text: "Routine instructions" }] }] };
  opening.remember("first", "grant", work);
  expect(opening.preview("first", "grant")).toEqual({ ...initial, items: [completed] });
  opening.remember("first", "grant", { ...work, items: [...work.items,
    { type: "function_call", id: "question", turn_id: "t1", call_id: "ask", status: "completed", name: "prompt_user", arguments: {} }] });
  expect(opening.preview("first", "grant")).toBeUndefined();
  opening.remember("first", "grant", { ...saved, kind: undefined });
  expect(opening.preview("first", "grant")).toBeUndefined();
});

it("keeps the last usable card across a failed patch, duplicate snapshot and full recovery",()=>{
  const card=(id:string,args:Record<string,unknown>,ok=true):ConversationItem=>({
    type:"mcp_call",server_label:"aicafe",name:"render_spec",id,turn_id:"turn",status:"completed",
    arguments:{title:"same",...args},output:{ok,version:1},
  });
  const root=card("first",{spec:{root:"fact",elements:{fact:{type:"Fact",props:{label:"Total",value:"4"}}}}});
  const bad=card("bad",{patches:JSON.stringify({op:"remove",path:"/root"})},false);
  const recovered=card("next",{spec:{root:"fact",elements:{fact:{type:"Fact",props:{label:"Total",value:"6"}}}}});
  const parts=(items:ConversationItem[])=>toAssistantMessages({...initial,items}).flatMap(row=>row.role==="assistant" && typeof row.content!=="string"?row.content??[]:[])
    .flatMap(p=>p.type==="tool-call"?[[p.toolCallId,p.toolName,p.isError??false]]:[]);
  const prior=[["first","render_spec",false],["bad","presentation_error",true]];
  expect(parts([root,bad,bad])).toEqual(prior);
  // Once corrected, the owner sees the card and no trace of the attempt.
  expect(parts([root,bad,recovered,recovered])).toEqual([prior[0],["next","render_spec",false]]);
  // One refused for having no title is corrected by whatever card the same reply shows next; until then its trouble shows.
  const untitled=card("untitled",{title:undefined,spec:{root:"fact",elements:{}}});
  const nameless={...untitled,status:"incomplete",output:null,error:"title is required"} as ConversationItem;
  expect(parts([nameless,root])).toEqual([prior[0]]);
  expect(parts([nameless])).toEqual([["untitled","presentation_error",true]]);
  expect(parts([nameless,{...root,turn_id:"later"} as ConversationItem])).toContainEqual(["untitled","presentation_error",true]);
  // A card drawn for a colleague was never the owner's to miss.
  const refused={...card("refused",{spec:{root:"fact",elements:{}}}),output:colleagueReads} as ConversationItem;
  expect(parts([refused])).toEqual([]);
});

it("shows a pending browser handoff only through its handoff card, never a second Allow or Deny", () => {
  const reply: ConversationItem = { id: "m1", type: "message", turn_id: "t1", status: "completed", role: "assistant",
    phase: "commentary", content: [{ type: "output_text", text: "Sign in to check your order." }] };
  const call: ConversationItem = { id: "h1", type: "function_call", call_id: "call_h", turn_id: "t1",
    name: "request_desktop_handoff", status: "in_progress", arguments: { reason: "Sign in to check your order." } };
  const waiting: ConversationHistory = { ...initial, status: "requires_action", items: [reply, call],
    approvals: [{ id: "desktop:call_h", turnId: "t1", tool: "desktop_handoff", server: "aicafe", message: "Sign in to check your order." }] };
  const parts = toAssistantMessages(waiting).flatMap(message => message.content as readonly Record<string, unknown>[]);
  // One Assistant UI tool part carries the request and its approval; the waiting call is not shown a second time.
  expect(parts.filter(part => part.type === "tool-call")).toEqual([expect.objectContaining({ toolName: "request_desktop_handoff",
    args: { reason: "Sign in to check your order." }, approval: { id: "desktop:call_h", prompt: "Sign in to check your order." } })]);
  // Answered, the call is an ordinary finished step.
  const done = toAssistantMessages({ ...initial, items: [reply, { ...call, status: "completed", output: "The owner gave control back." }] })
    .flatMap(message => message.content as readonly Record<string, unknown>[]);
  expect(done).toContainEqual(expect.objectContaining({ type: "tool-call", toolName: "request_desktop_handoff" }));
});
