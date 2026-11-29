"use client";

import { useEffect, useState } from "react";
import { useExternalStoreRuntime, type ThreadMessageLike } from "@assistant-ui/react";
import type {
  ConversationEvent, ConversationHistory, ConversationInput, ConversationItem,
} from "../application/conversation-contract";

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
      return {
        id: item.id, role: "assistant", metadata: { runId: item.turn_id },
        content: [
          { type: "text", text: fallback },
          { type: "generative-ui", spec: { root: { component, props } } },
        ],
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
          : { type: "text", text: part.text }),
    };
  });
  return messages;
}

export async function* readConversationEvents(response: Response): AsyncGenerator<ConversationEvent> {
  if (!response.ok || !response.body) throw new Error("Unable to connect to this conversation.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += value;
      for (let boundary = buffer.indexOf("\n\n"); boundary !== -1; boundary = buffer.indexOf("\n\n")) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = frame.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6));
        if (data.length) yield JSON.parse(data.join("\n")) as ConversationEvent;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const emptyHistory: ConversationHistory = { status: "idle", items: [], artifacts: [] };

export function useManagedConversation(
  id: string,
  fetchAuthorized: BrowserFetch,
  initial?: ConversationHistory,
) {
  const endpoint = conversationEndpoint(id);
  const [history, setHistory] = useState(initial ?? emptyHistory);
  const [connected, setConnected] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const lifetime = new AbortController();
    let wait: ReturnType<typeof setTimeout>;
    let wake: (() => void) | undefined;
    const signal = lifetime.signal;
    async function connect() {
      let delay = 500;
      while (!signal.aborted) {
        try {
          const response = await fetchAuthorized(endpoint + "/events", { signal });
          if ([401, 403, 404].includes(response.status)) {
            setFailure("This conversation is unavailable. Check your sign-in and workspace access.");
            return;
          }
          for await (const event of readConversationEvents(response)) {
            if (signal.aborted) return;
            if (event.type === "aicafe.stream.interrupted") break;
            if (event.type === "aicafe.session.snapshot") {
              delay = 500;
              setConnected(true);
              setFailure(null);
            }
            setHistory((previous) => applyConversationEvent(previous, event));
            if (event.type === "agent.session.failed"
                || (event.type === "aicafe.session.snapshot" && event.history.status === "failed")) {
              setFailure("Managed execution failed. Your saved conversation is still available.");
              return;
            }
          }
        } catch {
          if (signal.aborted) return;
        }
        if (signal.aborted) return;
        setConnected(false);
        setFailure("Reconnecting to the managed conversation.");
        await new Promise<void>((resolve) => {
          wake = resolve;
          wait = setTimeout(resolve, delay);
        });
        delay = Math.min(delay * 2, 8_000);
      }
    }
    void connect();
    return () => {
      lifetime.abort();
      clearTimeout(wait);
      wake?.();
    };
  }, [endpoint, fetchAuthorized]);

  async function send(content: ConversationInput["content"]) {
    const response = await fetchAuthorized(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: crypto.randomUUID(), content } satisfies ConversationInput),
    });
    if (!response.ok) {
      setFailure("The message was not confirmed. Check the saved conversation before sending it again.");
      throw new Error("Managed input was not confirmed.");
    }
  }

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
      if (!response.ok) setFailure("Cancellation was not confirmed. Check current work before trying again.");
    },
  });

  return {
    runtime,
    failure,
    artifacts: history.artifacts,
    sendAction: (action: unknown) => send([{
      type: "input_text", text: "Owner interaction: " + JSON.stringify(action),
    }]),
    downloadArtifact: async (artifactId: string) => {
      const response = await fetchAuthorized(endpoint + "/artifacts/" + encodeURIComponent(artifactId));
      if (!response.ok) throw new Error("This artifact is unavailable.");
      return response.blob();
    },
  };
}
