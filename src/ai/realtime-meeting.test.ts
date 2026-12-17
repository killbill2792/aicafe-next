import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { realtimeMeeting } from "./realtime-meeting";

const sockets = vi.hoisted(() => vi.fn());
vi.mock("openai/realtime/websocket", () => ({ OpenAIRealtimeWebSocket: class {
  constructor(config: object) { return sockets(config); }
} }));

function fixture(draft = false, discovery = false) {
  const abort = new AbortController();
  const socket = Object.assign(new EventEmitter(), { send: vi.fn(), close: vi.fn() });
  const event = (type: string, data = {}) => socket.emit("event", { type, ...data });
  const done = (...output: object[]) => event("response.done", { response: { status: "completed", output } });
  const call = (name: string, call_id = "action") => ({ type: "function_call", name, call_id, arguments: "{}" });
  const invoke = vi.fn(async () => "verified result");
  const release = vi.fn(async (send: () => void) => send());
  const output = vi.fn();
  sockets.mockReturnValueOnce(socket);
  const remember = vi.fn(async (content: string) => ({ id: "native:" + content, revision: 1 }));
  const result = realtimeMeeting({
    instructions: "Employee context", text: "owner transcript", draft, history: [],
    managed: discovery ? [{ name: "request_routine", parameters: {} }] : [],
    catalog: [...(discovery ? [{ name: "orders", deferred: "List orders", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] : []),
      { name: "read", inputSchema: {}, annotations: { readOnlyHint: true } }, { name: "write", inputSchema: {} }],
    question: { name: "prompt_user", description: "ask", parameters: {}, speak: () => "How many?" },
    invoke, output, release, remember,
  }, abort.signal);
  event("session.created");
  event("session.updated", { session: { type: "realtime", model: "gpt-realtime-2.1-mini", output_modalities: ["text"], tools: Array(discovery ? 7 : 5) } });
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
  expect(JSON.stringify(f.socket.send.mock.calls)).not.toContain("late");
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
