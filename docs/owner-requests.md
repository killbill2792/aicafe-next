# Owner requests: one lifecycle

An **owner request** is any moment an employee needs the owner before it can continue:
a question, missing information, a connection to set up, or a decision such as adding a recurring routine.

## The rule

An owner request is **open** from the moment the employee asks until one of these happens:

1. **The owner answers or decides.** The answer is delivered to that employee as the result of its call, and
   the employee resumes from there.
2. **The owner sends a new message in the same chat.** The owner has moved on; the request is closed as skipped.
3. **The owner archives the chat or a finished work run** (the existing thread Archive). Its requests leave Home with
   no answer sent, so no model run starts. The employee's current work session is managed through its routines instead.

Rule 2 applies to owner chats only. A standing-work thread also receives routine runs as session input, which
cannot be told apart from an owner message, so a request raised there closes only with its own answer.

Every new session starts with the team's open questions in its working context (from the existing account records),
so a fresh run knows what is already waiting and that each answer returns on its own.

## Following up without AI

The app, not the model, keeps the owner from losing a question across many chats. Nothing is sent to an employee,
so no model runs. The follow-up is kept on the owner's account, not on a device: each question has one record in the
existing per-tool-call owner interaction table (`widget_interactions`, as `question:<call id>`), so the phone and the
laptop show the same cards, reminders and answers.

| Step | What happens |
| --- | --- |
| One card per question | Open questions from the same employee with the same title, details, questions and choices (case, spacing, punctuation and generated ids aside) are one card on "Needs you", Work and Team: the newest copy, which is the one answered. It shows when the question was first asked and "asked N times". Older copies get no answer, so no run starts. |
| Remind | Every 3 hours unanswered, while the app is open, an in-app notification shows ("Reminder: Luna is still waiting for your answer: …") with **Answer**, which opens that chat. No phone or email alert. Each reminder is claimed on the account, so it shows once whichever device is open. Home marks the card "Reminder". |
| Scrap | 12 hours after it was first asked, an unanswered question leaves "Needs you". Its card stays in its chat. Nothing is sent to the employee. |
| Settled | When the owner answers or dismisses a question, on Home or in its chat, the server records it on the account: copies asked before then no longer wait, on every device. The same question asked later is a new ask. |

