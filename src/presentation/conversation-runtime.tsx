"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AssistantRuntimeProvider, AuiConfig, Suggestions, Tools, type ExternalStoreThreadListAdapter } from "@assistant-ui/react";
import { generativeToolkit } from "./rich";
import type { ConversationInput } from "../application/conversation-contract";
import type { EmployeeSummary } from "../application/workspace-contract";
import { useManagedConversation, type ManagedConversation } from "./managed-conversation-adapter";
import { LiveReconciler, useAccount, useWorkspace } from "./workspace-data";
import { useNav } from "./ui";

type ConversationRuntime = {
  managed: ManagedConversation;
  /** The employee of the open conversation, or the one chosen on Home for a new conversation. */
  employee: EmployeeSummary | undefined;
  /** Home chooses who a new conversation starts with. */
  chooseEmployee: (id: string | undefined) => void;
};

const ConversationContext = createContext<ConversationRuntime | null>(null);

export function useConversationRuntime() {
  const value = useContext(ConversationContext);
  if (!value) throw new Error("useConversationRuntime must be used within ConversationRuntimeProvider");
  return value;
}

/**
 * One Assistant UI runtime for the workspace. The owner's conversations are its native thread list: the sidebar
 * renders them with the thread-list primitives, switching opens a conversation, and the new thread is Home,
 * whose composer starts a conversation with the chosen employee. The open conversation streams through the
 * managed adapter; the workspace keeps only saved snapshots.
 */
export function ConversationRuntimeProvider({ children }: { children: ReactNode }) {
  const account = useAccount();
  const data = useWorkspace();
  const nav = useNav();
  const [homeEmployee, chooseEmployee] = useState<string | undefined>();
  const view = nav.view;
  const conversation = view.name === "thread" ? data.conversations.find((c) => c.id === view.id) : undefined;
  const active = data.employees.filter((e) => e.state === "active");
  const employee = conversation
    ? data.employees.find((e) => e.id === conversation.employee.id)
    : active.find((e) => e.id === homeEmployee) ?? active[0];
  const id = conversation && employee ? conversation.id : null;

  const threadList = useMemo<ExternalStoreThreadListAdapter>(() => ({
    threadId: id ?? undefined,
    isLoading: !data.loaded,
    threads: [...data.conversations]
      .sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0))
      .map((c) => ({ status: "regular" as const, id: c.id, title: data.titleOf(c) })),
    onSwitchToThread: (threadId) => nav.go({ name: "thread", id: threadId }),
    onSwitchToNewThread: () => nav.go({ name: "home" }),
  }), [id, data.loaded, data.conversations, data.titleOf, nav.go]); // eslint-disable-line react-hooks/exhaustive-deps

  // The composer has already cleared its draft when a start fails, so the words are put back.
  const restore = useRef<(text: string) => void>(() => {});
  const start = async (content: ConversationInput["content"]) => {
    try {
      if (!employee || employee.state !== "active") throw new Error("Choose who to ask first.");
      const created = await data.startConversation(employee.id, content);
      nav.go({ name: "thread", id: created });
    } catch (error) {
      restore.current(content.map((part) => part.type === "input_text" ? part.text : "").filter(Boolean).join("\n\n"));
      nav.toast(error instanceof Error ? error.message : "The conversation couldn't start. Try again.");
    }
  };

  const managed = useManagedConversation(id, account.fetch, id ? data.histories[id]?.history : undefined, {
    disabled: !employee || employee.state !== "active",
    threadList,
    start,
  });
  restore.current = (text) => managed.runtime.thread.composer.setText(text);

  // Each authoritative snapshot the stream connects with, and each settled change after it, supersedes the saved
  // copy, so the workspace marks it as reconciling and re-reads it. The first snapshot is never assumed to match.
  const reconciler = useRef(new LiveReconciler());
  useEffect(() => { reconciler.current = new LiveReconciler(); }, [id]);
  useEffect(() => {
    if (id && reconciler.current.observe(managed.connected, managed.history)) data.invalidate(id);
  }, [managed.history, managed.connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const value = useMemo(() => ({ managed, employee, chooseEmployee }), [managed, employee]);
  // Assistant UI's generative UI tools render the employees' `present` and `prompt_user` calls by name.
  // Starter prompts for a new conversation, sent as its first message when chosen.
  const config = AuiConfig({
    tools: Tools({ toolkit: generativeToolkit }),
    suggestions: Suggestions([
      { title: "What needs me?", label: "A quick status", prompt: "What needs my attention right now?" },
      { title: "This week", label: "How it's going", prompt: "How is this week going so far?" },
      { title: "What you've learned", label: "Anything I should know", prompt: "What have you learned recently that I should know about?" },
    ]),
  });
  return (
    <AssistantRuntimeProvider runtime={managed.runtime} config={config}>
      <ConversationContext.Provider value={value}>{children}</ConversationContext.Provider>
    </AssistantRuntimeProvider>
  );
}
