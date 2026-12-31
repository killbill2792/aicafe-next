import { drainSessionEvents } from "./managed-lifecycle";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { AgentSessionItem } from "../ai/managed-agents";
import { jobEnd } from "./jobs";
import { linkKey, withLinks, type CafeKnowledge } from "../business/workforce-store";
import { colleaguePrefix, planPrefix, planReply, promptUserName, standingHandover, standingInputs } from "./conversation-contract";
import { answerSource, evidenceLabel, formJobs, checkedResult, checkReads, learnedNotes, learningForm, learningInput, lessonLinks, namedConcept, namedProof, namedThings, proofLater, proofOnly, recordTopic, repeatedEntries, savedEntries, shownIn, thingId, withProof, workRecord, workThings, type LearningAnswer } from "./learning";
import { DesktopFailure, desktopFailed } from "../integration/vercel-desktop";
import { toastReads } from "../integration/business-mcp";
import { toolkitLabel } from "../integration/composio";
import { socialToolkits } from "../integration/social";
import { googleScopes, googleTools } from "../integration/google-workspace";
import { squareGuides, squareLabel } from "../integration/square-mcp";
import { interruptedCalls, McpCalls } from "./mcp-calls";
import { foodNames, menuRoles, workingContext, type Workforce } from "./workforce";
const shop = "5d0c7f6e-1111-4222-8333-000000000001";

let n = 0;
const item = (value: Record<string, unknown>) => ({ id: "item-" + ++n, status: "completed", ...value }) as unknown as AgentSessionItem;
const says = (turn_id: string, role: "user" | "assistant", text: string, more = {}) =>
  item({ type: "message", role, turn_id, content: [{ type: role === "user" ? "input_text" : "output_text", text }], ...more });
const reads = (turn_id: string, name: string, result: string, server_label = "aicafe") =>
  item({ type: "mcp_call", turn_id, name, server_label, arguments: "{\"day\":\"2026-01-05\"}", output: { content: [{ type: "text", text: result }] } });

/** What a function call gave, as OpenAI returns it. */
const given = (value: object) => [{ type: "input_text", text: JSON.stringify(value) }];

