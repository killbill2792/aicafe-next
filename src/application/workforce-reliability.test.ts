import { expect, it, vi, onTestFinished } from "vitest";
import { routine } from "./routines";
import { generalManagerId, Workforce } from "./workforce";

// Exercise the real admission paths on hosts without the PostgreSQL service.
// The database tests separately exercise transactions, RLS and concurrent delivery.
const owner = { businessId: "11111111-1111-4111-8111-111111111111", userId: "22222222-2222-4222-8222-222222222222" };
const staff = { id: "33333333-3333-4333-8333-333333333333", name: "Opener" };
const employee = { id: generalManagerId(owner), state: "active", autonomous: true,
  row_version: "v1", agent_id: "manager", work_session_id: "standing", authorized_by: owner.userId };
const schedule = { name: "Open", instructions: "Open shop", type: "once", run_at: 2000000000 };

function fixture() {
  const session = { id: "standing", status: "failed", environment: { type: "none" }, agent: { id: employee.agent_id }, required_actions: [] as unknown[],
    metadata: { kind: "work", requester: owner.userId, business_id: owner.businessId, employee_id: employee.id } };
  const connection = {};
  const locked = (_key: unknown, run: (c: object) => unknown) => run(connection);
  const store = {
    lock: locked, admitLock: locked, admitMessage: locked, transaction: locked, withConnection: (run: (c: object) => unknown) => run(connection),
    employee: async () => employee, ownerOfNativeEmployee: async () => owner, ownerAuthorized: async () => true,
    ownerAuthorizationVersion: async () => "owner-v1", workRequest: async () => undefined, cafeKnowledge: async () => [],
    staffDelegate: vi.fn(async () => ({ business_id: owner.businessId, owner_id: owner.userId })),
    pendingStaff: async () => [{ id: "older", employee_session_id: "first" }, { id: "newer", employee_session_id: "second" }],
    addStaffMessage: vi.fn(async () => true), reserveColleagueMessage: vi.fn(async () => true),
    reserveRequest: vi.fn(async () => true),
    peopleWaits: async () => ({ staff: [{ at: Date.now(), staffUserId: staff.id }], questions: [] }),
  };
  const result = vi.fn();
  const target = { type: "existing_session", session_id: session.id, instructions: schedule.instructions };
  const routines = [{ ...schedule, target, status: "active", id: "deadline", metadata: { aicafe_managed_routine: "true" } }];
  const agents = {
    session: async () => session, routines: async function* () { yield* routines; }, hasCurrentEnvironment: () => true,
    submitToolResult: async (_id: string, call: { output: string }) => result(JSON.parse(call.output)),
    resumeRoutine: vi.fn(), moveRoutine: vi.fn(), schedule: vi.fn(), cancel: vi.fn(async () => undefined),
    editRoutine: vi.fn(async (id: string, fields: { metadata?: Record<string, string> }) => {
      const routine = routines.find(r => r.id === id)!;
      if (fields.metadata) routine.metadata = fields.metadata as typeof routine.metadata;
      return routine;
    }),
    pauseRoutine: vi.fn(async (id: string) => Object.assign(routines.find(r => r.id === id)!, { status: "paused" })),
  };
  const workforce = new Workforce(agents as never, store as never, "fixture", undefined, true);
  vi.spyOn(workforce, "reconcileColleagueMessages").mockResolvedValue(true);
  const timer = async (purpose?: string,instructions=schedule.instructions) => {
    session.status = "requires_action";
    session.required_actions = [{ type: "function_call", name: "manage_routine", call_id: "call", turn_id: "turn",
      arguments: JSON.stringify({ action: { operation: "create", schedule: { ...schedule, purpose, instructions } } }) }];
    expect(await workforce.reconcileRoutineAction(session.id)).toBe(true);
  };
  return { workforce, session, store, routines, agents, timer, result };
}

it("keeps intentional pauses and budget limits untouched when a standing target fails", async () => {
  const { workforce, session, routines, agents } = fixture();
  routines.push({ ...routines[0], id: "paused", type: "periodic", status: "paused" });
  for (const status of ["failed", "budget_reached", "requires_action"]) {
    session.status = status;
    expect(await workforce.renewStandingWork(session.id)).toBe(true);
  }
  expect(agents.resumeRoutine).not.toHaveBeenCalled();
  expect(agents.moveRoutine).not.toHaveBeenCalled();
});

