"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AssistantRuntimeProvider, MessageNotSentError, AuiConfig, Suggestions, Tools, McpAppRenderer, McpAppsRemoteHost, unstable_Interactables, useAui, useAuiState, useRemoteThreadListRuntime } from "@assistant-ui/react";
import { generativeToolkit } from "./rich";
import { toJSONSchema } from "assistant-stream";
import type { ConversationInput } from "../application/conversation-contract";
import type { EmployeeSummary } from "../application/workspace-contract";
import { conversationEndpoint, useManagedConversation, type ManagedConversation, type ManagedConversationOptions } from "./managed-conversation-adapter";
import { createManagedThreadListAdapter, type ManagedThreadListAdapter } from "./managed-thread-list-adapter";
import { LiveReconciler, RequestFailure, useAccount, useWorkspace, type Account, type WorkspaceData } from "./workspace-data";
import { useNav, type Nav } from "./ui";

type ConversationRuntime = {
  employee: EmployeeSummary | undefined;
  chooseEmployee: (id: string | undefined) => void;
  /** The message box on screen isn't the address's chat yet. */
  switching: boolean;
};
const ConversationContext = createContext<ConversationRuntime | null>(null);
export function useConversationRuntime() {
  const value = useContext(ConversationContext);
  if (!value) throw new Error("useConversationRuntime must be used within ConversationRuntimeProvider");
  return value;
}

/** The employee whose conversation this is, where there is one (Home has none). */
export function useConversationEmployee() {
  return useContext(ConversationContext)?.employee;
}

export function useManagedConversationView(id: string) {
  const selected = useAuiState(s => s.threadListItem.remoteId ?? s.threadListItem.id);
  // The same native Assistant UI adapter snapshot supplies messages and the computer/status view.
  const view = useAuiState(s => s.thread.extras) as ManagedConversation | undefined;
  return selected === id && view?.id === id ? view : undefined;
}

