"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AssistantRuntimeProvider, AuiConfig, Suggestions, Tools, useAui, useAuiState, useRemoteThreadListRuntime } from "@assistant-ui/react";
import { generativeToolkit } from "./rich";
import type { ConversationInput } from "../application/conversation-contract";
import type { EmployeeSummary } from "../application/workspace-contract";
import { useManagedConversation, type ManagedConversation } from "./managed-conversation-adapter";
import { createManagedThreadListAdapter, type ManagedThreadListAdapter } from "./managed-thread-list-adapter";
import { LiveReconciler, useAccount, useWorkspace, type Account, type WorkspaceData } from "./workspace-data";
import { useNav, type Nav } from "./ui";

/** References to the mounted native per-thread runtimes, not a second history store.
 * ThreadView reads only the runtime matching its selected native session. */
class ManagedViews {
  private views = new Map<string, { owner: symbol; value: ManagedConversation }>();
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  read = (id: string) => this.views.get(id)?.value;
  publish(id: string, owner: symbol, value: ManagedConversation) {
    this.views.set(id, { owner, value });
    for (const listener of this.listeners) listener();
  }
  remove(id: string, owner: symbol) {
    if (this.views.get(id)?.owner !== owner) return;
    this.views.delete(id);
    for (const listener of this.listeners) listener();
  }
}

type ConversationRuntime = {
  views: ManagedViews;
  employee: EmployeeSummary | undefined;
  chooseEmployee: (id: string | undefined) => void;
  computerMode: boolean;
  setComputerMode: (enabled: boolean) => void;
};
const ConversationContext = createContext<ConversationRuntime | null>(null);
export function useConversationRuntime() {
  const value = useContext(ConversationContext);
  if (!value) throw new Error("useConversationRuntime must be used within ConversationRuntimeProvider");
  return value;
}

export function useManagedConversationView(id: string) {
  const { views } = useConversationRuntime();
  const selected = useAuiState((s) => s.threadListItem.remoteId ?? s.threadListItem.id);
  const view = useSyncExternalStore(views.subscribe, () => views.read(id), () => undefined);
  return selected === id ? view : undefined;
}

function useHostedManagedRuntime({ account, data, nav, homeEmployee, remote, views, computerMode, setComputerMode }: {
  account: Account; data: WorkspaceData; nav: Nav; homeEmployee: EmployeeSummary | undefined;
  remote: ManagedThreadListAdapter; views: ManagedViews; computerMode: boolean; setComputerMode: (enabled: boolean) => void;
}) {
  const aui = useAui();
  const localId = useAuiState((s) => s.threadListItem.id);
  const id = useAuiState((s) => s.threadListItem.remoteId) ?? null;
  const employeeId = useAuiState((s) => s.threadListItem.custom?.employeeId);
  const employee = id ? data.employees.find((e) => e.id === employeeId) : homeEmployee;
  const draft = useAuiState((s) => s.threadListItem.status === "new");
  // Native draft metadata must be set before ExternalStoreRuntime promotes it
  // on send. The adapter persists the same employee in OpenAI session metadata.
  useEffect(() => {
    if (draft && homeEmployee && employeeId !== homeEmployee.id) {
      aui.threadListItem.updateCustom({ employeeId: homeEmployee.id, kind: "conversation" });
    }
  }, [aui, draft, homeEmployee?.id, employeeId]);
  const owner = useRef(Symbol("native thread runtime"));
  const restore = useRef<(text: string) => void>(() => {});
  const [starting, setStarting] = useState(false);

  const start = async (content: ConversationInput["content"]) => {
    try {
      if (!employee || employee.state !== "active") throw new Error("Choose who to ask first.");
      setStarting(true);
      // ExternalStoreRuntime can initiate native initialization before dispatching
      // onNew. Supply the input to that same draft, and await the same result.
      remote.provideFirstInput(localId, { employeeId: employee.id, content, hosted: computerMode });
      await aui.threadListItem.initialize();
      setComputerMode(false);
      void aui.threads.reload();
    } catch (error) {
      restore.current(content.map((part) => part.type === "input_text" ? part.text : "").filter(Boolean).join("\n\n"));
      nav.toast(error instanceof Error ? error.message : "The conversation couldn't start. Try again.");
      throw error;
    } finally {
      setStarting(false);
    }
  };

  const managed = useManagedConversation(id, account.fetch, id ? data.histories[id]?.history : undefined, {
    disabled: !employee || employee.state !== "active" || starting,
    localId,
    start,
  });
  restore.current = (text) => managed.runtime.thread.composer.setText(text);

  const viewId = id ?? localId;
  useEffect(() => { views.publish(viewId, owner.current, managed); });
  useEffect(() => {
    const token = owner.current;
    return () => { views.remove(viewId, token); remote.abandonUnsubmitted(localId); };
  }, [viewId, localId, remote, views]);

  // The workspace's cross-conversation decisions reconcile from native saved history.
  const reconciler = useRef(new LiveReconciler());
  useEffect(() => { reconciler.current = new LiveReconciler(); }, [id]);
  useEffect(() => {
    if (id && reconciler.current.observe(managed.connected, managed.history)) data.invalidate(id);
  }, [id, managed.history, managed.connected, data.invalidate]);
  return managed.runtime;
}