it("rejects an ambiguous timer and an explicit reply check while staff input is pending", async () => {
  const { timer, result, agents, store } = fixture();
  await timer();
  await timer("reply_check");
  expect(result.mock.calls.map(([output]) => output.status)).toEqual(["not_scheduled", "not_scheduled"]);
  expect(store.reserveRequest).not.toHaveBeenCalled();
  expect(agents.schedule).not.toHaveBeenCalled();
});

it("refuses a scheduled name longer than OpenAI accepts before anything is sent", () => {
  const once = (length: number) => routine.safeParse({ type: "once", name: "n".repeat(length), run_at: 1798003980, instructions: "Check it" }).success;
  expect([once(256), once(257)]).toEqual([true, false]);
});

it("retains one native deadline while the same employee waits on staff", async () => {
  const { timer, result, agents } = fixture();
  await timer("scheduled_work");
  expect(result).toHaveBeenCalledWith(expect.objectContaining({ status: "already_scheduled" }));
  expect(agents.schedule).not.toHaveBeenCalled();
});

it("refuses revoked or stale staff replies before writing chat or reserving delivery", async () => {
  const { workforce, store } = fixture();
  await expect(workforce.messageFromStaff(owner, staff, "reply", "Five", "unknown")).rejects.toMatchObject({ status: 409 });
  store.staffDelegate.mockResolvedValue({ business_id: "other", owner_id: owner.userId });
  await expect(workforce.messageFromStaff(owner, staff, "reply", "Five", "older")).rejects.toMatchObject({ status: 404 });
  expect(store.addStaffMessage).not.toHaveBeenCalled();
  expect(store.reserveColleagueMessage).not.toHaveBeenCalled();
});

it("routes a late answer by request ID and keeps an unrelated staff message on standing work", async () => {
  const { workforce, store } = fixture();
  await workforce.messageFromStaff(owner, staff, "one", "Five", "older");
  await workforce.messageFromStaff(owner, staff, "two", "Running late");
  expect(store.reserveColleagueMessage).toHaveBeenNthCalledWith(1, expect.anything(),
    expect.objectContaining({ targetSessionId: "first", input: expect.stringContaining("older") }), 0, "older");
  expect(store.reserveColleagueMessage).toHaveBeenNthCalledWith(2, expect.anything(),
    expect.objectContaining({ targetSessionId: "standing" }), 0, undefined);
});

it("keeps one standing work session per café day and closes it on the first check of the next day", async () => {
  // Midday in the café's zone: a session made a minute earlier is the same café day whenever CI runs.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T20:00:00Z") });
  onTestFinished(() => { vi.useRealTimers(); });
  const { workforce, session, store, agents } = fixture();
  Object.assign(store, { cafeProfile: async () => ({ name: "Café", timezone: "America/Los_Angeles", currency: "USD" }) });
  Object.assign(agents, { turns: async function* () { yield { status: "completed" }; } });
  const renewed = vi.spyOn(workforce as never as { requestedSession: () => unknown }, "requestedSession")
    .mockRejectedValue(new Error("renewed"));
  session.status = "idle";
  Object.assign(session, { created_at: Math.floor(Date.now() / 1000) - 60 });
  expect(await workforce.renewStandingWork(session.id)).toBe(true);
  expect(renewed).not.toHaveBeenCalled();
  Object.assign(session, { created_at: Math.floor(Date.now() / 1000) - 2 * 86_400 });
  await expect(workforce.renewStandingWork(session.id)).rejects.toThrow("renewed");
  expect(renewed).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ title: "Ongoing work" }), expect.anything());
});

