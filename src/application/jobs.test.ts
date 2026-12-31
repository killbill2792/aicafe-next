import { describe, expect, it } from "vitest";
import type { AgentSessionItem } from "../ai/managed-agents";
import type { Job, JobFacts, JobStatus, JobWork } from "../business/workforce-store";
import { jobStatuses } from "../business/workforce-store";
import { libraryCards, type Due } from "../../lib/luna/workforce/responsibility-library";
import { addCalendarDays, clockTime, dueWords, localClock } from "./cafe-clock";
import { switchedOnResponsibilities } from "./workforce";
import { cutOff, dueSince, jobEnd, joined, jobEnding, jobEntry, jobLines, longestWaitMs, newJob, noted, periodOf, planState, runsAt, shownJob, turnFacts, waitsFor, withMoved, withTurn, workMeasures } from "./jobs";
import { colleaguePrefix, planPrefix, standingInputs } from "./conversation-contract";

let step = 0;
const item = (turn_id: string, value: object) => ({ id: "i" + (++step), turn_id, status: "completed", ...value }) as unknown as AgentSessionItem;
/** What a function call gave, as OpenAI returns it. */
const given = (value: object) => [{ type: "input_text", text: JSON.stringify(value) }];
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
      ...[["r1", "created"], ["r2", "created"], ["r3", "not_scheduled"], ["r4", "rejected"]].map(([call, status]) => item("owner", { type: "function_call_output", call_id: call, output: given({ status, routine: { id: "native-" + call } }) })),
      item("owner", { type: "mcp_call", name: "message_coworker", arguments: JSON.stringify({ requestId: id.toUpperCase() }), output: "{}" }),
      item("owner", { type: "mcp_call", name: "message_coworker", arguments: JSON.stringify({ requestId: reply }), output: { isError: true, content: [] } }),
      item("answer", { type: "function_call_output", call_id: "q1", output: given({}) }),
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
    const ask = (call: string, action: object, status: string) => [item("t", { type: "function_call", name: "manage_routine", call_id: call, arguments: JSON.stringify({ action }) }), item("t", { type: "function_call_output", call_id: call, output: given({ status }) })];
    const work: JobWork = { ...newJob({ title: "Cups" }), asked: { steps: [{ at: 1, id: "a" }, { at: 2, id: "b" }] } };
    const moved = (...items: Parameters<typeof turnFacts>[0]) => withMoved(work, turnFacts(items)[0].moved).asked!.steps;
    expect(moved(...ask("1", { operation: "stop", id: "a" }, "updated"), ...ask("2", { operation: "reschedule", id: "b", run_at: 9 }, "updated"))).toEqual([{ at: 9_000, id: "b" }]);
    expect(moved(...ask("1", { operation: "stop", id: "a" }, "rejected"), ...ask("2", { operation: "stop", id: "c" }, "updated"))).toEqual(work.asked!.steps);
  });

  it("closes a question in a chat with the owner's next words, and keeps what was asked elsewhere", () => {
    const asked = turnFacts([says("a", "user", "Order cups"), item("a", { type: "function_call", name: "prompt_user", call_id: "q1", arguments: "{}" })])[0], next = turnFacts([says("b", "user", "The large ones")])[0];
    const work = withTurn({ ...newJob({ title: "Cups" }), asked: { questions: [{ session: "other", call: "q0" }] } }, "chat", asked, undefined, []);
    expect(work).toMatchObject({ turns: [{ session: "chat", turn: "a" }], asked: { questions: [{ session: "other", call: "q0" }, { session: "chat", call: "q1" }] } });
    // The same end delivered twice adds nothing.
    expect(withTurn(work, "chat", asked, undefined, [])).toEqual(work);
    expect(withTurn(work, "chat", next, undefined, []).asked?.questions).toEqual([{ session: "other", call: "q0" }]);
    // A colleague's run adds what it asked for, and no turns of its own.
    expect(withTurn(work, "helper", next, "helper", []).turns).toEqual(work.turns);
    // Each colleague's part is kept apart, the most that they did counts, and a run of its own adds nothing to it.
    const adds = (work: JobWork, who: string | undefined, did: object) => withTurn(work, "s", { ...next, ...did }, who, []);
    const both = adds(adds(adds(work, "a", { changed: true }), "b", {}), "a", { looked: true });
    expect(both.helped).toEqual({ a: "did", b: "said" });
    expect(adds(both, "b", { looked: true }).helped).toEqual({ a: "did", b: "looked" });
    expect(adds(both, undefined, { changed: true }).helped).toEqual(both.helped);
    expect(joined(both, adds(work, "c", { looked: true }), "s").helped).toEqual({ a: "did", b: "said", c: "looked" });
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

  /** The rules for how a job ends, as the owner gave them. `do` is one entry of work: read, act, told (someone's word that counts), reply, or a read that failed. */
  describe("how a job ends", () => {
    type Answer = Parameters<typeof jobEnd>[0];
    const seen = { worked: new Set(["read-1", "read-2", "act-1", "told-1"]), did: new Set(["act-1", "told-1"]), reads: new Set(["read-1", "read-2", "told-1"]), tried: new Set(["bad-1"]), part: new Map([["half-1", "facebook"]]) };
    const end = (asked_for: Answer["asked_for"], now: Answer["now"], from: string[], more: Partial<Answer> & { key?: string; must?: string[] } = {}) => {
      const { key, must, ...rest } = more;
      return jobEnd({ asked_for, now, from, result: "", needs: "", ...rest }, seen, key ? { occurrence: { key, day: "2027-03-01" } } : {}, 0, must);
    };
    const day = { key: "day" }, card = { key: "AICAFE:own-1" };
    it.each<[string, JobStatus, ReturnType<typeof end>]>([
      ["an act that worked finishes what had to be done", "completed", end("action", "completed", ["act-1"])],
      ["someone's word that they did it finishes it too", "completed", end("action", "completed", ["told-1"])],
      ["words alone never finish something to be done", "unknown", end("action", "completed", ["reply-1"])],
      ["a look never finishes something to be done", "unknown", end("action", "completed", ["read-1"])],
      ["an act that failed finishes nothing", "unknown", end("action", "completed", ["bad-1", "reply-1"])],
      ["naming nothing finishes nothing", "unknown", end("action", "completed", [])],
      ["naming an entry that is not there finishes nothing", "unknown", end("action", "completed", ["read-99", "act-7"])],
      ["an answer in words finishes a question that words answer", "completed", end("answer", "completed", ["reply-1"])],
      ["a figure needs a read", "completed", end("figures", "completed", ["read-1"])],
      ["a figure in words alone is not looked up", "unknown", end("figures", "completed", ["reply-1"])],
      ["a figure from a read that failed is not looked up", "unknown", end("figures", "completed", ["bad-1"])],
      ["scheduled work never ends on words", "unknown", end("answer", "completed", ["reply-1"], day)],
      ["a run with no tool and no words is not finished", "unknown", end("answer", "completed", [], day)],
      ["a request that reached some places only is not finished", "failed", end("action", "completed", ["act-1", "half-1"])],
      ["a part that was not done is not finished", "failed", end("action", "completed", ["act-1"], { left: "The third post" })],
      ["nothing left out is finished", "completed", end("action", "completed", ["act-1"], { left: " " })],
      ["what needs someone waits", "waiting", end("action", "waiting", [], { needs: "The key" })],
      ["what misses access is blocked", "blocked", end("figures", "blocked", [], { needs: "A sign-in" })],
      ["what could not be read is not done and not failed", "blocked", end("figures", "could_not_check", ["bad-1"], { needs: "The till" })],
      ["a chance that passed is no longer needed", "no_longer_needed", end("action", "no_longer_needed", [], { result: "The offer ended on Sunday." })],
      ["what was asked and not done failed", "failed", end("action", "not_done", [])],
      ["the day's own work that was not done failed", "failed", end("figures", "not_done", [], day)],
      ["a responsibility with days left is still due", "scheduled", end("action", "not_done", [], card)],
      ["thanks asks for nothing", "no_longer_needed", end("nothing", "completed", ["reply-1"])],
    ])("%s", (_rule, status, state) => { expect(state.status).toBe(status); });

    it("never ends or blocks a job without saying why", () => {
      for (const state of [end("action", "completed", []), end("figures", "completed", []), end("action", "completed", ["half-1", "act-1"]), end("action", "blocked", []), end("figures", "could_not_check", []), end("action", "not_done", []), end("answer", "nothing_new", [])]) expect(state.why, state.status).toMatch(/\S/);
      expect(end("action", "completed", ["act-1", "half-1"], { result: "On Instagram." })).toMatchObject({ result: "On Instagram.", why: "Only a part was done. Not done: facebook." });
      expect(end("action", "completed", ["act-1"], { left: "The third post." })).toMatchObject({ why: "Only a part was done. Not done: The third post." });
      expect(end("nothing", "completed", ["reply-1"])).toMatchObject({ nothing: true });
      // Nothing to do on a scheduled day is still that day's work.
      expect(end("nothing", "nothing_new", ["read-1"], day)).toMatchObject({ status: "completed", nothingNew: true });
    });

    const must = ["Sales", "Stock", "Orders"], look = (...ids: (string | null)[]) => ({ must, looked: Object.fromEntries(ids.map((id, i) => ["must-" + (i + 1), id])) });
    it.each<[string, JobStatus, string | undefined, ReturnType<typeof end>]>([
      ["everything was looked at", "completed", undefined, end("figures", "completed", ["read-1"], { ...card, ...look("read-1", "read-2", "read-1") })],
      ["one check of three was never made, and it says done", "unknown", "It was not checked against orders.", end("figures", "completed", ["read-1"], { ...card, ...look("read-1", "read-2", null) })],
      ["one check of three was never made, and it says nothing new", "failed", "It said nothing was new without looking at orders.", end("figures", "nothing_new", ["read-1"], { ...card, ...look("read-1", "read-2", null) })],
      ["a check was tried and gave nothing, and it says done", "blocked", "It could not look at orders.", end("figures", "completed", ["read-1"], { ...card, ...look("read-1", "read-2", "bad-1") })],
      ["a check was tried and gave nothing, and it says nothing new", "blocked", "It could not look at orders.", end("figures", "nothing_new", ["read-1"], { ...card, ...look("read-1", "read-2", "bad-1") })],
      ["a check names an entry that is not there", "unknown", "It was not checked against orders.", end("figures", "completed", ["read-1"], { ...card, ...look("read-1", "read-2", "read-44") })],
      ["a check names words", "unknown", "It was not checked against orders.", end("figures", "completed", ["read-1"], { ...card, ...look("read-1", "read-2", "reply-1") })],
      ["the answer leaves the checks out", "unknown", "It was not checked against sales, stock, orders.", end("figures", "completed", ["read-1"], { ...card, must })],
      ["the act itself is named as the check", "unknown", "It was not checked against orders.", end("action", "completed", ["act-1"], { ...card, ...look("read-1", "read-2", "act-1") })],
      ["nothing new after every check", "completed", undefined, end("figures", "nothing_new", [], { ...card, ...look("read-1", "read-2", "read-1") })],
      ["nothing new with nothing required and nothing read", "failed", "It said nothing was new without checking.", end("figures", "nothing_new", ["reply-1"], day)],
    ])("holds it against what it had to look at: %s", (_case, status, why, state) => { expect([state.status, state.why]).toEqual([status, why]); });
  });

  describe("when work is due", () => {
    /** The days of 2027 on which a new time of this work begins. */
    const begins = (due: Due | undefined) => { const days = new Set<string>(); for (let day = "2027-01-01"; day <= "2027-12-31"; day = addCalendarDays(day, 1)) { const since = dueSince(due, day); if (since === day) days.add(day); } return [...days]; };
    const weekday = (day: string) => new Date(day + "T12:00:00Z").getUTCDay();
    // Read from the words of each card, one by one, not from its `due`.
    const says: Record<string, string> = Object.fromEntries(Object.entries({
      daily: "google-review-replies pastry-order leftovers-count", mondays: "google-listing more-google-reviews feature-of-the-week guest-photo-repost short-staff-videos sales-tax-set-aside bills-ahead supplier-bill-check breaks-overtime schedule-draft weekly-scorecard holidays-events",
      "twice a week": "delivery-refunds", monthly: "swipe-through-post meet-the-team neighbors-events inspection-ready responsibility-check-up", "on the 3rd": "accountant-pack", quarterly: "neighbor-collab small-price-check card-fees items-to-drop hours-worth-it",
      "twice a year": "better-supplier-prices", "November and June": "minimum-wage", "before each season": "seasonal-drink",
      "when it happens": "todays-special-story offer-post slow-hour-offer tax-dates tip-tax-credit supplies-order cost-per-drink equipment-care time-card-check tip-split call-out-cover new-hire-plan hiring-help day-off paperwork-dates",
    }).flatMap(([how, ids]) => ids.split(" ").map(id => ["AICAFE:" + id, how])));
    it("is stated for every card of the library, one by one, as its own words say it", () => {
      expect(libraryCards.map(card => card.id).sort()).toEqual(Object.keys(says).sort());
      const fits: Record<string, (days: string[]) => boolean> = {
        daily: days => days.length === 365, mondays: days => days.length === 52 && days.every(day => weekday(day) === 1), "twice a week": days => days.length === 104 && new Set(days.map(weekday)).size === 2,
        monthly: days => days.length === 12 && days.every(day => day.endsWith("-01")), "on the 3rd": days => days.length === 12 && days.every(day => day.endsWith("-03")),
        quarterly: days => days.join() === "2027-01-01,2027-04-01,2027-07-01,2027-10-01", "twice a year": days => days.length === 2, "November and June": days => days.map(day => day.slice(5, 7)).join() === "06,11",
        "before each season": days => days.length === 4 && ["03-20", "06-21", "09-22", "12-21"].every((season, i) => (Date.parse("2027-" + season) - Date.parse(days[i])) / 86_400_000 === 42), "when it happens": days => !days.length };
      expect(libraryCards.filter(card => !fits[says[card.id]](begins(card.due))).map(card => card.id)).toEqual([]);
    });
    it("is the same whatever language the owner writes in, and never read out of the words", () => {
      const due = { every: "week", on: [1, 2, 3, 4, 5] } as const, uuid = (n: number) => "00000000-0000-4000-8000-00000000000" + n, who = { id: uuid(1), business_id: uuid(2), authorized_by: uuid(3) };
      for (const instructions of ["Every Friday count the till.", "Cada viernes cuenta la caja.", "हर शुक्रवार गल्ला गिनो।", ""])
        expect(switchedOnResponsibilities(who, [{ card_id: "AICAFE:own-1", active: true, title: "Till", instructions: instructions || "x", due: { ...due, on: [...due.on] }, changed_at: "" }]).map(card => begins(card.due).length)).toEqual([261]);
      // Without stated times nobody can say that it was missed.
      expect(switchedOnResponsibilities(who, [{ card_id: "AICAFE:own-1", active: true, title: "Till", instructions: "Every Friday count the till.", due: null, changed_at: "" }]).map(card => dueSince(card.due, "2027-03-05"))).toEqual([undefined]);
    });
    it.each<[string, Due, string, string | undefined]>([
      ["the 31st in a month that has 30 days is its last day", { every: "month", on: [31] }, "2027-04-30", "2027-04-30"],
      ["the 31st in February is its last day", { every: "month", on: [31] }, "2027-03-01", "2027-02-28"],
      ["the last day before it counts for the month before", { every: "month", on: [3] }, "2027-03-02", "2027-02-03"],
      ["the first of a year belongs to the week that began in the old one", { every: "week" }, "2027-01-01", "2026-12-28"],
      ["Thursday's half of the week holds until Sunday", { every: "week", on: [1, 4] }, "2027-03-07", "2027-03-04"],
      ["February 29 in a year without one is the 28th", { dates: ["02-29"] }, "2027-02-28", "2027-02-28"],
      ["February 29 in a leap year", { dates: ["02-29"] }, "2028-02-29", "2028-02-29"],
      ["a yearly date before it came round is last year's", { dates: ["06-01", "11-01"] }, "2027-05-31", "2026-11-01"],
      ["an empty list of days is the first one", { every: "quarter", on: [] }, "2027-05-05", "2027-04-01"],
      ["what happens now and then is never due by the calendar", { when: "a parcel comes" }, "2027-05-05", undefined],
    ])("counts days as people do: %s", (_case, due, day, since) => { expect(dueSince(due, day)).toBe(since); });
    it("keeps nine in the morning at nine through a clock change, once a day, ahead of and behind UTC", () => {
      for (const [zone, days] of [["America/Los_Angeles", ["2027-03-13", "2027-03-14", "2027-03-15", "2027-11-06", "2027-11-07", "2027-11-08"]], ["Europe/Madrid", ["2027-03-27", "2027-03-28", "2027-03-29", "2027-10-31"]], ["Asia/Kolkata", ["2027-01-01"]], ["Pacific/Auckland", ["2027-04-04", "2027-09-26"]]] as const)
        for (const day of days) expect(localClock(clockTime(day, 9, zone), zone), zone + " " + day).toMatchObject({ today: day, minutes: 540 });
      expect((clockTime("2027-03-14", 9, "America/Los_Angeles") - clockTime("2027-03-13", 9, "America/Los_Angeles")) / 3_600_000).toBe(23);
      expect((clockTime("2027-11-07", 9, "America/Los_Angeles") - clockTime("2027-11-06", 9, "America/Los_Angeles")) / 3_600_000).toBe(25);
    });
    it("says it in the owner's words", () => {
      expect([{ every: "day" }, { every: "week" }, { every: "week", on: [1, 4] }, { every: "month", on: [3] }, { every: "quarter" }, { dates: ["06-01", "11-01"] }, { when: "someone calls out" }].map(due => dueWords(due as Due)))
        .toEqual(["Every day", "Every week", "Every Monday and Thursday", "Every month, from day 3", "Every quarter", "Every year on June 1 and November 1", "When someone calls out"]);
    });
  });

  describe("what the owner reads", () => {
    const zone = "America/Los_Angeles", at = Date.parse("2027-03-02T17:00:00Z"), long = "Ein sehr langer Titel ".repeat(6).trim();
    const row = (status: JobStatus, work: Partial<JobWork> = {}, settled = !["scheduled", "in_progress", "waiting", "blocked"].includes(status)): Job => ({ id: "j", employeeId: "e", status, at, settledAt: settled ? at : null, work: newJob({ title: "Water", ...work }) });
    it("says every one of the eleven states in words, with its reason, and tells what was missed from what is open or over", () => {
      expect(jobStatuses).toHaveLength(11);
      expect(jobStatuses.map(status => { const { words, state } = jobEntry(row(status, status === "waiting" ? { wait: { on: "later" } } : { why: "Because." }), zone); return [status, words, state]; })).toEqual([
        ["scheduled", "Due · Because.", "open"], ["in_progress", "Working on it · Because.", "open"], ["waiting", "Waiting for its next step", "open"], ["blocked", "Blocked · Because.", "open"], ["completed", "Done · Because.", "over"],
        ["refused", "Refused by the AI service · Because.", "missed"], ["not_started", "Never started · Because.", "missed"], ["declined", "Declined · Because.", "over"], ["failed", "Failed · Because.", "missed"],
        ["no_longer_needed", "No longer needed · Because.", "over"], ["unknown", "Not known · Because.", "over"]]);
      expect(jobEntry(row("completed", { title: long }), zone).title).toBe(long);
    });
    it("says for whom or what it waits and until when, never an empty wait", () => {
      const until = Date.parse("2027-03-16T07:00:00Z");
      expect(([{ on: "owner" }, { on: "owner", what: "Which size?" }, { on: "colleague", who: "Tomas" }, { on: "colleague" }, { on: "staff", who: "Rosa" }, { on: "later", what: "The price list", until }, { on: "later" }, { on: "result", until }] as const).map(wait => jobEntry(row("waiting", { wait }), zone).words))
        .toEqual(["Waiting for your answer", "Waiting for your answer: Which size?", "Waiting for a reply from Tomas", "Waiting for a reply from a colleague", "Waiting for a reply from Rosa", "Waiting for The price list on Tue, Mar 16", "Waiting for its next step", "Waiting for its result on Tue, Mar 16"]);
    });
    it("shows work that is done and still waits for its result as both, never as failed or as a success", () => {
      const posted = jobEntry(row("waiting", { result: "Posted.", wait: { on: "result", until: Date.parse("2027-03-16T07:00:00Z") } }), zone);
      expect(posted).toMatchObject({ state: "open", result: "Posted.", words: "Waiting for its result on Tue, Mar 16" });
      expect(posted.words).not.toMatch(/Done|Failed/);
    });
    it("does not pass off what only a page on the computer showed as a receipt", () => {
      const done = (...tools: string[]) => jobEntry(row("completed", { proof: { session: "s", reads: [], messages: [], did: tools.map(tool => ({ call: "c", tool })) } }), zone).words;
      expect([done("computer"), done("computer", "request_action"), done("request_action"), done()]).toEqual(["Done · Seen only on the computer", "Done", "Done", "Done"]);
    });
    it("shows no greeting, and nothing twice that went on in an earlier job", () => {
      expect([shownJob(row("no_longer_needed", { nothing: true })), shownJob(row("no_longer_needed", { into: "a" })), shownJob(row("not_started", { into: "a", occurrence: { key: "day", day: "2027-03-02" } })), shownJob(row("completed"))]).toEqual([false, false, true, true]);
    });
    it("tells a colleague how a job ended and never the words it was asked in", () => {
      const job = row("completed", { title: "Pay Rosa more?", result: "Agreed.", because: "She asked twice." });
      expect(jobEnding(job, zone, "e")).toEqual({ title: "Pay Rosa more?", day: "Tue, Mar 2", ended: "Done", result: "Agreed.", because: "She asked twice." });
      expect(JSON.stringify(jobEnding(job, zone, "other"))).not.toContain("Pay Rosa");
      expect(jobLines([job], "other", zone, at)).toEqual([]);
    });
  });

  it("keeps whether work could run, whether the employee finished it and whether it helped apart", () => {
    const job = (status: JobStatus, more: Partial<Job["work"]> = {}): Job => ({ id: status, employeeId: "e", status, at: 0, settledAt: 0, work: { title: "t", occurrence: { key: "day", day: "2027-03-01" }, turns: [], attempts: [], ...more } });
    const jobs = [job("completed"), job("completed"), job("failed", { why: "It was not done." }), job("failed", { why: cutOff }), job("refused"), job("not_started"), job("waiting"), job("blocked"), job("scheduled"),
      job("no_longer_needed", { attempts: [{ at: 0, status: "refused" }] }), job("no_longer_needed", { into: "next", attempts: [{ at: 0, status: "failed", why: "It was not done." }] }), job("declined", { occurrence: undefined, plan: "p" }), job("completed", { occurrence: undefined })];
    const asked = { attempts: [{ at: 0, status: "refused" as const, request: "routine" as const }] };
    expect(workMeasures(jobs, ["met", "missed", "inconclusive", "met"])).toEqual({ ran: [6, 10], finished: [3, 5], worked: [2, 3] });
    // A day the owner called off, or nobody came to, was no day to run on.
    expect(workMeasures([job("no_longer_needed"), job("no_longer_needed", asked)], [])).toEqual({ ran: [0, 0], finished: [0, 0], worked: [0, 0] });
    // A request turned away along the way is kept on the job, and the run it was made in still ran.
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
