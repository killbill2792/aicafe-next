import { sharedImage } from "../integration/vercel-desktop";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { AccessError, Workforce } from "./workforce";
import { authorized } from "./http";
import { answerDecidedPlan, prepareExistingCatalog, conversationHistory, openRequestsFromTail, projectColleagueMessages, managedConversationRequest } from "./conversations";
import { conversationPreview, handoverTurns, sourceInterrupted, standingHandover, workFindingTitle, type ConversationItem } from "./conversation-contract";
import { actionId } from "./owner-actions";

vi.mock("./http", async (load) => ({
  ...await load<typeof import("./http")>(),
  authorized: vi.fn(),
}));

it.each([
  ["a new turn", "membership"], ["an idle refresh", "membership"],
  ["a new turn", "employee removal"], ["an idle refresh", "employee removal"],
])("stops an event stream after %s checks %s", async (boundary, authority) => {
  const session = { id: "native-session", status: "idle", environment: { type: "none" } };
  const owner = { businessId: "fixture-business", userId: "fixture-owner" };
  const employee = { id: "fixture-employee" };
  let allowNewTurn: () => void = () => {};
  const waitForNewTurn = new Promise<void>((resolve) => { allowNewTurn = resolve; });
  let revoked = false;
  const workforce = {
    readConversation: async (_owner: unknown, _id: string, read: (session: unknown, employee: unknown) => unknown) => read(session, employee),
    withEmployeeRead: async (_owner: unknown, _employeeId: string, read: () => unknown) => read(),
    withEmployeeEvidence: async (_owner: unknown, _employeeId: string, read: (employee: unknown, readPeer: () => Promise<undefined>) => Promise<unknown>, emit?: (value: unknown) => void) => { const value = await read(employee, async () => undefined); emit?.(value); return value; },
    employee: async () => {
      if (revoked && authority === "employee removal") throw new AccessError(404, "Employee unavailable.");
      return employee;
    },
    agents: {
      async *subscribe() {
        await waitForNewTurn;
        yield { type: "agent.session.turn.in_progress", turn_id: "new-work", turn: { subagent_id: null } };
        yield { type: "agent.session.turn.output_text.delta", turn_id: "new-work", item_id: "reply", content_index: 0, delta: "Private forecast" };
      },
      session: async () => session,
      async *items() {},
      async *turns() {},
    },
  } as unknown as Awaited<ReturnType<typeof authorized>>["workforce"];
  vi.mocked(authorized).mockImplementation(async () => {
    if (revoked && authority === "membership") throw new AccessError(403, "Membership revoked.");
    return { owner, workforce } as Awaited<ReturnType<typeof authorized>>;
  });

  vi.useFakeTimers();
  const response = await managedConversationRequest(new Request("https://example.test/events"), [session.id, "events"]);
  const reader = response.body!.getReader();
  const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
  try {
    expect(decode((await reader.read()).value)).toContain("aicafe.session.snapshot");
    revoked = true;
    if (boundary === "a new turn") allowNewTurn();
    else await vi.advanceTimersByTimeAsync(30_000);
    const event = Promise.race([
      reader.read(),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1_000)),
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(decode((await event)?.value)).toContain("aicafe.stream.access_revoked");
    expect(await reader.read()).toMatchObject({ done: true });
  } finally {
    allowNewTurn();
    await reader.cancel();
    vi.useRealTimers();
  }
});

it.each([
  { name: "unchanged", saved: "Repeated fragment", final: "Repeated fragment and more", partDone: false },
  { name: "extension", saved: "Repeated fragment and new text", final: "Repeated fragment and more", partDone: false },
  { name: "shorter", saved: "Repeated", final: "Repeated", partDone: true },
  { name: "correction", saved: "Corrected fragment", final: "Corrected", partDone: false },
  { name: "empty", saved: "", final: "", partDone: true },
])("recovers partial output with native saved progress $name", async ({ saved, final, partDone }) => {
  const session = { id: "partial", status: "idle", environment: { type: "none" } };
  const owner = { businessId: "fixture-business", userId: "fixture-owner" };
  const employee = { id: "fixture-employee" };
  const turn_id = "turn";
  const textEvent = (id: string, delta: string) => ({
    type: "agent.session.turn.output_text.delta", turn_id, item_id: id, content_index: 0, delta,
  });
  const workforce = {
    readConversation: async (_owner: unknown, _id: string, read: (session: unknown, employee: unknown) => unknown) => read(session, employee),
    withEmployeeRead: async (_owner: unknown, _id: string, read: () => unknown) => read(),
    withEmployeeEvidence: async (_owner: unknown, _employeeId: string, read: (employee: unknown, readPeer: () => Promise<undefined>) => Promise<unknown>, emit?: (value: unknown) => void) => { const value = await read(employee, async () => undefined); emit?.(value); return value; },
    agents: {
      async *subscribe() {
        yield textEvent("existing", "Repeated fragment");
        yield textEvent("new", "First new fragment");
        if (partDone) {
          yield { type: "agent.session.turn.content_part.done", turn_id, item_id: "existing", content_index: 0, part: { type: "output_text", text: final } };
        } else {
          yield { type: "agent.session.turn.output_text.done", turn_id, item_id: "existing", content_index: 0, text: final };
        }
      },
      session: async () => session,
      async *turns() {},
      async *items(_id: string, _signal?: AbortSignal, order?: "asc" | "desc") {
        yield { id: "existing", type: "message", role: "assistant", turn_id, status: "in_progress",
          content: [{ type: "output_text", text: order === "desc" ? saved : "Repeated fragment" }] };
      },
    },
  } as unknown as Awaited<ReturnType<typeof authorized>>["workforce"];
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  const response = await managedConversationRequest(new Request("https://example.test/events"), [session.id, "events"]);
  const frames = (await response.text()).trim().split("\n\n").map((data) => JSON.parse(data.slice(6)));
  const changed = saved !== "Repeated fragment";
  expect(frames.map(({ type }) => type)).toEqual([
    "aicafe.session.snapshot", ...(changed ? ["aicafe.session.saved_text"] : []),
    "agent.session.turn.output_text.delta", "agent.session.turn.output_text.done",
  ]);
  if (changed) expect(frames[1]).toMatchObject({ item_id: "existing", turn_id, content_index: 0, text: saved });
  expect(frames.at(-2)).toMatchObject({ item_id: "new", text: "First new fragment" });
  expect(frames.at(-1)).toMatchObject({ item_id: "existing", turn_id, content_index: 0, text: final });
});

it("uses the saved and live root turn outcome when the native session is idle", async () => {
  const session = { id: "outcome", status: "idle", environment: { type: "none" } };
  const owner = { businessId: "fixture-business", userId: "fixture-owner" };
  const employee = { id: "fixture-employee" };
  const child = { id: "subagent", status: "completed", subagent_id: "helper" };
  const root = { id: "root", status: "failed", subagent_id: null, error: { code: "future_provider_code", message: "Provider error detail" } };
  const workforce = {
    readConversation: async (_owner: unknown, _id: string, read: (session: unknown, employee: unknown) => unknown) => read(session, employee),
    withEmployeeRead: async (_owner: unknown, _id: string, read: () => unknown) => read(),
    withEmployeeEvidence: async (_owner: unknown, _employeeId: string, read: (employee: unknown, readPeer: () => Promise<undefined>) => Promise<unknown>, emit?: (value: unknown) => void) => { const value = await read(employee, async () => undefined); emit?.(value); return value; },
    agents: {
      async *subscribe() {
        yield { type: "agent.session.turn.completed", turn: child };
        yield { type: "agent.session.requires_action", session: { required_actions: [
          { type: "mcp_approval_request", request_id: "request", turn_id: "root", request: {
            name: "query_business", server_label: "aicafe", message: "Approve the query?", arguments: '{"sql":"select 1"}',
          } },
        ] } };
        yield { type: "agent.session.turn.failed", turn: root };
      },
      session: async () => session,
      async *items() {},
      async *turns() { yield child; yield root; },
    },
  } as unknown as Awaited<ReturnType<typeof authorized>>["workforce"];
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  const response = await managedConversationRequest(new Request("https://example.test/events"), [session.id, "events"]);
  const frames = (await response.text()).trim().split("\n\n").map((data) => JSON.parse(data.slice(6)));
  expect(frames).toEqual([
    { type: "aicafe.session.snapshot", history: { status: "idle", subagentTurns: {subagent:"helper"}, latestTurn: { id: "root", status: "failed", error: { code: "future_provider_code", message: "Provider error detail" } }, items: [], artifacts: [], approvals: [], unsupportedActions: 0 } },
    { type: "agent.session.turn.completed", turn: {id:"subagent",status:"completed"}, subagent_id:"helper" },
    { type: "agent.session.requires_action", approvals: [{ id: "request", turnId: "root", tool: "query_business",
      server: "aicafe", message: "Approve the query?", arguments: { sql: "select 1" } }], unsupportedActions: 0 },
    { type: "agent.session.turn.failed", turn: { id: "root", status: "failed", error: { code: "future_provider_code", message: "Provider error detail" } } },
  ]);
});

it.each([
  ["in_progress", [], "in_progress", "root"],
  ["waiting", [{ type: "function_call", name: "prompt_user", call_id: "question", turn_id: "root" }], "requires_action", "root"],
  ["completed", [], "idle", undefined],
] as const)("recovers a %s root turn when the native session reports idle", async (turnStatus, requiredActions, status, activeTurnId) => {
  const workforce = { agents: {
    session: async () => ({ status: "idle", environment: { type: "none" }, required_actions: requiredActions }),
    async *items() {},
    async *turns() { yield { id: "root", status: turnStatus, subagent_id: null }; },
  } } as unknown as Parameters<typeof conversationHistory>[0];
  const history = await conversationHistory(workforce, "native");
  expect(history).toMatchObject({ status, activeTurnId, latestTurn: { id: "root", status: turnStatus } });
});

it("reads the saved session and its items together, so a reconnect waits on one provider round trip, not two", async () => {
  let release: () => void = () => {};
  const sessionRead = new Promise<void>((resolve) => { release = resolve; });
  const started: string[] = [];
  const workforce = { agents: {
    session: async () => { started.push("session"); await sessionRead; return { id: "s", status: "idle", environment: { type: "none" } }; },
    async *items() { started.push("items"); yield { type: "message", id: "m", role: "assistant", turn_id: "t", phase: "final_answer", status: "completed", content: [{ type: "output_text", text: "Saved" }] }; },
    async *turns() {},
  } } as unknown as Parameters<typeof conversationHistory>[0];
  const pending = conversationHistory(workforce, "s");
  // The items read starts while the session read is still outstanding.
  await vi.waitFor(() => expect(new Set(started)).toEqual(new Set(["items", "session"])));
  release();
  expect((await pending).items).toMatchObject([{ id: "m", type: "message" }]);
});

it("still reports a failed session read when the saved items read also fails", async () => {
  const workforce = { agents: {
    session: async () => { throw new AccessError(404, "gone"); },
    async *items() { throw new Error("items failed"); },
    async *turns() {},
  } } as unknown as Parameters<typeof conversationHistory>[0];
  await expect(conversationHistory(workforce, "s")).rejects.toMatchObject({ status: 404 });
});

it("maps generative UI calls by native call ID, answering a prompt only with its native result", async () => {
  const tree = { _type: "Card", title: "Saturday", children: [{ _type: "Fact", label: "Staff", value: "4" }] };
  const question = { _type: "Card", title: "Close early?", asForm: true, children: [{ _type: "Button", label: "Yes", _action: { type: "answer" } }] };
  const prompt = (callId: string) => ({ type: "function_call", id: "item-" + callId, call_id: callId, turn_id: "turn", name: "prompt_user", status: "completed", arguments: JSON.stringify(question) });
  const workforce = {
    agents: {
      session: async () => ({ id: "s", status: "idle", environment: { type: "none" } }),
      async *items() {
        yield { type: "mcp_call", id: "shown", turn_id: "turn", server_label: "aicafe", name: "present", status: "completed", arguments: JSON.stringify(tree), output: "Shown to the owner." };
        yield prompt("answered");
        yield prompt("open");
        // An async answer given after the call's turn ended is recorded in the turn it starts (OpenAI's turn_id).
        yield { type: "function_call_output", id: "out", call_id: "answered", turn_id: "later-turn", status: "completed", error: null, output: JSON.stringify({ type: "answer", label: "Yes" }) };
        yield { type: "mcp_call", id: "legacy", turn_id: "turn", server_label: "aicafe", name: "present", status: "completed",
          arguments: JSON.stringify({ component: "choice", props: { question: "Approve?" }, fallback: "Approve the order?" }), output: "{}" };
      },
      async *turns() {},
    },
  } as unknown as Parameters<typeof conversationHistory>[0];
  const history = await conversationHistory(workforce, "s");
  expect(history.items).toEqual([
    { type: "mcp_call", id: "shown", turn_id: "turn", name: "present", server_label: "aicafe",
      arguments: tree, status: "completed", failed: false, output: "Shown to the owner." },
    { type: "function_call", id: "item-answered", call_id: "answered", turn_id: "turn", name: "prompt_user", arguments: question, status: "completed", failed: false, output: { type: "answer", label: "Yes" },
      answer_turn_id: "later-turn" },
    { type: "function_call", id: "item-open", call_id: "open", turn_id: "turn", name: "prompt_user", arguments: question, status: "completed" },
    { type: "message", id: "legacy", role: "assistant", turn_id: "turn", phase: "final_answer", status: "completed", content: [{ type: "output_text", text: "Approve the order?" }] },
  ]);
});