When it was asked is recorded by the server when the session settles (the `agent.session.idle` webhook reads
its saved history through native pagination, starting after the last committed native item (kept with the
conversation's interaction records). Overlapping readers compare their starting cursor inside the existing mutation
lock and commit question records and cursor together; a stale reader retries. Late results close known questions.
Archived or deleted sessions are rechecked at admission and cannot recreate waits. Only completed native question calls
are recorded; an in-progress item stays beyond the checkpoint until it settles. In the owner's own chat, questions
before their latest message are excluded, since an async `prompt_user` call is not held as a required action), or when the session reports a pending call
(`agent.session.action_required`), or else the first time the owner's catalog lists the
open question, whichever comes first, through the same hold decision below, and never moved; conversation activity never dates it. Until a time is recorded a question is shown but not reminded or
scrapped. Records of questions no longer open are kept two days for the views and removed after a week. Deleting a
conversation removes its records, except a question's record that settled it or claimed a reminder: until it expires
it keeps the question's other copies from coming back or being reminded twice. A question
the employee rewords is a different question; telling rewordings apart would need a model. Shared waits use the same
per-question settlement cutoff as the owner cards: older copies stop waiting, but genuinely new asks remain eligible.

Staff texts already have their follow-up rule in `message_coworker` (#119): while the general manager's last text is
unanswered and nothing new has reached her, a new one is held, with no delivery and no model run, for 12 hours.

### Nothing has changed: one shared state for the whole team

The goal is that no employee spends a run asking or chasing what is already waiting on a person. On 14 Dec, one milk
problem only a person could settle produced 25 owner questions in new words from Luna, Maya and Olivia, 62 colleague
"any update?" messages and about 50 runs between 3 a.m. and 7:17 a.m., with nothing new in any of them. The same check
that holds a staff text holds all of it, from one shared record of what the team is waiting on (`peopleWaits`: the
owner's open questions on the account, the staff texts with no reply, and when a person last answered anything):

| What an employee does | While nothing has changed |
| --- | --- |
| Asks the owner (`prompt_user`) outside the owner's own chat | Held when the same employee already waits on the same normalized question asked within 12 hours, and the owner has answered nothing since. Different questions, even from the same employee, remain visible. A paraphrase cannot reliably be classified as a duplicate without additional reasoning; working context names what the team is waiting on so employees can avoid reasking in new words. The held question is recorded but never shown or reminded, and nothing is sent back for it, so no model runs; the open question's answer reaches the employee who asked it. Once the owner answers anything, the next question is shown. A question in the owner's own chat is never held. |
| Messages a colleague (`message_coworker`) | When both of them wait on a person (a visible owner question, or, for the general manager, a staff text; a held duplicate is not an independent wait), each may write the other once; until a person answers, a further message is held before it wakes anyone, whatever it claims, `newInformation` included. A colleague who is not waiting on anyone can still pass on real work. |
| Schedules its own follow-up (`manage_routine`) | A timer only to check for the answer (`purpose: reply_check`) is answered `not_scheduled`, because the answer resumes it on its own; its working context says so. Independent work with a real deadline (`scheduled_work`) is still scheduled: the application does not second-guess it. |
| Starts a new session | Its working context lists what the team is waiting on from the owner and staff (the general manager alone sees staff texts' words), read from the account in one query, so it neither asks nor chases them. This replaces the earlier scan of up to 40 recent sessions through OpenAI. |

The app, not an employee, then follows up: the owner's in-app reminders above, every 3 hours for 12 hours.

A held question is not shown as waiting in its own thread either, and an answer to it is refused, since that answer
would start the run the hold avoids. A question in the owner's own chat is part of a live conversation, not something
the team waits on: it never holds another question and never counts as a wait. A question whose conversation the owner
archives is recorded as settled, so it stops holding the team's next question.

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
(an email to send, a message to a colleague, any MCP tool) and a sign-in. It is never a step inside the
"N tool calls" working-steps group, and the owner never has to open a tool to see or answer it.

**One layout for every open card** (`OwnerCard` in `src/presentation/rich.tsx`), top to bottom with one 8px gap:
who is asking ("Leo needs your answer"), the title in bold, the facts as label and value rows (Time, Cost, Expected
return, Starts), the choices (each with an optional short note), one answer box only when typed words make sense,
then the actions.

**Settled, every card folds to one line** saying what happened, which opens to the full card (Radix `Collapsible`,
already in the app): "✓ Second opener on Tuesday and Wednesday · Approve it for four weeks", "✓ Routine added ·
Monday oat milk check · Mondays at 8:00 AM PST", "✓ Email sent · Meeting tomorrow · supplier@example.com", "✕ Dismissed · …",
"Closed without an answer · …".

| Request | Card while it waits | Line once settled |
| --- | --- | --- |
| Question (`prompt_user`) | The employee's `title` and `details` rows, then Assistant UI's question card: each question in words, its choices, one answer box (when it takes typed words), **Send** and **Dismiss**. | The title (or the question) and what the owner chose or wrote; opens to Assistant UI's receipt. |
| Routine (`request_routine`) | The routine's name, its schedule in words with its time zone, **Add routine** and **Dismiss**. The employee's instructions are not shown. | Routine added, dismissed, not added (with Google's or the server's reason) or closed. |
| Email (`send_email`) | The email (subject, From your Gmail, To, Cc, message), **Send** and **Discard**. | Email sent (with the recipients), discarded, not sent (with Gmail's or the server's reason) or closed. |
| Other approvals | `ToolFallback.Approval` (Allow or Deny, the action's words). | Approved, dismissed or closed. |

While a routine or email answer is being sent its buttons lock; if the send fails the card says so and unlocks them.
On Home, a failed answer is re-raised to the question card, which unlocks its controls to try again.

A reply that follows the owner's answer is the employee answering the owner, not starting on their own: an answer
given after the asking turn ended starts a new native turn, and the conversation history records that turn on the
call (`answer_turn_id`), so the reply is not labelled "Started on their own".

- Placement uses Assistant UI's own rule for human tools: any part that carries an `approval`, or a tool call with
  `display: "standalone"`, is not grouped (`taskAwareGroupBy` in `thread.aui.tsx`).
- A question's controls stay live while the employee keeps working (the call is async), so the card passes
  `requires-action` to Assistant UI's approval controls for as long as the request is open.
- The Home deck draws the same question card and sends the same result.

## The question format

`prompt_user` takes Assistant UI's own question shape, `{ questions: [{ id, prompt, options?, multiple?,
allowFreeform? }] }`, plus an optional `title` and `details: [{ label, value }]` for the card above the questions
(`promptContext`). It sets no counts of its own: Assistant UI accepts any number of questions and choices (`ownerQuestions` in `src/application/conversation-contract.ts`), so the card can always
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

## Sending email

Google's Gmail MCP server has no send tool, and OpenAI's Vault never returns a stored token, so neither can send
when the owner presses **Send**. `send_email` is therefore an owner request like `request_routine` (async, owner
chats only): the employee proposes the email and the server sends it with Gmail's own `users.messages.send` only
after the owner's Send. The one Google connection grants `gmail.send` (replacing `gmail.compose`); when granted, its
refresh token is kept encrypted (`TOKEN_ENCRYPTION_KEY`, AES-256-GCM) in `google_send_grants`, used only to send,
deleted and revoked at Google on disconnect. A `work_requests` receipt of kind `email` makes each request send at most
once; a send whose outcome Gmail did not confirm (including transport loss, HTTP 408 and 5xx after dispatch) keeps its receipt so it is never sent twice. Refresh failures before dispatch and definitive send refusals remain retryable.
The send reuses the existing native Vault connection identity and connected/current owner version under the Google account lock; the stored grant must match the Vault account and send scope. The effect runs inside a current owner-authority transaction. Retained cleanup credentials never authorize sending while disconnecting. Gmail quota and rate limits say "try again later";
only an authorization failure asks the owner to reconnect. The tool sets no limits of its own on recipients, subject or message. Until the owner
reconnects Google to grant sending, Connections says "reconnect to send email" and Send explains why it cannot send.

## Waiting for replies and time-sensitive work

An in-app owner answer arrives through the original tool result. Staff replies use the existing colleague delivery queue. The general manager can see outstanding staff requests in the same working context as owner questions. Another employee cannot read the manager’s private staff texts through their own profile.

For a one-time employee follow-up, an explicit `reply_check` returns `not_scheduled` before creating an automation. Scheduling an independent action, a real deadline or an escalation remains available. An identical active employee follow-up in the same session returns `already_scheduled`. An earlier client that omits purpose keeps its existing scheduling semantics. No text classifier guesses intent. Already scheduled timers require separate inspection. No owner routine is paused or rewritten by this check.
