import { describe, expect, it } from "vitest";
import type { AgentSessionItem } from "../ai/managed-agents";
import type { Job, JobFacts, JobStatus, JobWork } from "../business/workforce-store";
import { libraryCards } from "../../lib/luna/workforce/responsibility-library";
import { cutOff, jobEnd, longestWaitMs, measuresOf, newJob, noted, periodOf, planState, runsAt, turnFacts, waitsFor, withMoved, withTurn, workMeasures } from "./jobs";
import { colleaguePrefix, planPrefix, standingInputs } from "./conversation-contract";

let step = 0;
const item = (turn_id: string, value: object) => ({ id: "i" + (++step), turn_id, status: "completed", ...value }) as unknown as AgentSessionItem;
const says = (turn: string, role: "user" | "assistant", text: string) => item(turn, { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] });
const facts = (more: Partial<JobFacts> = {}): JobFacts => ({ questions: [], staff: [], messages: [], ...more });

describe("what a run was for", () => {
  it("reads who started each run and what it asked for, whoever and whatever it is about", () => {
    const id = "11111111-1111-4111-8111-111111111111", reply = "22222222-2222-4222-8222-222222222222", plan = "33333333-3333-4333-8333-333333333333", from = "44444444-4444-4444-8444-444444444444";
    const read = turnFacts([
      ...standingInputs.map((text, i) => says("app" + i, "user", text)),
      says("owner", "user", "Order more cups"), item("owner", { type: "function_call", name: "prompt_user", call_id: "q1", arguments: "{}" }),
      item("owner", { type: "function_call", name: "manage_routine", call_id: "r1", arguments: JSON.stringify({ action: { operation: "create", schedule: { type: "once", name: "Check", run_at: 2_000, instructions: "Check it" } } }) }),
      item("owner", { type: "function_call", name: "manage_routine", call_id: "r2", arguments: JSON.stringify({ action: { operation: "create", schedule: { type: "once", name: "Reply?", run_at: 3_000, instructions: "Any reply?", purpose: "reply_check" } } }) }),
      // A follow-up the app did not set is no next step, whatever was asked for.
      ...["r3", "r4"].map(call => item("owner", { type: "function_call", name: "manage_routine", call_id: call, arguments: JSON.stringify({ action: { operation: "create", schedule: { type: "once", name: "Check", run_at: 4_000, instructions: "Check it" } } }) })),
      ...[["r1", "created"], ["r2", "created"], ["r3", "not_scheduled"], ["r4", "rejected"]].map(([call, status]) => item("owner", { type: "function_call_output", call_id: call, output: JSON.stringify({ status, routine: { id: "native-" + call } }) })),
      item("owner", { type: "mcp_call", name: "message_coworker", arguments: JSON.stringify({ requestId: id.toUpperCase() }), output: "{}" }),
      item("owner", { type: "mcp_call", name: "message_coworker", arguments: JSON.stringify({ requestId: reply }), output: { isError: true, content: [] } }),
      item("answer", { type: "function_call_output", call_id: "q1", output: "{}" }),
      item("clock", { type: "mcp_call", name: "stock_read", arguments: "{}", output: "3" }), item("clock", { type: "function_call_output", call_id: "q9", output: "{}" }),
      says("reply", "user", colleaguePrefix + JSON.stringify({ from: { id: from }, messageId: reply, replyTo: id, message: "Friday" })),
      says("untraced", "user", colleaguePrefix + "Friday"), says("plan", "user", planPrefix + "Order twice a week\n" + JSON.stringify({ decision: { id: plan, revision: 2 } })),
      item("open", { type: "mcp_call", name: "stock_read", status: "in_progress" }), says("later", "user", "Not read yet"),
    ]);
    expect(read.map(({ turn, from: { by } }) => turn + ":" + by)).toEqual([...standingInputs.map((_, i) => "app" + i + ":app"), "owner:owner", "answer:answers", "clock:clock", "reply:message", "untraced:app", "plan:plan"]);
    expect(read.find(turn => turn.turn === "owner")).toMatchObject({ questions: ["q1"], messages: [id], steps: [{ request: "r1", id: "native-r1", at: 2_000_000 }], used: true });
    expect(read.find(turn => turn.turn === "clock")).toMatchObject({ answered: ["q9"], used: true });
    expect(read.find(turn => turn.turn === "reply")).toMatchObject({ from: { id: reply, sender: from, replyTo: id, text: "Friday" }, used: false });
    expect(read.find(turn => turn.turn === "plan")).toMatchObject({ from: { id: plan } });
  });

  it("waits for people first, then for its own next step, and only as long as each can still come", () => {
    const now = 1_000_000_000_000, work: JobWork = { ...newJob({ title: "Cups" }), asked: { steps: [{ at: now - 1 }, { at: now + 60_000 }] } };
    expect(waitsFor(work, facts({ messages: [{ who: "Tomas", at: now - 60_000 }], questions: [{ title: "Which size?", at: now }] }), now)).toMatchObject({ on: "owner", what: "Which size?" });
    expect(waitsFor(work, facts({ messages: [{ who: "Tomas", at: now - 60_000 }] }), now)).toMatchObject({ on: "colleague", who: "Tomas" });
    // Nobody answered for half a day: that is looked at with what there is, instead of waiting for ever.
    expect(waitsFor(work, facts({ messages: [{ who: "Tomas", at: now - 13 * 3_600_000 }] }), now)).toEqual({ on: "later", until: now + 60_000 });
    expect(waitsFor({ ...work, asked: { steps: [{ at: now - 1 }] } }, facts({ questions: [{ title: "Which size?", at: now - longestWaitMs }] }), now)).toBeUndefined();
  });

  it("moves and drops its next step with the follow-up it set, and only when that was done", () => {
    const ask = (call: string, action: object, status: string) => [item("t", { type: "function_call", name: "manage_routine", call_id: call, arguments: JSON.stringify({ action }) }), item("t", { type: "function_call_output", call_id: call, output: JSON.stringify({ status }) })];
    const work: JobWork = { ...newJob({ title: "Cups" }), asked: { steps: [{ at: 1, id: "a" }, { at: 2, id: "b" }] } };
    const moved = (...items: Parameters<typeof turnFacts>[0]) => withMoved(work, turnFacts(items)[0].moved).asked!.steps;
    expect(moved(...ask("1", { operation: "stop", id: "a" }, "updated"), ...ask("2", { operation: "reschedule", id: "b", run_at: 9 }, "updated"))).toEqual([{ at: 9_000, id: "b" }]);
    expect(moved(...ask("1", { operation: "stop", id: "a" }, "rejected"), ...ask("2", { operation: "stop", id: "c" }, "updated"))).toEqual(work.asked!.steps);
  });

  it("closes a question in a chat with the owner's next words, and keeps what was asked elsewhere", () => {
    const asked = turnFacts([says("a", "user", "Order cups"), item("a", { type: "function_call", name: "prompt_user", call_id: "q1", arguments: "{}" })])[0], next = turnFacts([says("b", "user", "The large ones")])[0];
    const work = withTurn({ ...newJob({ title: "Cups" }), asked: { questions: [{ session: "other", call: "q0" }] } }, "chat", asked, true, []);
    expect(work).toMatchObject({ turns: [{ session: "chat", turn: "a" }], asked: { questions: [{ session: "other", call: "q0" }, { session: "chat", call: "q1" }] } });
    // The same end delivered twice adds nothing.
    expect(withTurn(work, "chat", asked, true, [])).toEqual(work);
    expect(withTurn(work, "chat", next, true, []).asked?.questions).toEqual([{ session: "other", call: "q0" }]);
    // A colleague's run adds what it asked for, and no turns of its own.
    expect(withTurn(work, "helper", next, false, []).turns).toEqual(work.turns);
  });

  it("reads a plan's state from the owner's answer and its own finding", () => {
    const now = 1_000_000_000_000, plan = { asked: now - 1_000 }, outcome = (result: string) => ({ ...plan, accepted: true, due: now, outcome: { result, comparison: "It sold 5." } }) as JobFacts["plan"];
    expect(planState(plan, now)).toMatchObject({ status: "waiting", wait: { on: "owner" } });
    expect(planState({ asked: now - longestWaitMs }, now)).toMatchObject({ status: "no_longer_needed" });
    expect(planState({ ...plan, accepted: false, note: "Too dear" }, now)).toEqual({ status: "declined", why: "Too dear" });
    expect(planState({ ...plan, accepted: true, due: now + 5 }, now)).toEqual({ status: "waiting", wait: { on: "result", until: now + 5 } });
    expect(["met", "missed", "unimplemented", "unknown", "inconclusive"].map(result => planState(outcome(result), now)!.status)).toEqual(["completed", "completed", "no_longer_needed", "waiting", "unknown"]);
    expect(planState({ ...plan, withdrawn: true }, now)).toMatchObject({ status: "no_longer_needed" });
  });

  it("keeps a responsibility due until its period ends, and a request that was not done as not done", () => {
    const seen = { worked: new Set(["read-1"]), reads: new Map([["read-1", {}]]) }, answer = (now: string, from: string[] = []) => ({ now, from, result: "", needs: "" }) as Parameters<typeof jobEnd>[0];
    expect(jobEnd(answer("not_done"), seen, { occurrence: { key: "AICAFE:own-1", day: "2027-03-01" } }, 0)).toEqual({ status: "scheduled" });
    expect(jobEnd(answer("not_done"), seen, { occurrence: { key: "day", day: "2027-03-01" } }, 0)).toMatchObject({ status: "failed" });
    // An answer in words finishes what was asked in words, never scheduled work.
    expect(jobEnd(answer("completed", ["reply-1"]), seen, {}, 0)).toMatchObject({ status: "completed" });
    expect(jobEnd(answer("completed", ["reply-1"]), seen, { occurrence: { key: "day", day: "2027-03-01" } }, 0)).toMatchObject({ status: "unknown" });
  });

  it("asks for everything that had to be looked at, and tells nothing new from not looked", () => {
    const seen = { worked: new Set(["read-1"]), reads: new Map([["read-1", {}]]) }, answer = (now: string, looked = {}) => ({ now, from: ["read-1"], result: "", needs: "", looked }) as Parameters<typeof jobEnd>[0], must = ["Stock", "Orders"];
    expect(jobEnd(answer("nothing_new", { "must-1": "read-1", "must-2": "read-1" }), seen, {}, 0, must)).toMatchObject({ status: "completed", nothingNew: true });
    expect(jobEnd(answer("nothing_new", { "must-1": "read-1", "must-2": null }), seen, {}, 0, must)).toEqual({ status: "failed", why: "It said nothing was new without looking at orders." });
    expect(jobEnd(answer("could_not_check"), seen, {}, 0, must)).toMatchObject({ status: "blocked" });
    expect(jobEnd(answer("completed", { "must-1": "read-1", "must-2": null }), seen, {}, 0, must)).toEqual({ status: "completed", why: "Not looked at: orders." });
  });

  it("gives every responsibility the same measures, whoever wrote it, and takes only what its words say", () => {
    const every = (instructions: string) => measuresOf({ instructions }).every;
    expect([every("Each morning count the till."), every("On Friday, and each Monday, call the depot."), every("Once a month read the meters."), every("Twice a week sweep."), every("Every quarter review."), every("When a parcel comes, log it.")])
      .toEqual(["day", "week", "month", "week", "quarter", undefined]);
    expect(measuresOf({ instructions: "Each Monday post.", measures: { every: "month", reads: ["x"] } })).toEqual({ every: "month", reads: ["x"] });
    // Every card of the library that says how often is due that often. The others are part of the day's work.
    const due = Object.groupBy(libraryCards, card => measuresOf(card).every ?? "none");
    expect(libraryCards.filter(card => card.measures).map(card => card.id)).toEqual(["AICAFE:feature-of-the-week"]);
    expect([due.day!.map(card => card.id), due.none!.length < libraryCards.length / 2]).toEqual([["AICAFE:google-review-replies"], true]);
  });

  it("keeps whether work could run, whether the employee finished it and whether it helped apart", () => {
    const job = (status: JobStatus, more: Partial<Job["work"]> = {}): Job => ({ id: status, employeeId: "e", status, at: 0, settledAt: 0, work: { title: "t", occurrence: { key: "day", day: "2027-03-01" }, turns: [], attempts: [], ...more } });
    const jobs = [job("completed"), job("completed"), job("failed", { why: "It was not done." }), job("failed", { why: cutOff }), job("refused"), job("not_started"), job("waiting"), job("blocked"), job("scheduled"),
      job("no_longer_needed", { attempts: [{ at: 0, status: "refused" }] }), job("no_longer_needed", { into: "next", attempts: [{ at: 0, status: "failed", why: "It was not done." }] }), job("declined", { occurrence: undefined, plan: "p" }), job("completed", { occurrence: undefined })];
    expect(workMeasures(jobs, ["met", "missed", "inconclusive", "met"])).toEqual({ ran: [6, 10], finished: [3, 5], worked: [2, 3] });
    // A request turned away along the way is kept on the job, and the run it was made in still ran.
    const asked = { attempts: [{ at: 0, status: "refused" as const, request: "routine" as const }] };
    expect(workMeasures([job("completed", asked), job("scheduled", asked)], [])).toEqual({ ran: [1, 1], finished: [1, 1], worked: [0, 0] });
    expect(noted(newJob({ title: "t", ...asked }), "refused", 1).attempts).toHaveLength(2);
    expect(workMeasures([], [])).toEqual({ ran: [0, 0], finished: [0, 0], worked: [0, 0] });
  });

  it("knows which day, week, month and quarter work belongs to, and when a written schedule runs", () => {
    expect((["day", "week", "month", "quarter"] as const).map(every => periodOf(every, "2027-03-03"))).toEqual(["2027-03-03", "2027-03-01", "2027-03-01", "2027-01-01"]);
    expect(periodOf("week", "2027-03-07")).toBe("2027-03-01");
    expect(runsAt("0 9 * * *", "2027-03-03")).toBe(9);
    expect(runsAt("30 7 * * 1-5", "2027-03-03")).toBe(7.5);
    expect(runsAt("30 7 * * MON,FRI", "2027-03-03")).toBeNull();
    expect(runsAt("0 9 * * 5-1", "2027-03-07")).toBe(9);
    // Written another way, only its deliveries can say when it runs.
    for (const other of ["0 9 1 * *", "*/5 * * * *", "0 9 * * 1#2", "0 25 * * *", "0 9 * *", ""]) expect(runsAt(other, "2027-03-03")).toBeUndefined();
  });
});
