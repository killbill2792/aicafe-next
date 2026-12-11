# Owner requests: one lifecycle

An **owner request** is any moment an employee needs the owner before it can continue:
a question, missing information, a connection to set up, or a decision such as adding a recurring routine.

## The rule

An owner request is **open** from the moment the employee asks until one of these happens:

1. **The owner answers or decides.** The answer is delivered to that employee as the result of its call, and
   the employee resumes from there.
2. **The owner sends a new message in the same chat.** The owner has moved on; the request is closed as skipped.

Rule 2 applies to owner chats only. A standing-work thread also receives routine runs as session input, which
cannot be told apart from an owner message, so a request raised there closes only with its own answer.

Nothing else closes it. The employee finishing its reply, the turn ending, the owner closing the chat or app,
a colleague's message and a scheduled wake-up all leave it open. This is how Grok and other assistants behave:
the question stays in the chat until the person deals with it.

## Native capabilities used (no custom store)

| Need | Native capability |
| --- | --- |
| Ask now, answer later | OpenAI Agents function tools with `async: true`: the agent continues without waiting. A `tool_result` submitted after the turn has ended is accepted and starts a new turn in which the agent uses the answer. Verified on 11 Dec 2026 against the production model (probe: ask, turn ended idle, answer submitted later, agent replied with the answer). |
| What is open | Saved session history: a completed owner-request `function_call` with arguments and no result, not followed by an owner message in an owner chat. A result answers its call by **call ID** alone: OpenAI records a late answer's `function_call_output` in the turn it starts, not in the call's turn. |
| Rendering and answering | Assistant UI's approval request on the tool call: `display: "questions"` for a question (its `ToolApprovalQuestion` shape, answered with `respondToApproval({ answers })`), a decision for a routine. The answer is sent as the call's native tool result. |
| Platform approvals | MCP tool approvals and hosted-computer sign-in or website access are OpenAI `required_actions`. OpenAI keeps the turn waiting until they are answered, so they stay open by design. They have no async form and stay on the native approval path. |

## How it looks

Every owner request is a **card in the conversation**: a question, a routine to add, an approval for an action
(a Gmail draft, a message to a colleague, any MCP tool) and a sign-in. It is never a step inside the
"N tool calls" working-steps group, and the owner never has to open a tool to see or answer it. Answered, the card
stays where it is and says what the owner decided.

| Request | Card while it waits | Card once settled |
| --- | --- | --- |
| Question (`prompt_user`) | Assistant UI's question card: each question in words, its choices when it has any, one answer box (when it takes typed words), **Send** and **Dismiss**. Nothing else. | Assistant UI's receipt: Answered or Dismissed, then each question with what the owner chose or wrote. Closed by a later owner message: "Expired before a decision". |
| Routine (`request_routine`) | One `ApprovalCard`: the routine's name, its schedule in words with its time zone ("Mondays at 8:00 AM PST"), **Add routine** and **Dismiss**. The employee's instructions are not shown. | The same card: Added, Dismissed, Not added (with the reason) or Closed. |
| Gmail draft | `ApprovalCard` with the draft (To, Subject, message). Waiting for approval: **Save to Gmail drafts** or **Discard**. | Saved to Gmail drafts with **Open in Gmail to send**. If saved history did not keep Gmail's reply, the card claims neither outcome and offers **Open in Gmail to send**. Google's Gmail tools draft but never send, so sending is the owner's step in Gmail. |
| Other approvals | `ToolFallback.Approval` on `OwnerRequestCard` (Allow or Deny, the action's words). | Its receipt. |

- Placement uses Assistant UI's own rule for human tools: any part that carries an `approval`, or a tool call with
  `display: "standalone"`, is not grouped (`taskAwareGroupBy` in `thread.aui.tsx`).
- A question's controls stay live while the employee keeps working (the call is async), so the card passes
  `requires-action` to Assistant UI's approval controls for as long as the request is open.
- The Home deck draws the same question card and sends the same result.

## The question format

`prompt_user` takes Assistant UI's own question shape, `{ questions: [{ id, prompt, options?, multiple?,
allowFreeform? }] }` (`ownerQuestions` in `src/application/conversation-contract.ts`), so the card can always
show the question. The result the employee receives is `{ answers: { <id>: { question, optionIds?, chosen?, text? } } }`
or `{ dismissed: true }` (`promptResult`). A question saved in the earlier composed-form shape reads as one question
in its own words (`promptQuestions`), and its answer reads back (`promptDecision`).

Why not the generative UI `prompt_user`: its schema merges every component's props into one object (about 40 KB),
and the renderer drops props that belong to another component. The model wrote a form's `title`, a text's `text` and
an input's `label`, which Assistant UI's `Form`, `Text` and `Input` do not show, so the question never appeared and the
owner saw only placeholders and a Submit button (production, 11 Dec). Assistant UI's question request has a field for
the question itself.

## Owner-request tools

| Tool | Used for | Result the employee receives |
| --- | --- | --- |
| `prompt_user` (Assistant UI question shape, async) | Questions, missing information, where something is kept, asking the owner to connect a system | The owner's answer |
| `request_routine` (async, owner chats only) | Adding a recurring routine | `created` with the routine, `declined`, or `rejected` with a reason |

`manage_routine` stays a blocking tool the server answers immediately: list, stop, reschedule and one-time
follow-ups. Recurring creation is no longer part of it, because it needs the owner and therefore follows this lifecycle.

## Where it lives in code

- `openOwnerRequests` in `src/application/conversation-contract.ts` is the single rule. The thread, the Work page, the
  conversation catalog and the reply routes all use it.
- The catalog reports each conversation's open requests from the tail of its saved history, so the Work page does not
  read every full history to find decisions.

## Retired

- "An unanswered prompt closes when its native turn ends." (turn-bound prompts)
- Blocking `prompt_user` via `required_actions` and the separate `promptActions` projection.
- Recurring creation inside `manage_routine` waiting as a blocking required action.
- `OwnerCard`: owner requests drawn as Assistant UI's collapsible tool card ("Waiting on tool", "Used tool: Email · …").
- `prompt_user` as a generative UI form (`OwnerPrompt`) and the extra "Reply in your own words" box (`OwnerReply`):
  the question's words were dropped by the renderer, and the reply box duplicated the form's answer.
- The routine card's free-text note and the server's `ownerNote`: the routine card is Add or Dismiss.

## How employees find `prompt_user`

`prompt_user` is loaded directly: its schema is now a few hundred bytes, so it is no longer deferred behind native
`tool_search`. The base coordination instruction in `src/application/workforce.ts` still names it, exactly as it
names `message_coworker` for colleagues. Production evidence, Dec 11: with no name in the rule, no employee called it
in natural tests; they messaged colleagues or assumed an owner decision (a raise amount).