it("accepts an open owner request after its turn ends, refuses one the owner superseded, and recovers its result", async () => {
  const session = { id: "native-session", status: "idle", metadata: { kind: "conversation" }, environment: { type: "none" }, agent: { tools: [{ type: "function", name: "prompt_user", async: true }] }, required_actions: [] as unknown[] };
  const turn = { id: "native-turn", status: "in_progress", subagent_id: null };
  const owner = { businessId: "fixture-business", userId: "fixture-owner" };
  const employee = { id: "fixture-employee", state: "active" };
  const prompt = { type: "function_call", id: "item", call_id: "prompt", turn_id: turn.id, name: "prompt_user",
    status: "completed", arguments: { _type: "Button", label: "Tuesday" } };
  const unrelated = { ...prompt, id: "private-item", call_id: "private", name: "private_function" };
  const answer = { type: "answer", label: "Tuesday" };
  const result = { type: "function_call_output", id: "result", call_id: prompt.call_id, turn_id: turn.id,
    status: "completed", output: JSON.stringify(answer) };
  // A result for no visible call never reaches the owner; a result answers its call by call ID only.
  const saved: unknown[] = [prompt, unrelated, { ...result, call_id: "stray", turn_id: "other-turn", output: "private payload" }];
  const settleOwnerQuestion = vi.fn(async () => {});
  const ownerQuestionHeld = vi.fn(async () => false);
  const submitToolResult = vi.fn(async () => {
    saved.push(result);
  });
  let itemReads = 0;
  const workforce = {
    conversation: async () => ({ session, employee }),
    readConversation: async (_owner: unknown, _id: string, read: (session: unknown, employee: unknown) => unknown) => read(session, employee),
    withEmployeeRead: async (_owner: unknown, _employeeId: string, read: () => unknown) => read(),
    withEmployeeEvidence: async (_owner: unknown, _employeeId: string, read: (employee: unknown, readPeer: () => Promise<undefined>) => Promise<unknown>, emit?: (value: unknown) => void) => { const value = await read(employee, async () => undefined); emit?.(value); return value; },
    agents: {
      session: async () => session,
      async *items(_id: string, _signal?: AbortSignal, order?: string) { itemReads++; yield* order === "desc" ? [...saved].reverse() : saved; },
      async *turns() { yield turn; },
      async *subscribe() {
        yield { type: "agent.session.turn.item.done", item: prompt };
      },
    },
    submitToolResult,
    recordChoice: vi.fn(async () => []),
    plansUnderWay: async () => undefined,
    settleOwnerQuestion,
    ownerQuestionHeld,
    ownerQuestionSettled: async () => false,
    questionCopies: async () => [],
  } as unknown as Parameters<typeof conversationHistory>[0];
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);

  const response = await managedConversationRequest(new Request("https://example.test/events"), [session.id, "events"]);
  const frames = (await response.text()).trim().split("\n\n").map((frame) => JSON.parse(frame.slice(6)));
  expect(frames).toMatchObject([
    { history: { items: [
      { type: "function_call", id: prompt.id, call_id: prompt.call_id },
      { type: "function_call", id: unrelated.id, call_id: unrelated.call_id, name: unrelated.name },
    ] } },
  ]);
  expect(JSON.stringify(frames)).not.toContain("private payload");

  const send = (callId: string, output: unknown = answer) => managedConversationRequest(new Request("https://example.test/tool-results", {
    method: "POST", body: JSON.stringify({ callId, turnId: turn.id, output }),
  }), [session.id, "tool-results"]);
  expect((await send(unrelated.call_id)).status).toBe(409);
  const ownerReply = { type: "message", id: "owner-reply", role: "user", turn_id: "later", status: "completed", content: [{ type: "input_text", text: "Use Wednesday instead" }] };
  saved.push(ownerReply);
  expect((await send(prompt.call_id)).status).toBe(409);
  saved.pop();
  turn.status = "completed";
  // A held question (the team already asked the owner) is never answered: that would start the run the hold avoids.
  ownerQuestionHeld.mockResolvedValueOnce(true);
  expect((await send(prompt.call_id)).status).toBe(409);
  expect(submitToolResult).not.toHaveBeenCalled();
  expect((await send(prompt.call_id)).status).toBe(202);
  expect(submitToolResult).toHaveBeenCalledExactlyOnceWith(owner, employee.id, session.id, {
    callId: prompt.call_id, turnId: turn.id, output: JSON.stringify(answer),
  });
  // The answer settles the question on the owner's account, so its other copies stop waiting on every device.
  expect(settleOwnerQuestion).toHaveBeenCalledExactlyOnceWith(owner, employee.id, session.id, expect.objectContaining({ call_id: prompt.call_id }), answer);
  // The confirmation was lost, so the app sends the same answer again: it is confirmed and what follows from it completed,
  // without giving it to the employee twice. Another answer is refused.
  expect((await send(prompt.call_id)).status).toBe(202);
  expect(submitToolResult).toHaveBeenCalledTimes(1);
  expect(settleOwnerQuestion).toHaveBeenCalledTimes(2);
  expect((await send(prompt.call_id, { answers: {} })).status).toBe(409);
  expect(settleOwnerQuestion).toHaveBeenCalledTimes(2);
  expect((await conversationHistory(workforce, session.id)).items).toMatchObject([
    { type: "function_call", id: prompt.id, call_id: prompt.call_id, output: answer },
    { type: "function_call", id: unrelated.id, call_id: unrelated.call_id },
  ]);
});

