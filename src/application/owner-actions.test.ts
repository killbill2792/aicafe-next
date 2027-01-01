import { expect, it } from "vitest";
import { actionFunctions, actionId, actionKey, actionProblem, actions, actionView, drawDetails, readAction, requestActionName, services, yesWaitsFor } from "./owner-actions";
import { earlierRequest } from "./earlier-requests";

const until = { validFrom: "2026-01-01T00:00:00Z", expiresAt: "2126-01-01T00:00:00Z" };
const photo = "11111111-1111-4111-8111-111111111111", plan = { id: photo, revision: 2 };
const order = { type: "order", item: "Milk", packs: 4, packSize: "750 mL", price: 2.46, currency: "USD", expiresAt: until.expiresAt };
const outreach = { type: "outreach", source: "Sign-up sheet", reason: "Opening", previousContact: "None yet", asOf: "2026-01-01" };
const asked = (action: string, places: string[], details: object, rest: object = {}) => ({ request: { action, details }, services: places, ...rest });
const examples: Record<string, object[]> = {
  send_email: [asked("send_email", ["gmail"], { to: ["a@example.test"], cc: ["b@example.test"], subject: "Menu", body: "Hello there" }),
    asked("send_email", ["gmail"], { purpose: order, to: ["a@example.test"], subject: "Order", body: "Please deliver" }, { decision: plan }),
    asked("send_email", ["gmail"], { purpose: outreach, to: ["a@example.test"], subject: "Tasting", body: "Come by" }, { decision: plan })],
  post: [asked("post", ["instagram", "facebook"], { photos: [photo], text: "First line\nSecond line" }, until)],
  reply: [asked("reply", ["facebook"], { postId: "77_1", commentId: "1_2", text: "We open at 7" }, until)],
  add_routine: [asked("add_routine", ["aicafe"], { name: "Milk check", expression: "0 8 * * 1", timezone: "UTC", instructions: "Count the cartons" })],
};
/** On the card in other words: the schedule in the line under the question, and the comment a reply answers. */
const inOtherWords = new Set(["0 8 * * 1", "UTC", "77_1", "1_2", "order", "outreach"]);

it.each(Object.keys(actions))("shows everything %s sends, whole", name => {
  expect(examples[name]?.length).toBeGreaterThan(0);
  for (const args of examples[name]) {
    const read = readAction(requestActionName, args), { question } = read.known!.spec.words(read.known!.details, "");
    const card = [question, JSON.stringify(actionView(read))].join("\n");
    const leaves = (value: unknown): string[] => value && typeof value === "object" ? Object.values(value).flatMap(leaves) : [String(value)];
    for (const leaf of leaves(read.request.details)) if (!inOtherWords.has(leaf)) expect(card, leaf).toContain(JSON.stringify(leaf).slice(1, -1));
    expect(actionProblem(read.known!)).toBeUndefined();
  }
});

it.each([
  ["new opening hours", { action: "set_opening_hours", details: { hours: { monday: ["07:00", "15:00"], sunday: null }, special: [{ date: "2027-01-01", closed: true }] } }, ["07:00, 15:00", "None", "2027-01-01", "Yes"]],
  ["a text to staff", { action: "text_staff", details: { to: ["Priya", "Tom"], message: "Can you open at 6 tomorrow?\nThanks" } }, ["Priya, Tom", "Can you open at 6 tomorrow?\nThanks"]],
  ["an ad with a budget", { action: "run_ad", details: { audience: { city: "Oakland", ages: [18, 45] }, budget: { total: 50, currency: "USD" }, url: "https://example.test/menu" } }, ["Oakland", "18, 45", "50", "USD", "https://example.test/menu"]],
])("shows every detail of an action it does not know, such as %s, and cannot approve it", (_, request, said) => {
  const read = readAction(requestActionName, { request, services: ["somewhere_new"] }), { rows, texts } = actionView(read);
  expect(read.known).toBeUndefined();
  expect([...rows.map(({ value }) => value), ...texts.map(({ text }) => text)]).toEqual(expect.arrayContaining(said));
});

