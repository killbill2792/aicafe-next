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
    admitInput: async () => new Date(), cafeProfile: async () => ({ name: "Café", timezone: "America/Los_Angeles", currency: "USD" }),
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

it("reads a café's time zone once for many messages, and again after a while", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const { workforce, store } = fixture(), read = vi.spyOn(store, "cafeProfile");
  for (let i = 0; i < 20; i++) expect(await workforce.cafeZone(owner.businessId)).toBe("America/Los_Angeles");
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValueOnce({ name: "Café", timezone: "Asia/Aden", currency: "USD" });
  expect(await workforce.cafeZone("another café")).toBe("Asia/Aden");
  vi.setSystemTime(Date.now() + 11 * 60_000);
  await workforce.cafeZone(owner.businessId);
  expect(read).toHaveBeenCalledTimes(3);
});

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
  Object.assign(store, { responsibilitySwitches: async () => switched });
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
  Object.assign(store,{employees:async()=>[employee,peer],cafeKnowledge:async()=>[],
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
  const plans: object[] = [{ ...plan, role: null, author: "owner", author_id: owner.userId, evidence: { basis, review, choice: { accepted: true } } }];
  Object.assign(store, { authorizedEmployee: authorized, employee: async () => current,
    cafeKnowledge: async () => plans,
    employeeRequests: async () => [{ ...receipt, kind: "routine", request_id: check.metadata.aicafe_request_id }],
    workRequest: async () => receipt, recordRequest: async (_c: unknown, _r: unknown, id: string) => { receipt.native_id = id; } });
  const check = { id: "check", type: "once", name: "Count mochas", created_at: due - 3600, run_at: due, metadata: { aicafe_request_id: workforce.reviewRequest(owner, plan as never).id, aicafe_request_digest: "digest" },
    target: { type: "existing_session", session_id: session.id, instructions: review.method + "\n" + JSON.stringify({ decision: plan, basis }) } };
  const delivery = (id: string, routine: typeof check, created_at: number) => ({ id, status: "completed", automation_id: routine.id, scheduled_at: routine.run_at,
    created_at, session_id: routine.target.session_id, source: { type: "automation", automation: routine } });
  const deliveries: Record<string, object[]> = { check: [delivery("first", check, due)] };
  const failed = (code: string) => ({ status: "failed", created_at: due + 1, error: { code } });
  const done = (after: number) => ({ status: "completed", created_at: due + after });
  const native = { turns: { [session.id]: [failed("usage_limit_exceeded")] } as Record<string, object[]>, retired: [] as string[],
    /** What a turn left behind, and which session each day's work took over from. */
    items: {} as Record<string, object[]>, before: {} as Record<string, string> };
  // OpenAI refuses to move or reschedule a one-time routine that has run, so only a new one can be created.
  const listed: object[] = [{ ...check, status: "completed" }];
  const create = vi.fn(async (fields: Pick<typeof check, "run_at" | "target" | "name" | "metadata">) => {
    const id = deliveries.again ? "once-more" : "again";
    const again = { ...check, ...fields, id, status: "active", created_at: due + 300 + listed.length };
    listed.push(again);
    deliveries[id] = [delivery("second", again, due + 301)];
    return again;
  });
  const { ManagedAgents } = await import("../ai/managed-agents");
  const page = <T,>(data: T[]) => ({ data, async *[Symbol.asyncIterator]() { yield* data; } });
  const automations = { create, list: ({ session_id }: { session_id: string }) => page(listed.filter(routine => (routine as typeof check).target.session_id === session_id)), invocations: { list: async (id: string) => page(deliveries[id]) } };
  const sessions = { turns: { list: (id: string) => page(native.turns[id]), items: { list: (turn: string) => page(native.items[turn] ?? []) } },
    retrieve: async (id: string): Promise<object> => ({ ...session, id, metadata: { ...session.metadata, ...(native.before[id] ? { aicafe_predecessor: native.before[id] } : {}) }, status: "in_progress", agent: { ...session.agent, model: agents["model"], tools: [] },
      environment: { type: native.retired.includes(id) ? "openai_hosted" : "none" } }) };
  const agents = new ManagedAgents({ beta: { agents: { automations, sessions } } } as never, "fixture", "https://cafe.test/mcp");
  Object.assign(workforce, { agents });
  return { native, create, authorized, current, failed, done, session, check, plans, listed, deliveries, delivery, receipt, workforce, due,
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

/** An employee's own one-time job in the shape a real one had on Dec 28, 2026: delivered as "completed", its run refused by the
 * usage limit, and the next work finished in the following day's session. */
async function refusedFollowUp() {
  const kit = await refusedCheck(), { native, current, session, done, due, listed, deliveries, delivery, plans, check, failed } = kit;
  plans.length = 0;
  const job = { ...check, name: "Retry the test readout", status: "completed", metadata: { aicafe_request_id: "44444444-4444-4444-8444-444444444444", aicafe_request_digest: "digest", aicafe_managed_routine: "true" },
    target: { ...check.target, instructions: "Read the test's sales and tell the owner" } };
  listed.splice(0, 1, job);
  deliveries.check = [delivery("first", job, due)];
  native.turns = { [session.id]: [{ id: "refused", ...failed("usage_limit_exceeded") }], today: [{ id: "next-day", ...done(300) }] };
  native.items.refused = [{ type: "message", role: "user", content: [] }, { type: "reasoning", summary: [] }];
  native.before.today = session.id;
  current.work_session_id = "today";
  return { ...kit, job, shown: () => kit.workforce.refusedDelivery(owner, current as never, job as never, deliveries.check[0] as never) };
}

it("runs an employee's own one-time job again when the AI service refused it, once, in the next day's work", async () => {
  const { native, create, done, job, repeat, shown } = await refusedFollowUp();
  expect(await shown()).toEqual({ again: true });
  await repeat("today");
  native.turns.today.unshift({ id: "later", ...done(500) });
  await repeat("today");
  // In its own words, and still the employee's own to stop or move.
  expect(create).toHaveBeenCalledExactlyOnceWith({ type: "once", name: job.name, run_at: expect.any(Number), metadata: job.metadata,
    target: { ...job.target, session_id: "today" } }, { maxRetries: 0 });
  expect(await shown()).toEqual({ again: false });
});

it("still finds a refused job after days in which the service refused all work", async () => {
  const { native, create, current, session, failed, done, repeat } = await refusedFollowUp();
  native.turns = { [session.id]: native.turns[session.id], today: [{ id: "also-refused", ...failed("usage_limit_exceeded") }], back: [{ id: "first-done", ...done(400) }] };
  native.before.back = "today";
  current.work_session_id = "back";
  await repeat("today");
  expect(create).not.toHaveBeenCalled();
  await repeat("back");
  expect(create.mock.calls.map(([fields]) => fields.target.session_id)).toEqual(["back"]);
});

it("never runs an own job twice when the answer that it was set again was lost, however long ago that one ran", async () => {
  const { native, create, current, done, failed, receipt, listed, due, deliveries, repeat } = await refusedFollowUp();
  const { APIConnectionError } = await import("openai"), schedule = create.getMockImplementation()!;
  create.mockImplementationOnce(async fields => { await schedule(fields); throw new APIConnectionError({ message: "lost" }); });
  await expect(repeat("today")).rejects.toThrow("did not confirm");
  expect(receipt.native_id).toBe("check");
  // It ran and did its work, and a new day's session took over before the app looked again.
  const second = listed.at(-1) as { id: string; status: string };
  second.status = "completed";
  native.turns.today.unshift({ id: "ran", ...done(302) });
  native.turns.tomorrow = [{ id: "new-day", ...done(900) }];
  native.before.tomorrow = "today";
  current.work_session_id = "tomorrow";
  await repeat("tomorrow");
  expect(create).toHaveBeenCalledTimes(1);
  expect(receipt.native_id).toBe(second.id);
  // Had that one been refused as well, it is what is replaced now. The first is not taken for the new one.
  native.turns.today = [{ id: "refused-again", ...failed("usage_limit_exceeded"), created_at: due + 302 }];
  native.items["refused-again"] = [{ type: "message", role: "user", content: [] }];
  expect(deliveries.again).toHaveLength(1);
  await repeat("tomorrow");
  expect(create).toHaveBeenCalledTimes(2);
  expect(receipt.native_id).toBe("once-more");
});

it("never repeats an own job that may have done something, that somebody stopped, or that was set again", async () => {
  type Kit = Awaited<ReturnType<typeof refusedFollowUp>>;
  const cases: Record<string, (kit: Kit) => void> = {
    "it had started to work": ({ native }) => { native.items.refused.push({ type: "mcp_call", name: "message_coworker" }); },
    "it had said something": ({ native }) => { native.items.refused.push({ type: "message", role: "assistant", content: [] }); },
    "other work was running when it arrived": ({ native, session, done, due }) => { native.turns[session.id].push({ id: "before", ...done(-60), completed_at: due + 30 }); },
    "another run started with it and finished": ({ native, session, done }) => { native.turns[session.id].unshift({ id: "beside", ...done(20) }); },
    "it ran and failed by itself": ({ native, session, failed }) => { native.turns[session.id] = [{ id: "refused", ...failed("context_length_exceeded") }]; },
    "nothing shows that it ran at all": ({ native, session }) => { native.turns[session.id] = []; },
    "the owner or the employee stopped it": ({ job }) => { job.status = "paused"; },
    "the employee set it again": ({ listed, job }) => { listed.push({ ...job, id: "own", status: "active", target: { ...job.target, session_id: "today" } }); },
    "it was run again already": ({ receipt }) => { receipt.native_id = "another"; },
    "it was due more than a week ago": ({ job }) => { job.run_at -= 8 * 86_400; },
    "the owner set it up": ({ job }) => { delete (job.metadata as { aicafe_managed_routine?: string }).aicafe_managed_routine; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const kit = await refusedFollowUp();
    change(kit);
    await kit.repeat("today");
    expect(kit.create, name).not.toHaveBeenCalled();
  }
});

it("says a service could not be reached instead of offering to connect it, and points to the owner only for one known not to be connected", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { ToolFailure } = await import("../integration/business-mcp");
  const settings = { managedBy: "The owner connects these in Settings." };
  const unreached = (service: string) => ({ state: "could not be checked", detail: service + " could not be reached just now. This does not mean it is disconnected." });
  const states = async ({ toast, google, square }: { toast: () => Promise<unknown>; google: () => Promise<unknown>; square?: () => Promise<unknown> }) => {
    const workforce = new Workforce({} as never, {} as never, "fixture", async () => ({ locations: toast }) as never, true, {} as never, undefined, square && {} as never);
    vi.spyOn(workforce, "googleConnection").mockImplementation(google as never);
    if (square) vi.spyOn(workforce, "squareConnection").mockImplementation(square as never);
    return workforce["connections"](owner);
  };
  const down = async () => { throw new ToolFailure("AI Cafe could not read its own saved Toast connection just now."); };
  // The outage of Dec 27, 2026: Toast was connected and could not be reached. Nobody is asked to connect anything.
  const outage = await states({ toast: down, google: down, square: down });
  expect(outage).toEqual({ pointOfSale: { system: "Toast", ...unreached("Toast") }, square: unreached("Square"), googleWorkspace: unreached("Google") });
  expect(JSON.stringify(outage)).not.toMatch(/Settings|connectable/);
  expect(warned).toHaveBeenCalledWith("Connection could not be checked", { service: "Toast", detail: "AI Cafe could not read its own saved Toast connection just now." });
  // A new café, which has connected nothing yet.
  const none = async () => ({ locations: [] }), off = async () => ({ state: "disconnected", services: [] });
  expect(await states({ toast: none, google: off, square: off })).toEqual({ pointOfSale: { state: "not connected", connectable: ["Toast", "Square"], ...settings },
    square: { state: "disconnected", ...settings }, googleWorkspace: { state: "disconnected", services: [], ...settings } });
  // A service that could not be checked is not offered beside one that is known not to be connected.
  expect(await states({ toast: none, google: down, square: down })).toMatchObject({ pointOfSale: { connectable: ["Toast"] } });
  // Everything connected: nothing to connect, so nobody to ask.
  const all = ["gmail", "drive", "calendar", "sheets", "docs"], on = async () => ({ state: "connected", services: all });
  expect(await states({ toast: async () => ({ locations: [{}] }), google: on })).toEqual({ pointOfSale: { system: "Toast", state: "connected" }, googleWorkspace: { state: "connected", services: all } });
  // Google with only some of its services: the owner can add the others.
  expect(await states({ toast: none, google: async () => ({ state: "connected", services: ["gmail"] }) })).toMatchObject({ googleWorkspace: { services: ["gmail"], ...settings } });
  warned.mockRestore();
});
