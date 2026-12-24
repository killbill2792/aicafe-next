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