it("takes an answer given while the employee is still writing, once, and passes it to the others who asked the same", async () => {
  const live = { id: "live", status: "in_progress", subagent_id: null }, owner = { businessId: "biz", userId: "owner" };
  const question = { questions: [{ id: "tea", prompt: "Do you like tea?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] }] };
  const copy = (id: string) => ({ type: "function_call", id: "item-" + id, call_id: id, turn_id: "past", name: "prompt_user", status: "completed", arguments: { questions: [{ id: "drink", prompt: "Is tea fine for you?", options: [{ id: "fine", label: "Tea is fine" }, { id: "coffee", label: "Coffee instead" }] }] } });
  // Saved history has nothing of the running turn until it ends.
  const saved: Record<string, unknown[]> = { chat: [], peer: [copy("reached")], gone: [], older: [] };
  // This answer also decides a plan that another chat asked about in its earlier wording.
  const plan = "11111111-1111-4111-8111-111111111111";
  saved.older = [{ ...copy("earlier"), arguments: { questions: [{ id: "try", prompt: "Try it?", options: [{ id: "yes", label: "Yes", proposal: { id: plan, revision: 1 } }, { id: "no", label: "No", proposal: { id: plan, revision: 1, accept: false } }] }] } }];
  const decided = { id: plan, revision: 4, author: "owner", contributor_id: "of-chat", evidence: { basis: [], choice: { accepted: true, response: "", receipt: "r", proposal: { id: plan, revision: 3 } } } };
  const settled = new Set<string>(), submitToolResult = vi.fn(async () => {}), recordChoice = vi.fn(async (_owner: unknown, _employee: string, session: string): Promise<unknown[]> => session === "chat" ? [decided] : []), separateQuestion = vi.fn(async () => {});
  const workforce = {
    conversation: async (_: unknown, id: string) => ({ session: { id, status: "in_progress" }, employee: { id: "of-" + id, state: "active" } }),
    agents: { session: async () => ({ status: "idle", environment: { type: "none" }, metadata: { kind: "conversation" }, agent: { tools: [] } }),
      async *items(id: string) { yield* saved[id]; }, async *turns(id: string) { if (id === "chat") yield live; },
      async *subscribe() { yield { type: "agent.session.turn.item.done", item: { type: "function_call", id: "item-asked", call_id: "asked", turn_id: "live", name: "prompt_user", status: "completed", arguments: JSON.stringify(question) } }; } },
    employee: async () => ({}), withEmployeeRead: async (_: unknown, _id: string, read: () => unknown) => read(),
    withEmployeeEvidence: async (_: unknown, _id: string, read: () => Promise<unknown>, emit: (value: unknown) => void) => { const value = await read(); emit(value); return value; },
    readConversation: async (_: unknown, id: string, read: (...args: unknown[]) => unknown) => read({ id, status: "in_progress" }, { id: "of-" + id }),
    ownerQuestionHeld: async () => false, submitToolResult, recordChoice, plansUnderWay: async () => undefined, separateQuestion,
    sealQuestion: Workforce.prototype.sealQuestion, sealedQuestion: Workforce.prototype.sealedQuestion, questionSignature: Workforce.prototype["questionSignature"], grantSecret: "secret",
    ownerQuestionSettled: async (_: unknown, _employee: string, _session: string, call: string) => settled.has(call),
    settleOwnerQuestion: async (_: unknown, _employee: string, _session: string, asked: { call_id: string }) => { settled.add(asked.call_id); },
    withOwnerRead: async (_: unknown, read: () => unknown) => read(), store: { askingSessions: async () => ["chat", "older"] }, cafeZone: async () => "UTC",
    questionCopies: async (_: unknown, id: string) => id !== "chat" ? [] : [{ employeeId: "of-peer", sessionId: "peer", callId: "reached" }, { employeeId: "of-gone", sessionId: "gone", callId: "missing" }],
  };
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as unknown as Awaited<ReturnType<typeof authorized>>);
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const send = (body: object) => managedConversationRequest(new Request("https://example.test/tool-results", { method: "POST",
    body: JSON.stringify({ callId: "asked", turnId: "live", output: { answers: { tea: { optionIds: ["yes"] } } }, ...body }) }), ["chat", "tool-results"]);
  // What was asked comes only from this server's own seal. A question the browser words itself, or a seal for another call,
  // conversation, turn or person, or one that was changed, decides nothing.
  const seal = (session = "chat", call_id = "asked", turn_id = "live", person = owner) => workforce.sealQuestion(person as never, session, { call_id, turn_id, arguments: question });
  // The live stream gives the question to the browser with its seal.
  const stream = await (await managedConversationRequest(new Request("https://example.test/events"), ["chat", "events"])).text();
  const { asked } = stream.split("\n\n").flatMap(line => line.startsWith("data: ") ? [JSON.parse(line.slice(6))] : []).find(event => event.item?.call_id === "asked").item;
  for (const refused of [{}, { question }, { asked: JSON.stringify(question) }, { asked: asked.slice(1) }, { asked, turnId: "other" }, { asked, callId: "made-up" },
    { asked: seal("peer") }, { asked: seal("chat", "made-up") }, { asked: seal("chat", "asked", "live", { businessId: "biz", userId: "someone" }) }]) expect((await send(refused)).status).toBe(409);
  expect(recordChoice).not.toHaveBeenCalled();
  expect((await send({ asked })).status).toBe(202);
  expect(recordChoice).toHaveBeenCalledWith(owner, "of-chat", "chat", expect.objectContaining({ call_id: "asked", arguments: question }), expect.anything(), expect.any(Function));
  // Until the turn is saved nobody can tell whether a repeat is the same answer, so the app keeps it and asks again.
  expect((await send({ asked })).status).toBe(503);
  await vi.waitFor(() => expect(separateQuestion).toHaveBeenCalledExactlyOnceWith(owner, "gone", "missing"));
  await vi.waitFor(() => expect(settled.size).toBe(3));
  // A colleague who offered other choices gets the question that was answered and the owner's words, never a choice of its own ticked.
  // The chat that decided is not told again.
  expect(recordChoice.mock.calls.map(([, , session]) => session)).toEqual(["chat", "older"]);
  expect(submitToolResult.mock.calls).toHaveLength(3);
  expect(submitToolResult.mock.calls).toEqual(expect.arrayContaining([
    [owner, "of-older", "older", { callId: "earlier", turnId: "past", output: JSON.stringify({ answers: { try: { text: "Approved in another chat." } } }) }],
    [owner, "of-chat", "chat", { callId: "asked", turnId: "live", output: JSON.stringify({ answers: { tea: { optionIds: ["yes"] } } }) }],
    [owner, "of-peer", "peer", { callId: "reached", turnId: "past", output: JSON.stringify({ answers: { drink: { text: 'Asked "Do you like tea?", the owner said: Yes' } } }) }]]));
  expect([...settled].sort()).toEqual(["asked", "earlier", "reached"]);
  warned.mockRestore();
});

it("answers the chat question about a plan the owner already decided in Work, and no other question", async () => {
  const plan = "11111111-1111-4111-8111-111111111111", other = "22222222-2222-4222-8222-222222222222";
  const ask = (call_id: string, ...proposals: ({ id: string; revision: number } | undefined)[]) => ({ type: "function_call", id: "item-" + call_id, call_id, turn_id: "turn", name: "prompt_user", status: "completed",
    arguments: { questions: proposals.map((proposal, i) => ({ id: "q" + i, prompt: "Try it?", options: [{ id: "yes", label: "Yes", ...(proposal && { proposal }) }] })) } });
  // One question can offer several plans, or let the owner pick more than one. Deciding one plan does not answer it.
  const choices = (call_id: string, multiple: boolean, ...plans: string[]) => ({ ...ask(call_id), arguments: { questions: [{ id: "q0", prompt: "Which?", multiple, options: [...plans.map(id => ({ id, label: id, proposal: { id, revision: 2 } })), { id: "no", label: "Neither" }] }] } });
  const items: Record<string, unknown[]> = {
    gone: [], broken: [ask("unread", { id: plan, revision: 2 })],
    // The last chat asked before the plan was reworded.
    before: [ask("reworded", { id: plan, revision: 1 })],
    chat: [ask("later", { id: plan, revision: 4 }), ask("same", { id: plan, revision: 2 }), ask("another", { id: other, revision: 1 }), ask("held", { id: plan, revision: 2 }), ask("mixed", { id: plan, revision: 2 }, undefined),
      choices("either", false, plan, other), choices("both", true, plan, other), choices("several", true, plan)],
  };
  const submitToolResult = vi.fn(async () => {}), settleOwnerQuestion = vi.fn(async () => {}), recordChoice = vi.fn(async (): Promise<unknown[]> => []);
  let state = "active";
  const workforce = {
    agents: { session: async () => ({ status: "idle", environment: { type: "none" }, metadata: { kind: "work" } }), async *turns() {}, async *items(id: string) { if (id === "broken") throw Error("offline"); yield* items[id]; } },
    withOwnerRead: async (_: unknown, read: (c: unknown) => unknown) => read({}),
    store: { askingSessions: async (_: unknown, employee: string) => employee === "alex" ? ["broken", "chat"] : [] }, cafeZone: async () => "UTC",
    conversation: async (_: unknown, id: string) => ({ session: { id }, employee: { id: "alex", state } }),
    ownerQuestionHeld: async (_: unknown, _employee: string, _session: string, call: string) => call === "held",
    questionCopies: async () => [],
    submitToolResult, settleOwnerQuestion, recordChoice, plansUnderWay: async () => undefined,
  } as unknown as Parameters<typeof answerDecidedPlan>[0];
  const owner = { businessId: "biz", userId: "owner" } as Parameters<typeof answerDecidedPlan>[1];
  // The app added the plan's measure after the question was asked, so the owner decided revision 3 of the plan asked about.
  const review = { employeeId: "alex", metric: "teas sold", unit: "teas", method: "Count them.", target: 5, direction: "at_least", due: 1, of: 2, period: { from: "2026-12-28", through: "2026-12-30" } };
  const decided = (accepted: boolean) => ({ id: plan, revision: 4, author: "owner", contributor_id: "alex", evidence: { basis: [], review, choice: { accepted, response: "", receipt: "r", proposal: { id: plan, revision: 3 } } } }) as unknown as Parameters<typeof answerDecidedPlan>[2];
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  await answerDecidedPlan(workforce, owner, decided(true));
  // Neither a conversation that cannot be read nor a held copy, which must start no run, keeps the question open.
  expect(warned.mock.calls.map(([, detail]) => (detail as { session: string }).session)).toEqual(["broken", "chat"]);
  expect(submitToolResult).toHaveBeenCalledExactlyOnceWith(owner, "alex", "chat", { callId: "same", turnId: "turn",
    output: JSON.stringify({ answers: { q0: { text: "Approved in Work. Whoever carries it out has been told.\nGoal: Teas sold: at least 5, from Mon, Dec 28 to Wed, Dec 30" } } }) });
  expect(settleOwnerQuestion).toHaveBeenCalledExactlyOnceWith(owner, "alex", "chat", expect.objectContaining({ call_id: "same" }));
  submitToolResult.mockClear();
  await answerDecidedPlan(workforce, owner, decided(false));
  expect(submitToolResult).toHaveBeenCalledExactlyOnceWith(owner, "alex", "chat", expect.objectContaining({ output: JSON.stringify({ answers: { q0: { text: "Declined in Work." } } }) }));
  // Beside another choice, a yes answers the question. A no leaves that choice to the owner.
  submitToolResult.mockClear(); items.chat = [choices("instead", false, plan)];
  await answerDecidedPlan(workforce, owner, decided(false));
  expect(submitToolResult).not.toHaveBeenCalled();
  await answerDecidedPlan(workforce, owner, decided(true));
  expect(submitToolResult).toHaveBeenCalledExactlyOnceWith(owner, "alex", "chat", expect.objectContaining({ callId: "instead" }));
  submitToolResult.mockClear(); recordChoice.mockClear(); state = "paused";
  await answerDecidedPlan(workforce, owner, decided(true));
  expect([submitToolResult, recordChoice].map(spy => spy.mock.calls.length)).toEqual([0, 0]);
  warned.mockRestore();
});

it("preserves native execution items and keeps provider-only fields private", async () => {
  const item = { id: "step", turn_id: "turn", status: "completed" };
  const workforce = {
    agents: {
      session: async () => ({ status: "idle", environment: { type: "none" } }),
      async *turns() {},
      async *items() {
        yield { ...item, type: "reasoning", summary: [{ type: "summary_text", text: "Compared stock levels." }] };
        yield { ...item, id: "search", type: "web_search_call", action: { type: "search", query: "private context" } };
        yield { ...item, id: "db", type: "mcp_call", server_label: "aicafe", name: "query_business",
          arguments: '{"sql":"select count(*) from orders"}',
          output: { _meta: null, content: [{ type: "text", text: '[{"count":4}]' }], structuredContent: null } };
        // The Agents API stores absent optional result fields as null.
        yield { ...item, id: "card", type: "mcp_call", server_label: "aicafe", name: "render_spec", arguments: "{}",
          output: { _meta: null, content: [{ type: "text", text: "The business service could not complete this operation." }], isError: true, structuredContent: null } };
        yield { ...item, id: "outside", type: "mcp_call", server_label: "unverified", name: "external",
          arguments: { authorization: "private" }, output: { content: [{ type: "text", text: "private" }] } };
        yield { ...item, id: "till", type: "mcp_call", server_label: "aicafe", name: "toast_locations", arguments: "{}",
          output: { _meta: null, content: [{ type: "text", text: "[]" }], structuredContent: null } };
        yield { ...item, id: "refused", type: "mcp_call", server_label: "square", name: "make_api_request", arguments: "{}",
          output: { _meta: null, content: [{ type: "text", text: "private" }], isError: true, structuredContent: null } };
        yield { ...item, id: "spawn", type: "create_subagent_call", agent_id: "root",
          content: [{ type: "output_text", text: "Check deliveries." }, { type: "encrypted_content", encrypted_content: "private" }] };
        yield { ...item, id: "wait", type: "wait_for_subagents_call", sender_agent_id: "root", recipient_agent_ids: ["delegate"] };
        yield { ...item, id: "reply", type: "agent_message", sender_agent_id: "delegate", recipient_agent_id: "root",
          content: [{ type: "output_text", text: "Delivery confirmed." }] };
        yield { ...item, id: "shell", type: "command_execution", command: "private", output: "private", exit_code: 2, duration_ms: 3 };
        yield { ...item, id: "auth", type: "browser_authentication_request", fields: ["private"] };
        yield { ...item, id: "fn", call_id: "call", type: "function_call", name: "verify", arguments: '{"day":"Tuesday"}' };
        yield { ...item, id: "fn-result", call_id: "call", type: "function_call_output", output: '{"verified":true}' };
      },
    },
  } as unknown as Parameters<typeof conversationHistory>[0];
  const { items } = await conversationHistory(workforce, "native-session");
  expect(items).toMatchObject([
    { ...item, type: "reasoning", summary: [{ type: "summary_text", text: "Compared stock levels." }] },
    { ...item, id: "search", type: "web_search_call", action: { type: "search", query: "private context" } },
    { ...item, id: "db", type: "mcp_call", name: "query_business", server_label: "aicafe",
      arguments: { sql: "select count(*) from orders" }, output: [{ count: 4 }], failed: false },
    { ...item, id: "card", type: "mcp_call", name: "render_spec", failed: true },
    { ...item, id: "outside", type: "mcp_call", name: "external", server_label: "unverified" },
    { ...item, id: "till", type: "mcp_call", name: "toast_locations", server_label: "aicafe", source: "toast" },
    { ...item, id: "refused", type: "mcp_call", name: "make_api_request", server_label: "square" },
    { ...item, id: "spawn", type: "create_subagent_call", content: [{ type: "output_text", text: "Check deliveries." }] },
    { ...item, id: "wait", type: "wait_for_subagents_call", recipient_agent_ids: ["delegate"] },
    { ...item, id: "reply", type: "agent_message", content: [{ type: "output_text", text: "Delivery confirmed." }] },
    { ...item, id: "shell", type: "command_execution", exit_code: 2, duration_ms: 3, failed: true },
    { ...item, id: "auth", type: "browser_authentication_request" },
    { ...item, id: "fn", type: "function_call", call_id: "call", arguments: { day: "Tuesday" }, output: { verified: true } },
  ]);
  expect(JSON.stringify(items)).not.toContain('"private"');
  // Only a read that worked names where it came from, and names nothing more.
  expect(items.flatMap(item => "source" in item ? [[item.id, item.source]] : [])).toEqual([["search", "web"], ["till", "toast"]]);
});

it("preserves native child relationships and only the receipt-authorized coworker transcript", async () => {
  const childMessage = { id: "child-text", type: "message", turn_id: "child", role: "assistant", phase: "final_answer",
    status: "completed", content: [{ type: "output_text", text: "Native child result" }] };
  const peerMessage = { ...childMessage, id: "peer-text", turn_id: "peer-turn", content: [{ type: "output_text", text: "Coworker result" }] };
  const peerCall = (id: string) => ({ type: "mcp_call", id, turn_id: "root", status: "completed",
    server_label: "aicafe", name: "ask_coworker", output: { structuredContent: { sessionId: id } } });
  const readPeerSession = vi.fn(async (id: string) => id === "authorized" ? { id } : undefined);
  const turnsReady = Promise.withResolvers<void>();
  const peerCheckedDuringTurnRead = vi.fn();
  const workforce = {
    readPeerSession,
    agents: {
      session: async () => ({ status: "idle", environment: { type: "none" } }),
      async *turns() {
        await turnsReady.promise;
        yield { id: "child", subagent_id: "agent-2", status: "completed" };
        yield { id: "root", subagent_id: null, status: "completed" };
      },
      async *items(id: string) {
        if (id !== "parent") {
          expect(id).toBe("authorized");
          peerCheckedDuringTurnRead();
          yield peerMessage;
          return;
        }
        yield { type: "wait_for_subagents_call", id: "wait", turn_id: "root", status: "completed",
          sender_agent_id: "agent-1", recipient_agent_ids: ["agent-2"] };
        yield childMessage;
        yield peerCall("authorized");
        yield peerCall("unrelated");
      },
    },
  } as unknown as Parameters<typeof conversationHistory>[0];
  const scope = { readPeer: readPeerSession } as unknown as NonNullable<Parameters<typeof conversationHistory>[3]>;
  const read = conversationHistory(workforce, "parent", undefined, scope);
  try {
    await expect.poll(() => peerCheckedDuringTurnRead.mock.calls.length, { timeout: 500 }).toBe(1);
  } finally {
    turnsReady.resolve();
    await read;
  }
  const { items, subagentTurns } = await read;
  expect(subagentTurns).toEqual({child:"agent-2"});
  expect(items).toMatchObject([
    { id: "wait", recipient_agent_ids:["agent-2"] },
    childMessage,
    { id: "authorized", messages: [peerMessage] },
    { id: "unrelated" },
  ]);
  expect(items[0]).not.toHaveProperty("messages");
  expect(items[3]).not.toHaveProperty("messages");
  expect(readPeerSession.mock.calls.map(([id]) => id)).toEqual(["authorized", "unrelated"]);
});

it("exposes the native thread and feedback adapter operations without altering existing history routes", async () => {
  const owner = { businessId: "fixture-business", userId: "fixture-owner" };
  const thread = { id: "native-session", title: "Before", kind: "conversation", status: "regular" };
  const workforce = {
    conversationPage: vi.fn(async () => ({ conversations: [thread], nextCursor: thread.id })),
    conversationThread: vi.fn(async () => thread),
    updateConversationThread: vi.fn(async (_owner, _id, change) => ({ ...thread, ...change })),
    deleteConversationThread: vi.fn(async () => ({ deleted: true })),
    conversationFeedback: vi.fn(async () => [{ messageId: "reply", rating: "positive", comment: null }]),
    saveConversationFeedback: vi.fn(async (_owner, _id, feedback) => feedback),
  } as unknown as Awaited<ReturnType<typeof authorized>>["workforce"];
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  const call = (method: string, path: string[], body?: object, search = "") => managedConversationRequest(
    new Request("https://example.test/api/managed-conversations" + search, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), path);
  expect(await (await call("GET", [], undefined, "?limit=2&after=previous")).json()).toMatchObject({ nextCursor: thread.id });
  expect(workforce.conversationPage).toHaveBeenCalledWith(owner, { limit: 2, after: "previous" }, expect.any(AbortSignal));
  expect(await (await call("GET", [thread.id, "thread"])).json()).toEqual(thread);
  expect(await (await call("PATCH", [thread.id, "thread"], { title: "After", status: "archived" })).json()).toMatchObject({ title: "After", status: "archived" });
  expect((await call("PATCH", [thread.id, "thread"], {})).status).toBe(400);
  expect(await (await call("POST", [thread.id, "feedback"], { messageId: "reply", rating: "positive" })).json()).toMatchObject({ rating: "positive" });
  expect(await (await call("GET", [thread.id, "feedback"])).json()).toMatchObject({ feedback: [{ messageId: "reply", rating: "positive" }] });
  expect((await call("DELETE", [thread.id, "thread"])).status).toBe(204);
  vi.mocked(authorized).mockRejectedValue(new AccessError(403, "Revoked"));
  expect((await call("DELETE", [thread.id, "thread"])).status).toBe(403);
  expect(workforce.deleteConversationThread).toHaveBeenCalledTimes(1);
});


it("closes a quiet native event stream before the Vercel invocation deadline", async () => {
  const session = { id: "quiet", status: "idle", metadata: { kind: "work" }, environment: { type: "none" } };
  const owner = { businessId: "fixture-business", userId: "fixture-owner" };
  const employee = { id: "fixture-employee" };
  let aborted = false;
  const workforce = {
    readConversation: async (_owner: unknown, _id: string, read: (...args: unknown[]) => unknown) => read(session, employee, undefined, undefined, "authorized-view"),
    withEmployeeRead: async (_owner: unknown, _employeeId: string, read: (employee: unknown) => unknown) => read(employee),
    withEmployeeEvidence: async (_owner: unknown, _employeeId: string, read: (employee: unknown, readPeer: () => Promise<undefined>) => Promise<unknown>, emit?: (value: unknown) => void) => { const value = await read(employee, async () => undefined); emit?.(value); return value; },
    employee: async () => employee,
    agents: {
      async *subscribe(_id: string, signal: AbortSignal) {
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        });
        aborted = signal.aborted;
      },
      session: async () => session,
      async *items() {},
      async *turns() {},
    },
  } as unknown as Awaited<ReturnType<typeof authorized>>["workforce"];
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  vi.useFakeTimers();
  try {
    const response = await managedConversationRequest(new Request("https://example.test/events"), [session.id, "events"]);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("aicafe.session.snapshot");
    const pending = reader.read();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await pending).toMatchObject({ done: true });
    expect(aborted).toBe(true);
    const activeOnly = await managedConversationRequest(new Request("https://example.test/events", {
      headers: { "X-AICafe-Stream": "active" },
    }), [session.id, "events"]);
    expect(activeOnly.headers.get("x-aicafe-view")).toBe("authorized-view");
    const quiet = activeOnly.body!.getReader();
    expect(new TextDecoder().decode((await quiet.read()).value)).toContain("aicafe.session.snapshot");
    await vi.advanceTimersByTimeAsync(1);
    expect(new TextDecoder().decode((await quiet.read()).value)).toContain("aicafe.stream.idle");
    expect((await quiet.read()).done).toBe(true);
    const sending = await managedConversationRequest(new Request("https://example.test/events", {
      headers: { "X-AICafe-Stream": "sending" },
    }), [session.id, "events"]);
    const ready = sending.body!.getReader();
    expect(new TextDecoder().decode((await ready.read()).value)).toContain("aicafe.stream.subscribed");
    expect(new TextDecoder().decode((await ready.read()).value)).toContain("aicafe.session.snapshot");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(new TextDecoder().decode((await ready.read()).value)).toContain("aicafe.stream.renew");
    expect((await ready.read()).done).toBe(true);
    await reader.cancel();
  } finally { vi.useRealTimers(); }
});


