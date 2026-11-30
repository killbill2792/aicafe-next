"use client";

import { TextMessagePartProvider, defineToolkit, useAuiState } from "@assistant-ui/react";
import { MarkdownTextPrimitive, type MarkdownTextPrimitiveProps } from "@assistant-ui/react-markdown";
import {
  JSONGenerativeUI, defaultGenerativeUILibrary, type ActionRegistry, type GenerativeUILibrary,
} from "@assistant-ui/generative-ui/react";
import remarkGfm from "remark-gfm";
import { documentComponent } from "../application/generative-ui";
import { Icon } from "./icons";
import { useNav } from "./ui";

const markdownComponents: MarkdownTextPrimitiveProps["components"] = {
  table: ({ node: _node, ...props }) => (
    <div className="table-scroll" role="region" aria-label="Table" tabIndex={0}><table {...props} /></div>
  ),
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
};

/** Markdown inside a message part (streams smoothly). */
export function MessageMarkdown() {
  return <MarkdownTextPrimitive className="prose" remarkPlugins={[remarkGfm]} components={markdownComponents} />;
}

/** Markdown for any text outside a message part, such as documents. */
export function Markdown({ text }: { text: string }) {
  return (
    <TextMessagePartProvider text={text}>
      <MarkdownTextPrimitive className="prose" remarkPlugins={[remarkGfm]} components={markdownComponents} smooth={false} />
    </TextMessagePartProvider>
  );
}

function DocumentLink({ title, byline, markdown }: { title?: string; byline?: string; markdown?: string }) {
  const nav = useNav();
  const name = title || "Document";
  return (
    <button className="artifact-chip" onClick={() => nav.openPanel({ kind: "document", title: name, byline, markdown: markdown ?? "" })}>
      <span className="ic"><Icon n="doc" /></span>
      <span style={{ minWidth: 0 }}><b>{name}</b><small>Document{byline ? " · " + byline : ""}</small></span>
      <span className="go">Open</span>
    </button>
  );
}

/**
 * The vocabulary the owner's client renders: Assistant UI's default generative UI library, plus `Document`, which
 * opens beside the conversation. The names and schemas are the ones employees are given (`generative-ui.ts`).
 */
export const ownerComponentLibrary = {
  ...defaultGenerativeUILibrary,
  Document: { ...documentComponent, render: (props: { title?: string; byline?: string; markdown?: string }) => <DocumentLink {...props} /> },
} satisfies GenerativeUILibrary;

/**
 * Every action the owner takes in a `prompt_user` UI answers it: Assistant UI makes a handler's return value the
 * tool result, so the action itself (its `type`, its fields and any form values under `$input`) returns to the
 * employee as the owner's answer. A `present` UI creates no result, so its actions return nothing to anyone.
 */
export const ownerAnswers: ActionRegistry = { dispatch: (action) => action, has: () => true };

const generative = new JSONGenerativeUI({ library: ownerComponentLibrary, actions: ownerAnswers });

const promptUser = generative.promptUser();
const RenderPrompt = promptUser.render;

function OwnerPrompt(props: React.ComponentProps<NonNullable<typeof RenderPrompt>>) {
  const disabled = useAuiState((state) => state.thread.isDisabled);
  const closed = props.artifact === "prompt_closed";
  if (!RenderPrompt) return null;
  // Assistant UI derives a result-less tool's status from its message. OpenAI
  // can finish this call's arguments while the surrounding turn is still running.
  const status = closed || props.artifact === "prompt_ready" ? { type: "complete" as const } : props.status;
  if (!closed && !disabled) return <RenderPrompt {...props} status={status} />;
  return <fieldset className="closed-prompt" disabled>
    <RenderPrompt {...props} status={status} />
    {closed && <p className="form-note">This question has closed.</p>}
  </fieldset>;
}

/** Assistant UI's generative UI tools, registered on the runtime by name. */
export const generativeToolkit = defineToolkit({
  // Presented UI is an answer in its own right, so it renders on its own surface, not inside the working steps.
  present: generative.present({ display: "standalone" }),
  prompt_user: { ...promptUser, render: OwnerPrompt },
});