it("moves standing work that already ran today to a successor when the owner switched a responsibility after it started", async () => {
  // Midday in the café's zone: a session made a minute earlier is the same café day whenever CI runs.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T20:00:00Z") });
  onTestFinished(() => { vi.useRealTimers(); });
  const { workforce, session, store, agents } = fixture();
  const switched: { card_id: string; active: boolean; title: null; instructions: null; changed_at: string }[] = [];
  Object.assign(store, { cafeProfile: async () => ({ name: "Café", timezone: "America/Los_Angeles", currency: "USD" }),
    responsibilitySwitches: async () => switched });
  Object.assign(agents, { turns: async function* () { yield { status: "completed" }; } });
  const renewed = vi.spyOn(workforce as never as { requestedSession: () => unknown }, "requestedSession")
    .mockRejectedValue(new Error("renewed"));
  vi.spyOn(workforce as never as { sessionInstructions: () => Promise<string> }, "sessionInstructions").mockResolvedValue("instructions");
  vi.spyOn(workforce as never as { workRevision: () => string }, "workRevision").mockReturnValue("changed");
  session.status = "idle";
  Object.assign(session, { created_at: Math.floor(Date.now() / 1000) - 60, metadata: { ...session.metadata, aicafe_work_revision: "before" } });
  // A changed contract alone keeps the day's session: AI Cafe's own changes wait for the next café day.
  expect(await workforce.renewStandingWork(session.id, { owner, employeeId: employee.id })).toBe(true);
  // A switch from before the session started changes nothing either.
  switched.push({ card_id: "AICAFE:weekly-scorecard", active: true, title: null, instructions: null, changed_at: new Date(Date.now() - 120_000).toISOString() });
  expect(await workforce.renewStandingWork(session.id, { owner, employeeId: employee.id })).toBe(true);
  expect(renewed).not.toHaveBeenCalled();
  // The owner's switch after it started moves today's work to a successor with the new instructions.
  switched.push({ card_id: "AICAFE:day-off", active: false, title: null, instructions: null, changed_at: new Date(Date.now() - 1_000).toISOString() });
  await expect(workforce.renewStandingWork(session.id, { owner, employeeId: employee.id })).rejects.toThrow("renewed");
  expect(renewed).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ title: "Ongoing work", predecessor: session.id }), expect.anything());
});

it("moves standing work still on OpenAI's retired hosted computer to an environment-free session at the next check, the same day", async () => {
  // Midday in the café's zone: a session made a minute earlier is the same café day whenever CI runs.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T20:00:00Z") });
  onTestFinished(() => { vi.useRealTimers(); });
  const { workforce, session, store, agents } = fixture();
  Object.assign(store, { cafeProfile: async () => ({ name: "Café", timezone: "America/Los_Angeles", currency: "USD" }) });
  Object.assign(agents, { turns: async function* () { yield { status: "completed" }; },
    hasCurrentEnvironment: (s: { environment?: { type: string } }) => s.environment?.type === "none" });
  const renewed = vi.spyOn(workforce as never as { requestedSession: () => unknown }, "requestedSession")
    .mockRejectedValue(new Error("renewed"));
  session.status = "idle";
  Object.assign(session, { created_at: Math.floor(Date.now() / 1000) - 60 });
  // A current session from today stays.
  expect(await workforce.renewStandingWork(session.id)).toBe(true);
  expect(renewed).not.toHaveBeenCalled();
  // The same session on the retired hosted environment is replaced now, by the idle check and the per-minute check.
  Object.assign(session, { environment: { type: "openai_hosted" } });
  await expect(workforce.renewStandingWork(session.id)).rejects.toThrow("renewed");
  await expect(workforce.renewStandingWork(session.id, { owner, employeeId: employee.id }))
    .rejects.toThrow("renewed");
  expect(renewed).toHaveBeenCalledWith(expect.anything(), expect.anything(),
    expect.objectContaining({ title: "Ongoing work", predecessor: session.id }), expect.anything());
});

it("fences the predecessor's active routines before a successor exists, and stops a successor whose handover fails", async () => {
  const { workforce, session, store, agents, routines } = fixture();
  Object.assign(store, { cafeProfile: async () => ({ name: "Café", timezone: "America/Los_Angeles", currency: "USD" }) });
  Object.assign(agents, { turns: async function* () { yield { status: "completed" }; }, hasCurrentEnvironment: () => true });
  routines.push({ ...routines[0], id: "owner-paused", status: "paused", metadata: { aicafe_managed_routine: "true" } });
  const order: string[] = [];
  agents.pauseRoutine.mockImplementation(async (id: string) => { order.push("pause " + id); return Object.assign(routines.find(r => r.id === id)!, { status: "paused" }); });
  vi.spyOn(workforce as never as { requestedSession: () => unknown }, "requestedSession").mockImplementation(async () => {
    order.push("create");
    return { ...session, id: "successor", status: "in_progress", metadata: { ...session.metadata, aicafe_predecessor: session.id } };
  });
  session.status = "idle";
  Object.assign(session, { created_at: Math.floor(Date.now() / 1000) - 2 * 86_400 });
  // The handover fails after the successor started its first turn.
  Object.assign(store, { lock: async () => { throw new Error("handover lost"); } });
  await expect(workforce.renewStandingWork(session.id)).rejects.toThrow("handover lost");
  // Only the active routine was fenced, before the successor existed; the owner's paused routine was left alone.
  expect(order).toEqual(["pause deadline", "create"]);
  expect(routines.find(r => r.id === "deadline")!.metadata).toMatchObject({ aicafe_handover_paused: session.id });
  expect(routines.find(r => r.id === "owner-paused")!.metadata).not.toHaveProperty("aicafe_handover_paused");
  // The unbound successor is stopped, so no standing work runs outside the session that owns it.
  expect(agents.cancel).toHaveBeenCalledWith("successor");
});