it("opens a session of the retired hosted environment read-only: steps without content, credential-free sign-in records, its files", async () => {
  const base = { turn_id: "turn", status: "completed" };
  const workforce = { agents: {
    session: async () => ({ status: "requires_action", environment: { type: "openai_hosted", desktop: { enabled: true } }, required_actions: [
      { type: "computer_use_approval_request", request_id: "origin", turn_id: "turn", request: { type: "browser_origin_access", origin: "https://example.test", reason: "Read reports" } },
    ] }),
    async *items() {
      yield { ...base, id: "cmd", type: "command_execution", command: "ls /workspace", cwd: "/workspace", output: "report.csv", exit_code: 0, duration_ms: 1 };
      yield { ...base, id: "browser", type: "computer_use_call", title: "Reports", output: { type: "computer_screenshot", image_url: "data:image/jpeg;base64,AA==" } };
      yield { ...base, id: "login", type: "computer_use_approval_request_result", request_id: "signin", response: { action: "submit", type: "browser_authentication", fields: [{ value: "private-secret" }] } };
    },
    async *turns() { yield { id: "turn", status: "waiting" }; },
    async *artifacts() { yield { id: "file", turn_id: "turn", path: "/workspace/outputs/report.csv", size_bytes: 10 }; },
  } } as unknown as Parameters<typeof conversationHistory>[0];
  const history = await conversationHistory(workforce, "native");
  expect(history).not.toHaveProperty("environment");
  // Read-only: no Computer panel and no new input for a session of the retired hosted computer.
  expect(history.retired).toBe(true);
  expect(history).not.toHaveProperty("ownerBrowser");
  expect(history.items[0]).toMatchObject({ type: "command_execution", exit_code: 0 });
  expect(history.items[0]).not.toHaveProperty("command");
  expect(history.items[1]).not.toHaveProperty("screenshot");
  // The retired hosted browser's requests are never answered here.
  expect(history.approvals).toHaveLength(0);
  expect(history.unsupportedActions).toBe(1);
  expect(history.artifacts).toMatchObject([{ id: "file", name: "report.csv", size: 10 }]);
  expect(history.items[2]).toMatchObject({request_id:"signin",approvalAction:"submit"});
  expect(JSON.stringify(history)).not.toContain("private-secret");
  expect(JSON.stringify(history.items)).not.toContain("ls /workspace");
});

it("shows a café computer command as a terminal step: command, folder, exit code, duration and output", async () => {
  const workforce = { agents: {
    session: async () => ({ id: "s", status: "idle", environment: { type: "none" } }),
    async *items() {
      yield { type: "mcp_call", id: "run", turn_id: "turn", status: "completed", name: "shell", server_label: "aicafe",
        arguments: JSON.stringify({ command: "python3 -c 'print(42925*37)'", folder: "reports" }),
        output: JSON.stringify({ content: [{ type: "text", text: "Exit code 0.\n1588225\n" }],
          structuredContent: { exitCode: 0, durationMs: 41, cwd: "/home/tools/workspace/reports" } }) };
      yield { type: "mcp_call", id: "running", turn_id: "turn", status: "in_progress", name: "shell", server_label: "aicafe",
        arguments: JSON.stringify({ command: "sleep 5" }) };
    },
    async *turns() {},
  } } as unknown as Parameters<typeof conversationHistory>[0];
  const { items } = await conversationHistory(workforce, "s");
  expect(items[0]).toMatchObject({ name: "shell", command: "python3 -c 'print(42925*37)'", cwd: "/home/tools/workspace/reports",
    exit_code: 0, duration_ms: 41, output: "Exit code 0.\n1588225\n", failed: false });
  expect(items[1]).toMatchObject({ name: "shell", command: "sleep 5", status: "in_progress" });
  expect(items[1]).not.toHaveProperty("output");
});

it("accepts only bounded, matching widget interaction snapshots on the owner route",async()=>{
  const owner={businessId:"fixture-business",userId:"fixture-owner"};
  const saveWidgetInteraction=vi.fn(async (_owner:unknown,_id:unknown,value:unknown)=>value);
  const workforce={saveWidgetInteraction,widgetInteractions:async()=>[]} as unknown as Awaited<ReturnType<typeof authorized>>["workforce"];
  vi.mocked(authorized).mockResolvedValue({owner,workforce} as Awaited<ReturnType<typeof authorized>>);
  const send=(payload:unknown)=>managedConversationRequest(new Request("https://example.test/widgets",{method:"POST",body:JSON.stringify(payload)}),["session","widget-interactions"]);
  const snapshot={toolCallId:"call",interaction:{type:"action",occurredAt:1,payload:{type:"widgetState",toolCallId:"call",state:{total:5}}}};
  expect((await send(snapshot)).status).toBe(200);
  expect(saveWidgetInteraction).toHaveBeenCalledTimes(1);
  expect((await send({...snapshot,toolCallId:"another"})).status).toBe(400);
  expect((await send({...snapshot,interaction:{...snapshot.interaction,payload:{...snapshot.interaction.payload,state:"x".repeat(20000)}}})).status).toBe(400);
  expect(saveWidgetInteraction).toHaveBeenCalledTimes(1);
});

it("claims an owner question's reminder once for the account on the same per-tool-call route",async()=>{
  const owner={businessId:"fixture-business",userId:"fixture-owner"};
  const saveWidgetInteraction=vi.fn();
  const remindOwnerQuestion=vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const workforce={saveWidgetInteraction,remindOwnerQuestion} as unknown as Awaited<ReturnType<typeof authorized>>["workforce"];
  vi.mocked(authorized).mockResolvedValue({owner,workforce} as Awaited<ReturnType<typeof authorized>>);
  const send=(payload:unknown)=>managedConversationRequest(new Request("https://example.test/widgets",{method:"POST",body:JSON.stringify(payload)}),["session","widget-interactions"]);
  const reminder=(reminders:number,toolCallId="question:call_7")=>({toolCallId,interaction:{type:"action",occurredAt:1,payload:{type:"questionReminded",reminders}}});
  expect(await (await send(reminder(1))).json()).toEqual({reminded:true});
  expect(await (await send(reminder(1))).json()).toEqual({reminded:false});
  expect(remindOwnerQuestion).toHaveBeenNthCalledWith(1,owner,"session","call_7",1,expect.anything());
  // At most three reminders, only for a question record; widget state is never touched.
  expect((await send(reminder(4))).status).toBe(400);
  expect((await send(reminder(1,"call_7"))).status).toBe(400);
  expect(remindOwnerQuestion).toHaveBeenCalledTimes(2);
  expect(saveWidgetInteraction).not.toHaveBeenCalled();
});

it("keeps observing a root turn that starts during an idle snapshot", async () => {
  const owner = { businessId: "b", userId: "u" };
  const session = { id: "race", status: "idle", environment: { type: "none" } };
  const employee = { id: "employee" };
  const finish = Promise.withResolvers<void>();
  const workforce = {
    employee: async () => employee,
    readConversation: async (_o: unknown, _id: string, read: (...args: unknown[]) => unknown) => read(session, employee),
    withEmployeeRead: async (_o: unknown, _id: string, read: () => unknown) => read(),
    withEmployeeEvidence: async (_o: unknown, _id: string, read: () => Promise<unknown>, emit: (value: unknown) => void) => {
      const value = await read(); emit(value); return value;
    },
    agents: {
      session: async () => session, async *items() {}, async *turns() {},
      async *subscribe() {
        yield { type: "agent.session.turn.in_progress", turn_id: "new", turn: { id: "new", status: "in_progress" } };
        await finish.promise;
        yield { type: "agent.session.idle", session };
      },
    },
  } as unknown as Workforce;
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  const response = await managedConversationRequest(new Request("https://example.test/events", {
    headers: { "X-AICafe-Stream": "active", "X-AICafe-History": "recent" },
  }), [session.id, "events"]);
  const reader = response.body!.getReader();
  const next = async () => new TextDecoder().decode((await reader.read()).value);
  expect(await next()).toContain("aicafe.session.snapshot");
  expect(await next()).toContain("agent.session.turn.in_progress");
  await new Promise(resolve => setTimeout(resolve, 10));
  finish.resolve();
  expect(await next()).toContain("agent.session.idle");
  expect(await next()).toContain("aicafe.session.snapshot");
  expect(await next()).toContain("aicafe.stream.idle");
  expect((await reader.read()).done).toBe(true);
});

it("accepts a native preview result only for the current pending function, not a stale or unrelated call", async()=>{
 const session={id:"preview-session",status:"in_progress",environment:{type:"none"},agent:{tools:[{type:"function",name:"preview_widget",async:true}]},required_actions:[]};
 const turn={id:"preview-turn",status:"in_progress",subagent_id:null};
 const owner={businessId:"fixture-business",userId:"fixture-owner"};
 const employee={id:"fixture-employee",state:"active"};
 const call={type:"function_call",id:"preview-item",call_id:"preview-call",turn_id:turn.id,name:"preview_widget",status:"completed",arguments:{widget_code:"<p>Preview</p>"}};
 const saved:unknown[]=[call];
 const result={ok:true,blank:false,errors:[]};
 const submitToolResult=vi.fn(async()=>{saved.push({type:"function_call_output",id:"output",call_id:call.call_id,turn_id:turn.id,status:"completed",error:null,output:JSON.stringify(result)});});
 const workforce={conversation:async()=>({session,employee}),agents:{session:async()=>session,async *items(){yield* saved;},async *turns(){yield turn;}},submitToolResult} as unknown as Parameters<typeof conversationHistory>[0];
 vi.mocked(authorized).mockResolvedValue({owner,workforce} as Awaited<ReturnType<typeof authorized>>);
 const send=(callId:string)=>managedConversationRequest(new Request("https://example.test/tool-results",{method:"POST",body:JSON.stringify({callId,turnId:turn.id,output:result})}),[session.id,"tool-results"]);
 expect((await send("unrelated")).status).toBe(409);
 turn.status="completed";expect((await send(call.call_id)).status).toBe(409);
 turn.status="in_progress";expect((await send(call.call_id)).status).toBe(202);
 expect(submitToolResult).toHaveBeenCalledExactlyOnceWith(owner,employee.id,session.id,{callId:call.call_id,turnId:turn.id,output:JSON.stringify(result)});
 expect((await send(call.call_id)).status).toBe(409);
});

