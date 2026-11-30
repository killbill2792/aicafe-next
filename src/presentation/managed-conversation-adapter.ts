"use client";

import { useEffect, useState } from "react";
import { useExternalStoreRuntime, type ThreadMessageLike } from "@assistant-ui/react";
import { EventSourceParserStream } from "eventsource-parser/stream";
import {
  ownerInteractionPrefix,
  type ConversationEvent, type ConversationHistory, type ConversationInput, type ConversationItem, type OwnerInteraction,
} from "../application/conversation-contract";

/** Identity and readable fallback attached to each presented component. */
export type PresentationContext = { id: string; fallback: string };
export const presentationKey = "aicafePresentation";

type BrowserFetch = (input: string, init?: RequestInit) => Promise<Response>;

export function conversationEndpoint(id: string) {
  return "/api/managed-conversations/" + encodeURIComponent(id);
}

function upsert(items: ConversationItem[], item: ConversationItem) {
  const index = items.findIndex(({ id }) => id === item.id);
  return index === -1 ? [...items, item] : items.map((entry, i) => i === index ? item : entry);
}

export function applyConversationEvent(history: ConversationHistory, event: ConversationEvent): ConversationHistory {
  switch (event.type) {
    case "aicafe.session.snapshot":
      return event.history;
    case "agent.session.turn.item.added":
      if (history.items.some((item) => item.id === event.item.id)) return history;
      return { ...history, items: upsert(history.items, event.item) };
    case "agent.session.turn.item.done":
      return { ...history, items: upsert(history.items, event.item) };
    case "agent.session.turn.output_text.delta":
    case "aicafe.session.saved_text":
    case "agent.session.turn.output_text.done": {
      const existing = history.items.find(({ id }) => id === event.item_id);
      if (existing?.type === "presentation" || existing?.status === "completed") return history;
      const item = existing ?? {
        type: "message", id: event.item_id, turn_id: event.turn_id, role: "assistant",
        status: "in_progress", content: [], phase: null,
      } as const;
      const content = [...item.content];
      const previous = content[event.content_index];
      const text = event.type === "agent.session.turn.output_text.delta" && previous?.type === "output_text"
        ? previous.text + event.text
        : event.text;
      content[event.content_index] = { type: "output_text", text };
      return { ...history, items: upsert(history.items, { ...item, content }) };
    }
    case "agent.session.turn.in_progress":
      return { ...history, status: "in_progress", activeTurnId: event.turn_id };
    case "agent.session.idle":
      return { ...history, status: "idle", activeTurnId: undefined };
    case "agent.session.failed":
      return { ...history, status: "failed", activeTurnId: undefined };
    default:
      return history;
  }
}

export function toAssistantMessages(history: ConversationHistory): ThreadMessageLike[] {
  const messages: ThreadMessageLike[] = history.items.map((item) => {
    if (item.type === "presentation") {
      const { fallback, component, props } = item.content;
      const context: PresentationContext = { id: item.id, fallback };
      // The registry renders known components; unknown ones show the fallback text.
      return {
        id: item.id, role: "assistant", metadata: { runId: item.turn_id },
        content: [{ type: "generative-ui", spec: { root: { component, props: { ...props, [presentationKey]: context } } } }],
      };
    }
    return {
      id: item.id,
      role: item.role,
      metadata: { runId: item.turn_id },
      ...(item.role === "assistant" && item.status === "in_progress"
        ? { status: { type: "running" as const } }
        : {}),
      content: item.content.filter(Boolean).map((part) =>
        part.type === "input_image"
          ? { type: "image", image: part.image_url }
          // Progress commentary is shown as the employee's working steps.
          : item.role === "assistant" && item.phase === "commentary"
            ? { type: "reasoning", text: part.text }
            : { type: "text", text: part.text }),
    };
  });
  return messages;
}