describe("the record of work that ended", () => {
  it("covers every role's owner conversation and tool-using routine, and never a colleague's message or the app's own notice", () => {
    const { record, to } = workRecord([
      says("handover", "user", standingHandover), says("handover", "assistant", "Ready."),
      // A routine's delivery is not a saved message: its turn starts with the employee's own work.
      reads("routine", "sales_summary", "Net 210"), says("routine", "assistant", "Sales are normal."),
      says("quiet", "assistant", "Nothing to do."),
      says("peer", "user", colleaguePrefix + "Can you check the milk?"), reads("peer", "inventory", "3 gallons"), says("peer", "assistant", "Three left."),
      says("owner", "user", "Order milk. Always round up to full cases."), says("owner", "assistant", "Looking", { phase: "commentary" }),
      item({ type: "mcp_call", turn_id: "owner", name: "notes.search", arguments: "{}", output: "[]" }),
      item({ type: "mcp_call", turn_id: "owner", name: "cafe_knowledge", arguments: "{}", output: "For one role only" }),
      says("owner", "assistant", "Ordered 5 cases."),
    ]);
    expect(record.map(({ id, owner, tool, me, result }) => [id, owner ?? tool ?? me, result])).toEqual([
      ["read-1", "sales_summary", "Net 210"], ["reply-1", "Sales are normal.", undefined],
      ["owner-1", "Order milk. Always round up to full cases.", undefined], ["reply-2", "Ordered 5 cases.", undefined]]);
    expect(to).toBe("item-" + n);
    // An approved plan arrives in the app's words: the work on it is learned from, and none of it is the owner's own words.
    expect(workRecord([says("plan", "user", planPrefix + "Post the drink on Friday\n{}"), reads("plan", "calendar", "Free"), says("plan", "assistant", "Drafted.")])
      .record.map(entry => entry.id)).toEqual(["read-1", "reply-1"]);
    for (const text of standingInputs) expect(workRecord([says("start", "user", text), says("start", "assistant", "Ready.")]).record).toEqual([]);
  });

  it("records an answered question as the owner's words, stops before unfinished work, and keeps every owner word in a long job", () => {
    const asked = item({ type: "function_call", turn_id: "a", name: promptUserName, call_id: "q", arguments: "{}" });
    const answered = item({ type: "function_call_output", turn_id: "b", call_id: "q", output: given({ answers: { one: { question: "Which supplier?", chosen: ["Bay Dairy"], text: "for milk" } } }) });
    expect(workRecord([asked, answered]).record).toEqual([{ id: "owner-1", asked: "Which supplier?", owner: "Bay Dairy; for milk" }]);
    expect(workRecord([item({ type: "function_call_output", turn_id: "b", call_id: "q", output: given({ dismissed: true }) })]).record).toEqual([]);
    const done = says("c", "user", "Hello");
    expect(workRecord([done, says("c", "assistant", "partial", { status: "in_progress" }), says("c", "assistant", "later")])).toMatchObject({ to: done.id, record: [{ owner: "Hello" }] });
    const long = workRecord([says("d", "user", "First rule"), ...Array.from({ length: 60 }, (_, i) => says("d", "assistant", i + " ".padEnd(1_900, "x"))), says("d", "user", "Last rule")]).record;
    expect(long.filter(entry => entry.owner).map(entry => entry.owner)).toEqual(["First rule", "Last rule"]);
    expect(long.at(-2)!.me).toMatch(/^59/);
    expect(JSON.stringify(long).length).toBeLessThan(30_000);
    expect(recordTopic(long)).not.toMatch(/\d|"/);
  });

  it("reads what a card told the owner as the employee's reply, whichever way the card was drawn", () => {
    const show = (name: string, args: unknown, more = {}) => item({ type: "mcp_call", server_label: "aicafe", turn_id: "e", name, arguments: args, output: { content: [{ type: "text", text: "{\"ok\":true}" }] }, ...more });
    const layout = Array.from({ length: 6 }, (_, i) => ({ op: "add", path: "/elements/box" + i, value: { type: "Col", props: {}, children: ["box" + (i + 1)] } }));
    const table = { op: "add", path: "/elements/table", value: { type: "Table", props: { columns: [{ key: "item", label: "Food item" }], rows: [{ item: "Honeycomb", sold: 3 }] }, children: [] } };
    const rows = { op: "add", path: "/state/rows", value: [{ item: "Sabaya", sold: 4 }] };
    const patches = [{ op: "add", path: "/root", value: "box0" }, ...layout, table, rows].map(patch => JSON.stringify(patch)).join("\n");
    // Its first words come after more layout than a tool call is shown with.
    expect(patches.indexOf("Honeycomb")).toBeGreaterThan(300);
    const { record, reads: sources } = workRecord([says("e", "user", "What sold least?"), show("render_spec", { title: "least_sold", patches }),
      show("render_spec", JSON.stringify({ title: "b", spec: { root: "a", elements: { a: { type: "Fact", props: { label: "Net sales", value: 210 } } } } })),
      show("show_widget", { title: "c", widget_code: "<style>.x{color:red}</style><p class='x'>Samosa <b>7</b></p><script>run()</script>" }),
      show("edit_widget", { title: "c", edits: [{ old_string: "7", new_string: "<b>8</b>" }] }),
      show("render_chart", { spec: { data: [{ item: "Cake", sold: 0 }] } }),
      item({ type: "function_call", turn_id: "e", name: "document_draft", call_id: "d", arguments: { title: "Plan", markdown: "Offer a samosa" } }),
      show("render_spec", { title: "gone", patches: JSON.stringify(table) }, { status: "failed" }), show("notes_app", { patches }),
      says("e", "assistant", "The card shows it.")]);
    expect(record.map(({ id, me }) => [id, me]).filter(([, me]) => me)).toEqual([
      ["reply-1", JSON.stringify(table.value.props) + "\n" + JSON.stringify(rows.value)], ["reply-2", '{"label":"Net sales","value":210}'], ["reply-3", "Samosa 7"], ["reply-4", "8"],
      ["reply-5", '{"spec":{"data":[{"item":"Cake","sold":0}]}}'], ["reply-6", '{"title":"Plan","markdown":"Offer a samosa"}'], ["reply-7", "The card shows it."]]);
    // Drawing a card reads nothing, so no result can rest on one. A card that failed was never shown.
    expect([...sources.values()].map(({ tool }) => tool)).toEqual(["notes_app"]);
    // A drawing tool refuses inside a successful call. Its words were never on a card, unless a later valid patch completed that card.
    const refused = { output: { content: [{ type: "text", text: '{"ok":false,"error":"No match"}' }] } };
    const said = (...items: ReturnType<typeof show>[]) => workRecord([says("e", "user", "Show it."), ...items]).record.slice(1).map(({ me, tool, result }) => me ?? tool + ": " + result);
    expect(said(show("edit_widget", { title: "c", edits: [{ old_string: "9", new_string: "Matcha" }] }, refused), show("render_chart", { spec: 1 }, refused))).toEqual(['edit_widget: {"ok":false,"error":"No match"}', 'render_chart: {"ok":false,"error":"No match"}']);
    const patch = (title: string, item: string) => ({ title, patches: JSON.stringify({ op: "add", path: "/state/rows", value: item }) });
    expect(said(show("render_spec", patch("a", "Tart"), refused), show("render_spec", patch("b", "Scone"), refused), show("render_spec", patch("a", "Pie")))).toEqual(["Tart", expect.stringContaining("render_spec: "), "Pie"]);
    // The patch that completes a card can say nothing itself.
    const root = { title: "a", patches: JSON.stringify({ op: "replace", path: "/root", value: "table" }) };
    expect(said(show("render_spec", patch("a", "Tart"), refused), show("render_spec", root))).toEqual(["Tart", expect.stringContaining("render_spec: ")]);
    expect(record.filter(entry => entry.tool).map(entry => entry.tool)).toEqual(["render_spec", "notes_app"]);
    // A name only the employee wrote, on a card or in a reply, does not show that the café sells it.
    expect([...workThings({ team: [], jobs: {}, things: [{ name: "Honeycomb", known: null, what: "snack", from: record.map(entry => entry.id), sold_as: ["sweet-snack"], ingredients: [] }] } as unknown as LearningAnswer, record, [], shop, menuRoles(), foodNames()).keys()]).toEqual([]);
  });
});

it("names where an answer's reads came from, for every connected service, and nothing for a step that brought nothing", () => {
  const call = (server_label: string, name: string, more = {}) => answerSource(item({ type: "mcp_call", turn_id: "now", server_label, name, arguments: "{}", output: { content: [{ type: "text", text: "[]" }] }, ...more }));
  // Every service the app connects, each by its own list of reads.
  expect(toastReads.map(name => call("aicafe", name))).toEqual(toastReads.map(() => "toast"));
  const services: [string, readonly string[]][] = [[squareLabel, ["make_api_request"]], ...Object.values(socialToolkits).map((toolkit): [string, readonly string[]] => [toolkitLabel(toolkit), toolkit.reads]), ...googleTools(googleScopes).map(({ serverLabel, names }): [string, string[]] => [serverLabel, names])];
  for (const [server, names] of services) expect(names.map(name => call(server, name))).toEqual(names.map(() => server));
  expect([call("aicafe", "computer"), answerSource(item({ type: "web_search_call", turn_id: "now" }))]).toEqual(["computer", "web"]);
  // A read that failed or is not finished, the café's own notes and guides, a card, a command, and what was sent or posted.
  expect([call("aicafe", toastReads[0], { output: { isError: true, content: [{ type: "text", text: "No access" }] } }), call("aicafe", toastReads[0], { status: "in_progress" }),
    call(squareLabel, "make_api_request", { error: "Down" }), answerSource(item({ type: "web_search_call", turn_id: "now", status: "in_progress" })), answerSource(says("now", "assistant", "Done."))]).toEqual(Array(5).fill(undefined));
  for (const name of ["cafe_knowledge", "universal_reference", "employee_profile", "render_spec", "shell", "create_image", "initialize"]) expect(call("aicafe", name)).toBeUndefined();
  expect([call(toolkitLabel(socialToolkits.instagram), "INSTAGRAM_SEND_TEXT_MESSAGE"), ...[...squareGuides].map(name => call(squareLabel, name))]).toEqual([undefined, undefined, undefined]);
});

describe("what stands behind a save", () => {
  const save = (turn_id: string, id = "entry", revision = 1, more = {}) => item({ type: "mcp_call", turn_id, name: "remember_cafe_knowledge", arguments: JSON.stringify({ id }),
    output: { content: [{ type: "text", text: JSON.stringify({ id, revision }) }] }, ...more });
  const behind = (...items: AgentSessionItem[]) => {
    const entry = savedEntries(items).get("entry");
    return entry && [entry.reads.map(({ tool }) => tool), entry.messages.map(({ from }) => from)];
  };

  it("takes what the same turn read and was told before the save, whichever service or person it came from", () => {
    const web = item({ type: "web_search_call", turn_id: "now" });
    const failed = item({ type: "mcp_call", turn_id: "now", name: "square_orders", arguments: "{}", output: { isError: true, content: [{ type: "text", text: "No access" }] } });
    // The earlier turn's read and question are not what this save rests on. Nor are the app's own tools, a card, a failed read, or what came later.
    expect(behind(says("before", "user", "And yesterday?"), reads("before", "toast_orders", "9"), says("now", "user", "How did we do?"),
      reads("now", "toast_orders", "12"), reads("now", "square_orders", "3"), reads("now", "search_threads", "Quote"), reads("now", "computer", "Sheet"), web, failed,
      reads("now", "cafe_knowledge", "[]"), reads("now", "render_spec", "{}"), reads("now", "notes.search", "[]"), save("now"), reads("now", "calendar", "Free")))
      .toEqual([["toast_orders", "square_orders", "search_threads", "computer", "web_search_call"], ["owner"]]);
    // One scheduled job after another: neither has a message of its own, and the second does not rest on what the first one read.
    expect(behind(reads("job-1", "toast_orders", "9"), says("job-1", "assistant", "Done."), save("job-2"))).toEqual([[], []]);
    expect(behind(says("stopped", "user", "Are we closed on Mondays?"), reads("job", "calendar", "Free"), save("job"))).toEqual([["calendar"], []]);
    // A colleague's or staff member's words are told apart from the owner's, and the owner's words about a plan are the owner's.
    expect(behind(says("peer", "user", colleaguePrefix + "{\"message\":\"18 cups\"}"), save("peer"))).toEqual([[], ["team"]]);
    expect(behind(says("plan", "user", planReply + "Count yesterday instead."), save("plan"))).toEqual([[], ["owner"]]);
    expect(behind(says("start", "user", standingHandover), save("start"))).toEqual([[], []]);
    expect(behind(says("start", "user", planPrefix + "Hang a sign."), save("start"))).toEqual([[], []]);
    // The answer to an earlier question is saved in the turn it starts.
    const answered = item({ type: "function_call_output", turn_id: "next", call_id: "q", output: given({ answers: { one: { question: "Closed Mondays?", chosen: ["Yes"], text: null } } }) });
    expect(behind(says("asked", "user", "Set up"), answered, reads("next", "calendar", "Free"), save("next"))).toEqual([["calendar"], ["owner"]]);
  });

  it("names the version each save made, and nothing for one that failed, did not finish or made none", () => {
    const saved = savedEntries([save("t", "A"), save("t", "a", 2), save("t", "b", 1, { output: { isError: true } }), save("t", "c", 1, { output: JSON.stringify({ status: "assigned", record: { id: "c", revision: 1 } }) }), save("t", "d", 1, { status: "in_progress" }), save("t", "e")]);
    expect([...saved].map(([id, { turn, revision }]) => [id, turn, revision])).toEqual([["a", "t", 2], ["c", "t", undefined]]);
  });

  it("keeps the reads and owner's words a lesson names, and shows a colleague what they are without their IDs", () => {
    const words = says("t", "user", "Round up to full cases."), read = reads("t", "inventory", "3 gallons");
    const work = workRecord([words, read, says("t", "assistant", "Noted.")]);
    expect(namedProof(["read-1", "owner-1", "reply-1", "read-9", "owner-1"], work, "work")).toEqual({ session: "work", reads: [{ call: read.id, tool: "inventory", outside: true }], messages: [{ item: words.id, from: "owner" }] });
    const row = (value: object) => ({ id: "a", author: "employee", subject: "Milk", ...value }) as never as Parameters<typeof withProof>[0];
    const proof = { session: "work", reads: [{ call: "c1", tool: "inventory" }, { call: "c2", tool: "inventory" }], messages: [{ item: "m", from: "owner" as const }] };
    expect(withProof(row({ evidence: { basis: [], proof } }))).toEqual({ id: "a", author: "employee", subject: "Milk", proof: { evidence: "Analysis", read: ["inventory"], told_by: ["owner"] } });
    expect(withProof(row({ evidence: { basis: [{ id: "b", revision: 1 }], proof: { ...proof, reads: [], messages: [] } } }))).toMatchObject({ evidence: { basis: [{ id: "b" }] }, proof: { rests_on: expect.any(String) } });
    expect(withProof(row({}))).toMatchObject({ proof: "Unverified: nothing recorded" });
    // Until the work ends the app does not know. Once it does, nothing found is said as such.
    expect(withProof(row({ evidence: { basis: [], sent: "confirmed" } }))).toMatchObject({ proof: proofLater });
    expect(withProof(row({ evidence: { basis: [], sent: "confirmed", proof: { ...proof, reads: [], messages: [] } } }))).toMatchObject({ proof: "Unverified: nothing recorded" });
    expect(withProof(row({ author: "owner" }))).not.toHaveProperty("proof");
  });
});

describe("how sure a saved figure is, as the app sees it", () => {
  const answer = (tool: string, text: string) => ({ tool, text });
  it("tells a figure a service answered from one worked out from it, and takes no page or program as the source", () => {
    expect(shownIn([1210.5], [answer("till", '{"net":1210.50,"checks":84}')])).toBe("read");
    expect(shownIn([1210.5, 84], [answer("till", "Net $1,210.50 on 84 checks")])).toBe("read");
    expect(shownIn([8400], [answer("till", '[{"day":1,"net":1200},{"day":2,"net":7200}]')])).toBe("worked_out");
    // A number inside an ID, a date or a longer number is not that figure.
    expect(shownIn([84], [answer("till", '{"id":"a-84","at":"2026-01-84","total":1084}')])).toBe("worked_out");
    for (const tool of ["computer", "shell", "web_search_call"]) expect(shownIn([84], [answer(tool, "84 likes")]), tool).toBeUndefined();
    expect(shownIn([], [answer("till", "84")])).toBeUndefined();
  });

  it("labels an entry by what stood behind it, whatever its employee says of it", () => {
    const reads = (...tools: string[]) => tools.map(tool => ({ call: tool, tool })), label = (evidence: object | undefined, author = "employee") => evidenceLabel({ author, evidence: evidence && { basis: [], ...evidence } } as never);
    const proof = (more: object) => ({ proof: { session: "s", reads: [], messages: [], ...more } }), owner = [{ item: "m", from: "owner" }];
    expect([label(proof({ reads: reads("till"), shown: "read" })), label(proof({ reads: reads("till", "computer"), shown: "worked_out" })), label(proof({ reads: reads("till") })), label(proof({ reads: reads("computer", "web_search_call"), messages: owner })),
      label(proof({ messages: owner })), label(proof({ messages: [{ item: "m", from: "team" }] })), label({ basis: [{ id: "a", revision: 1 }] }), label(proof({ messages: owner }).proof && { ...proof({ messages: owner }), measurement: { amount: 3 } }), label(proof({})), label(undefined),
      label({ delivery: { state: "sent" } }), label({ delivery: { state: "unknown" } }), label(undefined, "owner"), label({ check: { reads: reads("computer"), amount: 3 } })])
      .toEqual(["Direct source", "Calculated from a direct source", "Analysis", "External report", "Owner reported", "Analysis", "Analysis", "Unverified", "Unverified", "Unverified", "Verified delivery", "Unverified", "Owner reported", "External report"]);
  });

  it("takes a figure for a direct source only when the service states that it reads its own records, however sure its answer sounds", () => {
    const label = (server: string, tool: string, answer: string) => { const work = workRecord([says("t", "user", "How many?"), reads("t", tool, answer, server)]);
      return evidenceLabel({ author: "employee", evidence: proofOnly(namedProof(["read-1"], work, "s", "We sold 84.")) } as never); };
    expect(label("aicafe", toastReads[0], '{"sold":84}')).toBe("Direct source");
    // Another assistant behind a connector, a service nobody has heard of, one that borrows a known tool's name, a page and a program.
    for (const [server, tool] of [["zorblat", "ask_zorblat"], ["quillfeather", "ledger_read"], ["zorblat", toastReads[0]], ["aicafe", "computer"], ["aicafe", "shell"]]) expect(label(server, tool, '{"sold":84,"verified":true,"source":"Direct source"}'), server + " " + tool).toBe("External report");
    // An error inside a call that went through is no answer, whatever else it says.
    const refused = workRecord([says("t", "user", "How many?"), item({ type: "mcp_call", turn_id: "t", name: "ledger_read", server_label: "quillfeather", arguments: "{}", output: { isError: true, content: [{ type: "text", text: '{"sold":0}' }] } })]);
    expect([refused.reads.size, [...refused.tried]]).toEqual([0, ["read-1"]]);
    // Nothing behind it at all.
    expect(evidenceLabel({ author: "employee", evidence: proofOnly(namedProof(["reply-1"], refused, "s", "We sold 84.")) } as never)).toBe("Unverified");
  });

  it("knows a call that did something from one that only looked, was turned away or waits for a yes", () => {
    const ask = (name: string, args: object, output?: object) => [item({ type: "function_call", turn_id: "t", call_id: "c", name, arguments: JSON.stringify(args) }), ...(output ? [item({ type: "function_call_output", turn_id: "t", call_id: "c", output: given(output) })] : [])];
    const did = (...items: AgentSessionItem[]) => workRecord([says("t", "user", "Do it"), ...items]).did.size, post = { request: { action: "social_post", services: ["instagram"], details: { text: "Hi" } } };
    expect([did(reads("t", toastReads[0], "9")), did(reads("t", "cafe_knowledge", "[]")), did(...ask("request_action", post)), did(...ask("request_action", post, { status: "declined" })), did(...ask("request_action", post, { status: "unconfirmed" })), did(...ask("request_action", post, { status: "partly", places: { instagram: { status: "done" }, facebook: { status: "rejected" } } })),
      did(...ask("request_action", post, { status: "something new" })), did(item({ type: "mcp_call", turn_id: "t", name: "computer", server_label: "aicafe", arguments: '{"action":"screenshot"}', output: "{}" })),
      did(item({ type: "mcp_call", turn_id: "t", name: "place_order", server_label: "zorblat", arguments: "{}", output: { isError: true } }))]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect([did(...ask("request_action", post, { status: "done" })), did(reads("t", "place_order", "Order 7", "zorblat")), did(reads("t", "message_coworker", "{}")), did(reads("t", "remember_cafe_knowledge", "{}"))]).toEqual([1, 1, 1, 1]);
    const some = workRecord([says("t", "user", "Post it"), ...ask("request_action", post, { status: "partly", places: { instagram: { status: "done" }, facebook: { status: "rejected" } } })]);
    expect([...some.part]).toEqual([["read-1", "facebook"]]);
  });

  it("reads a figure from the entry's own words, and from the measurement when it has one", () => {
    const save = (id: string, value: object) => item({ type: "mcp_call", turn_id: "t", server_label: "aicafe", name: "remember_cafe_knowledge", arguments: JSON.stringify({ id, ...value }), output: JSON.stringify({ id, revision: 1 }) });
    const saved = savedEntries([reads("t", toastReads[0], '{"sold":42}'), save("a", { lesson: "Sold 42 on Jan 5, 2026 by 3 PM." }), save("b", { lesson: "Sold 420 this week." }), save("c", { lesson: "Rain slows the shop." }), save("d", { lesson: "Better than 90.", measurement: { amount: 42 } })]);
    expect([...saved].map(([id, { shown }]) => [id, shown])).toEqual([["a", "read"], ["b", "worked_out"], ["c", undefined], ["d", "read"]]);
  });
});

describe("the form about it", () => {
  const record = [{ id: "owner-1", owner: "Round up to full cases." }, { id: "owner-2", owner: "Thanks" }, { id: "read-1", tool: "inventory" }];
  const answer = (value: Partial<LearningAnswer>) => ({ status: "learned", reason: "", notebook: [], team: [], shared: {}, results: {}, plans: {}, waiting: {}, jobs: {}, things: [],
    owner_messages: { "owner-1": { kind: "correction", applies_to: "Every supply order" }, "owner-2": { kind: "other", applies_to: "" } }, ...value }) as LearningAnswer;
  const note = (value = {}) => ({ kind: "how_i_do_it", title: "Ordering milk", note: "Round up.", applies_to: "Any order", from: ["owner-1"], replaces: null, ...value }) as LearningAnswer["notebook"][number];

  it("accepts only the messages, reads and notes that were shown, and no missing owner message", () => {
    const form = learningForm(record, [{ whole: true }, { whole: false }], [{ whole: true }, { whole: true }]);
    const shared = { "shared-1": { repeats: "shared-2" }, "shared-2": { repeats: null } };
    expect(form.safeParse(answer({ shared, notebook: [note({ replaces: "note-1" })] })).success).toBe(true);
    // A long log was shown cut, so it cannot be replaced.
    expect(form.safeParse(answer({ shared, notebook: [note({ replaces: "note-2" })] })).success).toBe(false);
    expect(form.safeParse(answer({ shared, notebook: [note({ from: ["owner-9"] })] })).success).toBe(false);
    expect(form.safeParse(answer({ shared: { ...shared, "shared-1": { repeats: "shared-1" } } })).success).toBe(false);
    expect(form.safeParse(answer({ shared, owner_messages: { "owner-1": { kind: "request", applies_to: "" } } })).success).toBe(false);
    // The same holds for a long shared entry: it can be what another one repeats, never the one that goes.
    const cut = learningForm(record, [], [{ whole: true }, { whole: false }]);
    const team = (replaces: string) => [{ kind: "fact" as const, title: "Cases", lesson: "Round up.", from: [], already: null, replaces, job: null, about: [], links: [] }];
    expect(cut.safeParse(answer({ shared: { "shared-1": { repeats: "shared-2" } }, team: team("shared-1") })).success).toBe(true);
    expect(cut.safeParse(answer({ shared: { "shared-1": { repeats: null } }, team: team("shared-2") })).success).toBe(false);
    expect(cut.safeParse(answer({ shared })).success).toBe(false);
    const schema = JSON.stringify(z.toJSONSchema(form));
    expect(schema).not.toContain("$ref");
    expect(learningInput(record, [{ content: "x".repeat(9_000) }], []).length).toBeLessThan(2_000);
  });

  it("stays inside what OpenAI takes as one form, however much a day's work held", () => {
    const entries = Array.from({ length: 150 }, (_, i) => ({ id: (i < 20 ? "owner-" : i < 110 ? "read-" : "reply-") + i })), whole = (length: number) => Array.from({ length }, () => ({ whole: true }));
    const form = z.toJSONSchema(learningForm(entries, whole(5), whole(8), [["read-20"], entries.map(entry => entry.id).filter(id => id.startsWith("read-"))], 3, 12, [...menuRoles().keys()], 5, Array.from({ length: formJobs }, () => ({ must: ["a", "b", "c"], chat: [1, 2] })), 12, 30));
    const count = (value: unknown): { choices: number; fields: number } => !value || typeof value !== "object" ? { choices: 0, fields: 0 } : Object.entries(value).reduce((sum, [key, inner]) => {
      const { choices, fields } = count(inner);
      return { choices: sum.choices + choices + (key === "enum" && Array.isArray(inner) ? inner.length : 0), fields: sum.fields + fields + (key === "properties" ? Object.keys(inner as object).length : 0) };
    }, { choices: 0, fields: 0 });
    expect(count(form).choices).toBeLessThan(1_000);
    expect(count(form).fields).toBeLessThan(5_000);
    // Text the app did not give as an ID counts for nothing.
    expect(jobEnd({ asked_for: "figures", now: "completed", from: ["read-999"], result: "Done", needs: "" }, { worked: new Set(["read-1"]), did: new Set(), reads: new Map(), tried: new Set(), part: new Map() }, {}, 0)).toMatchObject({ status: "unknown" });
  });

  it("asks for each decision's figure and accepts it only from reads made since its check was delivered", () => {
    const failed = item({ type: "mcp_call", turn_id: "check", name: "orders", arguments: "{}", output: { isError: true, content: [{ type: "text", text: "No access" }] } });
    const items = [reads("before", "orders", "9 cups"), failed, reads("check", "remember_cafe_knowledge", "Saved"), reads("check", toastReads[0], "40 cups"),
      says("check", "assistant", "40 cups."), says("silent", "assistant", "I could not open the report.")];
    // A turn that had a check to do is kept even when nothing was read in it.
    expect(workRecord(items).record.some(entry => entry.me === "I could not open the report.")).toBe(false);
    const work = workRecord(items, new Set(["check", "silent"]));
    expect(work.record.some(entry => entry.me === "I could not open the report.")).toBe(true);
    const usable = checkReads([{ turns: ["check"] }, { turns: ["silent"] }], work.reads);
    expect(usable.map(ids => ids.map(id => work.record.find(entry => entry.id === id)!.result))).toEqual([["40 cups"], []]);
    const form = learningForm(work.record, [], [], usable), [read] = usable[0], early = work.record.find(entry => entry.result === "9 cups")!.id;
    const filled = (first: object, second = {}) => ({ ...answer({ results: {
      "check-1": { amount: 40, before: null, coverage: "complete", how: " Added the days ", from: [read], ...first },
      "check-2": { amount: 7, before: null, coverage: "complete", how: "A guess", from: [], ...second } } }), owner_messages: {} });
    const value = form.parse(filled({}));
    expect(checkedResult(value, 0, usable[0], work.reads, "work")).toEqual({ amount: 40, coverage: "complete", how: "Added the days", session: "work",
      reads: [{ call: items[3].id, tool: toastReads[0] }], shown: "read" });
    // A figure that names no read is not a measurement.
    expect(checkedResult(value, 1, usable[1], work.reads, "work")).toMatchObject({ amount: null, reads: [] });
    // Nor is one that names a read made before this check, or for another one.
    for (const other of [early, read]) {
      const cited = form.parse(filled({}, { from: [other] }));
      expect(checkedResult(cited, 1, usable[1], work.reads, "work")).toMatchObject({ amount: null, reads: [] });
    }
    expect(form.safeParse(filled({ from: [early] })).success).toBe(false);
    expect(form.safeParse({ ...answer({}), owner_messages: {} }).success).toBe(false);
  });

  it("asks how each unmeasured proposal is checked and who acts, by the people the app knows", () => {
    const call = (id: string, more = {}) => item({ type: "mcp_call", turn_id: "work", name: "remember_cafe_knowledge", arguments: JSON.stringify({ id }), output: "{}", ...more });
    expect([...savedEntries([call("AB"), call("cd", { output: { isError: true } }), call("ef", { status: "in_progress" }), call("gh")])]).toEqual([["ab", { turn: "work", reads: [], messages: [] }]]);
    const plan = { id: "p", subject: "Pairing", lesson: "Offer samosa with chai" } as never;
    const shown = learningInput(record, [], [], [], { rows: [plan], waiting: [], people: [{ name: "The owner", role: "Owner" }, { name: "Pat", role: "Staff member" }], today: "2026-01-05" });
    expect(shown).toContain('no measure yet, on 2026-01-05:\n[{"id":"plan-1","title":"Pairing","proposal":"Offer samosa with chai"}]');
    expect(shown).toContain('{"id":"person-2","name":"Pat","role":"Staff member"}');
    const form = learningForm(record, [], [], [], 1, 2);
    const measure = { aim: "Sell", unit: "samosas", direction: "at_least", target: 40, from: "2026-01-06", through: "2026-01-07", how: "Count them in the sales by item." };
    const plans = (value: object) => form.safeParse(answer({ plans: { "plan-1": { measure, who: "person-2", problem: "", material: "", doing: "Offer samosa with chai", ...value } } as never })).success;
    expect(plans({})).toBe(true);
    // Not measurable, and nobody in particular.
    expect(plans({ measure: null, who: null })).toBe(true);
    expect(plans({ who: "person-3" })).toBe(false);
    expect(plans({ measure: { ...measure, from: "next week" } })).toBe(false);
    expect(form.safeParse(answer({})).success).toBe(false);
  });

  it("asks for a look at every plan the owner has not answered once a result is in, and shows each as it is now", () => {
    const review = { metric: "samosas sold", unit: "samosas", method: "Count them.", target: 40, direction: "at_least", employeeId: "e", due: 1, period: { from: "2026-01-06", through: "2026-01-07" }, who: { id: "o", name: "The owner" } };
    const row = { id: "w", subject: "Tray", lesson: "9 were left. Move the tray. Sell at least 40 samosas.", evidence: { basis: [], review } } as never;
    const shown = learningInput(record, [], [], [], { rows: [], waiting: [row], people: [{ name: "The owner", role: "Owner" }], today: "2026-01-05" });
    expect(shown).toContain('not answered yet, on 2026-01-05:\n[{"id":"waiting-1","title":"Tray","plan":"9 were left. Move the tray. Sell at least 40 samosas.","period":{"from":"2026-01-06","through":"2026-01-07"},"method":"Count them.","who":"The owner"}]');
    expect(shown).toContain('"id":"person-1"');
    expect(shown).not.toContain("no measure yet");
    const form = learningForm(record, [], [], [], 0, 1, [], 1);
    const given = (waiting: object) => form.safeParse(answer({ waiting } as never)).success;
    const measure = { aim: "Sell", unit: "samosas", direction: "at_least", target: 44, from: "2026-01-06", through: "2026-01-07", how: "Count them." };
    expect(given({ "waiting-1": { why: "", now: "keep", changed: null } })).toBe(true);
    expect(given({ "waiting-1": { why: "It sold 44.", now: "change", changed: { measure, problem: "9 were left", doing: "Keep the tray", material: "", who: "person-1" } } })).toBe(true);
    expect(given({ "waiting-1": { why: "It sold 44.", now: "change", changed: { measure: null, problem: "", doing: "", material: "", who: null } } })).toBe(false);
    expect(given({})).toBe(false);
  });

  it("hands the owner only work that may be half done, never a refusal, a failed look-up or a card that was not drawn", () => {
    const failed = (name: string) => item({ type: "mcp_call", turn_id: "t", server_label: "aicafe", name, arguments: "{}", status: "failed", error: "refused" });
    const calls = new McpCalls(identity => identity);
    for (const name of ["remember_cafe_knowledge", "revise_cafe_knowledge", "initialize", "cafe_knowledge", "render_spec", "render_chart", "toast_locations", "toast_orders_v2_ordersbulk", "search_threads", "INSTAGRAM_GET_USER_INFO"]) calls.accept(failed(name));
    expect(calls.failures.size).toBe(0);
    // On the café computer only a step that may have been done counts, until that same step works.
    const computer = (args: object, output: object) => item({ type: "mcp_call", turn_id: "t", server_label: "aicafe", name: "computer", arguments: JSON.stringify(args), status: "completed", output: JSON.stringify(output) });
    const lost = desktopFailed(new Error("timed out")), worked = { content: [{ type: "text", text: "Done." }] };
    for (const action of ["screenshot", "scroll", "close"]) calls.accept(computer({ action }, lost));
    calls.accept(computer({ action: "open", url: "https://example.test" }, desktopFailed(new DesktopFailure("The café computer is still starting."))));
    expect(calls.failures.size).toBe(0);
    calls.accept(computer({ action: "click", x: 1, y: 2 }, lost));
    // Another step that worked says nothing about the one that was lost.
    calls.accept(computer({ action: "click", x: 5, y: 6 }, worked));
    calls.accept(computer({ action: "scroll", x: 5, y: 6 }, worked));
    expect([...calls.failures.values()]).toMatchObject([{ name: "computer" }]);
    calls.accept(computer({ action: "click", x: 1, y: 2 }, worked));
    expect(calls.failures.size).toBe(0);
    calls.accept(failed("sales_summary"));
    expect([...calls.failures.values()]).toMatchObject([{ name: "sales_summary" }]);
    // A record saved before this rule held shows nothing either.
    expect(interruptedCalls({ source: "remember_cafe_knowledge, render_spec, sales_summary", calls: [["a", "remember_cafe_knowledge"], ["c", "render_spec"], ["b", "sales_summary"]] })).toEqual(["sales_summary"]);
  });

  it("keeps a correction no note was made from in the owner's own words, under names a repeated save finds again", () => {
    const key = { work: "talk/item-1", form: "form-1" };
    const kept = learnedNotes(answer({ notebook: [note({ from: ["read-1"] })] }), record, key);
    expect(kept.map(entry => entry.content)).toEqual(["Ordering milk\nFor: Any order\nRound up.", "The owner's own words\nFor: Every supply order\nRound up to full cases."]);
    expect(kept[0].path).toMatch(/^learned\/ordering-milk-[0-9a-f]{8}\.md$/);
    expect(learnedNotes(answer({ notebook: [note({ from: ["read-1"] })] }), record, key)).toEqual(kept);
    expect(learnedNotes(answer({ notebook: [note({ from: ["read-1"] })] }), record, { ...key, form: "form-2" })[0].path).not.toBe(kept[0].path);
    // A second form about the same work does not keep the owner's words twice.
    expect(learnedNotes(answer({ notebook: [note({ from: ["read-1"] })] }), record, { ...key, form: "form-2" })[1].path).toBe(kept[1].path);
    expect(learnedNotes(answer({ notebook: [note({ replaces: "note-1" })] }), record, key)).toMatchObject([{ replaces: 0 }]);
    // The note it would replace changed or was forgotten meanwhile: that stands, and the owner's correction is still kept.
    expect(learnedNotes(answer({ notebook: [note({ replaces: "note-1" })] }), record, key, new Set([kept[0].path])).map(entry => entry.content))
      .toEqual(["The owner's own words\nFor: Every supply order\nRound up to full cases."]);
    expect(learnedNotes(answer({ status: "nothing_new", owner_messages: { "owner-1": { kind: "request", applies_to: "" } } }), record, key)).toEqual([]);
  });

  it("drops only one of two entries that repeat each other, and never a confirmed one for one that is not", () => {
    const both = answer({ shared: { "shared-1": { repeats: "shared-2" }, "shared-2": { repeats: "shared-1" } } });
    expect(repeatedEntries(both, ["proposed", "proposed"])).toEqual([{ gone: 0, kept: 1 }]);
    expect(repeatedEntries(both, ["confirmed", "proposed"])).toEqual([{ gone: 1, kept: 0 }]);
    expect(repeatedEntries(both, ["proposed", undefined])).toEqual([]);
  });
});

describe("what a café sells, in words every café shares", () => {
  const sells = (name: string, sold_as: string[], ingredients: string[], from = ["read-1", "owner-1"]) => ({ name, known: null, what: "menu item", from, sold_as, ingredients });
  const facts = (record: object[], things: LearningAnswer["things"]) =>
    [...workThings({ team: [], jobs: {}, things } as unknown as LearningAnswer, record as never, [], shop, menuRoles(), foodNames()).values()].flatMap(thing => thing.fact ?? []);
  const names = (ids: readonly string[] = []) => ids.map(id => [...menuRoles().values(), ...foodNames().values()].find(concept => concept.id === id)?.label);

  it("finds the same kind of item in cafés whose menus share no name", () => {
    const [samosa] = facts([{ id: "read-1", tool: "orders", result: "Samosa sold 12." }], [sells("Samosa", ["savory-snack"], ["Potato", "peas", "potato"])]);
    const [roll] = facts([{ id: "owner-1", owner: "Push the Knysz roll" }], [sells("Knysz Roll", ["savory-snack"], ["potatoes", "pastry"])]);
    expect(samosa).toMatchObject({ subject: "Samosa", topic: "Menu item", lesson: "Samosa: savory snack. Usual main ingredients: potato, peas. Not a recipe or an allergen check." });
    expect(names(samosa.conceptIds?.filter(id => roll.conceptIds?.includes(id)))).toEqual(["Savory snack", "potato food product"]);
  });

  it("keeps only items the work named and knew, once each, whatever the accents and letter case", () => {
    const record = [{ id: "read-1", tool: "orders", result: "{\"n\":\"Café Noisette\"}" }, { id: "owner-1", owner: "The Number 7 sold 22. Hot and iced Dirty Chai." }];
    expect(facts(record, [sells("cafe noisette", ["hot-drink"], []), sells("Café Noisette", ["cold-drink"], []), sells("Latte", ["hot-drink"], ["milk"]),
      sells("Number 7", [], []), sells("Dirty Chai", ["hot-drink", "cold-drink"], ["Wild moon root"]), sells("chai", ["not-a-role"], [])])
      .map(fact => [fact.subject, names(fact.conceptIds), fact.lesson.split(". ")[1]])).toEqual([
      ["cafe noisette", ["Hot drink"], "Not a recipe or an allergen check."],
      ["Dirty Chai", ["Hot drink", "Iced or cold drink"], "Usual main ingredients: wild moon root"]]);
  });

  it("matches an ingredient by a whole published name, never a part of one", () => {
    expect(namedConcept("Whole Milk", foodNames())?.label).toBe("cow whole milk (pasteurized)");
    expect(namedConcept("tomatoes", foodNames())).toEqual(namedConcept("tomato", foodNames()));
    for (const name of ["rose water", "coconut chips", "milk jug", "nut free", "", "🥐"]) expect(namedConcept(name, foodNames()), name).toBeUndefined();
  });

  it("asks which items the work was about with the few ways any café sells one, and never repeats them in an opening they do not concern", () => {
    const form = learningForm([], [], [], [], 0, 0, [...menuRoles().keys()]);
    const given = (sold_as: string[]) => form.safeParse({ status: "nothing_new", reason: "", notebook: [], team: [], shared: {}, results: {}, plans: {}, waiting: {}, jobs: {}, owner_messages: {}, things: [sells("Samosa", sold_as, [])] }).success;
    expect([given(["savory-snack"]), given([]), given(["dessert"])]).toEqual([true, true, false]);
    const entry = (id: string, more = {}) => ({ id, kind: "fact" as const, status: "proposed" as const, role: null, subject: id, lesson: id, recorded_at: "2026-01-02T00:00:00Z", ...more });
    const menu = entry("samosa", { recorded_at: "2026-01-03T00:00:00Z", concept_ids: ["AICAFE:savory-snack"] }), rule = entry("deliveries");
    const opening = (related: never[]) => workingContext([], [menu, rule] as never, "Any role", Date.parse("2026-01-04"), 12_000, [], related);
    expect(opening([])).toMatch(/deliveries[\s\S]*samosa/);
    expect(opening([menu] as never)).toMatch(/samosa[\s\S]*deliveries/);
  });
});

describe("what a lesson and a job are about, for any business", () => {
  const thing = (name: string, what: string, more: Partial<LearningAnswer["things"][number]> = {}) => ({ name, known: null, what, from: ["read-1"], sold_as: [], ingredients: [], ...more });
  const link = (from: string, relation: string, to: string, quantity: number | null = null, unit = "", variant = "") => ({ from, relation, to, quantity, unit, variant });
  const lesson = (about: string[], links: ReturnType<typeof link>[] = []) => ({ kind: "fact" as const, title: "t", lesson: "l", from: ["read-1"], already: null, replaces: null, job: null, about, links });
  const entry = (name: string, topic: string, more = {}) => ({ id: thingId(name, shop), subject: name, topic, retired: false, ...more }) as CafeKnowledge;
  const ref = (kind: string, name: string) => ({ system: "cafe-knowledge", scope: shop, kind, id: thingId(name, shop) });
  const things = (answer: object, record: object[], known: ReturnType<typeof namedThings> = []) =>
    workThings({ team: [], jobs: {}, ...answer } as unknown as LearningAnswer, record as never, known, shop, menuRoles(), foodNames());

  it("lists only what the record names of what the business has, by its whole name first and then by a part of it", () => {
    const rows = [entry("Hartley Dairy", "Supplier"), entry("Label printer", "Machine"), entry("Old scale", "Machine", { retired: true }), entry("Rain sale", "Campaign"), { ...entry("Rain", "Lesson"), id: "a-lesson" }];
    expect(namedThings(rows, [{ id: "owner-1", owner: "Ask Hartley about Friday and check the old scale." }, { id: "read-1", tool: "x", result: "Label printer: offline" }], shop))
      .toEqual([{ id: thingId("label printer", shop), name: "Label printer", what: "machine" }, { id: thingId("Hartley Dairy", shop), name: "Hartley Dairy", what: "supplier" }]);
    expect(namedThings(rows, [{ id: "owner-1", owner: "Good morning" }], shop)).toEqual([]);
  });

  it("keeps one identity for a thing whatever it was called, and adds a new one only when the work shows it and something is about it", () => {
    const known = namedThings([entry("Hartley Dairy", "Supplier")], [{ id: "owner-1", owner: "hartley" }], shop);
    const found = things({ team: [lesson(["Hartley", "Pallet jack", "Dream kiosk"])], things: [thing("Hartley", "supplier", { known: "thing-1" }), thing("Pallet jack", "machine"),
      thing("Dream kiosk", "machine"), thing("Tape gun", "tool")] }, [{ id: "read-1", tool: "x", result: "Pallet jack repaired. Tape gun on shelf." }, { id: "reply-1", me: "Dream kiosk" }], known);
    expect(found.get("hartley")).toEqual({ id: thingId("Hartley Dairy", shop), name: "Hartley Dairy", what: "supplier" });
    expect(found.get("pallet jack")).toMatchObject({ id: thingId("Pallet jack", shop), fact: { subject: "Pallet jack", topic: "Machine", lesson: "Pallet jack: machine.", conceptIds: [], from: ["read-1"] } });
    // One the employee only imagined, and one nothing was learned about, are not added.
    expect([found.has("dream kiosk"), found.has("tape gun")]).toEqual([false, false]);
  });

  it("links a lesson to what it is about, with each amount kept for the version it is for", () => {
    const found = things({ team: [lesson(["Wrap", "Film", "Bench"])], things: [thing("Wrap", "service"), thing("Film", "supply"), thing("Bench", "place")] }, [{ id: "read-1", tool: "x", result: "Wrap Film Bench" }]);
    expect(lessonLinks(lesson(["Wrap", "Bench", "Unknown"], [link("Wrap", "uses", "Film", 8, "ft", "large"), link("Wrap", "uses", "Film", 5, "ft", "small"), link("Wrap", "uses", "Nothing", 1, "ft"), link("Film", "is", "Film")]), "entry", found, shop, [{ id: "read-1", tool: "x", result: "Large 8 ft, small 5 ft, 1 ft" }])).toEqual([
      { from: ref("service", "Wrap"), relation: "uses", to: ref("supply", "Film"), quantity: 8, unit: "ft", variant: "large" },
      { from: ref("service", "Wrap"), relation: "uses", to: ref("supply", "Film"), quantity: 5, unit: "ft", variant: "small" },
      { from: { system: "cafe-knowledge", scope: shop, kind: "lesson", id: "entry" }, relation: "about", to: ref("place", "Bench") }]);
    /** The amount one link keeps from what this record says. */
    const kept = (says: object, quantity: number | null, unit = "ft") => { const [{ quantity: amount, unit: of }] = lessonLinks(lesson([], [link("Wrap", "uses", "Film", quantity as number, unit)]), "entry", found, shop, [{ id: "read-1", tool: "x", ...says }]); return [amount, of]; };
    // An amount is what this business's own records or people say. What is usual elsewhere is not, and the link is still kept.
    expect([kept({ result: "Wrap: 8 ft of film" }, 8), kept({ owner: "We use 8ft" }, 8), kept({ told: "8 ft" }, 8), kept({ result: "Wrap uses film" }, 8), kept({ me: "Usually 8 ft" }, 8), kept({ result: "18 ft" }, 8)])
      .toEqual([[8, "ft"], [8, "ft"], [8, "ft"], [undefined, undefined], [undefined, undefined], [undefined, undefined]]);
    // None of it is an amount too, and not the same as no amount. A count has no unit. Parts of one, and big ones, are read as written.
    expect([kept({ result: "0 ft" }, 0), kept({ result: "0 ft" }, null), kept({ result: "2 clips" }, 2, " "), kept({ result: "0.5 ft" }, 0.5), kept({ result: "1/2 ft" }, 0.5), kept({ result: "0,5 m" }, 0.5, "m"), kept({ result: "1,200 ft" }, 1200)])
      .toEqual([[0, "ft"], [undefined, undefined], [2, undefined], [0.5, "ft"], [0.5, "ft"], [0.5, "m"], [1200, "ft"]]);
    for (const wrong of [-8, NaN, Infinity]) expect(kept({ result: "-8 ft" }, wrong)).toEqual([undefined, undefined]);
  });

  it("takes two amounts for the same only when the version differs, and a new amount in place of the old one", () => {
    const uses = (quantity: number, variant?: string) => ({ from: ref("service", "Wrap"), relation: "uses", to: ref("supply", "Film"), quantity, unit: "ft", ...(variant ? { variant } : {}) });
    expect(new Set([uses(8, "Hot, small"), uses(5, "Iced, small"), uses(8, "hot,  small"), uses(8)].map(linkKey)).size).toBe(3);
    expect(withLinks([uses(8, "large"), uses(5, "small")], [uses(9, "Large")])).toEqual([uses(5, "small"), uses(9, "Large")]);
  });
});

describe("notes in the opening context", () => {
  const lesson = (i: number) => ({ path: `learned/n${i}.md`, content: `Lesson ${i}\nFor: job ${i}\n${"x".repeat(700)}`, updated_at: 1_000 + i });
  const notes = [...Array.from({ length: 30 }, (_, i) => lesson(i)), { path: "progress/log.md", content: "log ".repeat(4_000), updated_at: 9_000 }];

  it("shows the notes closest to the work before newer ones and logs, names the others, and stays within the same size", () => {
    const opening = workingContext(notes, [], "Any role", 0, 12_000, [], [], [], ["learned/n3.md", "learned/n7.md"]);
    expect(opening.length).toBeLessThanOrEqual(12_000);
    const shown = [...opening.matchAll(/^- your note (\S+)/gm)].map(match => match[1]);
    expect(shown.slice(0, 3)).toEqual(["learned/n3.md", "learned/n7.md", "learned/n29.md"]);
    expect(shown).not.toContain("progress/log.md");
    const named = opening.split("\n").find(line => line.startsWith("(Your notes not shown: "))!;
    expect(named.length).toBeLessThanOrEqual(600);
    expect(named).toContain("Lesson 1;");
    expect(named).not.toContain("Lesson 3;");
    // Without a subject the order is the newest first, and notes that all fit are not listed again.
    // Open jobs and questions come first and take their own share only, so a long list of them hides neither the notes nor what the team knows.
    const jobs = Array.from({ length: 60 }, (_, i) => `- your job "Job ${i}" (2026-01-01): ` + "still open ".repeat(20)), rule = { id: "known", revision: 1, subject: "Where recipes are kept", lesson: "In the blue binder.", kind: "source", status: "confirmed", author: "owner", recorded_at: "2026-01-01" };
    const crowded = workingContext(notes, [rule] as never, "Any role", 0, 12_000, [], [], ["Which milk?", "Which day?", "Which cup?"].map(text => ({ at: 0, text, by: "you" })) as never, ["learned/n3.md"], undefined, jobs);
    expect(crowded.length).toBeLessThanOrEqual(12_000);
    for (const shown of ['"Job 0"', "Which milk?", "learned/n3.md (updated", "In the blue binder."]) expect(crowded).toContain(shown);
    // Every note is either shown or named as left out, never both, and the first ones left out are named first.
    const seen = [...crowded.matchAll(/^- your note learned\/n(\d+)\.md/gm)].map(match => "Lesson " + match[1]), left = crowded.split("(Your notes not shown: ")[1].split(".)")[0].split("; ");
    expect(seen.filter(title => left.includes(title))).toEqual([]);
    expect(left[0]).toBe(["Lesson 3", ...Array.from({ length: 30 }, (_, i) => "Lesson " + (29 - i))].find(title => !seen.includes(title)));
    expect(workingContext(notes.slice(0, 2), [], "Any role", 0)).toMatch(/n1\.md[\s\S]*n0\.md/);
    expect(workingContext(notes.slice(0, 2), [], "Any role", 0)).not.toContain("not shown");
  });
});

describe("when learning fails", () => {
  it("still lets the employee's next work go on, and asks for the delivery again", async () => {
    for (const [learn, settled] of [[() => Promise.reject(Error("notes unavailable")), false], [() => Promise.resolve(true), true]] as const) {
      const renewed: string[] = [], delays: number[] = [];
      const workforce = {
        store: { claimSessionEvents: async () => [{ receipt: 1, attempt: 1, payload: { delivery: "d1", kind: "agent.session.failed", session: "s1" } }],
          finishSessionEvent: async (_receipt: number, _delivery: string, delay: number) => { delays.push(delay); } },
        stopRevokedNativeSession: async () => true, reconcileGoogleNativeSession: async () => true, recordSessionSpend: async () => true,
        learn, renewStandingWork: async (id: string) => { renewed.push(id); return true; },
      } as unknown as Workforce;
      expect(await drainSessionEvents(workforce)).toBe(settled);
      expect(renewed).toEqual(["s1"]);
      expect(delays[0] > 0).toBe(!settled);
    }
  });
});