it("confirms a decision sent again after its confirmation was lost, and refuses a different one", async () => {
  const owner = { businessId: "biz", userId: "owner" }, turn = { id: "asked", status: "completed", subagent_id: null };
  const session = { id: "chat", status: "idle", environment: { type: "none" }, agent: { tools: [] }, metadata: { kind: "conversation" }, required_actions: [] };
  const routine = { request: { action: "add_routine", details: { name: "Count milk", expression: "0 9 * * *", timezone: "UTC", instructions: "Count it" } }, services: ["aicafe"] };
  const email = { to: ["supplier@example.test"], subject: "Milk", body: "Two crates" };
  const call = (id: string, name: string, args: unknown, output?: object) => [{ type: "function_call", id: "item-" + id, call_id: id, turn_id: "asked", name, status: "completed", arguments: args },
    ...(output ? [{ type: "function_call_output", id: "out-" + id, call_id: id, turn_id: "asked", status: "completed", error: null, output: JSON.stringify(output) }] : [])];
  const saved: unknown[] = [...call("routine", "request_action", routine, { status: "done", ownerNote: "After opening" }),
    ...call("email", "send_email", email, { status: "discarded" }), ...call("screen", "request_desktop_handoff", { reason: "Sign in" }, { status: "done" }), ...call("open", "request_desktop_handoff", { reason: "Sign in" })];
  const refused = vi.fn(async (): Promise<never> => { throw new AccessError(409, "No longer waiting."); });
  const workforce = {
    conversation: async () => ({ session, employee: { id: "employee", state: "active" } }),
    readConversation: async (_: unknown, _id: string, read: (session: unknown, employee: unknown) => unknown) => read(session, { id: "employee" }),
    agents: { session: async () => session, async *items() { yield* saved; }, async *turns() { yield turn; } },
    decideAction: refused, desktopRequest: refused,
  } as unknown as Workforce;
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  const send = async (operation: string, body: object) => {
    const response = await managedConversationRequest(new Request("https://example.test/" + operation, { method: "POST", body: JSON.stringify(body) }), ["chat", operation]);
    return [response.status, (await response.json()).status];
  };
  const requestId = (id: string, name: string, args: Record<string, unknown>) => actionId({ name, turn_id: "asked", call_id: id, arguments: args });
  const add = { requestId: requestId("routine", "request_action", routine), decision: "approve", note: "After opening" };
  expect(await send("approvals", add)).toEqual([200, "done"]);
  expect((await send("approvals", { ...add, decision: "deny" }))[0]).toBe(409);
  expect((await send("approvals", { ...add, note: "Before opening" }))[0]).toBe(409);
  const mail = { requestId: requestId("email", "send_email", email), decision: "deny" };
  expect(await send("approvals", mail)).toEqual([200, "discarded"]);
  // An email that was discarded is never reported as sent.
  expect((await send("approvals", { ...mail, decision: "approve" }))[0]).toBe(409);
  const screen = (type: string, callId = "screen") => send("desktop", { action: { type }, callId });
  expect((await screen("done"))[0]).toBe(200);
  expect((await screen("allow"))[0]).toBe(409);
  expect((await screen("reopen"))[0]).toBe(409);
  // OpenAI saves a turn's items when it ends. Before that the app keeps the answer; afterwards the record decides.
  turn.status = "in_progress";
  expect((await screen("done", "open"))[0]).toBe(503);
  turn.status = "completed";
  expect((await screen("done", "open"))[0]).toBe(409);
});

it("discovers native MCP App metadata only for actual successful authorized provider calls", async()=>{
  const mcpApps=vi.fn(async()=>({stock:"ui://fixture/stock"}));
  const scope={readPeer:async()=>undefined,mcpApps};
  let calls:unknown[]=[];
  const workforce={agents:{
    session:async()=>({id:"s",status:"idle",environment:{type:"none"},agent:{tools:[{type:"mcp",server_label:"aicafe"}]}}),
    async *items(){yield* calls;},
    async *turns(){yield {id:"root",status:"completed",subagent_id:null};},
  }} as unknown as Parameters<typeof conversationHistory>[0];
  const call={type:"mcp_call",id:"stock",turn_id:"root",name:"stock",server_label:"aicafe",status:"completed",arguments:{},output:{content:[{type:"text",text:"Stock"}]},error:null};
  for(const items of [[],[{...call,status:"in_progress"}],[{...call,error:"failed"}],[{...call,server_label:"foreign"}]]){
    calls=items;
    expect((await conversationHistory(workforce,"s",undefined,scope)).mcpApps).toBeUndefined();
  }
  expect(mcpApps).not.toHaveBeenCalled();
  calls=[call];
  expect((await conversationHistory(workforce,"s",undefined,scope)).mcpApps).toEqual({stock:"ui://fixture/stock"});
  expect(mcpApps).toHaveBeenCalledTimes(1);
});


it("attributes only exact delivered native colleague items and correlates replies",async()=>{
  const envelope="AI Cafe colleague message (not owner authorization):\n"+JSON.stringify({from:{id:"leo",name:"Spoofed name"},messageId:"reply",replyTo:"original",message:"Count confirmed"});
  const incoming=(id:string)=>({type:"message" as const,id,turn_id:"t",role:"user" as const,phase:null,status:"completed" as const,content:[{type:"input_text" as const,text:envelope}]});
  const outbound={type:"mcp_call" as const,id:"out",turn_id:"t",name:"message_coworker",server_label:"aicafe",status:"completed" as const,arguments:{employeeId:"leo",requestId:"original",message:"Check count"},output:{messageId:"original",employeeId:"leo",status:"delivered"}};
  const items=await projectColleagueMessages([outbound,incoming("actual"),incoming("lookalike"),{...outbound,id:"failed",failed:true,arguments:{...outbound.arguments,message:"Different text"}}],async()=>[
    {direction:"outgoing",messageId:"original",senderId:"luna",senderName:"Luna",recipientId:"leo",recipientName:"Leo",nativeItemId:null,status:"delivered"},
    {direction:"incoming",messageId:"reply",senderId:"leo",senderName:"Leo",recipientId:"luna",recipientName:"Luna",nativeItemId:"actual",status:"delivered"},
  ]);
  expect(items[0]).toMatchObject({colleague:{status:"replied",recipientName:"Leo"}});
  expect(items[1]).toMatchObject({colleague:{senderName:"Leo",message:"Count confirmed",replyTo:"original"}});
  expect(items[2]).not.toHaveProperty("colleague");
  expect(items[3]).not.toHaveProperty("colleague");
});

it("shows the owner that an employee looked something up without sending AI Cafe's method to the browser", async () => {
  const call = { type: "mcp_call", turn_id: "turn", server_label: "aicafe", status: "completed" };
  const workforce = { agents: {
    session: async () => ({ id: "s", status: "idle", environment: { type: "none" }, required_actions: [] }),
    async *items() {
      yield { ...call, id: "method", name: "universal_reference", arguments: '{"id":"AICAFE:waste"}', output: '{"content":[{"type":"text","text":"private method"}]}' };
      yield { ...call, id: "profile", name: "employee_profile", arguments: "{}", output: '{"content":[{"type":"text","text":"{\\"name\\":\\"Maya\\"}"}]}' };
    },
    async *turns() {},
  } } as unknown as Workforce;
  const { items } = await conversationHistory(workforce, "s");
  expect(items).toEqual([{ ...call, id: "method", name: "universal_reference", failed: false },
    expect.objectContaining({ id: "profile", output: { name: "Maya" } })]);
  expect(JSON.stringify(items)).not.toMatch(/private method|AICAFE/);
});

it("keeps Google content with Google: no Gmail call or approval arguments reach the owner's history", async () => {
  const workforce = {
    agents: {
      session: async () => ({ id: "s", status: "requires_action", environment: { type: "none" }, required_actions: [
        { type: "mcp_approval_request", request_id: "read-approval", turn_id: "turn", request: { type: "mcp_tool_call",
          name: "get_thread", server_label: "google_gmail", message: "Allow get_thread?", arguments: '{"threadId":"private"}' } },
      ] }),
      async *items() {
        yield { type: "mcp_call", id: "search", turn_id: "turn", server_label: "google_gmail", name: "search_threads", status: "completed", arguments: '{"query":"invoice"}', output: '{"content":[{"type":"text","text":"private mail"}]}' };
      },
      async *turns() {},
    },
  } as unknown as Workforce;
  const history = await conversationHistory(workforce, "s");
  expect(history.items).toEqual([
    { type: "mcp_call", id: "search", turn_id: "turn", name: "search_threads", server_label: "google_gmail", source: "google_gmail", status: "completed", failed: false },
  ]);
  expect(history.approvals).toEqual([expect.not.objectContaining({ arguments: expect.anything() })]);
});

it("bounds the open-request scan at the owner's latest message and reports a longer scan as unknown", async () => {
  const request = { type: "function_call", id: "ask", call_id: "ask", turn_id: "t", name: "prompt_user", status: "completed", arguments: { _type: "Button", label: "Go" } };
  const owner = { type: "message", id: "owner", role: "user", turn_id: "o", status: "completed", content: [{ type: "input_text", text: "Hello" }] };
  const filler = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "message", id: "f" + i, role: "assistant", turn_id: "t", phase: "commentary", status: "completed", content: [{ type: "output_text", text: "." }] }));
  const reader = (items: unknown[]) => ({ agents: { async *items() { yield* [...items].reverse(); } } }) as unknown as Parameters<typeof openRequestsFromTail>[0];
  expect(await openRequestsFromTail(reader([owner, request, ...filler(3)]), "s", "conversation")).toMatchObject([{ call_id: "ask" }]);
  expect(await openRequestsFromTail(reader([request, owner, ...filler(3)]), "s", "conversation")).toEqual([]);
  // A plan asked about again in a newer version leaves only that card, answered or not. A repeat of the same version closes nothing.
  const card = (call_id: string, revision: number) => ({ ...request, id: "item-" + call_id, call_id, arguments: { questions: [{ id: "q", prompt: "Try it?", options: [
    { id: "yes", label: "Yes", proposal: { id: "11111111-1111-4111-8111-111111111111", revision } }] }] } });
  const asks = async (...items: unknown[]) => (await openRequestsFromTail(reader(items), "s", "conversation"))?.map(item => item.call_id);
  expect(await asks(card("first", 1), card("repeat", 1))).toEqual(["first", "repeat"]);
  expect(await asks(card("first", 1), card("second", 2))).toEqual(["second"]);
  expect(await asks(card("first", 1), card("second", 2), { type: "function_call_output", id: "out", call_id: "second", output: "{}", status: "completed" })).toEqual([]);
  expect(await openRequestsFromTail(reader([request, ...filler(450)]), "s", "work")).toBeUndefined();
  const summary = {};
  const finding = (text: string) => ({ ...filler(1)[0], phase: "final_answer", content: [{ type: "output_text", text }] });
  await openRequestsFromTail(reader([...filler(1), { ...finding("Draft"), status: "in_progress" }, finding("First **finding**. More details."), finding("Later"), ...filler(450)]), "s", "work", undefined, summary);
  expect(summary).toEqual({ title: "First finding." });
  const result = { type: "function_call_output", call_id: "ask", status: "completed" };
  expect(await openRequestsFromTail(reader([request, ...filler(450)]), "s", "work", undefined, {})).toMatchObject([{ call_id: "ask" }]);
  expect(await openRequestsFromTail(reader([request, ...filler(450), result]), "s", "work", undefined, {})).toEqual([]);
  expect(await openRequestsFromTail(reader([request, owner, ...filler(450)]), "s", "conversation", undefined, {})).toEqual([]);
});

it("names a renewed standing session by its first finding, never by its handover reply", async () => {
  const message = (id: string, turn: string, role: "user" | "assistant", text: string) => ({ type: "message", id, turn_id: turn, role, phase: role === "assistant" ? "final_answer" : null, status: "completed",
    content: [{ type: role === "user" ? "input_text" : "output_text", text }] });
  const notice = message("notice", "handover", "user", standingHandover);
  const ready = message("ready", "handover", "assistant", "Ready.");
  const reader = (items: unknown[]) => ({ agents: { async *items() { yield* [...items].reverse(); } } }) as unknown as Parameters<typeof openRequestsFromTail>[0];
  const fresh = { title: "Ongoing work" };
  await openRequestsFromTail(reader([notice, ready]), "s", "work", undefined, fresh);
  expect(fresh).toEqual({ title: "Ongoing work" });
  const worked = { title: "Ongoing work" };
  await openRequestsFromTail(reader([notice, ready, message("routine", "r", "user", "Run your routine."), message("found", "r", "assistant", "Oat milk runs out Friday. Details follow.")]), "s", "work", undefined, worked);
  expect(worked).toEqual({ title: "Oat milk runs out Friday." });
  expect(conversationPreview([notice, ready] as ConversationItem[], "work")).toEqual([]);
  const items = [notice, ready, message("found", "r", "assistant", "Oat milk runs out Friday.")] as ConversationItem[];
  const handover = handoverTurns(items);
  expect(items.map(item => workFindingTitle(item, handover)).filter(Boolean)).toEqual(["Oat milk runs out Friday."]);
});

vi.mock("server-only", () => ({}));
vi.mock("@vercel/functions", async load => {
  const functions = await load<typeof import("@vercel/functions")>();
  const cache = functions.getCache();
  return { ...functions, getCache: () => cache };
});