function useHostedManagedRuntime({ account, data, nav, homeEmployee, remote, opening }: {
  account: Account; data: WorkspaceData; nav: Nav; homeEmployee: EmployeeSummary | undefined;
  remote: ManagedThreadListAdapter; opening: ManagedConversationOptions["opening"];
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
  // Match the official hosted-agent quickstart: mounted background runtimes must not keep event tails open.
  const selected = useAuiState(s => s.threads.mainThreadId === s.threadListItem.id);
  const active = selected && (nav.view.name === "home" || (nav.view.name === "thread" && nav.view.id === id));

  const start = async (content: ConversationInput["content"], files?: File[]) => {
    try {
      if (!employee || employee.state !== "active") throw new MessageNotSentError("Choose who to ask first.");
      // ExternalStoreRuntime can initiate native initialization before dispatching
      // onNew. Supply the input to that same draft, and await the same result.
      remote.provideFirstInput(localId, { employeeId: employee.id, content, files });
      await aui.threadListItem.initialize();
    } catch (error) {
      // Assistant UI only returns the submission to the composer for this
      // typed failure. An explicit retry reuses the original request ID.
      if (error instanceof MessageNotSentError) throw error;
      const detail = error instanceof RequestFailure ? error.message : "The connection was interrupted.";
      throw new MessageNotSentError(detail + " Check your conversations before retrying.");
    }
  };

  const heldPrompts = useMemo(() => new Set(data.questions.filter(q => q.held && q.settledAt === undefined && q.conversationId === id)
    .map(q => q.callId)), [data.questions, id]);
  const managed = useManagedConversation(id, account.fetch, {
    employeeId: employee?.id, selection: data.selection,
    active, opening,
    heldPrompts,
    disabled: !employee || employee.state !== "active",
    localId,
    start,
    onAnswer: (request, history, sending) => { if (id && employee) data.answeredInChat({ id, employee }, history, request, sending); },
    documentTool: () => {
      const tool = aui.modelContext().getModelContext().tools?.update_document_draft;
      if (!tool || tool.type !== "frontend" || !tool.parameters) return;
      return { name:"update_document_draft", description:tool.description ?? "", parameters:{...toJSONSchema(tool.parameters)} };
    },
  });

  useEffect(() => () => remote.abandonUnsubmitted(localId), [localId, remote]);

  // Use the selected authorized native stream for business overview evidence too.
  // Ordinary message/tool deltas never trigger a second history request.
  const reconciler = useRef(new LiveReconciler());
  useEffect(() => { reconciler.current = new LiveReconciler(); }, [id]);
  useEffect(() => {
    const connected = !!id && active && managed.view.connected;
    const changed = reconciler.current.observe(connected, managed.view.history);
    if (!id) return;
    if (changed) data.observeNativeHistory(id, managed.view.history);
    else if (active && !connected) data.releaseNativeHistory(id, true);
    else if (!active) data.releaseNativeHistory(id);
  }, [id, active, managed.view.history, managed.view.connected, data.observeNativeHistory, data.releaseNativeHistory]);
  useEffect(() => () => { if (id) data.releaseNativeHistory(id); }, [id, data.releaseNativeHistory]);
  return managed.runtime;
}

/** Assistant UI owns the remote list and each hosted runtime's lifetime.
 * OpenAI continues executing after the browser switches or closes a thread. */
export function ConversationRuntimeProvider({ children, opening }: { children: ReactNode; opening: ManagedConversationOptions["opening"] }) {
  const account = useAccount();
  const data = useWorkspace();
  const nav = useNav();
  const [selectedEmployee, chooseEmployee] = useState<string | undefined>();
  const active = data.employees.filter((e) => e.state === "active");
  const homeEmployee = active.find((e) => e.id === selectedEmployee) ?? active.find((e) => e.name === "Luna") ?? active[0];
  const view = nav.view;

  const remote = useMemo(() => createManagedThreadListAdapter(data.request,
    (employeeId, content, files) => data.startConversation(employeeId, content, files, opening?.carry), data.refreshCatalog, nav.toast),
    [data.request, data.startConversation, data.refreshCatalog, nav.toast, opening]);

  const runtime = useRemoteThreadListRuntime({
    adapter: remote.adapter,
    threadId: view.name === "thread" ? view.id : undefined,
    onThreadIdChange: (id) => nav.go(id ? { name: "thread", id } : { name: "home" }),
    runtimeHook: () => useHostedManagedRuntime({ account, data, nav, homeEmployee, remote, opening }),
  });

  const config = AuiConfig({
    unstable_interactables: unstable_Interactables(),
    tools: Tools({ toolkit: generativeToolkit, mcpApp: McpAppRenderer({
      host: McpAppsRemoteHost({url:conversationEndpoint(view.name==="thread"?view.id:"none")+"/mcp-apps",fetch:(input,init)=>account.fetch(String(input),init)}),
      loadingFallback:<p role="status">Loading app…</p>,
      forPart:part=>({errorFallback:<div role="status">The app is unavailable. Its saved result remains below.<pre>{JSON.stringify(part.result,null,2)}</pre></div>}),
    }) }),
    suggestions: Suggestions([
      { title: "What needs me?", label: "A quick status", prompt: "What needs my attention right now?" },
      { title: "This week", label: "How it's going", prompt: "How is this week going so far?" },
      { title: "What you've learned", label: "Anything I should know", prompt: "What have you learned recently that I should know about?" },
    ]),
  });
  return (
    <AssistantRuntimeProvider runtime={runtime} config={config}>
      <ConversationSelection homeEmployee={homeEmployee} chooseEmployee={chooseEmployee} savedId={remote.savedId}
        address={view.name === "thread" ? view.id : undefined}>{children}</ConversationSelection>
    </AssistantRuntimeProvider>
  );
}

/** Select the employee from the native thread metadata, not a second thread fetch. */
function ConversationSelection({ children, homeEmployee, chooseEmployee, savedId, address }: {
  children: ReactNode; homeEmployee?: EmployeeSummary; address?: string;
  savedId: ManagedThreadListAdapter["savedId"];
  chooseEmployee: (id: string | undefined) => void;
}) {
  const data = useWorkspace();
  const remoteId = useAuiState((s) => s.threadListItem.remoteId);
  const employeeId = useAuiState((s) => s.threadListItem.custom?.employeeId);
  const employee = remoteId ? data.employees.find((e) => e.id === employeeId) : homeEmployee;
  // Navigation can commit before the list selects the requested chat, and the previous chat's message box must not take
  // keystrokes meant for the next. A new chat is not such a switch: its draft becomes the saved chat, with the same box.
  const shown = useAuiState((s) => s.threadListItem.id);
  const switching = address ? (remoteId ?? savedId(shown)) !== address : !!remoteId;
  const value = useMemo(() => ({ employee, chooseEmployee, switching }), [employee, chooseEmployee, switching]);
  return <ConversationContext.Provider value={value}>{children}</ConversationContext.Provider>;
}