export async function* readConversationEvents(response: Response): AsyncGenerator<ConversationEvent> {
  if (!response.ok || !response.body) throw new Error("Unable to connect to this conversation.");
  const reader = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream())
    .getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      yield JSON.parse(value.data) as ConversationEvent;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const emptyHistory: ConversationHistory = { status: "idle", items: [], artifacts: [] };

type ConversationView = {
  id: string;
  history: ConversationHistory;
  connected: boolean;
  failure: string | null;
  unconfirmed: ConversationInput[];
};

function newView(id: string, initial?: ConversationHistory): ConversationView {
  return { id, history: initial ?? emptyHistory, connected: false, failure: null, unconfirmed: [] };
}

type SubmissionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const submissionStoragePrefix = "aicafe.unconfirmed.";
const submissionStorageKey = (endpoint: string) => submissionStoragePrefix + endpoint;

export function clearUnconfirmedConversationInputs(storage: Storage) {
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key?.startsWith(submissionStoragePrefix)) storage.removeItem(key);
  }
}

function pendingSubmissions(endpoint: string, storage: SubmissionStorage): ConversationInput[] {
  return JSON.parse(storage.getItem(submissionStorageKey(endpoint)) ?? "[]") as ConversationInput[];
}

async function postSubmission(fetchAuthorized: BrowserFetch, endpoint: string, input: ConversationInput, storage: SubmissionStorage) {
  const response = await fetchAuthorized(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (response.ok || [400, 401, 403, 404, 405].includes(response.status)) {
    const remaining = pendingSubmissions(endpoint, storage).filter(({ key }) => key !== input.key);
    const slot = submissionStorageKey(endpoint);
    if (remaining.length) storage.setItem(slot, JSON.stringify(remaining));
    else storage.removeItem(slot);
  }
  if (!response.ok) throw new Error("Managed input was not confirmed.");
}

export function submitConversationInput(fetchAuthorized: BrowserFetch, endpoint: string, content: ConversationInput["content"], storage: SubmissionStorage) {
  const input = { key: crypto.randomUUID(), content };
  storage.setItem(submissionStorageKey(endpoint), JSON.stringify([...pendingSubmissions(endpoint, storage), input]));
  return postSubmission(fetchAuthorized, endpoint, input, storage);
}

export function retryConversationInput(fetchAuthorized: BrowserFetch, endpoint: string, key: string, storage: SubmissionStorage) {
  const input = pendingSubmissions(endpoint, storage).find((submission) => submission.key === key);
  if (!input) throw new Error("This submission is no longer awaiting acknowledgement.");
  return postSubmission(fetchAuthorized, endpoint, input, storage);
}

export function useManagedConversation(
  id: string,
  fetchAuthorized: BrowserFetch,
  initial?: ConversationHistory,
) {
  const endpoint = conversationEndpoint(id);
  const [view, setView] = useState(() => newView(id, initial));
  const visible = view.id === id ? view : newView(id, initial);
  // A mounted host may switch IDs without remounting its provider.
  if (view.id !== id) setView(visible);
  const { history, connected, failure } = visible;

  const report = (message: string | null) =>
    setView((state) => state.id === id ? { ...state, failure: message } : state);
  useEffect(() => {
    const lifetime = new AbortController();
    let wait: ReturnType<typeof setTimeout>;
    let wake: (() => void) | undefined;
    const signal = lifetime.signal;
    const update = (change: (state: ConversationView) => ConversationView) => {
      if (!signal.aborted) setView((state) => state.id === id ? change(state) : state);
    };
    function showAccessFailure() {
      if (!signal.aborted) window.sessionStorage.removeItem(submissionStorageKey(endpoint));
      update((state) => ({
        ...state,
        connected: false,
        history: emptyHistory,
        unconfirmed: [],
        failure: "This conversation is unavailable. Check your sign-in and workspace access.",
      }));
    }
    async function connect() {
      let delay = 500;
      while (!signal.aborted) {
        try {
          const response = await fetchAuthorized(endpoint + "/events", { signal });
          if ([401, 403, 404].includes(response.status)) {
            showAccessFailure();
            return;
          }
          for await (const event of readConversationEvents(response)) {
            if (signal.aborted) return;
            if (event.type === "aicafe.stream.interrupted") break;
            if (event.type === "aicafe.stream.access_revoked") {
              showAccessFailure();
              // A new request can use Supabase's refreshed browser bearer.
              if (event.status === 401) break;
              return;
            }
            if (event.type === "aicafe.session.snapshot") {
              delay = 500;
            }
            update((state) => ({
              ...state,
              history: applyConversationEvent(state.history, event),
              ...(event.type === "aicafe.session.snapshot" ? { connected: true, failure: null } : {}),
            }));
            if (event.type === "agent.session.failed"
                || (event.type === "aicafe.session.snapshot" && event.history.status === "failed")) {
              update((state) => ({ ...state, failure: "Managed execution failed. Your saved conversation is still available." }));
              return;
            }
          }
        } catch {
          if (signal.aborted) return;
        }
        if (signal.aborted) return;
        update((state) => ({ ...state, connected: false, failure: "Reconnecting to the managed conversation." }));
        await new Promise<void>((resolve) => {
          wake = resolve;
          wait = setTimeout(resolve, delay);
        });
        delay = Math.min(delay * 2, 8_000);
      }
    }
    update((state) => ({ ...state, unconfirmed: pendingSubmissions(endpoint, window.sessionStorage) }));
    void connect();
    return () => {
      lifetime.abort();
      clearTimeout(wait);
      wake?.();
    };
  }, [endpoint, fetchAuthorized, id]);

  async function submit(work: () => Promise<void>) {
    try {
      await work();
      report(null);
    } catch (error) {
      report("The submission was not confirmed. Check saved history or retry the original submission.");
      throw error;
    } finally {
      setView((state) => state.id === id ? { ...state, unconfirmed: pendingSubmissions(endpoint, window.sessionStorage) } : state);
    }
  }

  const send = (content: ConversationInput["content"]) =>
    submit(() => submitConversationInput(fetchAuthorized, endpoint, content, window.sessionStorage));

  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: toAssistantMessages(history),
    convertMessage: (message) => message,
    isLoading: !initial && !connected && !failure,
    isRunning: history.status === "in_progress" || history.status === "requires_action",
    activeRunId: history.activeTurnId,
    onNew: async (message) => {
      const content: ConversationInput["content"] = [];
      for (const part of message.content) {
        if (part.type === "text") content.push({ type: "input_text", text: part.text });
        else if (part.type === "image") content.push({ type: "input_image", image_url: part.image });
        else throw new Error("This attachment is not supported by the managed session.");
      }
      if (content.length) await send(content);
    },
    onCancel: async () => {
      const response = await fetchAuthorized(endpoint + "/cancel", { method: "POST" });
      if (!response.ok) report("Cancellation was not confirmed. Check current work before trying again.");
    },
  });

  return {
    runtime,
    failure,
    unconfirmed: visible.unconfirmed.map(({ key }) => key),
    retryInput: (key: string) => submit(() => retryConversationInput(fetchAuthorized, endpoint, key, window.sessionStorage)),
    artifacts: history.artifacts,
    history,
    connected,
    sendAction: (interaction: OwnerInteraction) => send([{
      type: "input_text", text: ownerInteractionPrefix + JSON.stringify(interaction),
    }]),
    downloadArtifact: async (artifactId: string) => {
      const response = await fetchAuthorized(endpoint + "/artifacts/" + encodeURIComponent(artifactId));
      if (!response.ok) throw new Error("This artifact is unavailable.");
      return response.blob();
    },
  };
}

/** Reads an owner interaction back from a submitted input text, if it is one. */
export function parseOwnerInteraction(text: string): OwnerInteraction | null {
  if (!text.startsWith(ownerInteractionPrefix)) return null;
  try {
    const value = JSON.parse(text.slice(ownerInteractionPrefix.length));
    return value && typeof value.presentation === "string" && typeof value.action === "string" ? value : null;
  } catch {
    return null;
  }
}