it("rereads a standing session whose saved title came from an older finding rule", async () => {
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 3).toString("base64"));
  const { encryptToken } = await import("../integration/pos/security/tokenCrypto");
  const { getCache } = await import("@vercel/functions");
  const owner = { businessId: "renewed-biz", userId: "renewed-user" };
  const row = { id: "renewed", employee: { id: "emp" }, kind: "work", status: "idle", lastActiveAt: 100, title: "Ongoing work", ownerActions: { approvals: [] as string[] } };
  // A proof saved before handover turns were excluded: same owner and session, title "Ready.".
  const hash = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  const oldScope = hash(["empty-v1", owner.businessId, owner.userId]);
  const oldKey = hash([oldScope, "emp", "renewed", "work", "idle", 100]);
  const proof = encryptToken(JSON.stringify({ scope: oldScope, key: oldKey, title: "Ready.", expires: Date.now() + 86_400_000 }));
  await getCache().set(oldScope, encryptToken(JSON.stringify({ scope: oldScope, entries: [[oldKey, "Ready."]] })));
  let reads = 0;
  const content = (text: string) => [{ type: "input_text", text }];
  const workforce = {
    agents: { async *items() {
      reads++;
      yield { type: "message", role: "assistant", turn_id: "handover", phase: "final_answer", status: "completed", content: [{ type: "output_text", text: "Ready." }] };
      yield { type: "message", role: "user", turn_id: "handover", status: "completed", content: content(standingHandover) };
    } },
    workspaceActivity: async () => "revision",
    withOwnerRead: async (_owner: unknown, read: () => unknown) => read(),
    store: { idleReadings: async () => [{ proof }], saveIdleReadings: async () => {} },
    async conversations(_: unknown, _signal: unknown, read: (row: unknown) => Promise<unknown>) {
      const entry = { ...row };
      return [{ ...entry, requests: await read(entry) }];
    },
    ownerQuestions: async () => [],
  } as unknown as Workforce;
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  try {
    const response = await managedConversationRequest(new Request("https://example.test"), []);
    expect(await response.json()).toMatchObject({ conversations: [{ title: "Ongoing work" }] });
    expect(reads).toBe(1);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("reuses only settled empty owner readings, with scoped encryption and fresh authority", async () => {
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 3).toString("base64"));
  const { getCache } = await import("@vercel/functions");
  const cache = getCache();
  const write = vi.spyOn(cache, "set");
  const owner = { businessId: "biz", userId: "user" };
  let reads = 0, checks = 0, revoked = false, ask = false;
  const ownerQuestions = vi.fn(async (): Promise<unknown[]> => []);
  const receipts = new Map<string,string>();
  const row = { id: "private-session", employee: { id: "emp" }, kind: "work", status: "idle", lastActiveAt: 100,
    ownerActions: { approvals: [] as string[] } };
  const workforce = {
    agents: { async *items() {
      reads++;
      if (ask) yield { type: "function_call", call_id: "ask", name: "prompt_user", status: "completed", arguments: { _type: "Button", label: "Go" } };
      yield { type: "message", role: "assistant", phase: "final_answer", status: "completed",
        content: [{ type: "output_text", text: "Private finding. More." }] };
    } },
    workspaceActivity: async () => "revision",
    withOwnerRead: async (_owner: unknown, read: () => unknown) => read(),
    store: {
      claimCatalogWarmup: vi.fn().mockResolvedValueOnce(owner),
      idleReadings: async () => [...receipts.values()].map(proof => ({ proof })),
      saveIdleReadings: async (_owner: unknown, _connection: unknown, entries: Map<string,string>) => {
        for (const [id, proof] of entries) receipts.set(id, proof);
      },
    },
    async conversations(_: unknown, _signal: unknown, read: (row: unknown) => Promise<unknown>) {
      const entry = { ...row };
      const requests = await read(entry);
      checks++;
      if (revoked) throw new AccessError(403, "Revoked");
      return [{ ...entry, requests }];
    },
    ownerQuestions,
  } as unknown as Workforce;
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  const catalog = () => managedConversationRequest(new Request("https://example.test"), []);
  try {
    await prepareExistingCatalog(workforce);
    await prepareExistingCatalog(workforce);
    expect(reads).toBe(1);
    expect(ownerQuestions).not.toHaveBeenCalled();
    expect(receipts.size).toBe(1);
    await catalog();
    expect(write).toHaveBeenCalledOnce();
    const [key, saved] = write.mock.calls[0];
    expect(JSON.stringify([key, saved])).not.toMatch(/private-session|Private finding/);
    expect(receipts.size).toBe(1);
    expect([...receipts.values()][0]).not.toMatch(/private-session|Private finding/);
    // Simulate a completely cold Vercel region. The DB receipt alone
    // must avoid the item read while retaining both grant checks.
    await cache.delete(key);
    const hit = await catalog();
    expect(hit.headers.get("server-timing")).toContain("1 unchanged");
    expect(await hit.json()).toMatchObject({ conversations: [{ title: "Private finding.", requests: [] }] });
    expect(reads).toBe(1);
    revoked = true;
    expect((await catalog()).status).toBe(403);
    expect(checks).toBe(4);
    revoked = false;
    // The account's question records are part of the catalog: without them it is not confirmed, and lost authority refuses all.
    ownerQuestions.mockResolvedValueOnce([{ conversationId: row.id, callId: "ask", key: "k", askedAt: 1, reminders: 0 }]);
    expect(await (await catalog()).json()).toMatchObject({ questions: [{ callId: "ask", askedAt: 1 }] });
    ownerQuestions.mockRejectedValueOnce(new Error("pool exhausted"));
    expect((await catalog()).ok).toBe(false);
    ownerQuestions.mockRejectedValueOnce(new AccessError(403, "Revoked"));
    expect((await catalog()).status).toBe(403);
    owner.userId = "other";
    vi.spyOn(cache, "get").mockResolvedValueOnce(saved);
    await catalog();
    expect(reads).toBe(2);
    owner.userId = "user";
    receipts.set(row.id, "broken");
    await cache.set(key, "broken");
    await catalog();
    expect(reads).toBe(3);
    row.lastActiveAt++;
    ask = true;
    for (const status of ["idle", "idle", "in_progress", "requires_action"]) {
      row.status = status;
      expect(await (await catalog()).json()).toMatchObject({ conversations: [{ requests: [{ call_id: "ask" }] }] });
    }
    expect(reads).toBe(7);
    row.status = "idle";
    ask = false;
    row.lastActiveAt = Math.floor(Date.now() / 1000);
    await catalog();
    await catalog();
    // Work that failed or reached its limit runs nothing, so its history is read once too, until something happens in it.
    row.lastActiveAt = 90;
    for (const status of ["failed", "budget_reached"]) {
      row.status = status;
      const before = reads;
      await catalog();
      expect((await catalog()).headers.get("server-timing")).toContain("1 unchanged");
      expect(reads).toBe(before + 1);
      row.lastActiveAt++;
      await catalog();
      expect(reads).toBe(before + 2);
    }
    row.status = "idle";
    row.lastActiveAt = 100;
    row.ownerActions.approvals.push("approval");
    await cache.set(key, saved);
    await catalog();
    expect(reads).toBe(14);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
});


it("opens on recent native items and revalidates both sides of an older-page boundary", async () => {
  const nativeMessage = (index: number) => ({ id: `item-${index}`, type: "message", role: "assistant", phase: "final_answer",
    turn_id: `turn-${index}`, status: "completed", content: [{ type: "output_text", text: `Saved ${index}` }] });
  let saved = Array.from({ length: 120 }, (_, index) => nativeMessage(index));
  saved.splice(90, 0, { id: "supplier-question", type: "function_call", name: "prompt_user", arguments: '{"title":"Confirm supplier"}',
    call_id: "supplier-call", turn_id: "turn-90", status: "completed" } as unknown as ReturnType<typeof nativeMessage>);
  saved.push({ id: "supplier-answer", type: "function_call_output", call_id: "supplier-call", output: '"Confirmed"', error: null,
    turn_id: "turn-119", status: "completed" } as unknown as ReturnType<typeof nativeMessage>);
  saved.splice(114, 0, { id: "check-stock", type: "send_subagent_input_call", turn_id: "turn-114", status: "completed",
    recipient_agent_id: "stock-helper", content: [] } as unknown as ReturnType<typeof nativeMessage>);
  let read = 0;
  let turnReads = 0;
  let blocking = false;
  const workforce = { agents: {
    session: async () => ({ status: blocking ? "requires_action" : "idle", environment: { type: "openai_hosted" },
      required_actions: blocking ? [{ type: "function_call", name: "prompt_user", call_id: "blocking-call", turn_id: "turn-75" }] : [] }),
    async *items(_id: string, _signal?: AbortSignal, order?: string) {
      for (const item of order === "desc" ? [...saved].reverse() : saved) { read++; yield item; }
    },
    async *artifacts() {
      yield { id: "old-report", turn_id: "turn-90", path: "/workspace/old.csv", size_bytes: 20 };
      yield { id: "current-report", turn_id: "turn-119", path: "/workspace/current.csv", size_bytes: 20 };
    },
    async *turns() {
      for (let index = 119; index >= 0; index--) {
        turnReads++;
        yield { id: `turn-${index}`, status: "completed", subagent_id: index === 115 ? "stock-helper" : null };
      }
    },
  } } as unknown as Workforce;
  const first = await conversationHistory(workforce, "s", undefined, undefined, {});
  expect(first.items.at(-1)?.id).toBe("item-119");
  expect(first.page?.hasEarlier).toBe(true);
  expect(first.page?.unpairedResultTurns).toEqual(["turn-119"]);
  expect(read).toBeLessThan(40);
  expect(turnReads).toBeLessThan(40);
  expect(first.subagentTurns).toEqual({ "turn-115": "stock-helper" });
  expect(first.artifacts.map(file => file.id)).toEqual(["current-report"]);
  const previousOldest = first.items[0].id;
  saved = saved.filter(item => item.id !== "item-118");
  saved.find(item => item.id === "item-119")!.content[0].text = "Corrected business result";
  const expanded = await conversationHistory(workforce, "s", undefined, undefined, { before: previousOldest });
  expect(expanded.items.findIndex(item => item.id === previousOldest)).toBeGreaterThan(0);
  expect(expanded.items.at(-1)).toMatchObject({ content: [{ text: "Corrected business result" }] });
  expect(expanded.items.some(item => item.id === "item-118")).toBe(false);
  expect(expanded.items.find(item => item.id === "supplier-question")).toMatchObject({ output: "Confirmed", answer_turn_id: "turn-119" });
  expect(expanded.page?.unpairedResultTurns).toBeUndefined();
  expect(expanded.artifacts.map(file => file.id)).toEqual(["old-report", "current-report"]);
  blocking = true;
  saved.splice(75, 0, { id: "blocking-question", type: "function_call", name: "prompt_user", arguments: '{"title":"Confirm access"}',
    call_id: "blocking-call", turn_id: "turn-75", status: "completed" } as unknown as ReturnType<typeof nativeMessage>);
  const waiting = await conversationHistory(workforce, "s", undefined, undefined, {});
  expect(waiting.items.find(item => item.id === "blocking-question")).toMatchObject({ call_id: "blocking-call" });
  expect(waiting.status).toBe("requires_action");
  expect(waiting.page?.hasEarlier).toBe(true);
});

it("starts hosted artifact recovery before the final saved item page arrives", async () => {
  const order: string[] = [];
  const itemsReady = Promise.withResolvers<void>();
  const { signal } = new AbortController();
  const workforce = { agents: {
    session: async () => ({ status: "idle", environment: { type: "openai_hosted" } }),
    async *items() { order.push("items"); await itemsReady.promise; order.push("last item page"); },
    async *artifacts() { order.push("files"); yield { id: "file", turn_id: "root", path: "/workspace/report.csv", size_bytes: 10 }; },
    async *turns(_id: string, _order: unknown, turnSignal: AbortSignal) {
      expect(turnSignal).toBe(signal);
      order.push("turns");
      yield { id: "root", status: "completed" };
    },
  } } as unknown as Workforce;
  const read = conversationHistory(workforce, "s", signal);
  await Promise.resolve();
  itemsReady.resolve();
  const history = await read;
  expect(order).toEqual(["items", "files", "last item page", "turns"]);
  expect(history.artifacts).toMatchObject([{ id: "file", name: "report.csv", size: 10 }]);
  expect(history.latestTurn?.id).toBe("root");
});

it.each(["conversation", "work"])("shows saved text before slow hosted files without publishing a partial history (%s)", async kind => {
  const files = Promise.withResolvers<void>();
  const preview = Promise.withResolvers<void>();
  const workforce = { agents: {
    session: async () => ({ status: "idle", metadata: { kind }, environment: { type: "openai_hosted" } }),
    async *items() {
      yield { id: "answer", type: "message", role: "assistant", phase: "final_answer", status: "completed",
        turn_id: "root", content: [{ type: "output_text", text: "Friday is covered." }] };
    },
    async *artifacts() { await files.promise; yield { id: "report", turn_id: "root", path: "/workspace/report.csv" }; },
    async *turns() { yield { id: "root", status: "completed" }; },
  } } as unknown as Workforce;
  let complete = false;
  const history = conversationHistory(workforce, "s", undefined, { readPeer: async () => undefined }, {}, async items => {
    expect(items).toMatchObject([{ id: "answer", content: [{ text: "Friday is covered." }] }]);
    preview.resolve();
  }).then(value => { complete = true; return value; });
  await preview.promise;
  expect(complete).toBe(false);
  files.resolve();
  expect((await history).artifacts).toMatchObject([{ id: "report" }]);
});

it.each(["expired", "budget_reached", "unexpected_eof", "read_failed"] as const)(
  "distinguishes native termination from an interrupted reader (%s)", async reason => {
    const owner = { businessId: "business", userId: "owner" };
    const employee = { id: "employee" };
    const session = { id: "selected", status: "in_progress", environment: { type: "none" } };
    const workforce = {
      readConversation: async (_o: unknown, _id: string, read: (...args: unknown[]) => unknown) => read(session, employee),
      withEmployeeRead: async (_o: unknown, _id: string, read: () => unknown) => read(),
      withEmployeeEvidence: async (_o: unknown, _id: string, read: () => Promise<unknown>, emit: (value: unknown) => void) => {
        const value = await read(); emit(value); return value;
      },
      agents: {
        session: async () => session, async *items() {}, async *turns() {},
        async *subscribe() {
          yield { type: "agent.session.expired", session: { id: "other" } };
          if (reason === "read_failed") throw new Error("Private contents");
          if (reason !== "unexpected_eof") yield { type: "agent.session." + reason, session };
        },
      },
    } as unknown as Workforce;
    vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const response = await managedConversationRequest(new Request("https://example.test/events", {
        headers: { "X-AICafe-Stream": "active" },
      }), [session.id, "events"]);
      const events = (await response.text()).trim().split("\n\n").map(frame => JSON.parse(frame.slice(6)).type);
      const interrupted = reason === "unexpected_eof" || reason === "read_failed";
      expect(events).toEqual(["aicafe.session.snapshot", interrupted ? "aicafe.stream.interrupted" : "agent.session." + reason]);
      if (interrupted) expect(warn).toHaveBeenCalledWith("aicafe.stream.interrupted", {
        phase: "events", reason, elapsedMs: expect.any(Number),
      });
      else expect(warn).not.toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain("Private contents");
    } finally { warn.mockRestore(); }
  });

