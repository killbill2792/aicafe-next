# Assistant UI capability audit

AI Cafe connects OpenAI's hosted agent sessions to Assistant UI. The rule is to connect, not rebuild: anything
Assistant UI provides is used natively, and anything we draw ourselves needs a written reason here.

Sources, read from upstream rather than from memory: the `assistant-ui/assistant-ui` repository at commit
`6023113` (documentation source in `apps/docs/content/docs`, packages in `packages/`), the published
`@assistant-ui/*` packages, and the OpenAI SDK's hosted agent session types in `node_modules/openai`.

Status: **used** (wired today), **adopting** (in progress on this branch), **not applicable** (with the reason).

## Runtime and thread list

| Capability | Status | Notes |
| --- | --- | --- |
| `useExternalStoreRuntime` over the session event log | used | The documented pattern for hosted sessions (the Claude Managed Agents page): one pure fold from session items to messages, shared by replay and live tail. |
| One message per turn, native part types | used | Commentary and reasoning summaries are `reasoning` parts, tool calls are `tool-call` parts, words are `text` parts. |
| Run status, cancel, steer while running | used | `isRunning`, `onCancel`; sends during a run steer the native session. |
| Message error status (`MessagePrimitive.Error`, `ErrorPrimitive`) | used | Failed and budget-limited sessions end their last reply with the native error status. |
| `isDisabled` | used | A paused employee's conversation disables the composer natively. |
| Thread list over conversations | used (external store) | `ExternalStoreThreadListAdapter` over the owner's conversations, the documented fit for `useExternalStoreRuntime` with our own store. The remote thread list (`useRemoteThreadListRuntime` + `RemoteThreadListAdapter`) is **blocked on PR #9**: it needs create-empty-conversation, rename, archive, delete, fetch-one and paginated list endpoints from the managed workforce API (written up on that PR). |
| `ThreadListPrimitive` / `ThreadListItemPrimitive` in the sidebar | used | Native items, `New`, `Title`, active state. |

## Messages and parts

| Capability | Status | Notes |
| --- | --- | --- |
| Markdown (`@assistant-ui/react-markdown`) | used | `MarkdownTextPrimitive` with GFM. `react-streamdown` (code, math, Mermaid) evaluated with the vocabulary's `Markdown`/`Diagram`. |
| Chain of thought, reasoning | used | `MessagePrimitive.GroupedParts` groups reasoning and tool calls; the registry `Reasoning*` and `ToolGroup*` render them and open while the employee works or an approval waits. |
| Tool cards (`ToolFallback`, `ToolGroup*`) | used | The registry cards are vendored under `src/presentation/assistant-ui/` and render every tool call: arguments, result, error and the approval gate (allow, deny, select, text, questions). Real arguments and results, and a render-only toolkit per business tool, need PR #9 to send them; the card shows them as soon as they arrive. |
| Server-side approval gates | used | Native MCP approval requests become tool-call parts with `approval`, answered through `onRespondToToolApproval`, and drawn by the registry `ToolFallback` approval card. Journeys cover allow and deny. |
| Nested sub-agent conversations (`MessagePartPrimitive.Messages`) | adopting | Employees run with native multi-agent enabled and ask coworkers; both map to tool-call `messages`. |
| Empty and stalled states | used | The runtime's optimistic message renders `Empty`; `unstable_useMessageStallDetection` shows "still working". |
| Action bar: copy, speak, export Markdown | used | `ActionBarPrimitive.Copy/Speak/StopSpeaking/ExportMarkdown`, Web Speech synthesis adapter. |
| Feedback (`FeedbackPositive/Negative`) | blocked on PR #9 | Needs a feedback endpoint with a persisted rating, so the control is not drawn until a reply's rating can be saved and read back. |
| Message timing (`useMessageTiming`) | not applicable | Native session items carry no timing to report. |
| Edit, reload, branch picker | not applicable | Native sessions are append-only; there is no edit or regenerate operation to call. |
| Sources | not applicable | Employees have no web search tool, and native output text carries no citations. |

## Generative UI

