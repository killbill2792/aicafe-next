import { randomUUID } from "node:crypto";

/** The provider's sessions, runs and schedules in memory, for tests that follow work from end to end without a model: the
 * test plays what an employee does, and the app does everything else. The test names the provider type it stands in for. */
export function playedAgents<Agents>() {
  type Item = Record<string, unknown> & { id: string; type: string; turn_id: string };
  type Session = { id: string; status: string; metadata: Record<string, string>; agent: { id: string; tools: never[] }; created_at: number };
  type Turn = { id: string; status: string; created_at: number; completed_at: number; subagent_id: null; error?: { code: string } };
  const sessions = new Map<string, Session>(), items = new Map<string, Item[]>(), turns = new Map<string, Turn[]>();
  const forms = new Map<string, { input: string; schema: { properties: Record<string, { properties?: Record<string, unknown> }> } }>(), notes = new Map<string, { id: string; path: string; content: string; revision: number; updated_at: number }>();
  const routines = new Map<string, Record<string, unknown> & { id: string }>(), deliveries = new Map<string, Record<string, unknown>>();
  let made = 0;
  const seconds = () => Math.floor(Date.now() / 1000), next = (kind: string) => kind + "-" + (++made) + "-" + randomUUID().slice(0, 8);
  const list = <T,>(rows: T[]) => Object.assign((async function* () { yield* rows; })(), { data: rows, has_more: false });
  const page = <T,>(rows: () => T[]) => { const read = rows(); return Object.assign(Promise.resolve({ data: read, has_more: false, [Symbol.asyncIterator]: () => list(read) }), { [Symbol.asyncIterator]: () => list(read) }); };
  const text = (role: "user" | "assistant", words: string) => ({ type: "message", role, status: "completed", phase: null, content: [{ type: role === "user" ? "input_text" : "output_text", text: words }] });
  const agents = {
    session: async (id: string) => { const session = sessions.get(id); if (!session) throw Object.assign(new Error("gone"), { status: 404 }); return session; },
    sessions: (_agent: string, metadata: Record<string, string>) => page(() => [...sessions.values()].filter(s => Object.entries(metadata).every(([key, value]) => s.metadata[key] === value))),
    items: (id: string, _signal?: unknown, order = "asc", after?: string) => page(() => { const all = items.get(id) ?? [], rest = after ? all.slice(all.findIndex(item => item.id === after) + 1) : all; return order === "desc" ? [...rest].reverse() : rest; }),
    turns: (id: string, order = "desc") => page(() => order === "desc" ? [...turns.get(id) ?? []].reverse() : turns.get(id) ?? []),
    turnItems: (id: string, turn: string) => page(() => (items.get(id) ?? []).filter(item => item.turn_id === turn)),
    turnedAway: (turn: Turn) => turn.status === "failed" && turn.error?.code === "usage_limit_exceeded",
    refusedRuns: async ({ session_id, created_at }: { session_id: string; created_at: number }) => { const since = (turns.get(session_id) ?? []).filter(turn => turn.created_at >= created_at); return since.every(turn => agents.turnedAway(turn)) ? since : []; },
    routine: async (id: string) => routines.get(id), routines: () => page(() => [...routines.values()]), latestRoutineDelivery: async (id: string) => deliveries.get(id) ?? null,
    nativeNotes: async () => [...notes.values()],
    createNativeNote: async (_store: string, { path, content }: { path: string; content: string }) => { const note = { id: next("note"), path, content, revision: 1, updated_at: seconds() }; notes.set(note.id, note); return note; },
    createForm: async ({ input, schema, metadata }: { input: string; schema: never; metadata: Record<string, string> }) => {
      const id = next("form");
      sessions.set(id, { id, status: "in_progress", metadata, agent: { id: agentOf(metadata.employee_id), tools: [] }, created_at: seconds() });
      forms.set(id, { input, schema });
      return sessions.get(id)!;
    },
    meanings: async () => { throw new Error("offline"); }, deleteSession: async (id: string) => { sessions.delete(id); },
  };
  const agentOf = (employee: string) => "agent-" + employee;
  return {
    agents: agents as unknown as Agents, sessions, turns, forms, notes, routines, deliveries, agentOf, text,
    open: (id: string, metadata: Record<string, string>) => { sessions.set(id, { id, status: "idle", metadata, agent: { id: agentOf(metadata.employee_id), tools: [] }, created_at: seconds() }); return id; },
    /** One run of a session, as the provider lists it once it has ended. */
    run: (session: string, said: Record<string, unknown>[], { status = "completed", code, at = seconds() }: { status?: string; code?: string; at?: number } = {}) => {
      const turn = next("turn");
      turns.set(session, [...turns.get(session) ?? [], { id: turn, status, created_at: at, completed_at: at + 5, subagent_id: null, ...(code ? { error: { code } } : {}) }]);
      items.set(session, [...items.get(session) ?? [], ...said.map(item => ({ id: next("item"), turn_id: turn, ...item }) as Item)]);
      sessions.get(session)!.status = status === "failed" ? "failed" : "idle";
      return turn;
    },
    call: (name: string, args: unknown, output: unknown = "{}", failed = false, server_label = "shop") => ({ type: "mcp_call", server_label, name, status: "completed", arguments: JSON.stringify(args),
      output: JSON.stringify({ ...(failed ? { isError: true } : {}), content: [{ type: "text", text: typeof output === "string" ? output : JSON.stringify(output) }] }), error: null }),
    /** A request to the app and what it answered, the way the provider lists both. */
    ask: (name: string, args: unknown, output?: object) => { const call_id = next("call"); return [{ type: "function_call", name, call_id, status: "completed", arguments: JSON.stringify(args) },
      ...(output ? [{ type: "function_call_output", call_id, status: "completed", output: [{ type: "input_text", text: JSON.stringify(output) }] }] : [])]; },
    /** The open form, and what an employee answers in it: everything it leaves out is empty. */
    form: () => { const [id, form] = [...forms].find(([id]) => sessions.has(id)) ?? []; return id && form ? { id, ...form, fields: (name: string) => Object.keys(form.schema.properties[name]?.properties ?? {}) } : undefined; },
    fill: (id: string, value: Record<string, unknown>) => {
      const form = forms.get(id)!, must = (job: string) => ({ looked: Object.fromEntries(Object.keys((form.schema.properties.jobs?.properties?.[job] as { properties: { looked: { properties?: object } } } | undefined)?.properties.looked.properties ?? {}).map(key => [key, null])) }), nothing = { asked_for: "figures", now: "completed", part_of: null, from: [], result: "", left: null, because: "", needs: "", about: [], method: null }, fields = (name: string) => Object.keys(form.schema.properties[name]?.properties ?? {}), empty = (name: string, answer: object) => Object.fromEntries(fields(name).map(key => [key, answer]));
      sessions.get(id)!.status = "idle";
      turns.set(id, [{ id: "answer", status: "completed", created_at: seconds(), completed_at: seconds(), subagent_id: null }]);
      items.set(id, [{ id: next("item"), turn_id: "answer", ...text("assistant", JSON.stringify({ status: "learned", reason: "", notebook: [], team: [], shared: empty("shared", { repeats: null }), results: empty("results", { from: [], amount: null, before: null, coverage: "complete", how: "" }), plans: {}, waiting: {},
        owner_messages: empty("owner_messages", { kind: "request", applies_to: "" }), things: [], ...value,
        ...(value.team ? { team: (value.team as object[]).map(lesson => ({ about: [], links: [], job: null, ...lesson })) } : {}), jobs: Object.fromEntries(fields("jobs").map(job => [job, { ...nothing, ...must(job), ...(value.jobs as Record<string, object> | undefined)?.[job] }])) })) } as Item]);
    },
  };
}