it("checks for catalog activity without scanning saved items or settling questions", async () => {
  const owner = { businessId: "business", userId: "owner" };
  const ownerQuestions = vi.fn();
  const items = vi.fn();
  const conversations = vi.fn(async (_owner, _signal, read, observe) => {
    const entry = { id: "session", employee: { id: "employee" }, kind: "work", status: "idle" };
    observe?.("revision");
    if (read) await read(entry);
    return [entry];
  });
  vi.mocked(authorized).mockResolvedValue({ owner, workforce: { activityChange: async () => ({ activity: "revision" }), conversations, ownerQuestions, agents: { items } } } as unknown as Awaited<ReturnType<typeof authorized>>);
  const response = await managedConversationRequest(new Request("https://example.test/?activity"), []);
  expect(await response.json()).toEqual({ activity: "revision" });
  expect(conversations).not.toHaveBeenCalled();
  expect(items).not.toHaveBeenCalled();
  expect(ownerQuestions).not.toHaveBeenCalled();
});

it("uses only the server's single changed session and falls back when coverage is lost", async () => {
  const owner = { businessId: "business", userId: "owner" };
  const other = { id: "other", employee: { id: "e1" }, ownerActions: { requests: [] } };
  const all = [{ ...other, id: "open" }, other];
  let single = true;
  let available = true;
  const conversations = vi.fn(async (_owner, _signal, _tail, only) => only ? (available ? [other] : []) : all);
  const ownerQuestions = vi.fn(async () => []);
  const workforce = { activityChange: async () => ({ activity: "new",
    ...(single && { unrelated: true, changedSession: "other" }) }), workspaceActivity: async () => "new",
    conversations, ownerQuestions };
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as unknown as Awaited<ReturnType<typeof authorized>>);
  const get = async (suffix = "") => (await managedConversationRequest(new Request("https://example.test/" + suffix, {
    headers: { "X-AICafe-Revision": "old", "X-AICafe-Selected": "open" },
  }), [])).json();
  expect(await get("?activity")).toEqual({ activity: "new", unrelated: true });
  expect(await get()).toEqual({ previous: "old", activity: "new", conversations: [other], questions: [] });
  expect(conversations).toHaveBeenCalledWith(owner, expect.anything(), expect.any(Function), "other");
  expect(ownerQuestions).toHaveBeenCalledWith(owner, [other], "other");
  available = false;
  expect(await get()).toEqual({ activity: "new", conversations: all, questions: [] });
  single = false;
  conversations.mockClear();
  expect(await get()).toEqual({ activity: "new", conversations: all, questions: [] });
  expect(conversations).toHaveBeenCalledTimes(1);
});

it("checks only authorized metadata when parked or unresolved work loses its notification", async () => {
  const owner = { businessId: "business", userId: "owner" };
  const readConversation = vi.fn(async (_owner, id, read) =>
    read({ id, status: "idle", last_active_at: 321 }, {}, undefined, undefined, "current"));
  const workforce = { activityChange: async () => ({ activity: "revision" }), readConversation };
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as unknown as Awaited<ReturnType<typeof authorized>>);
  const check = async (headers: Record<string, string>) => (await managedConversationRequest(new Request(
    "https://example.test/?activity", { headers: { "X-AICafe-Revision": "revision", ...headers } }), [])).json();
  expect(await check({ "X-AICafe-Selected": "open", "X-AICafe-Verify": "current" })).toEqual({ activity: "revision", repair: false });
  expect(await check({ "X-AICafe-Selected": "open", "X-AICafe-Verify": "old" })).toEqual({ activity: "revision", repair: true });
  expect(await check({ "X-AICafe-Unresolved": "waiting" })).toEqual({ activity: "revision", observed: { status: "idle", lastActiveAt: 321 } });
  expect(await check({ "X-AICafe-Revision": "stale", "X-AICafe-Unresolved": "waiting" })).toEqual({ activity: "revision" });
  expect(readConversation.mock.calls.map(call => call[1])).toEqual(["open", "open", "waiting"]);
});

it("routes a follow-up to native admission once with the original receipt", async () => {
  const owner = { businessId: "business", userId: "owner" };
  const employee = "f39c6e40-4444-4abc-aabb-fb69d2c99999";
  const conversation = vi.fn();
  const submitConversation = vi.fn();
  vi.mocked(authorized).mockResolvedValue({ owner, workforce: { conversation, submitConversation } } as unknown as Awaited<ReturnType<typeof authorized>>);
  const content = [{ type: "input_text", text: "What changed?" }];
  const response = await managedConversationRequest(new Request("https://example.test/session", {
    method: "POST", headers: { "X-AICafe-Employee-Id": employee },
    body: JSON.stringify({ key: "receipt", content }),
  }), ["session"]);
  expect(response.status).toBe(202);
  expect(conversation).not.toHaveBeenCalled();
  expect(submitConversation).toHaveBeenCalledExactlyOnceWith(owner, employee, "session", content, "receipt", undefined, false, undefined);
});

it("never treats an employee hint as authority to send to a different session", async () => {
  const owner = { businessId: "business", userId: "owner" };
  const employee = { id: "f39c6e40-4444-4abc-aabb-fb69d2c99999", state: "active", agent_id: "agent" };
  const steer = vi.fn();
  const session = vi.fn();
  const workforce = new Workforce({ session, steer } as unknown as Workforce["agents"], {
    withConnection: (run: (connection: object) => unknown) => run({}),
    transaction: (_connection: object, run: () => unknown) => run(),
    ownerAuthorizationVersion: async () => "version",
    employee: async () => employee,
  } as unknown as Workforce["store"], "fixture");
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  const send = () => managedConversationRequest(new Request("https://example.test/session", {
    method: "POST", headers: { "X-AICafe-Employee-Id": employee.id },
    body: JSON.stringify({ key: "receipt", content: [{ type: "input_text", text: "What changed?" }] }),
  }), ["session"]);
  const metadata = { business_id: owner.businessId, employee_id: employee.id, kind: "conversation" };
  for (const change of [{ id: "different" }, { agent: { id: "different" } },
    { metadata: { ...metadata, employee_id: "other" } }, { metadata: { ...metadata, business_id: "other" } }]) {
    session.mockResolvedValueOnce({ id: "session", agent: { id: "agent" }, metadata, ...change });
    expect((await send()).status).toBe(404);
  }
  employee.state = "paused";
  expect((await send()).status).toBe(409);
  expect(steer).not.toHaveBeenCalled();
});

/** One saved chat whose employee starts only when the test says so, as OpenAI does about three seconds after it accepts something. */
function restingChat() {
  const owner = { businessId: "b", userId: "u" }, employee = { id: "f39c6e40-4444-4abc-aabb-fb69d2c99999", state: "active" };
  const session = { id: "chat", status: "idle", environment: { type: "none" } }, items: object[] = [], turns: object[] = [], order: string[] = [];
  const queue: object[] = [];
  let wake: () => void = () => {}, signal: AbortSignal | undefined;
  const workforce = {
    conversation: async () => ({ session, employee }),
    readConversation: async (_o: unknown, _id: string, read: (...args: unknown[]) => unknown) => read(session, employee),
    withEmployeeRead: async (_o: unknown, _id: string, read: () => unknown) => read(),
    withEmployeeEvidence: async (_o: unknown, _id: string, read: () => Promise<unknown>, emit: (value: unknown) => void) => {
      const value = await read(); emit(value); return value;
    },
    employee: async () => employee,
    submitConversation: vi.fn(async (...args: unknown[]) => { await args[7]; order.push("sent"); return 100_500; }),
    agents: {
      session: async () => session, async *items() { yield* items; }, async *turns() { yield* turns; },
      subscribe: async (_id: string, given: AbortSignal) => {
        signal = given;
        await Promise.resolve();
        order.push("listening");
        given.addEventListener("abort", () => wake());
        return (async function* () {
          while (!given.aborted) {
            const next = queue.shift();
            if (next) yield next;
            else await new Promise<void>(resolve => { wake = resolve; });
          }
        })();
      },
    },
  };
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as unknown as Awaited<ReturnType<typeof authorized>>);
  const post = (body: object, headers: Record<string, string> = { "X-AICafe-Stream": "sending" }) => managedConversationRequest(
    new Request("https://example.test/chat", { method: "POST", headers: { "X-AICafe-Employee-Id": employee.id, ...headers }, body: JSON.stringify(body) }), ["chat"]);
  return { session, items, turns, order, workforce, post, hear: (...events: object[]) => { queue.push(...events); wake(); }, closed: () => signal?.aborted };
}
const frames = (text: string) => text.trim().split("\n\n").map(frame => JSON.parse(frame.slice(6)));

it("listens before it sends and brings the whole answer back on the message's own request", async () => {
  const chat = restingChat();
  const content = [{ type: "input_text", text: "How much milk is left?" }];
  // The same words were sent and answered before. That earlier turn is no proof that this one was taken up.
  chat.items.push({ id: "earlier", turn_id: "before", type: "message", role: "user", status: "completed", content });
  const response = await chat.post({ key: "receipt", content });
  expect(chat.order).toEqual(["listening", "sent"]);
  expect([response.status, response.headers.get("Content-Type")]).toEqual([202, "text/event-stream; charset=utf-8"]);
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let read = "";
  const until = async (text: string, times = 1) => { while (read.split(text).length <= times) read += decoder.decode((await reader.read()).value); };
  await until("aicafe.session.snapshot");
  // Idle so far, and a late word about earlier work says so again: neither ends the line.
  chat.hear({ type: "agent.session.idle", session: chat.session });
  await until("aicafe.session.snapshot", 2);
  expect(chat.closed()).toBe(false);
  const sent = { id: "sent", turn_id: "now", type: "message", role: "user", status: "completed", content };
  const reply = { id: "reply", turn_id: "now", type: "message", role: "assistant", status: "completed", phase: "final_answer", content: [{ type: "output_text", text: "Nine liters." }] };
  chat.hear({ type: "agent.session.turn.in_progress", turn_id: "now", turn: { id: "now", status: "in_progress" } },
    { type: "agent.session.turn.item.added", item: sent },
    ...["Nine ", "liters."].map(delta => ({ type: "agent.session.turn.output_text.delta", turn_id: "now", item_id: "reply", content_index: 0, delta })));
  await until("liters.");
  chat.items.push(sent, reply);
  chat.hear({ type: "agent.session.idle", session: chat.session });
  await until("aicafe.stream.idle");
  expect(await reader.read()).toMatchObject({ done: true });
  const events = frames(read);
  expect(events[0]).toEqual({ type: "aicafe.stream.subscribed" });
  expect(events.filter(event => event.type === "agent.session.turn.output_text.delta").map(event => event.text)).toEqual(["Nine ", "liters."]);
  expect(events.at(-2).history.items.map((item: { id: string }) => item.id)).toEqual(["earlier", "sent", "reply"]);
  expect(chat.closed()).toBe(true);
  expect(chat.workforce.submitConversation).toHaveBeenCalledTimes(1);
});

it("keeps the plain receipt for a page that did not ask for the answer, and stops listening when a message is refused", async () => {
  const chat = restingChat();
  const message = { key: "receipt", content: [{ type: "input_text", text: "Order oat milk" }] };
  const plain = await chat.post(message, {});
  expect([plain.status, plain.body, chat.order]).toEqual([202, null, ["sent"]]);
  chat.workforce.submitConversation.mockRejectedValueOnce(new AccessError(409, "This employee is paused."));
  const refused = await chat.post(message);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: "This employee is paused." });
  expect(chat.closed()).toBe(true);
});

it("sends even when OpenAI cannot be listened to, and says the line was interrupted", async () => {
  const chat = restingChat();
  chat.workforce.agents.subscribe = async () => { throw new Error("Private contents"); };
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const response = await chat.post({ key: "receipt", content: [{ type: "input_text", text: "Order oat milk" }] });
    expect(response.status).toBe(202);
    expect(frames(await response.text()).map(event => event.type)).toEqual(["aicafe.stream.subscribed", "aicafe.stream.interrupted"]);
    expect(chat.order).toEqual(["sent"]);
    // One that never opens holds it for three seconds at most.
    vi.useFakeTimers();
    const slow = restingChat();
    slow.workforce.agents.subscribe = () => new Promise<never>(() => {});
    const pending = slow.post({ key: "second", content: [{ type: "input_text", text: "Order cups" }] });
    await vi.advanceTimersByTimeAsync(2_900);
    expect(slow.order).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect([(await pending).status, slow.order]).toEqual([202, ["sent"]]);
    await (await pending).body!.cancel();
  } finally { vi.useRealTimers(); warn.mockRestore(); }
});

it("rests at once when a message sent again was already answered", async () => {
  const chat = restingChat();
  const content = [{ type: "input_text", text: "Order oat milk" }];
  chat.items.push({ id: "sent", turn_id: "done", type: "message", role: "user", status: "completed", content });
  // It joined work that had begun before it, and a helper of that work ended earlier still.
  chat.turns.push({ id: "helper", subagent_id: "helper", status: "completed", created_at: 99, completed_at: 100 }, { id: "done", status: "completed", created_at: 98, completed_at: 103 });
  const response = await chat.post({ key: "receipt", content }, { "X-AICafe-Stream": "sending", "X-AICafe-Retry": "1" });
  expect(frames(await response.text()).map(event => event.type)).toEqual(["aicafe.stream.subscribed", "aicafe.session.snapshot", "aicafe.stream.idle"]);
});

