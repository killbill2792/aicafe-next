"use client";

import { useMemo, useState } from "react";
import { HttpAgent } from "@ag-ui/client";
import {
  ActionBarPrimitive,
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
import {
  MarkdownTextPrimitive,
  type MarkdownTextPrimitiveProps,
} from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import { authorizedFetch } from "./session";
import type { Entry } from "./workspace";
import { Avatar, Icon, type Employee } from "./ui";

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

const markdownComponents: MarkdownTextPrimitiveProps["components"] = {
  table: ({ node: _node, ...props }) => (
    <div
      className="table-scroll"
      role="region"
      aria-label="Response table"
      tabIndex={0}
    >
      <table {...props} />
    </div>
  ),
};

function Message({ employee }: { employee: Employee }) {
  const role = useAuiState((s) => s.message.role);
  const running = useAuiState((s) => s.message.status?.type === "running");
  const copied = useAuiState((s) => s.message.isCopied);
  return (
    <MessagePrimitive.Root
      className={"message " + role}
      aria-label={role === "user" ? "You" : employee.name}
    >
      {role === "assistant" && (
        <div className="message-author">
          <Avatar employee={employee} />
          <strong>{employee.name}</strong>
        </div>
      )}
      <div className="message-content">
        <MessagePrimitive.Parts
          components={{
            Text: () => (
              <MarkdownTextPrimitive
                remarkPlugins={[remarkGfm]}
                components={markdownComponents}
              />
            ),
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
              Fallback: ({ name, data }) => (
                <Details label={name} value={data} />
              ),
            },
            generativeUI: {
              components: {},
              Fallback: ({ component, props }) => (
                <Details label={component} value={props} />
              ),
            },
          }}
        />
      </div>
      {role === "assistant" && !running && (
        <ActionBarPrimitive.Copy
          className="copy-response"
          aria-label={copied ? "Response copied" : "Copy response"}
        >
          <Icon name={copied ? "check" : "copy"} />
          {copied ? "Copied" : "Copy"}
        </ActionBarPrimitive.Copy>
      )}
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
        <ThreadPrimitive.Viewport
          className="transcript"
          aria-label="Conversation transcript"
          role="region"
          tabIndex={0}
        >
          <div className="messages">
            <ThreadPrimitive.Empty>
              <div className="empty">
                <Avatar employee={entry.employee} />
                <h2>Talk with {entry.employee.name}</h2>
                <p>{entry.employee.role}</p>
              </div>
            </ThreadPrimitive.Empty>
            <ThreadPrimitive.Messages>
              {() => <Message employee={entry.employee} />}
            </ThreadPrimitive.Messages>
            <ThreadPrimitive.If running>
              <p className="reply-status" role="status">
                <span />
                {entry.employee.name} is responding…
              </p>
            </ThreadPrimitive.If>
          </div>
          <ThreadPrimitive.ViewportFooter className="composer-dock">
            <div className="composer-wrap">
              <ThreadPrimitive.ScrollToBottom
                className="icon-button scroll-latest"
                aria-label="Jump to latest message"
              >
                <Icon name="latest" />
              </ThreadPrimitive.ScrollToBottom>
              <ComposerPrimitive.Root className="composer">
                <ComposerPrimitive.Input
                  aria-label={"Message " + entry.employee.name}
                  placeholder={"Message " + entry.employee.name + "…"}
                  minRows={1}
                  maxRows={5}
                  enterKeyHint="enter"
                  unstable_insertNewlineOnTouchEnter
                />
                <ThreadPrimitive.If running={false}>
                  <ComposerPrimitive.Send aria-label="Send message">
                    <Icon name="send" />
                  </ComposerPrimitive.Send>
                </ThreadPrimitive.If>
                <ThreadPrimitive.If running>
                  <ComposerPrimitive.Cancel aria-label="Stop receiving response">
                    <Icon name="stop" />
                  </ComposerPrimitive.Cancel>
                </ThreadPrimitive.If>
              </ComposerPrimitive.Root>
            </div>
          </ThreadPrimitive.ViewportFooter>
        </ThreadPrimitive.Viewport>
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
