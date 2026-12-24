import { describe, expect, it, vi } from "vitest";
import { createManagedThreadListAdapter } from "./managed-thread-list-adapter";
import type { ConversationThread } from "../application/conversation-contract";

const thread: ConversationThread = { id: "session/a", title: "Stock check", status: "regular", kind: "conversation", employee: { id: "employee", name: "Luna", role: "Operations" } };
const input = { employeeId: "employee", content: [{ type: "input_text" as const, text: "Check stock" }] };
const unused = async <T,>(): Promise<T> => { throw new Error("Unexpected request"); };

describe("native remote thread list adapter", () => {
  it("uses one session creation with the first input even when initialize comes first", async () => {
    const start = vi.fn(async () => thread.id);
    const remote = createManagedThreadListAdapter(unused, start, async () => {}, () => {});
    const first = remote.adapter.initialize("draft");
    const again = remote.adapter.initialize("draft");
    expect(first).toBe(again);
    expect(start).not.toHaveBeenCalled();
    remote.provideFirstInput("draft", input);
    expect(await first).toEqual({ remoteId: thread.id, externalId: thread.id });
    expect(await again).toEqual({ remoteId: thread.id, externalId: thread.id });
    expect(start).toHaveBeenCalledExactlyOnceWith(input.employeeId, input.content);
  });

  it("knows which saved chat a draft became", async () => {
    const remote = createManagedThreadListAdapter(unused, async () => thread.id, async () => {}, () => {});
    const first = remote.adapter.initialize("draft");
    remote.provideFirstInput("draft", input);
    await first;
    expect(remote.savedId("draft")).toBe(thread.id);
  });

  it("names no saved chat for a draft that is still being created, failed or belongs to another chat", async () => {
    const remote = createManagedThreadListAdapter(unused, async () => { throw new Error("offline"); }, async () => {}, () => {});
    const first = remote.adapter.initialize("draft");
    expect(remote.savedId("draft")).toBeUndefined();
    remote.provideFirstInput("draft", input);
    await expect(first).rejects.toThrow("offline");
    expect(remote.savedId("draft")).toBeUndefined();
    expect(remote.savedId("other")).toBeUndefined();
  });

  it("does not start a session when an unsent draft is abandoned", async () => {
    const start = vi.fn(async () => thread.id);
    const remote = createManagedThreadListAdapter(unused, start, async () => {}, () => {});
    const pending = remote.adapter.initialize("draft");
    remote.abandonUnsubmitted("draft");
    await expect(pending).rejects.toThrow("unsent");
    expect(start).not.toHaveBeenCalled();
  });

  it("forwards native pagination, fetch, metadata mutations and deletion", async () => {
    const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
    const request = async <T,>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> => {
      calls.push({ path, method: init?.method, body: init?.json });
      return (path.includes("?") ? { conversations: [thread], nextCursor: "next/+" } : thread) as T;
    };
    const changed = vi.fn(async () => {});
    const { adapter } = createManagedThreadListAdapter(request, async () => thread.id, changed, () => {});
    expect(await adapter.list()).toMatchObject({ threads: [{ remoteId: thread.id, status: "regular", custom: { employeeId: "employee" } }], nextCursor: "next/+" });
    await adapter.list({ after: "next/+" });
    expect(await adapter.fetch(thread.id)).toMatchObject({ remoteId: thread.id, title: thread.title });
    await adapter.rename(thread.id, "Renamed");
    await adapter.archive(thread.id);
    await adapter.unarchive!(thread.id);
    await adapter.delete(thread.id);
    const path = "/api/managed-conversations/session%2Fa/thread";
    expect(calls).toEqual([
      { path: "/api/managed-conversations?limit=20" },
      { path: "/api/managed-conversations?limit=20&after=next%2F%2B" },
      { path },
      { path, method: "PATCH", body: { title: "Renamed" } },
      { path, method: "PATCH", body: { status: "archived" } },
      { path, method: "PATCH", body: { status: "regular" } },
      { path, method: "DELETE" },
    ]);
    expect(changed).toHaveBeenCalledTimes(4);
  });

  it("reports a failed native mutation and rejects it so Assistant UI rolls back", async () => {
    const report = vi.fn();
    const changed = vi.fn(async () => {});
    const { adapter } = createManagedThreadListAdapter(unused, async () => thread.id, changed, report);
    await expect(adapter.archive(thread.id)).rejects.toThrow("Unexpected request");
    expect(report).toHaveBeenCalledWith("Unexpected request");
    expect(changed).not.toHaveBeenCalled();
  });
});


it("starts the native draft without a computer-mode choice", async () => {
  const start = vi.fn(async () => thread.id);
  const remote = createManagedThreadListAdapter(unused, start, async () => {}, () => {});
  const first = remote.adapter.initialize("computer-draft");
  remote.provideFirstInput("computer-draft", input);
  expect(await first).toEqual({ remoteId: thread.id, externalId: thread.id });
  expect(start).toHaveBeenCalledExactlyOnceWith(input.employeeId, input.content);
});

it("returns a confirmed native rename without waiting for unrelated workspace refresh", async () => {
  let finish!: () => void;
  const refresh = new Promise<void>(resolve => { finish = resolve; });
  const request = async <T,>(): Promise<T> => thread as T;
  const { adapter } = createManagedThreadListAdapter(request, async () => thread.id, () => refresh, () => {});
  try { await adapter.rename(thread.id, "Confirmed"); } finally { finish(); }
});