/** Assistant UI owns the remote list and each hosted runtime's lifetime.
 * OpenAI continues executing after the browser switches or closes a thread. */
export function ConversationRuntimeProvider({ children }: { children: ReactNode }) {
  const account = useAccount();
  const data = useWorkspace();
  const nav = useNav();
  const [selectedEmployee, chooseEmployee] = useState<string | undefined>();
  const [computerMode, setComputerMode] = useState(false);
  const [views] = useState(() => new ManagedViews());
  const active = data.employees.filter((e) => e.state === "active");
  const homeEmployee = active.find((e) => e.id === selectedEmployee) ?? active.find((e) => e.name === "Luna") ?? active[0];
  const view = nav.view;

  const remote = useMemo(() => createManagedThreadListAdapter(data.request, data.startConversation, data.refreshCatalog, nav.toast),
    [data.request, data.startConversation, data.refreshCatalog, nav.toast]);

  const runtime = useRemoteThreadListRuntime({
    adapter: remote.adapter,
    threadId: view.name === "thread" ? view.id : undefined,
    onThreadIdChange: (id) => nav.go(id ? { name: "thread", id } : { name: "home" }),
    runtimeHook: () => useHostedManagedRuntime({ account, data, nav, homeEmployee, remote, views, computerMode, setComputerMode }),
  });

  const config = AuiConfig({
    tools: Tools({ toolkit: generativeToolkit }),
    suggestions: Suggestions([
      { title: "What needs me?", label: "A quick status", prompt: "What needs my attention right now?" },
      { title: "This week", label: "How it's going", prompt: "How is this week going so far?" },
      { title: "What you've learned", label: "Anything I should know", prompt: "What have you learned recently that I should know about?" },
    ]),
  });
  return (
    <AssistantRuntimeProvider runtime={runtime} config={config}>
      <ConversationSelection views={views} homeEmployee={homeEmployee} chooseEmployee={chooseEmployee} computerMode={computerMode} setComputerMode={setComputerMode}>{children}</ConversationSelection>
    </AssistantRuntimeProvider>
  );
}

/** Select the employee from the native thread metadata, not a second thread fetch. */
function ConversationSelection({ children, views, homeEmployee, chooseEmployee, computerMode, setComputerMode }: {
  children: ReactNode; views: ManagedViews; homeEmployee?: EmployeeSummary;
  chooseEmployee: (id: string | undefined) => void;
  computerMode: boolean;
  setComputerMode: (enabled: boolean) => void;
}) {
  const data = useWorkspace();
  const remoteId = useAuiState((s) => s.threadListItem.remoteId);
  const employeeId = useAuiState((s) => s.threadListItem.custom?.employeeId);
  const employee = remoteId ? data.employees.find((e) => e.id === employeeId) : homeEmployee;
  const value = useMemo(() => ({ views, employee, chooseEmployee, computerMode, setComputerMode }), [views, employee, chooseEmployee, computerMode, setComputerMode]);
  return <ConversationContext.Provider value={value}>{children}</ConversationContext.Provider>;
}