it("reuses only a peer's authenticated, active check for the same visible decision and time",async()=>{
  const {store,agents,timer,result,routines}=fixture();
  const id=crypto.randomUUID(),request=crypto.randomUUID();
  const peer={...employee,id:crypto.randomUUID(),work_session_id:"different-session"};
  const routine={...routines[0],id:"peer-routine",name:"different wording",target:{type:"existing_session",
    session_id:peer.work_session_id,instructions:"private text "+id},metadata:{aicafe_managed_routine:"true",
    aicafe_request_digest:"receipt",aicafe_request_id:request}};
  const visible={id,kind:"decision",role:null as string|null};
  Object.assign(store,{
    employees:async()=>[employee,peer],
    cafeKnowledge:async()=>[visible],
    workRequest:async(_c:unknown,r:{id:string})=>r.id===request?
      {native_id:routine.id,recipient_id:peer.id,input_digest:"receipt"}:undefined,
  });
  Object.assign(agents,{routines:async function*(session:string){
    if(session===peer.work_session_id)yield routine;
    else yield* routines;
  }});
  await timer("scheduled_work","Review "+id);
  expect(result).toHaveBeenLastCalledWith({status:"already_scheduled",decisionId:id,run_at:schedule.run_at});
  expect(JSON.stringify(result.mock.calls)).not.toContain("private text");
  expect(agents.schedule).not.toHaveBeenCalled();
  // The caller's existing independent deadline is still the one returned
  // for an unrelated request at that same instant.
  await timer("scheduled_work");
  expect(result).toHaveBeenLastCalledWith({status:"already_scheduled",routine:routines[0]});
});

it("leaves a check a colleague already does then to them, even in other words, and never on a guess",async()=>{
  const {store,agents,timer,result,routines}=fixture();
  const peer={...employee,id:crypto.randomUUID(),name:"Maya",work_session_id:"different-session"};
  const theirs=(id:string,more={})=>({...routines[0],id,name:"Holiday opening",run_at:schedule.run_at+60,target:{type:"existing_session",session_id:peer.work_session_id,instructions:"Ask about "+id},
    metadata:{aicafe_managed_routine:"true"},...more});
  const listed=[theirs("daily",{type:"periodic"}),theirs("stopped",{status:"paused"}),theirs("next-week",{run_at:schedule.run_at+7*86_400}),theirs("evening",{run_at:schedule.run_at+8*3600}),theirs("hours")];
  const repeats=vi.fn(async()=>({at:[0],usage:undefined}));
  const spendLeft=vi.fn(async()=>1);
  Object.assign(store,{employees:async()=>[employee,peer],cafeKnowledge:async()=>[],cafeProfile:async()=>({timezone:"America/Los_Angeles"}),
    spendLeft,recordSpend:async()=>({left:1}),forgetMeter:async()=>{}});
  Object.assign(agents,{repeats,routines:async function*(session:string){ if(session===peer.work_session_id)yield* listed; else yield* routines; }});
  await timer("scheduled_work","Find out when we open over the holidays");
  // Only a one-time check at about the same time is compared: the same one later in the day can find something new.
  expect(repeats).toHaveBeenCalledExactlyOnceWith("check",schedule.name+": Find out when we open over the holidays",["Holiday opening: Ask about hours"]);
  expect(result).toHaveBeenLastCalledWith({status:"already_scheduled",by:"Maya",run_at:schedule.run_at+60,covers:"Holiday opening: Ask about hours"});
  expect(agents.schedule).not.toHaveBeenCalled();
  const warned=vi.spyOn(console,"warn").mockImplementation(()=>{});
  for(const answer of [async()=>({at:[],usage:undefined}),async()=>{throw new Error("offline");}]){
    repeats.mockImplementationOnce(answer as never);
    await timer("scheduled_work");
    expect(result).toHaveBeenLastCalledWith({status:"already_scheduled",routine:routines[0]});
  }
  // Past the café's weekly limit the comparison is not paid for either.
  repeats.mockClear(); spendLeft.mockResolvedValueOnce(0);
  await timer("scheduled_work");
  expect(repeats).not.toHaveBeenCalled();
  expect(result).toHaveBeenLastCalledWith({status:"already_scheduled",routine:routines[0]});
  warned.mockRestore();
});

