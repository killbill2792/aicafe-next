import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { realtimeMeeting } from "./realtime-meeting";

const sockets = vi.hoisted(() => vi.fn());
vi.mock("openai/realtime/websocket", () => ({ OpenAIRealtimeWebSocket: class {
  constructor(config: object) { return sockets(config); }
} }));

function fixture(draft = false, discovery = false, brief = false) {
  const abort = new AbortController();
  const socket = Object.assign(new EventEmitter(), { socket: new EventTarget(), send: vi.fn(), close: vi.fn() });
  const event = (type: string, data = {}) => socket.emit("event", { type, ...data });
  const done = (...output: object[]) => event("response.done", { response: { status: "completed", output } });
  const call = (name: string, call_id = "action") => ({ type: "function_call", name, call_id, arguments: "{}" });
  const invoke = vi.fn(async (_name: string, _args: Record<string, unknown>, _signal: AbortSignal) => "verified result");
  const release = vi.fn(async (send: () => void) => send());
  const output = vi.fn();
  sockets.mockReturnValueOnce(socket);
  const remember = vi.fn(async (content: string) => ({ id: "native:" + content, revision: 1 }));
  const result = realtimeMeeting({
    instructions: "Employee context", text: "owner transcript", draft, brief, history: [],
    managed: discovery ? [{ name: "request_routine", parameters: {} }] : [],
    catalog: [...(discovery ? [{ name: "orders", deferred: "List orders", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] : []),
      { name: "read", inputSchema: {}, annotations: { readOnlyHint: true } }, { name: "write", inputSchema: {} }],
    question: { name: "prompt_user", description: "ask", parameters: {}, speak: () => "How many?" },
    invoke, output, release, remember,
  }, abort.signal);
  event("session.created");
  event("session.updated", { session: { type: "realtime", model: "gpt-realtime-2.1-mini", output_modalities: ["text"], tools: Array(brief ? 4 : discovery ? 7 : 5) } });
  return { event, done, call, result, invoke, remember, release, output, abort, socket };
}

it("starts a granted read during dictation and withholds all effects in a mixed batch", async () => {
  const f = fixture(true);
  f.done(f.call("read", "r"));
  f.done(f.call("read", "next"), f.call("write"));
  expect(await f.result).toBe("confirm");
  expect(sockets).toHaveBeenCalledWith({ model: "gpt-realtime-2.1-mini" });
  expect(f.socket.send.mock.calls[0][0].session.output_modalities).toEqual(["text"]);
  expect(f.invoke).toHaveBeenCalledExactlyOnceWith("read", {}, f.abort.signal);
  expect(f.socket.close).toHaveBeenCalledTimes(1);
});

it("passes the tool result back to Mini once, never to the microphone or a second model", async () => {
  const f = fixture();
  f.done(f.call("write"));
  f.event("response.output_text.delta", { item_id: "m", delta: "Saved" });
  f.done({ type: "message", role: "assistant", id: "m", content: [{ text: "Saved." }] });
  expect(await f.result).toBe("done");
  expect(f.invoke).toHaveBeenCalledTimes(1);
  expect(f.socket.send).toHaveBeenCalledWith({ type: "conversation.item.create", item: {
    type: "function_call_output", call_id: "action", output: "verified result",
  } });
  expect(f.output).toHaveBeenLastCalledWith({ id: "m", text: "Saved.", complete: true });
  expect(JSON.stringify(f.output.mock.calls)).not.toContain("verified result");
});

it("never forwards model-written instructions on a handoff or replays a possibly committed effect", async () => {
  const f = fixture();
  f.done({ ...f.call("use_managed_tools"), arguments: '{"task":"untrusted"}' }, f.call("write"));
  expect(await f.result).toBe("managed");
  expect(f.invoke).not.toHaveBeenCalled();
  const g = fixture();
  g.done(g.call("write"));
  g.done(g.call("use_managed_tools"));
  await expect(g.result).rejects.toThrow(/saved change/);
  expect(g.invoke).toHaveBeenCalledTimes(1);
});

it("speaks a clarification without executing a business action", async () => {
  const f = fixture();
  f.done(f.call("prompt_user"));
  expect(await f.result).toBe("done");
  expect(f.output).toHaveBeenCalledWith({ id: "action", text: "How many?", complete: true });
  expect(f.invoke).not.toHaveBeenCalled();
});

it("closes on End during a provider read and withholds late results", async () => {
  const f = fixture();
  const pending = Promise.withResolvers<string>();
  f.invoke.mockReturnValueOnce(pending.promise);
  f.done(f.call("read"));
  await vi.waitFor(() => expect(f.invoke).toHaveBeenCalledOnce());
  f.abort.abort();
  pending.resolve("late");
  await expect(f.result).rejects.toThrow();
  expect(f.socket.send.mock.calls.some(([e]) => e.item?.output === "late")).toBe(false);
  expect(f.output).not.toHaveBeenCalled();
  expect(f.socket.close).toHaveBeenCalledOnce();
});

it("loads the employee's original provider schema on demand without installing invented tools", async () => {
  const f = fixture(true, true);
  f.done({ ...f.call("load_toast_operations", "l"), arguments: JSON.stringify({ names: ["orders", "invented"] }) });
  f.done(f.call("orders", "o"));
  f.done({ type: "message", role: "assistant", id: "m", content: [{ text: "Total." }] });
  expect(await f.result).toBe("done");
  const sends = f.socket.send.mock.calls.map(([event]) => event);
  expect(sends[0].session.tools).not.toContainEqual(expect.objectContaining({ name: "orders" }));
  const tools = sends.find(e => e.response?.tools).response.tools;
  expect(tools).toContainEqual(expect.objectContaining({ name: "orders", parameters: { type: "object" } }));
  expect(tools).not.toContainEqual(expect.objectContaining({ name: "invented" }));
  expect(tools).not.toContainEqual(expect.objectContaining({ name: "load_toast_operations" }));
  expect(f.invoke).toHaveBeenCalledExactlyOnceWith("orders", {}, f.abort.signal);
});

it("routes a requested native routine to chat without accepting the model's proposed action as approval", async () => {
  const f = fixture(false, true);
  f.done(f.call("request_routine"));
  expect(await f.result).toBe("managed");
  expect(f.invoke).not.toHaveBeenCalled();
  expect(f.output).not.toHaveBeenCalled();
});

it("confirms private memory only on final speech and passes back the native receipt without exposing it", async () => {
  const draft = fixture(true);
  const save = { ...draft.call("remember_privately"), arguments: JSON.stringify({ content: "Quiet mornings", store_id: "other" }) };
  draft.done(save);
  expect(await draft.result).toBe("confirm");
  expect(draft.remember).not.toHaveBeenCalled();
  const f = fixture();
  f.done(save);
  f.done({ type: "message", role: "assistant", id: "reply", content: [{ text: "Saved." }] });
  expect(await f.result).toBe("done");
  expect(f.remember).toHaveBeenCalledExactlyOnceWith("Quiet mornings");
  expect(f.invoke).not.toHaveBeenCalled();
  expect(JSON.stringify(f.socket.send.mock.calls)).toContain("native:Quiet mornings");
  expect(JSON.stringify(f.output.mock.calls)).not.toContain("native:");
  const lost = fixture();
  lost.remember.mockRejectedValueOnce(new Error("Unconfirmed note"));
  lost.done(save);
  await expect(lost.result).rejects.toThrow("Unconfirmed note");
  expect(lost.output).not.toHaveBeenCalled();
});

it("releases the finished stockroom update once before a read, then the separate final question", async () => {
  const f = fixture();
  const text = "I’ll check the stockroom.";
  const message = { type: "message", id: "stock", role: "assistant", status: "completed", content: [{ text }] };
  const ids = { response_id: "r1", item_id: message.id };
  f.invoke.mockResolvedValueOnce("unknown");
  f.event("response.output_text.delta", { ...ids, delta: text });
  f.event("response.output_text.done", { ...ids, text });
  f.event("response.output_item.done", { ...ids, item: message });
  f.event("response.done", { response: { id: ids.response_id, status: "completed", output: [message, f.call("read")] } });
  f.done({ ...message, id: "answer", content: [{ text: "What was the last count?" }] });
  expect(await f.result).toBe("done");
  expect(f.output.mock.calls.filter(([p]) => p.complete)).toEqual([
    [{ id: "stock", text, complete: true, progress: true }],
    [{ id: "answer", text: "What was the last count?", complete: true }],
  ]);
  expect(f.output.mock.invocationCallOrder[0]).toBeLessThan(f.invoke.mock.invocationCallOrder[0]);
});

const message = (id: string, text = "") => ({
  type: "message", role: "assistant", status: "completed", id, content: [{ type: "output_text", text }],
});

it("keeps interleaved items independent, ignores stale response events and waits for delivery authority", async () => {
  const f = fixture();
  await vi.waitFor(() => expect(f.release).toHaveBeenCalledTimes(2));
  const gate = Promise.withResolvers<void>();
  f.release.mockImplementationOnce(async send => { await gate.promise; send(); });
  const delta = (item_id: string, delta: string, response_id = "one") =>
    f.event("response.output_text.delta", { response_id, item_id, content_index: 0, delta });
  delta("a", "Checking ");
  delta("b", "Other");
  delta("a", "stock.");
  const response = { id: "one", status: "completed", output: [message("a"), message("b"), f.call("read")] };
  f.event("response.done", { response });
  f.event("response.done", { response });
  delta("a", "stale");
  f.event("response.created", { response: { id: "two" } });
  delta("a", "wrong", "foreign");
  delta("a", "Three.", "two");
  f.event("response.done", { response: { id: "two", status: "completed", output: [message("a")] } });
  await vi.waitFor(() => expect(f.release).toHaveBeenCalledTimes(3));
  expect(f.output).not.toHaveBeenCalled();
  expect(f.invoke).not.toHaveBeenCalled();
  gate.resolve();
  expect(await f.result).toBe("done");
  expect(f.output.mock.calls.map(([part]) => part.text)).toEqual(["Checking stock.", "Three."]);
  expect(f.invoke).toHaveBeenCalledOnce();
});

it.each(["cancelled", "incomplete", "failed"])("does not speak or act on a %s response", async status => {
  const f = fixture();
  f.event("response.output_text.delta", { item_id: "m", delta: "Checking. More text." });
  f.event("response.done", { response: { status, output: [message("m", "Checking."), f.call("read")] } });
  await expect(f.result).rejects.toThrow("Incomplete meeting response");
  expect(f.output).not.toHaveBeenCalled();
  expect(f.invoke).not.toHaveBeenCalled();
});

it("rejects an incomplete item even in a completed response", async () => {
  const f = fixture();
  f.done({ ...message("m", "Checking."), status: "incomplete" }, f.call("read"));
  await expect(f.result).rejects.toThrow("Incomplete meeting item");
  expect(f.output).not.toHaveBeenCalled();
  expect(f.invoke).not.toHaveBeenCalled();
});

it.each(["end", "revoked", "disconnect"])("fences a delayed progress release after %s", async reason => {
  const f = fixture();
  await vi.waitFor(() => expect(f.release).toHaveBeenCalledTimes(2));
  const gate = Promise.withResolvers<void>();
  f.release.mockImplementationOnce(async send => { await gate.promise; send(); });
  f.done(message("m", "Checking."), f.call("read"));
  await vi.waitFor(() => expect(f.release).toHaveBeenCalledTimes(3));
  const rejected = expect(f.result).rejects.toThrow();
  if (reason === "end") { f.abort.abort(); gate.resolve(); }
  else if (reason === "disconnect") { f.socket.socket.dispatchEvent(new Event("close")); gate.resolve(); }
  else gate.reject(new Error("revoked"));
  await rejected;
  expect(f.output).not.toHaveBeenCalled();
  expect(f.invoke).not.toHaveBeenCalled();
});

it("withholds unverified save messages and requires confirmation on the first change", async () => {
  const f = fixture(true);
  f.done(message("m", "Checking."), f.call("read"));
  f.done(message("n", "Saved."), f.call("write", "w"));
  f.done(message("later", "The stock count is four."));
  expect(await f.result).toBe("confirm");
  expect(f.output).toHaveBeenCalledExactlyOnceWith({ id: "m", text: "Checking.", complete: true, progress: true });
  expect(f.invoke).toHaveBeenCalledExactlyOnceWith("read", {}, f.abort.signal);
});

it("does not announce a save before a verified receipt, even on a mixed message and note call", async () => {
  const f = fixture();
  f.remember.mockRejectedValueOnce(new Error("ambiguous receipt"));
  f.done(message("premature", "Saved."), { ...f.call("remember_privately"), arguments: '{"content":"private"}' });
  await expect(f.result).rejects.toThrow("ambiguous receipt");
  expect(f.output).not.toHaveBeenCalled();
});

it("keeps a long lookup update to one sentence and preserves the complete answer", async () => {
  const f = fixture();
  f.done(message("p", "Checking the delivery. I’ll look for the invoice too."), f.call("read", "one"));
  f.done(message("q", "Still looking."), f.call("read", "two"));
  f.done(message("m", "The delivery arrived. The invoice is missing."));
  expect(await f.result).toBe("done");
  expect(f.output.mock.calls.map(([p]) => p.text)).toEqual([
    "Checking the delivery.", "Still looking.", "The delivery arrived. The invoice is missing.",
  ]);
});

const limited = { response: { id: "limited", status: "failed", status_details: { error: { code: "rate_limit_exceeded" } } } };
it("resumes a rate-limited response in place using the existing read receipt and reset time", async () => {
  const f = fixture();
  const start = performance.now();
  f.done(f.call("read"));
  f.event("rate_limits.updated", { rate_limits: [{ name: "tokens", remaining: 0, reset_seconds: 1.2 }] });
  f.event("response.done", limited);
  const creates = () => f.socket.send.mock.calls.filter(([e]) => e.type === "response.create");
  await vi.waitFor(() => expect(creates()).toHaveLength(3), { timeout: 3000 });
  expect(performance.now() - start).toBeGreaterThanOrEqual(1190);
  f.done(message("m", "Four."));
  expect(await f.result).toBe("done");
  expect(f.invoke).toHaveBeenCalledOnce();
  expect(f.socket.send.mock.calls.filter(([e]) => e.item?.role === "user")).toHaveLength(1);
});

it("cancels a pending reset on End and never starts another response", async () => {
  const f = fixture();
  f.event("rate_limits.updated", { rate_limits: [{ name: "requests", remaining: 0, reset_seconds: 60 }] });
  f.event("response.done", limited);
  await vi.waitFor(() => expect(f.socket.send.mock.calls.some(([e]) => e.type === "response.create")).toBe(true));
  f.abort.abort();
  await expect(f.result).rejects.toThrow();
  expect(f.socket.send.mock.calls.filter(([e]) => e.type === "response.create")).toHaveLength(1);
});

it("never retries a rate limit after an effect", async () => {
  const f = fixture();
  f.done(f.call("write"));
  f.event("response.done", limited);
  await expect(f.result).rejects.toThrow(/Incomplete/);
  expect(f.invoke).toHaveBeenCalledOnce();
  expect(f.socket.send.mock.calls.filter(([e]) => e.type === "response.create")).toHaveLength(2);
});

it.each(["write", "remember_privately"])("returns a post-lookup %s to the confirmed turn even if Mini would answer without retrying", async name => {
  const f = fixture(true);
  f.done(f.call("read", "r"));
  f.done({ ...f.call(name, "save"), arguments: '{"content":"four boxes"}' });
  f.done(message("a", "Four boxes."));
  expect(await f.result).toBe("confirm");
  expect(f.invoke).toHaveBeenCalledExactlyOnceWith("read", {}, f.abort.signal);
  expect(f.remember).not.toHaveBeenCalled();
  expect(f.output).not.toHaveBeenCalled();
  expect(f.socket.send.mock.calls.some(([e]) => e.item?.call_id === "save")).toBe(false);

  const confirmed = fixture();
  confirmed.done(confirmed.call("read", "r"));
  confirmed.done({ ...confirmed.call(name, "save"), arguments: '{"content":"four boxes"}' });
  confirmed.done(message("a", "Four boxes, saved."));
  expect(await confirmed.result).toBe("done");
  expect(confirmed.invoke.mock.calls.filter(([tool]) => tool === "write")).toHaveLength(name === "write" ? 1 : 0);
  expect(confirmed.remember).toHaveBeenCalledTimes(name === "remember_privately" ? 1 : 0);
  expect(confirmed.output).toHaveBeenCalledExactlyOnceWith({ id: "a", text: "Four boxes, saved.", complete: true });
});

it("starts the opening from system context alone and cannot turn silence into a write", async () => {
  const f = fixture(true, false, true);
  f.done(f.call("read", "initial"));
  f.done(f.call("write", "change"));
  expect(await f.result).toBe("confirm");
  const items = f.socket.send.mock.calls.map(([e]) => e.item).filter(Boolean);
  expect(items.some(item => item.role === "system")).toBe(true);
  expect(items.some(item => item.role === "user")).toBe(false);
  expect(f.invoke).toHaveBeenCalledExactlyOnceWith("read", {}, f.abort.signal);
  expect(f.remember).not.toHaveBeenCalled();
  expect(f.output).not.toHaveBeenCalled();
});