it("shows what does not fit the form as well", () => {
  const values = (args: object) => { const { rows, texts } = actionView(readAction(requestActionName, args)); return [...rows.map(({ value }) => value), ...texts.map(({ text }) => text)]; };
  expect(values({ request: { action: "call_supplier", details: "Ask about Friday" }, services: "phone", note: "Before noon" })).toEqual(["Ask about Friday", "phone", "Before noon"]);
  expect(values({ request: { action: "call_supplier", details: { until: "Friday" }, until: "Monday" }, services: [] })).toEqual(["Friday", "Monday"]);
  expect(values({ request: { action: "post", details: { text: "Hi" }, budget: 40 }, services: ["instagram"], ...until })).toContain("40");
});

it("draws whatever shape a detail has: nothing is dropped, however deep, empty or long", () => {
  const long = "word ".repeat(40).trim();
  expect(drawDetails({ a: { b: { c: [{ d: 0 }] } }, none: [], off: false, long, list: ["one, two", "three"] })).toEqual({ pictures: [],
    rows: [{ label: "A · b · c 1 · d", value: "0" }, { label: "None", value: "None" }, { label: "Off", value: "No" }],
    texts: [{ label: "Long", text: long }, { label: "List", text: "one, two\nthree" }] });
});

it("carries out only a complete request, and only while it is good", () => {
  const post = (details: object, rest: object = until, places = ["instagram"]) => readAction(requestActionName, asked("post", places, details, rest)).known;
  expect(post({ photos: [photo], text: "Hi" }, {})).toBeUndefined();
  expect(post({ photos: [photo], text: "Hi" }, until, ["gmail"])).toBeUndefined();
  expect(post({ photos: [photo], text: "Hi", also: "this" })).toBeUndefined();
  expect(actionProblem(post({ text: "Hi" })!)).toContain("at least one photo");
  expect(actionProblem(post({ text: "Hi" }, until, ["facebook"])!)).toBeUndefined();
  const known = post({ photos: [photo], text: "Hi" })!;
  expect(actionProblem(known, { now: Date.parse(until.expiresAt) })).toContain("passed");
  expect(actionProblem(known, { now: 0 })).toContain("isn’t time");
  const mail = (details: object, rest = {}) => readAction(requestActionName, asked("send_email", ["gmail"], { to: ["a@example.test"], subject: "S", body: "B", ...details }, rest)).known!;
  expect(actionProblem(mail({ purpose: order }))).toContain("approved plan");
  expect(actionProblem(mail({ purpose: order }), { linked: true })).toBeUndefined();
  expect(actionProblem(mail({ purpose: order, cc: ["b@example.test"] }, { decision: plan }))).toContain("one recipient");
  expect(readAction(requestActionName, asked("send_email", ["gmail"], { to: [], subject: "Hi", body: "Hello" })).known).toBeUndefined();
  // No limit of the app's own on recipients, subject or message.
  expect(mail({ to: Array.from({ length: 40 }, (_, i) => "guest" + i + "@example.test"), subject: "S".repeat(1000), body: "B".repeat(50_000) })).toBeDefined();
});