| Capability | Status | Notes |
| --- | --- | --- |
| `@assistant-ui/generative-ui`: `JSONGenerativeUI` with the default vocabulary (35 components: cards, facts, sortable formatted tables, charts, tabs, steps, timelines, citations, diagrams, maps, forms and controls, buttons with actions and an undo window) | used | Replaced our hand-drawn catalog of six components. `src/application/generative-ui.ts` holds the vocabulary plus one extension through the documented mechanism, `Document`, which opens beside the conversation. The business MCP server serves `present` with Assistant UI's description and the schema from `buildPresentParameters`; the client registers the same library through `Tools({ toolkit })`, with `present` on its own surface (`display: "standalone"`). |
| `promptUser()`: human-in-the-loop prompt | used | Replaced the owner-interaction text protocol, server-assigned references, the `resolved` component and the acknowledged-answers overlay. `prompt_user` is a native async function tool on each employee: the employee keeps working, the owner answers through the rendered UI (`addResult` → `onAddToolResult` → `agent.session.input.tool_result`), and a decision is pending exactly while its native call has no `function_call_output`. Answered prompts lock natively. Home's deck draws the same prompt with `renderGenerativeUI` and returns the action as the native tool result. |
| Action registry | used | `ownerAnswers` implements the published `ActionRegistry` contract: every action in a prompt, with its form values under `$input`, is the owner's answer. |
| `MessagePrimitive.GroupedParts` with `groupPartByType` | used | Replaced the legacy `components.ChainOfThought`: reasoning and tool calls fold into the working steps, and standalone generative UI calls render on their own surface. |
| Vocabulary stylesheet | used | The official `generative-ui-style` registry entry (Radix variant; the Base UI entry is not needed, and neither registry component is installed because they bring Tailwind, mermaid and leaflet) is `src/presentation/design/generative-ui.css`, unchanged and with its source and checksum in its header. `generative-ui-tokens.css` maps our tokens onto the 22 variable names it reads, scoped to the generative UI root, plus two adjustments through documented routes: a five-line minimum for the multi-line Input (it has no size prop; the official minimum is one line), and the Card's own `--aui-card-padding` and `--aui-panel` variables set to nothing inside the Home deck, which is already a card. |
| Spec mode (`generative-frame`) | not applicable now | Recommended for new apps with browser-executed tools and state bindings; our model runs in a hosted session, and `present` is the documented choice for `promptUser()`. |
| MCP Apps (`McpAppRenderer`) | not applicable now | Needs MCP UI resources; the business MCP server serves none. |
| Slack, Teams, A2UI converters | not applicable | No such surfaces in this product. |

## Composer

| Capability | Status | Notes |
| --- | --- | --- |
| `ComposerPrimitive` for the thread and Home | used | Home's hand-built textarea was replaced. |
| Attachments: images and text files | used | `CompositeAttachmentAdapter` of `SimpleImageAttachmentAdapter` and `SimpleTextAttachmentAdapter`; native input accepts text and images only, and text files travel as Assistant UI's own attachment envelope. Dropzone, paste, picker, previews and removal are native. |
| Quotes (`SelectionToolbarPrimitive.Quote`, `ComposerPrimitive.Quote`, `MessagePrimitive.Quote`) | used | A quote travels as a Markdown block quote, the only form native input accepts, and reads back as the message's quote. |
| Dictation | used | `WebSpeechDictationAdapter` where the browser supports it. |
| Input history | used | `unstable_useComposerInputHistory`. |
| Mentions (`ComposerTriggerPopover`, `TriggerAdapter`, directives) | used | `@` lists active colleagues; the choice is a directive that arrives as a chip (`DirectiveText`). |
| Slash commands (`unstable_useSlashCommandAdapter`) | used | `/new`, `/work`, `/pause` or `/resume`, `/profile` run real owner operations. |
| Suggestions (`Suggestions`, `ThreadPrimitive.Suggestions`) | used | Starter prompts on Home start a conversation with the prompt. |
| Queue (`QueueItemPrimitive`) | not applicable | Native steering applies input immediately; there is nothing to hold in a queue. |

## Scrolling, voice, copilots

| Capability | Status | Notes |
| --- | --- | --- |
| Viewport, auto-scroll, `ScrollToBottom` | used | |
| Virtualization (`createThreadRowsSelector`) | not applicable now | Conversations are not long enough to need it. |
| Realtime voice (OpenAI Realtime, Gemini Live) | not applicable | Voice sessions run their own model in the browser; employees run in hosted sessions, and the plan forbids paid model calls from this work. |
| Model context, interactables, `makeAssistantVisible`, frontend tools, WebMCP | not applicable | They give a browser-side model state and tools; our model never runs in the browser. |
| Assistant Cloud, DevTools | not applicable | Conversations live in the provider's sessions and our database; DevTools is a development aid only. |
| `react-o11y` trace views | not applicable now | Native items carry no span timing. |

## Registry kit and Tailwind

The registry UI (tool cards, reasoning, trigger popover, directive text) is shadcn and Tailwind based, so the project
carries Tailwind 4 (`tailwindcss`, `@tailwindcss/postcss`) plus `radix-ui`, `lucide-react`, `class-variance-authority`,
`clsx`, `tailwind-merge`, `tw-animate-css` and `tw-shimmer`. Isolation: no Tailwind preflight, our CSS sits in the
`app` layer below `utilities`, utilities are generated only from `src/presentation/assistant-ui`, and the kit's
colours map onto our tokens. A before/after pixel comparison of the existing screens showed no change beyond noise.

## Beyond Assistant UI: libraries the kit already brings

Where Assistant UI has no component, the project uses a library it already ships rather than hand-writing the behaviour.

| Need | Used | Notes |
| --- | --- | --- |
| Icons | `lucide-react` | The kit's own icon set. `src/presentation/icons.tsx` only maps the app's icon names to Lucide components; the hand-drawn path table is gone. `StatusIcon` stays: its filled status glyphs have no Lucide equivalent. |
| Settings and Search overlays | `radix-ui` `Dialog` | Focus trap, Escape, scroll lock and ARIA come from Radix. The Search results list remains our own combobox because neither Assistant UI nor Radix has a command palette, and adding `cmdk` would be a new dependency. |
| Home "choose who to ask" menu | `radix-ui` `DropdownMenu` (radio group) | Replaced a hand-built listbox. |
| Toast | `radix-ui` `Toast` | Replaced a timer and a status div. |
| Answering a decision from a saved copy that is out of date | `<fieldset disabled>` | The question stays readable; its controls are disabled until the copy is confirmed (`canAnswer`). |