/** A plan's check in the shapes a real session gave on Dec 24, 2026 under a reached spending limit: OpenAI reports the
 * delivery as completed, and the turn it started failed. */
async function refusedCheck() {
  const { workforce, session, store } = fixture();
  const due = Math.floor(Date.now() / 1000) - 600, plan = { id: crypto.randomUUID(), revision: 2 }, basis: unknown[] = [];
  const review = { employeeId: employee.id, due, method: "Count the mochas sold", metric: "mochas", unit: "mochas", target: 1, direction: "at_least" };
  const authorized = vi.fn(async (): Promise<unknown> => employee), current = { ...employee };
  const receipt = { native_id: "check", dispatched: true, recipient_id: employee.id, input_digest: "digest" };
  Object.assign(store, { authorizedEmployee: authorized, employee: async () => current,
    cafeKnowledge: async () => [{ ...plan, role: null, author: "owner", author_id: owner.userId, evidence: { basis, review, choice: { accepted: true } } }],
    workRequest: async () => receipt, recordRequest: async (_c: unknown, _r: unknown, id: string) => { receipt.native_id = id; } });
  const check = { id: "check", type: "once", name: "Count mochas", run_at: due, metadata: { aicafe_request_id: workforce.reviewRequest(owner, plan as never).id, aicafe_request_digest: "digest" },
    target: { type: "existing_session", session_id: session.id, instructions: review.method + "\n" + JSON.stringify({ decision: plan, basis }) } };
  const delivery = (id: string, routine: typeof check, created_at: number) => ({ id, status: "completed", automation_id: routine.id, scheduled_at: routine.run_at,
    created_at, session_id: routine.target.session_id, source: { type: "automation", automation: routine } });
  const deliveries: Record<string, object[]> = { check: [delivery("first", check, due)] };
  const failed = (code: string) => ({ status: "failed", created_at: due + 1, error: { code } });
  const done = (after: number) => ({ status: "completed", created_at: due + after });
  const native = { turns: { [session.id]: [failed("usage_limit_exceeded")] } as Record<string, object[]>, retired: [] as string[] };
  // OpenAI refuses to move or reschedule a one-time routine that has run, so only a new one can be created.
  const listed: object[] = [{ ...check, status: "completed" }];
  const create = vi.fn(async (fields: Pick<typeof check, "run_at" | "target" | "name" | "metadata">) => {
    const again = { ...check, ...fields, id: "again", status: "active" };
    listed.push(again);
    deliveries.again = [delivery("second", again, due + 301)];
    return again;
  });
  const { ManagedAgents } = await import("../ai/managed-agents");
  const page = <T,>(data: T[]) => ({ data, async *[Symbol.asyncIterator]() { yield* data; } });
  const automations = { create, list: () => page(listed), invocations: { list: async (id: string) => page(deliveries[id]) } };
  const sessions = { turns: { list: (id: string) => page(native.turns[id]) },
    retrieve: async (id: string): Promise<object> => ({ ...session, id, status: "in_progress", agent: { ...session.agent, model: agents["model"], tools: [] },
      environment: { type: native.retired.includes(id) ? "openai_hosted" : "none" } }) };
  const agents = new ManagedAgents({ beta: { agents: { automations, sessions } } } as never, "fixture", "https://cafe.test/mcp");
  Object.assign(workforce, { agents });
  return { native, create, authorized, current, failed, done, session, check,
    answerable: async (...unread: string[]) => (await workforce["checksIn"](owner, employee.id, session.id, unread.map(turn_id => ({ turn_id })) as never)).map(({ shown }) => shown.turns),
    repeat: (workedIn = session.id) => workforce["repeatRefusedChecks"](owner, employee.id, workedIn),
    ran: async () => (await workforce["dueReviews"](owner, employee.id, current.work_session_id)).map(({ invocation }) => invocation) };
}

