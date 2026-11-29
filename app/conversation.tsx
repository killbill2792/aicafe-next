"use client";

import { useMemo, useState } from "react";
import { HttpAgent } from "@ag-ui/client";
import {
  AssistantRuntimeProvider,
  AuiConfig,
  AuiProvider,
  Tools,
  useAui,
  defineToolkit,
  ExportedMessageRepository,
  ThreadPrimitive,
  MessagePrimitive,
  ComposerPrimitive,
  useAuiState,
  type ToolCallMessagePartProps,
} from "@assistant-ui/react";
import {
  fromAgUiMessages,
  useAgUiRuntime,
  useAgUiSendA2uiAction,
} from "@assistant-ui/react-ag-ui";
import {
  JSONGenerativeUI,
  defaultGenerativeUILibrary,
  createActionRegistry,
} from "@assistant-ui/generative-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import { authorizedFetch } from "./session";
import type { Entry } from "./workspace";

function Details({ label, value }: { label: string; value: unknown }) {
  return (
    <details>
      <summary>{label}</summary>
      <pre>{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
}

function ToolResult({ toolName, args, result }: ToolCallMessagePartProps) {
  return <Details label={toolName} value={{ args, result }} />;
}

function Message() {
  const role = useAuiState((s) => s.message.role);
  return (
    <MessagePrimitive.Root
      className={"message " + role}
      aria-label={role === "user" ? "You" : "Employee"}
    >
      <MessagePrimitive.Parts
        components={{
          Text: () => <MarkdownTextPrimitive remarkPlugins={[remarkGfm]} />,
          Source: (part) =>
            part.url && /^https?:\/\//i.test(part.url) ? (
              <a href={part.url} rel="noreferrer" target="_blank">
                {part.title || part.url}
              </a>
            ) : (
              <Details label={part.title || "Source"} value={part} />
            ),
          File: (part) =>
            /^https?:\/\//i.test(part.data) ? (
              <a href={part.data} rel="noreferrer" target="_blank">
                {part.filename || "Open file"}
              </a>
            ) : (
              <Details label={part.filename || "File"} value={part} />
            ),
          tools: { Fallback: ToolResult },
          data: {
            Fallback: ({ name, data }) => <Details label={name} value={data} />,
          },
          generativeUI: {
            components: {},
            Fallback: ({ component, props }) => (
              <Details label={component} value={props} />
            ),
          },
        }}
      />
    </MessagePrimitive.Root>
  );
}

function Thread({ entry }: { entry: Entry }) {
  const aui = useAui();
  const sendAction = useAgUiSendA2uiAction();
  const toolkit = useMemo(() => {
    const renderer = new JSONGenerativeUI({
      library: defaultGenerativeUILibrary,
      actions: createActionRegistry({
        "a2ui:action": ({ payload }) => sendAction(payload),
      }),
    });
    return defineToolkit({
      present: renderer.present({ display: "standalone" }),
    });
  }, [sendAction]);
  const config = AuiConfig({ tools: Tools({ toolkit }) });
  return (
    <AuiProvider extends={aui} config={config}>
      <ThreadPrimitive.Root className="thread">
        <div className="identity">
          <span className="monogram" aria-hidden="true">
            {entry.employee.name.slice(0, 1)}
          </span>
          <div>
            <h1>{entry.employee.name}</h1>
            <small>{entry.employee.role}</small>
          </div>
        </div>
        <ThreadPrimitive.Viewport className="transcript">
          <div className="messages">
            <ThreadPrimitive.Empty>
              <div className="empty">
                <i className="bean" aria-hidden="true" />
                <h2>Talk with {entry.employee.name}.</h2>
              </div>
            </ThreadPrimitive.Empty>
            <ThreadPrimitive.Messages components={{ Message }} />
          </div>
        </ThreadPrimitive.Viewport>
        <ComposerPrimitive.Root className="composer">
          <ComposerPrimitive.Input
            aria-label={"Message " + entry.employee.name}
            placeholder={"Message " + entry.employee.name + "…"}
          />
          <ThreadPrimitive.If running={false}>
            <ComposerPrimitive.Send aria-label="Send message">
              ↑
            </ComposerPrimitive.Send>
          </ThreadPrimitive.If>
          <ThreadPrimitive.If running>
            <ComposerPrimitive.Cancel aria-label="Stop receiving response">
              ■
            </ComposerPrimitive.Cancel>
          </ThreadPrimitive.If>
        </ComposerPrimitive.Root>
      </ThreadPrimitive.Root>
    </AuiProvider>
  );
}

export function Conversation({
  entry,
  messages,
}: {
  entry: Entry;
  messages: unknown[];
}) {
  const [error, setError] = useState("");
  const agent = useMemo(
    () =>
      new HttpAgent({
        url: "/api/conversations/" + encodeURIComponent(entry.id),
        threadId: entry.id,
        fetch: authorizedFetch,
      }),
    [entry.id],
  );
  const history = useMemo(
    () => ({
      load: async () =>
        ExportedMessageRepository.fromArray(fromAgUiMessages(messages)),
      // The intelligence service persists the canonical transcript with each run.
      append: async () => {},
    }),
    [messages],
  );
  const runtime = useAgUiRuntime({
    agent,
    adapters: { history },
    onError: () =>
      setError(
        "The response was interrupted. Reopen the conversation to check its latest history.",
      ),
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {error && (
        <div role="alert" className="warning">
          {error} <button onClick={() => location.reload()}>Reopen</button>
        </div>
      )}
      <Thread entry={entry} />
    </AssistantRuntimeProvider>
  );
}
