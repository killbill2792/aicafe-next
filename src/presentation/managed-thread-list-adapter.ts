import type { RemoteThreadListAdapter } from "@assistant-ui/react";
import { createAssistantStream } from "assistant-stream";
import type { ConversationInput, ConversationThread, ConversationThreadChange, ConversationThreadPage } from "../application/conversation-contract";
import { workspaceEndpoints } from "../application/workspace-contract";

type Request = <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;
type FirstInput = { employeeId: string; content: ConversationInput["content"]; hosted?: boolean };
type Draft = {
  input: Promise<FirstInput>;
  provide: (input: FirstInput) => void;
  reject: (error: Error) => void;
  supplied: boolean;
  creation?: ReturnType<RemoteThreadListAdapter["initialize"]>;
};

const threadPath = (id: string) => workspaceEndpoints.conversations + "/" + encodeURIComponent(id) + "/thread";
const metadata = (thread: ConversationThread) => ({
  remoteId: thread.id,
  title: thread.title,
  status: thread.status,
  custom: { employeeId: thread.employee.id, kind: thread.kind, lastActiveAt: thread.lastActiveAt },
});

/**
 * Adapter only: OpenAI owns session identity, title, archive metadata and history.
 * Assistant UI owns draft IDs, thread pagination and optimistic mutations.
 * Environment-free OpenAI creation needs first input. The library may call
 * initialize before onNew, so bridge those two calls without starting a second turn.
 */
export function createManagedThreadListAdapter(
  request: Request,
  start: (employeeId: string, content: ConversationInput["content"], hosted?: boolean) => Promise<string>,
  changed: () => Promise<unknown>,
  report: (message: string) => void,
) {
  const drafts = new Map<string, Draft>();
  function draft(id: string): Draft {
    const existing = drafts.get(id);
    if (existing) return existing;
    let provide!: Draft["provide"], reject!: Draft["reject"];
    const input = new Promise<FirstInput>((resolve, fail) => { provide = resolve; reject = fail; });
    // A draft can be abandoned before Assistant UI calls initialize.
    void input.catch(() => {});
    const slot = { input, provide, reject, supplied: false };
    drafts.set(id, slot);
    return slot;
  }

  async function mutate(id: string, init: RequestInit & { json?: ConversationThreadChange }) {
    try {
      await request(threadPath(id), init);
      await changed();
    } catch (error) {
      report(error instanceof Error ? error.message : "The conversation change could not be confirmed.");
      throw error;
    }
  }

  const adapter: RemoteThreadListAdapter = {
    async list({ after } = {}) {
      const params = new URLSearchParams({ limit: "20" });
      if (after) params.set("after", after);
      try {
        const page = await request<ConversationThreadPage>(workspaceEndpoints.conversations + "?" + params);
        return { threads: page.conversations.map(metadata), nextCursor: page.nextCursor };
      } catch (error) {
        report(error instanceof Error ? error.message : "The conversation list could not be loaded.");
        throw error;
      }
    },
    async fetch(id) {
      return metadata(await request<ConversationThread>(threadPath(id)));
    },
    initialize(id) {
      const slot = draft(id);
      slot.creation ??= slot.input
        .then(async ({ employeeId, content, hosted }) => ({ remoteId: hosted ? await start(employeeId, content, true) : await start(employeeId, content) }))
        .finally(() => { if (drafts.get(id) === slot) drafts.delete(id); });
      return slot.creation;
    },
    rename: (id, title) => mutate(id, { method: "PATCH", json: { title } }),
    archive: (id) => mutate(id, { method: "PATCH", json: { status: "archived" } }),
    unarchive: (id) => mutate(id, { method: "PATCH", json: { status: "regular" } }),
    delete: (id) => mutate(id, { method: "DELETE" }),
    async generateTitle(id) {
      const { title } = await request<ConversationThread>(threadPath(id));
      // The create endpoint already supplied the title. No extra model request or
      // independent title store is needed; stream back the native saved value.
      return createAssistantStream((controller) => { if (title) controller.appendText(title); });
    },
  };
  return {
    adapter,
    provideFirstInput(id: string, input: FirstInput) {
      const slot = draft(id);
      if (slot.supplied) throw new Error("This conversation is already starting. Wait for the first message to be confirmed.");
      if (!input.content.length) throw new Error("Write a message first.");
      slot.supplied = true;
      slot.provide(input);
    },
    abandonUnsubmitted(id: string) {
      const slot = drafts.get(id);
      if (slot && !slot.supplied) {
        drafts.delete(id);
        slot.reject(new Error("The unsent conversation was closed."));
      }
    },
  };
}
export type ManagedThreadListAdapter = ReturnType<typeof createManagedThreadListAdapter>;