it("asks for a plan's check again after the AI service refused it, once the employee has worked again", async () => {
  const { native, create, done, check, session, repeat, ran } = await refusedCheck();
  const turns = native.turns[session.id];
  // Other work can start between the delivery's creation and its arrival, and nothing says which turn is the check's.
  turns.push(done(0));
  expect(await ran()).toEqual([]);
  // The employee's next work was done, so the service answers. A second report of that work asks for nothing more.
  turns.unshift(done(300));
  await repeat();
  turns.unshift(done(302));
  await repeat();
  expect(create).toHaveBeenCalledExactlyOnceWith({ type: "once", name: check.name, run_at: expect.any(Number), target: check.target, metadata: check.metadata }, { maxRetries: 0 });
  expect(create.mock.calls[0][0].run_at).toBeGreaterThan(Date.now() / 1000);
  // The second one ran: it is the check now.
  expect(await ran()).toEqual(["second"]);
});

it("answers a plan's check from every reading since the plan's time, also one learned from before the check arrived", async () => {
  const { native, done, session, answerable } = await refusedCheck();
  // On Dec 24, 2026 an employee counted the sales in other work minutes before the check arrived, and then only said so.
  native.turns[session.id] = [{ id: "told", ...done(70) }, { id: "counted", ...done(10) }, { id: "too-soon", ...done(-10) }];
  expect(await answerable("told")).toEqual([["counted", "told"]]);
});

it("does not answer a plan's check from work before the plan's time, or from work that is not being learned from yet", async () => {
  const { native, done, session, answerable } = await refusedCheck();
  native.turns[session.id] = [{ id: "later", ...done(90) }, { id: "told", ...done(70) }, { id: "helper", subagent_id: "sub", ...done(60) }, { id: "too-soon", ...done(-10) }];
  expect(await answerable("too-soon")).toEqual([]);
  expect(await answerable("told")).toEqual([["told"]]);
});

it("asks again in the employee's current work, and never on the retired computer", async () => {
  const { native, create, current, done, session, repeat, ran } = await refusedCheck();
  native.retired.push(session.id);
  native.turns.today = [done(300)];
  // The day's new work has not replaced the old one yet.
  await expect(repeat("today")).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
  current.work_session_id = "today";
  await repeat("today");
  expect(create.mock.calls.map(([fields]) => fields.target.session_id)).toEqual(["today"]);
  expect(await ran()).toEqual(["second"]);
});

it("finds the check it scheduled again when OpenAI's answer to that was lost, instead of scheduling another", async () => {
  const { native, create, done, session, repeat, ran } = await refusedCheck();
  const { APIConnectionError } = await import("openai"), schedule = create.getMockImplementation()!;
  create.mockImplementation(async fields => { await schedule(fields); throw new APIConnectionError({ message: "lost" }); });
  native.turns[session.id].unshift(done(300));
  await expect(repeat()).rejects.toThrow("did not confirm");
  expect(await ran()).toEqual([]);
  await repeat();
  expect(create).toHaveBeenCalledTimes(1);
  expect(await ran()).toEqual(["second"]);
});

it("does not repeat a check while the service still refuses, without the owner's authority, or when the work itself failed", async () => {
  const { native, create, authorized, failed, done, session, repeat, ran } = await refusedCheck();
  await repeat();
  // A late report of work that finished before the refusal says nothing about the service now.
  native.turns.elsewhere = [done(0)];
  await repeat("elsewhere");
  native.turns[session.id].unshift(done(300));
  authorized.mockResolvedValueOnce(undefined);
  await expect(repeat()).rejects.toThrow("The employee is paused.");
  // The conversation it was delivered to is gone, with whatever says it was refused.
  const { NotFoundError } = await import("openai"), kept = native.turns;
  native.turns = new Proxy({}, { get: () => { throw new NotFoundError(404, undefined, "gone", new Headers()); } });
  await repeat();
  // Work that ran and failed on its own would only fail again: that check has run.
  native.turns = { ...kept, [session.id]: [done(300), failed("context_length_exceeded")] };
  await repeat();
  expect(create).not.toHaveBeenCalled();
  expect(await ran()).toEqual(["first"]);
});