it("takes a yes only once the owner has seen all of it, and again when only the result is left to pass on", () => {
  const seen = { photos: true, ticked: true }, open = { service: "gmail" as const, binding: "b" }, confirm = "I checked it";
  expect(yesWaitsFor({ places: [open], confirm }, seen)).toBeUndefined();
  expect(yesWaitsFor({ places: [] }, seen)).toContain("where this goes");
  expect(yesWaitsFor({ places: [{ service: "gmail" }] }, seen)).toContain("where this goes");
  expect(yesWaitsFor({ places: [open] }, { ...seen, photos: false })).toContain("photos");
  expect(yesWaitsFor({ places: [open], confirm }, { ...seen, ticked: false })).toContain("Tick the box");
  expect(yesWaitsFor({ places: [open, { service: "facebook", problem: "Connect Facebook first." }] }, seen)).toBe("Connect Facebook first.");
  expect(yesWaitsFor({ places: [open], problem: "Too late" }, seen)).toBe("Too late");
  // Already sent: no tick, photo or time stands between the result and the employee who waits for it.
  expect(yesWaitsFor({ places: [{ service: "gmail", state: "done" }], confirm, problem: "Too late" }, { photos: false, ticked: false })).toBeUndefined();
});

it("names the exact content in the approval, and reads a request from before there was one form as the same request", () => {
  const call = (args: Record<string, unknown>, name = requestActionName) => ({ name, turn_id: "t", call_id: "c", arguments: args });
  const email = { to: ["a@example.test"], subject: "Menu", body: "Hi" }, now = asked("send_email", ["gmail"], email);
  expect(actionId(call(now))).not.toBe(actionId(call(asked("send_email", ["gmail"], { ...email, body: "Bye" }))));
  expect(readAction("send_email", email).known?.details).toEqual(readAction(requestActionName, now).known?.details);
  // Its approval and receipt keep the names they had, so nothing it did is done again.
  expect(actionId(call(email, "send_email"))).toMatch(/^email:t:c:/);
  expect([actionKey(call(email, "send_email"), "s"), actionKey(call({}, "request_routine"), "s"), actionKey(call({}, "request_instagram"), "s"), actionKey(call(now), "s")])
    .toEqual(["email:s:t:c", "routine:s:t:c", "publication:s:t:c", "action:t:c"]);
  expect(readAction("request_instagram", { accountId: "301", ...until, content: { type: "reply", mediaId: "1", commentId: "2", message: "Yes" } }))
    .toMatchObject({ account: "301", words: { done: "sent" }, known: { action: "reply", services: ["instagram"], details: { postId: "1", commentId: "2", text: "Yes" } } });
});

it("still knows an answer given before there was one kind of receipt, from what its receipt was made of", () => {
  const details = readAction("send_email", { body: "Hi", subject: "Menu", to: ["a@example.test"], purpose: order }).known!.details;
  const made = (tool: string, asked: object) => JSON.stringify(earlierRequest(tool)!.receipt({ yes: true, approvalId: "publication:t:c", details, ...asked }));
  const written = '"purpose":' + JSON.stringify(order) + ',"to":["a@example.test"],"subject":"Menu","body":"Hi"';
  expect(made("send_email", { linkedPlan: plan })).toBe('["send",{' + written + ',"decision":' + JSON.stringify(plan) + "}]");
  expect(made("send_email", { yes: false })).toBe('["discard",{' + written + "}]");
  expect(made("request_instagram", { yes: false })).toBe('[false,"publication:t:c"]');
  expect(made("request_instagram", { linkedPlan: plan })).toBe('[true,"publication:t:c",' + JSON.stringify(plan) + "]");
});

it("offers one tool in owner conversations and standing work only, with the services this deployment can connect", () => {
  const all = Object.keys(services) as (keyof typeof services)[], form = (kind: string, offered = all) => JSON.stringify(actionFunctions({ kind }, offered));
  expect(actionFunctions({ kind: "conversation" }, all)).toMatchObject([{ name: requestActionName, async: true }]);
  expect(actionFunctions({ kind: "peer" }, all)).toEqual([]);
  // A routine needs the owner in the conversation.
  expect(form("conversation")).toContain("add_routine");
  expect(form("work")).not.toContain("add_routine");
  expect(form("work", ["gmail", "aicafe"])).not.toContain("instagram");
  // OpenAI shows the model neither of these keywords, and says nothing about it.
  expect(form("conversation")).not.toMatch(/"(oneOf|const)":/);
});
