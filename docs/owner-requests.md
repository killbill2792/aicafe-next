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

The app also closes a question, with no model run, when it repeats one the same employee still has open, or when
it has had no answer for 12 hours (see "Following up without AI" below).

Nothing else closes it. The employee finishing its reply, the turn ending, the owner closing the chat or app,
a colleague's message and a scheduled wake-up all leave it open. This is how Grok and other assistants behave:
the question stays in the chat until the person deals with it.

## Following up without AI

A question waiting on the owner or on a staff member is followed up by the app, never by a model run. Nothing changes
for the employee until something new reaches it: the owner's answer (the call's native result) or a staff reply (the
colleague queue). Production on Dec 13 had 85 open owner questions, most of them the same few asked again by each
standing-work run; the earlier fix loaded every open question from up to 40 recent sessions into each new session's
context. That scan and that context are retired.

| What | How, without a model run |
| --- | --- |
| Record | When a session goes idle (the signed OpenAI `agent.session.idle` webhook), the app reads its saved tail the way Home does and records each open `prompt_user` call: employee, session, call ID, when, and a digest of its words (title and question prompts, case and punctuation ignored). The words are never stored. |
| Ask once | A question from a standing-work session whose digest matches one the same employee still has open is recorded as a closed repeat. It never appears on Home, and the thread shows it as "Closed without an answer". Questions in the owner's own chat are never closed as repeats. A question reworded is a new question. |
| Remind the owner | Every 3 hours unanswered, Home brings the question back to the front of its deck and marks it "Reminder". The app has no channel outside itself (no push or email), so the reminder is seen when the owner opens Home. |
| Scrap | After 12 hours with no answer, the question leaves Home and its thread shows it closed. No result is sent, so no model run starts. |
| Answer | The owner's answer is the call's native result as before; the record is closed as answered. |
| Remind staff | A general manager's staff text with no reply gets a plain "Reminder: …" text in the staff member's chat every 3 hours, at most 3 times, none after 12 hours or after a reply (`aicafe_workforce.remind_unanswered_staff`, run by the per-minute lifecycle cron). A reminder repeats the text; it does not restart the hold window of the Dec 13 "has anything changed?" check, and the owner's "waiting on staff" row still shows the original. |
| Asking again | A new text to staff who have not answered is held by the Dec 13 check, which tells the employee nothing has changed. |

Records: `aicafe_workforce.owner_questions` and `staff_messages.reminder_of`
(`supabase/migrations/20261220000000_question_follow_up.sql`).

## Native capabilities used (the follow-up record above is the only store)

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

- Loading the employee's open owner questions (a scan of up to 40 recent sessions) and its staff texts waiting for a
  reply into every new session's working context. The app follows them up instead.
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

An in-app owner answer arrives through the original tool result. Staff replies use the existing colleague delivery queue. The app reminds staff of unanswered texts; neither owner questions nor staff texts are loaded into working context. Another employee cannot read the manager’s private staff texts through their own profile.

For a one-time employee follow-up, an explicit `reply_check` returns `not_scheduled` before creating an automation. Scheduling an independent action, a real deadline or an escalation remains available. An identical active employee follow-up in the same session returns `already_scheduled`. An earlier client that omits purpose keeps its existing scheduling semantics. No text classifier guesses intent. Already scheduled timers require separate inspection. No owner routine is paused or rewritten by this check.