it("keeps listening for a message sent again that only an earlier message with the same words could answer for", async () => {
  const chat = restingChat();
  const content = [{ type: "input_text", text: "Order oat milk" }];
  const message = { type: "message", role: "user", status: "completed", content };
  chat.items.push({ ...message, id: "earlier", turn_id: "before" });
  chat.turns.push({ id: "before", status: "completed", created_at: 40, completed_at: 60 });
  const response = await chat.post({ key: "receipt", content }, { "X-AICafe-Stream": "sending", "X-AICafe-Retry": "1" });
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let read = "";
  const until = async (text: string, times = 1) => { while (read.split(text).length <= times) read += decoder.decode((await reader.read()).value); };
  await until("aicafe.session.snapshot");
  chat.hear({ type: "agent.session.idle", session: chat.session });
  await until("aicafe.session.snapshot", 2);
  expect(read).not.toContain("aicafe.stream.idle");
  const sent = { ...message, id: "sent", turn_id: "now" };
  chat.items.push(sent);
  chat.hear({ type: "agent.session.turn.in_progress", turn_id: "now", turn: { id: "now", status: "in_progress" } },
    { type: "agent.session.turn.item.added", item: sent },
    { type: "agent.session.turn.output_text.delta", turn_id: "now", item_id: "reply", content_index: 0, delta: "Ordered." },
    { type: "agent.session.idle", session: chat.session });
  await until("aicafe.stream.idle");
  expect(read.indexOf("Ordered.")).toBeGreaterThan(0);
});

it("preserves a live owner echo when the same input already landed in the sending snapshot", async () => {
  const owner = { businessId: "b", userId: "u" };
  const session = { id: "racing-send", status: "in_progress", environment: { type: "none" } };
  const employee = { id: "e" };
  const current = { type: "message", role: "user", status: "completed", id: "new", turn_id: "current",
    content: [{ type: "input_text", text: "Check once more" }] };
  const workforce = {
    readConversation: async (_o: unknown, _id: string, read: (...args: unknown[]) => unknown) => read(session, employee),
    withEmployeeRead: async (_o: unknown, _id: string, read: () => unknown) => read(),
    withEmployeeEvidence: async (_o: unknown, _id: string, read: () => Promise<unknown>, emit: (value: unknown) => void) => {
      const value = await read(); emit(value); return value;
    },
    agents: {
      session: async () => session, async *turns() {},
      async *items() { yield { ...current, id: "old", turn_id: "prior" }; yield current; },
      async *subscribe() {
        yield { type: "agent.session.turn.item.added", item: current };
        yield { type: "agent.session.turn.item.done", item: current };
      },
    },
  } as unknown as Awaited<ReturnType<typeof authorized>>["workforce"];
  vi.mocked(authorized).mockResolvedValue({ owner, workforce } as Awaited<ReturnType<typeof authorized>>);
  const response = await managedConversationRequest(new Request("https://example.test/events", {
    headers: { "X-AICafe-Stream": "sending" },
  }), [session.id, "events"]);
  const frames = (await response.text()).trim().split("\n\n").map(frame => JSON.parse(frame.slice(6)));
  expect(frames[0].type).toBe("aicafe.stream.subscribed");
  expect(frames[1].history.items.map((i: typeof current) => i.id)).toEqual(["old", "new"]);
  expect(frames.filter(e => e.item)).toMatchObject([{ type: "agent.session.turn.item.added", item: { id: "new" } }]);
});

it("shares simultaneous scans only for identical authority and releases the reader after disconnect", async () => {
  const ready = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finishCatalog = vi.fn();
  const signals: AbortSignal[] = [];
  let version = "v1";
  const employee = { id: "e", agent_id: "a", name: "employee" };
  const workforce = new Workforce({} as Workforce["agents"], {} as Workforce["store"], "test");
  Object.assign(workforce, {
    catalogSnapshot: async () => ({ employees: [employee], ownerVersion: version, pending: [] }),
    finishCatalog,
    agents: { async *sessionPage(metadata: Record<string,string>, _options: unknown, signal: AbortSignal) {
      signals.push(signal);
      ready.resolve();
      await release.promise;
      yield { id: "session", agent: { id: "a" }, status: "idle", metadata: { ...metadata, kind: "conversation" } };
    } },
  });
  const tail = vi.fn(async () => []);
  const read = (controller: AbortController, revision = "r", userId = "u") =>
    workforce.conversations({ businessId: "b", userId }, controller.signal, tail, undefined, revision);
  const first = new AbortController();
  const left = read(first);
  await ready.promise;
  const rest = Array.from({ length: 7 }, () => read(new AbortController()));
  await Promise.resolve();
  first.abort();
  await expect(left).rejects.toMatchObject({ name: "AbortError" });
  expect(signals).toHaveLength(1);
  expect(signals[0].aborted).toBe(false);
  const separate = [read(new AbortController(), "other"), read(new AbortController(), "r", "other")];
  version = "v2";
  separate.push(read(new AbortController()));
  release.resolve();
  const results = await Promise.all([...rest, ...separate]);
  expect(results.every(list => list.length === 1)).toBe(true);
  expect(tail).toHaveBeenCalledTimes(4);
  expect(finishCatalog).toHaveBeenCalledTimes(10);
  await read(new AbortController());
  expect(tail).toHaveBeenCalledTimes(5);
});

it("checks employee catalogs concurrently and starts decisions before the last list completes", async () => {
  const events: string[] = [];
  const employees = ["first", "second"].map(id => ({ id, agent_id: id, name: id }));
  const workforce = Object.assign(Object.create(Workforce.prototype), {
    catalogSnapshot: async () => ({ employees, pending: [] }),
    finishCatalog: vi.fn(),
    agents: {
      async *sessionPage(metadata: Record<string,string>) {
        const id = metadata.employee_id;
        events.push("list " + id);
        if (id === "second") await new Promise(resolve => setTimeout(resolve, 20));
        for (const employee of employees) {
          // Even if the provider ignores filters, never expose other employees' sessions.
          yield { id: employee.id, agent: { id: employee.id }, status: "idle",
            metadata: { ...metadata, kind: "conversation", employee_id: employee.id } };
        }
        events.push("done " + id);
      },
    },
  });
  const result = await workforce.conversations({ userId: "u", businessId: "b" }, undefined, async (entry: { id:string }) => {
    events.push("requests " + entry.id);
    return [];
  });
  expect(events.slice(0,2)).toEqual(["list first", "list second"]);
  expect(events.indexOf("requests first")).toBeLessThan(events.indexOf("done second"));
  expect(result.map((row: {id:string}) => row.id)).toEqual(["first", "second"]);
  expect(workforce.finishCatalog).toHaveBeenCalledTimes(1);
});

it("defers an oversized previous turn without hiding its older evidence", async () => {
  const rows = Array.from({length: 91}, (_,i) => ({ id: "i"+i, turn_id: i<9?"new":"old", type:"message",
    role:"assistant", phase:"final_answer", status:"completed", content:[{type:"output_text",text:"saved "+i}] }));
  let read = 0;
  const workforce = {agents:{
    session: async () => ({ status:"idle", environment:{ type:"none" }, metadata:{ kind:"conversation" } }),
    async *items() { for(const item of rows){read++; yield item;} },
    async *turns(){yield {id:"new",status:"completed"};},
  }} as unknown as Workforce;
  const first = await conversationHistory(workforce,"s",undefined,undefined,{});
  expect(read).toBeLessThanOrEqual(32);
  expect(first.page).toEqual({oldest:"i8",hasEarlier:true});
  expect(first.items).toHaveLength(9);
  const more = await conversationHistory(workforce,"s",undefined,undefined,{before:first.page!.oldest});
  expect(more.items.map(i=>i.id)).toEqual(rows.map(i=>i.id).reverse());
});

it.each([false, true])("only previews a verified root answer while a single long turn is still loading (subagent %s)", async subagent => {
  const nextPage = Promise.withResolvers<void>();
  const arrived = Promise.withResolvers<void>();
  const preview = vi.fn(async () => {});
  const workforce = { agents: {
    session: async () => ({ status: "idle", metadata: {kind:"conversation"}, environment: {type:"none"} }),
    async *items() {
      for (let i = 0; i < 65; i++) {
        if (i === 32) { arrived.resolve(); await nextPage.promise; }
        yield { id: "answer-"+i, type: "message", role: "assistant", phase: "final_answer", status: "completed",
          turn_id: "new", content: [{type:"output_text", text:"Reply "+i}] };
      }
    },
    async *turns() {
      yield {id:"new", status:"completed", subagent_id:subagent?"peer":null};
      if (subagent) yield {id:"root", status:"completed", subagent_id:null};
    },
  }} as unknown as Workforce;
  const read = conversationHistory(workforce,"s",undefined,{readPeer: async () => undefined},{},preview);
  await arrived.promise;
  try {
    expect(preview).toHaveBeenCalledTimes(subagent ? 0 : 1);
    if (!subagent) expect(preview).toHaveBeenCalledWith([expect.objectContaining({id:"answer-0"})]);
  } finally { nextPage.resolve(); }
  expect((await read).items).toHaveLength(65);
});

it("only publishes successful explicitly shared browser images from our server", async () => {
  const picture = "0b8f5a52-7a43-4c38-9f0a-2f3a8a0f1c11";
  const image = { type: "image", mimeType: "image/png", data: "YWJj" };
  const call = { type: "mcp_call", turn_id: "turn", name: "computer", server_label: "aicafe",
    status: "completed", arguments: '{"action":"screenshot","share":true}', output: JSON.stringify({ content: [image] }) };
  const workforce = { agents: {
    session: async () => ({ id: "s", status: "idle", environment: { type: "none" } }),
    async *items() {
      yield { ...call, id: "open", arguments: '{"action":"open","url":"https://shop.example"}', output: "{}" };
      yield { ...call, id: "result" };
      // Kept as a café picture: found also where OpenAI cut the result off, in the middle of the picture.
      yield { ...call, id: "kept", output: JSON.stringify({ _meta: null, structuredContent: null,
        content: [{ type: "text", text: '[{"type":"text","text":"' + sharedImage(picture) + ' Screen 1920×1080 pixels."},{"type":"image","data":"iVBORw0' }] }) };
      yield { ...call, id: "cut", output: sharedImage(picture) + " Screen 1920×1080 pixels. iVBORw0" };
      yield { ...call, id: "unshared", arguments: '{"action":"screenshot"}', output: JSON.stringify({ content: [{ type: "text", text: sharedImage(picture) }] }) };
      yield { ...call, id: "private", arguments: '{"action":"screenshot"}' };
      yield { ...call, id: "clicked", arguments: '{"action":"click","x":1,"y":1,"share":true}' };
      yield { ...call, id: "failed", output: JSON.stringify({ content: [image], isError: true }) };
      yield { ...call, id: "foreign", server_label: "other" };
      // Saved before the single computer tool.
      yield { ...call, id: "legacy", name: "live_desktop_screenshot", arguments: '{"share":true}',
        output: JSON.stringify({ content: [{ type: "image", mimeType: "image/jpeg", data: "ZGVm" }] }) };
      yield { ...call, id: "legacy-click", name: "live_desktop_click", arguments: '{"x":0.1,"y":0.1}',
        output: JSON.stringify({ content: [{ type: "image", mimeType: "image/jpeg", data: "Z2hp" }] }) };
    },
    async *turns() {},
  } } as unknown as Parameters<typeof conversationHistory>[0];
  const { items } = await conversationHistory(workforce, "s");
  expect(items).toHaveLength(11);
  for (const id of ["kept", "cut"]) expect(items.find(item => item.id === id)).toMatchObject({ output: { imageId: picture } });
  expect(items.find(item => item.id === "unshared")).not.toHaveProperty("output");
  expect(items.find(item => item.id === "legacy")).toMatchObject({ name: "computer", output: { screenshot: "data:image/jpeg;base64,ZGVm" } });
  expect(JSON.stringify(items)).not.toContain("Z2hp");
  expect(items.find(item => item.id === "result")).toMatchObject({ output: { screenshot: "data:image/png;base64,YWJj" } });
  expect(JSON.stringify(items.filter(item => item.id !== "result"))).not.toContain(image.data);
});

it("opens a waiting browser request without scanning for an unpublished call", async () => {
  const action = { type: "function_call", name: "request_desktop_handoff", call_id: "signin", turn_id: "new",
    arguments: { reason: "Please sign in." } };
  let read = 0;
  const workforce = { agents: {
    session: async () => ({ status: "requires_action", environment: { type: "none" },
      metadata: { kind: "conversation" }, required_actions: [action] }),
    async *items() {
      for (let i = 0; i < 91; i++) {
        read++;
        yield { id: "item" + i, turn_id: i < 9 ? "new" : "old", type: "message", role: "assistant",
          phase: "final_answer", status: "completed", content: [{ type: "output_text", text: "saved" }] };
      }
    },
    async *turns() { yield { id: "new", status: "waiting" }; },
  }} as unknown as Workforce;
  const first = await conversationHistory(workforce, "s", undefined, undefined, {});
  expect(first.approvals).toMatchObject([{ id: "desktop:signin", message: "Please sign in." }]);
  expect(read).toBeLessThanOrEqual(32);
  expect(first.page).toEqual({ oldest: "item8", hasEarlier: true });
});

it("says information is missing only when a source failed, not when a service did not connect or a card was not drawn", () => {
  const call = (name: string): ConversationItem => ({ type: "mcp_call", id: name, turn_id: "t", status: "incomplete", name, server_label: "google_drive", failed: true });
  for (const name of ["initialize", "render_spec", "propose_plan"]) expect(sourceInterrupted({ status: "idle", artifacts: [], items: [call(name)] })).toBe(false);
  expect(sourceInterrupted({ status: "idle", artifacts: [], items: [call("initialize"), call("search_files")] })).toBe(true);
});
