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
| Remind | The visible app asks the server to claim due questions as one batch. At 3, 6 and 9 hours the account can claim the current stage once. One notice links to Home with **Review**. A claim alone cannot prove the owner saw it. |
| Scrap | 12 hours after it was first asked, an unanswered question leaves "Needs you". Its card stays in its chat. Nothing is sent to the employee. |
| Settled | When the owner answers or dismisses a question, on Home or in its chat, the server records it on the account: copies asked before then no longer wait, on every device. The same question asked later is a new ask. |

The first webhook or catalog read records discovery separately. Both build the record with `askedQuestion`, so it is complete whichever comes first. Native items give the turn ID.
The completed turn time bounds the latest possible ask. The server uses the earlier of this bound
and discovery. Open legacy rows gain this evidence once, keeping settlements and reminder counts.
Missing times leave the question visible without reminders. Native approvals have their own lifecycle.
A settled webhook advances the saved history cursor under the employee lock. An overlapping reader
retries if that cursor changed. Archive and deletion are rechecked before admission.
Late outputs close matching calls. Only completed calls advance the checkpoint.
Records of questions no longer open are kept two days for the views and removed after a week. Deleting a
conversation removes its records, except a question's record that settled it or claimed a reminder: until it expires
it keeps the question's other copies from coming back or being reminded twice. A question
in other words, from another employee or another chat, is compared once by a small model call (`repeats` in
`src/ai/managed-agents.ts`) with the questions still open. They are compared by what the owner has to do or decide, not by why each employee asks: reconnecting one service for two reasons
is one question, ordering oat milk and ordering almond milk are two. Those become one question and one reminder. The card shows
the newest one with its choices, and under it each colleague who asked too with their own question and facts, so every reason is there. One answer reaches each of them,
as the question that was answered and what the owner said, because a colleague may have offered other choices; none of those is ticked for the owner. It is shown from an employee who can be answered, so pausing one never hides a colleague's question. A yes to a plan is
never passed on, and sending anything still needs its own approval. When the comparison fails, each question is shown. Past the café's weekly limit nothing is compared or paid for; it is compared once there is room again. Shared waits use the same
per-question settlement cutoff as the owner cards: older copies stop waiting, but genuinely new asks remain eligible.

A staff member chooses the original message under **Reply to**. A new message leaves other
requests open. One reply per original is admitted with the chat insert and queue receipt in one
transaction. Older clients can still send a new message. The general manager sees each pending
request separately. A repeat of the same normalized text is held within 12 hours while it is open.
The directory excludes removed memberships and accounts explicitly marked `aicafe_test=true`
in administrator-controlled Supabase Auth app metadata. An unmarked test account cannot be
distinguished from a staff account by guessing from its name or email.

### Nothing has changed: one shared state for the whole team

The goal is that no employee spends a run asking or chasing what is already waiting on a person. On 14 Dec, one milk
problem only a person could settle produced 25 owner questions in new words from Luna, Maya and Olivia, 62 colleague
"any update?" messages and about 50 runs between 3 a.m. and 7:17 a.m., with nothing new in any of them. The same check
that holds a staff text holds all of it, from one shared record of what the team is waiting on (`peopleWaits`: the
owner's open questions on the account, the staff texts with no reply, and when a person last answered anything):

| What an employee does | While nothing has changed |
| --- | --- |
| Asks the owner (`prompt_user`) outside the owner's own chat | Held when the same employee already waits on the same normalized question asked within 12 hours, and it still awaits an answer. Different questions, even from the same employee, remain visible. The same question in other words is grouped once it is asked (above); working context names what the team is waiting on so employees can avoid reasking. The held question is recorded but never shown or reminded, and nothing is sent back for it, so no model runs; the open question's answer reaches the employee who asked it. A matching settlement permits a new ask. A question in the owner's own chat is never held. |
| Messages a colleague (`message_coworker`) | When both of them wait on a person (a visible owner question, or, for the general manager, a staff text; a held duplicate is not an independent wait), each may write the other once; a further chase is held while both wait, even with `newInformation`. A verified direct reply follows its original message ID. A colleague who is not waiting on anyone can still pass on real work. |
| Schedules its own follow-up (`manage_routine`) | A timer only to check for the answer (`purpose: reply_check`) is answered `not_scheduled`, because the answer resumes it on its own; its working context says so. Independent work with a real deadline (`scheduled_work`) is still scheduled: the application does not second-guess it. |
| Schedules a check a colleague already has at about the same time | Answered `already_scheduled` with who does it, when and what it covers. The same comparison decides; on any doubt the check is scheduled. |
| Starts a new session | Its working context lists what the team is waiting on from the owner and staff (the general manager alone sees staff texts' words), read from the account in one query, so it neither asks nor chases them. This replaces the earlier scan of up to 40 recent sessions through OpenAI. |

The app, not an employee, then follows up: the owner's in-app reminders above, every 3 hours for 12 hours.

A held question is not shown as waiting in its own thread either, and an answer to it is refused, since that answer
would start the run the hold avoids. A question in the owner's own chat is part of a live conversation, not something
the team waits on: it never holds another question and never counts as a wait. A question whose conversation the owner
archives is recorded as settled, so it stops holding the team's next question.

A question about a plan is answered by the decision itself. When the owner approves or declines a plan, in Work or in one
chat, the server (`answerDecidedPlan`) answers every question still open elsewhere that asks only about that plan, in that
wording or an earlier one, and settles it. The answer says the plan was already handed over, so the chat does not carry it
out again. A question that also asks something else, offers another plan or takes several choices stays open. When an
employee corrects a plan and asks again, the earlier card closes and only the new one is there to answer (`rewords`); the
earlier question's record is settled too, because each record keeps which version of which plan it asks about. A
card the owner still has open from before gets a plain message, never a "Declined" that is not true: the plan is approved.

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
"N steps" group, and the owner never has to open a tool to see or answer it.

**One card everywhere** (`DecisionCard` in `src/presentation/decision-card.tsx`). The conversation, Home and Work draw
the same card, and Home and Work answer every kind in place, emails included (`src/presentation/needs-you.tsx`). Top to
bottom: the employee's face with one short question and the reason under it, the main number at the right when there is
one, what is decided on (a picture, an email, the staff thread, the computer's screen), "If you say yes" when that is not
plain, two big choices, one line to write on, and small links for extras. Assistant UI's own approval controls draw the
choices and the line; the app styles them in the utilities layer of `index.css`.

**It answers the moment it is tapped** (`useReaction`). The card itself says "Approved", "Declined" or "Sent to Luna" for
under a second, then swipes away: right for a yes, left for a no. It does not wait for the server, and no message
appears elsewhere. Several cards can be answered one after another, also while the lists are being read again. An email or
a post is the exception: it says "Sending…" until it has really gone.

**Getting an answer saved is the app's job** (`keepSending` in `src/presentation/managed-conversation-adapter.ts`). A lost
connection, or a service that is busy or broken, never brings a card back: the app sends the same answer again, with growing
pauses, for as long as the page is open, and says "Still sending your answer to Luna" when it takes long. Nothing happens
twice: OpenAI takes a keyed result once, a plan and a routine know the decision they already have, and an email or a post
carries a receipt that is checked before anything is sent again. When the first confirmation was lost, the answer on record
in the conversation decides: the same answer is confirmed and what follows from it completed, another one is refused, and a
turn OpenAI has not saved yet is asked about again. OpenAI keeps no record of a decision on a connected tool, so the app
notes that one in its own message receipts right before sending it. The card comes back, on Home and in Work alike, only
when the answer was refused because something changed (a plan's dates have passed, the draft was rewritten, Gmail says no),
with what was typed and the reason. A decision that no longer waits simply goes.

**The owner's words are never a decision.** Written without a choice, they go to the employee, who decides what to do and
asks again if a decision is still needed. For a plan that is the `reply` action (`replyToPlan`): the plan leaves "Needs
you" and stays in Work under Plans, "With Luna", where the owner can still decide it. Luna either changes the plan, which is
a new one to decide, or leaves it: once the conversation the words went to has moved on and stopped, the same plan is back
on Home, with "You wrote to Luna about this" and a way to her
answer. Written with a tap on a choice, they go along as a note, for
every kind except provider approvals, which carry only the decision. Enter sends the line, as in the message box, and
Shift+Enter starts a new one; it never presses a choice.

**Settled, every card folds to one line** saying what happened, which opens to the full card (Radix `Collapsible`,
already in the app): "✓ Second opener on Tuesday and Wednesday · Approve it for four weeks", "✓ Routine added ·
Monday oat milk check · Mondays at 8:00 AM PST", "✓ Email sent · Meeting tomorrow · supplier@example.com", "✕ Declined · …",
"Closed without an answer · …".

| Request | Card while it waits | Line once settled |
| --- | --- | --- |
| Question (`prompt_user`) | The question and the facts to decide it, then Assistant UI's own controls (`promptControls`). One question with choices: a tap on a choice saves it, with anything typed beside it; the arrow sends words alone. Several questions, or several choices at once: Assistant UI's question card with one **Send**. **Skip this** in each. | The title (or the question) and what the owner chose or wrote; opens to Assistant UI's receipt. |
| Any action in the owner's name (`request_action`) | The action as one question, then exactly what goes out: every photo, every fact, every text in full, and the account it goes from. **Send**, **Publish**, **Reply**, **Add it** or the action's own word, and **Decline**. The one card for every service, see [One path for every action](#one-path-for-every-action). | What was done and what it was about, with where when only some places took it, declined, not done (with the reason), not confirmed or closed. |
| Computer (`request_computer`) | The café computer's live screen in the card, **Take over**, **I'm done** and **Decline**. While a page is held back from sending, the second is **Allow sending**; only that lets it send, and "I'm done" never does. Take over opens the Computer panel in control. While the computer is open beside the card, the panel has the answers and the card has none. The screen in a card stops after 10 minutes and offers **Show the screen**. | Computer given back, allowed or closed. |
| A connected tool's own permission | The same card: the platform's words as the question, every argument of the call, **Approve** and **Decline**. | Approved, declined or closed. |
| Saved plan (chat, Home and Work) | The plan as a question, the problem, the goal's number, what follows a yes, **Approve** and **Decline**, and the links **Change goal** and "I need a sign". | In Work: your note, the messages with staff, what happened and the result. |

The employee marks which choice says yes to a saved plan and which says no (`proposal.accept`), so the app never reads that
from a label (`planChoice`). A question that asks only that shows the plan, read as Work reads it, with Approve and
Decline. Beside another choice, every choice and fact is shown as it was offered, and only a marked choice decides the plan (`SavedPlans` in `src/presentation/rich.tsx`). The controls appear once
the plan is on screen, and the owner accepts that exact revision. Chat, Home and Work call the same decision handler.
A separate Send, Decline or native action is still necessary for anything that leaves the café.

**Only the owner's words.** The server sends a plan as `planRows` (`src/application/workspace-contract.ts`), worded by
`src/application/plan-words.ts`. How it is checked, its source and its revision stay in the record for the employees and
are never on the owner's screen. The employee writes the problem and the goal as everyday sentences; the
app writes the target in the goal from the saved figure, so the owner reads exactly what they accept.

**An employee's own work is not a card.** Only what an employee puts to the owner, with `propose_plan` or `prompt_user`, becomes a plan
to approve. A decision an employee just saved stays its own record, also when its work ends. `propose_plan` says whether only
AI employees act and nothing changes for guests, staff, prices, money or anyone outside (`ownWork`); such work is refused as a plan. A plan that
names the owner, a staff member or someone from outside is always the owner's to decide. The owner sees the employees' own work under
**Chores**, in Work and on the employee's page beside Routines: follow-ups scheduled once, and decisions the employee saved in the last week that no
question or plan put to the owner (`chores` in `src/business/workforce-store.ts`). Work that comes back is a routine.

**A one-time job the AI service refused.** OpenAI marks a scheduled job as delivered before its work starts, so a spending limit or
an outage can leave one "completed" that never ran. The app runs an employee's own job again, once for each refusal and in its own
words, after that employee's next finished work, also when that is in a later day's session (`refusedFollowUps`). A job can reach
people, so it is repeated only when its run left nothing behind and nothing else could have been it (`refusedOutright`). Not repeated: one that
was stopped, one the employee set again, and one more than a week past its time. Its page says that it didn't run. A plan's check
only reads and keeps its wider rule (`repeatRefusedChecks`), and a daily routine simply comes back.

**A sign or poster.** A plan that needs a printed piece says so (`material`), and its card has a link that writes "I don't have
a sign. Please design one." on the line, for the owner to send or change. The note reaches the proposing employee even when a person carries the plan out, and `create_image`
makes the piece, or returns the one the café already has in the same shape. `piece` holds everything asked for in it and is
compared by meaning like repeated questions; the employee is told what the kept one shows, so it can change it. A piece
built on the owner's photos is always made new.

**One stack on Home.** Questions and plans that need the owner are one stack (`NeedsYou` in `src/presentation/needs-you.tsx`; Work shows the same cards as a list): one
card alone when one thing waits, otherwise the card in view with "2 of 4" and Next. An answered card gives its place to the
one behind it. An answer given in the chat, or on the computer beside it, counts at once everywhere: the conversation reports
it (`onAnswer` in `managed-conversation-adapter.ts`) to the same record of answers the cards on Home keep (`markAnswer`), so
no page asks again while it is being saved, and only a refusal brings the card back. The plan an answered card asked about
stays away too, until the plans have been read again.

**After a result.** When a check has a result, the form the employee fills in as that work ends also lists their own plans the
owner has not answered. For each one they keep it, change it or drop it, and say why (`waiting` in `learning.ts`). A changed
plan is the next version of the same record and waits for the owner's yes like any other; an open question about the older
version gives way to it, and one about a plan the records say was dropped leaves Home and Work
(`withdrawnDecisions` in `workforce-store.ts`); a plan that is only missing from the list is still asked about. A plan the owner has answered is never touched.

**Was it done?** A staff member named in a plan gets **Done** and **Couldn't do it** on their own page, and that answer
counts, tapped or typed in the same words. Any other reply is shown to the owner beside the question instead: the app
never works out from someone's words what they decided. The owner's word stands over it. When the check finds a figure and nobody has said, the app asks the owner "Did
you do this?" (or "Did Sam do this?") with the figure and the messages between them. It is recorded beside every other open question (`planAsk`), so Home, the
badge and the 3-hour reminders for 12 hours treat it the same. Yes makes it a result, No records that it was not done, and
no answer leaves it unknown. The owner can change the answer in Work later.

Text answers, options and native interrupts keep their own Assistant UI controls.

A reply that follows the owner's answer is the employee answering the owner, not starting on their own: an answer
given after the asking turn ended starts a new native turn, and the conversation history records that turn on the
call (`answer_turn_id`), so the reply is not labelled "Started on their own".

- Placement uses Assistant UI's own rule for human tools: any part that carries an `approval`, or a tool call with
  `display: "standalone"`, is not grouped (`taskAwareGroupBy` in `thread.aui.tsx`).
- A question's controls stay live while the employee keeps working (the call is async), so the card passes
  `requires-action` to Assistant UI's approval controls for as long as the request is open.
- The Home stack draws the same card and sends the same result.
- OpenAI saves a question only when the employee's turn ends. Until then the server seals each question it relays from
  the live stream (`Workforce.sealQuestion`), and an answer given early returns that seal. What was asked is read from
  the seal or from saved history, never from the browser.
- A card can be older than the plan it asks about. The answer is held against the saved plan: the same decision
  again changes nothing, the opposite one and a yes to a changed plan are refused, and the owner sees the reason.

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
| `request_action` (async, owner chats and the current ongoing work) | Anything done in the owner's name: an email, a post, a reply, a recurring routine (owner chats only) | `done`, `partly`, `unconfirmed`, `rejected` or `declined`, with the same for each place when there are several |

`manage_routine` stays a blocking tool the server answers immediately: list, stop, reschedule and one-time
follow-ups. Recurring creation is no longer part of it, because it needs the owner and therefore follows this lifecycle.

## One path for every action

An employee that wants to do something in the owner's name makes one request: an action, the services it goes to, and its
details. The same three steps serve every service, today's and the next.

1. **The request** (`src/application/owner-actions.ts`) is saved as the native call. `actions` is the one list: for each action,
   the services it works on, the exact details it needs, its few words, and what must be true before a yes.
2. **The card** (`ActionCard` in `src/presentation/rich.tsx`) draws the saved request, the same in the chat, on Home and in
   Work. `drawDetails` walks the details themselves, so nothing in them is left out: photos as photos, short values as facts,
   longer ones as text in full. An action the app has no entry for is drawn the same way, with every detail, and offers no yes
   because nothing could carry it out. The yes waits until the photos and the accounts are on screen.
3. **The yes** (`decideAction` in `src/application/workforce.ts`) reads the saved request again, never what the page sends. It
   checks the owner, the employee, the plan, the time, and that each account and each customer's words are still the ones on
   the card. Each place then has its own `work_requests` receipt of kind `action`, written before the service is called: what
   is done stays done, what did not confirm is only ever looked up, and trying again touches only what is left. The result
   goes to the employee as the call's native result.

**Adding a service** is its connection (`src/integration`, for a social service one `Toolkit` beside Instagram's and
Facebook's) and its entry in `services`. **Adding an action** is its entry in `actions` and what it does at its place
(`placeFor`). The card, the approval, the receipts and the database stay as they are.

A request made before there was one form (`send_email`, `request_instagram`, `request_routine`) is read as the same request by
`src/application/earlier-requests.ts`. It keeps the approval, the receipt and the result words it had, so a card that was
already waiting can still be answered, and nothing it did is done twice.

Photos the owner attached are kept as they are, and `owner_photos` gives the employee their image IDs. A post takes up to ten.
They are turned into JPEG when they are attached, because Instagram takes no other kind.

## Where it lives in code

- `openOwnerRequests` in `src/application/conversation-contract.ts` is the single rule. The thread, the Work page, the
  conversation catalog and the reply routes all use it.
- The catalog reports each conversation's open requests from the tail of its saved history, so the Work page does not
  read every full history to find decisions.

## Retired

- `request_routine`, `send_email` and `request_instagram` as three forms with three cards and three functions, and the card
  that showed only a name for anything else: one path for every action.
- "An unanswered prompt closes when its native turn ends." (turn-bound prompts)
- Blocking `prompt_user` via `required_actions` and the separate `promptActions` projection.
- Recurring creation inside `manage_routine` waiting as a blocking required action.
- `OwnerCard`: owner requests drawn as Assistant UI's collapsible tool card ("Waiting on tool", "Used tool: Email · …").
- `prompt_user` as a generative UI form (`OwnerPrompt`) and the extra "Reply in your own words" box (`OwnerReply`):
  the question's words were dropped by the renderer, and the reply box duplicated the form's answer.

## How employees find `prompt_user`

`prompt_user` is loaded directly: its schema is now a few hundred bytes, so it is no longer deferred behind native
`tool_search`. The base coordination instruction in `src/application/workforce.ts` still names it, exactly as it
names `message_coworker` for colleagues. Production evidence, Dec 11: with no name in the rule, no employee called it
in natural tests; they messaged colleagues or assumed an owner decision (a raise amount).

## Sending email

Google's Gmail MCP server has no send tool, and OpenAI's Vault never returns a stored token, so neither can send
when the owner presses **Send**. `send_email` is therefore an action on [the one path](#one-path-for-every-action). The employee proposes the email and the server sends it with Gmail's own `users.messages.send` only
after the owner's Send. The one Google connection grants `gmail.send` (replacing `gmail.compose`); when granted, its
refresh token is kept encrypted (`TOKEN_ENCRYPTION_KEY`, AES-256-GCM) in `google_send_grants`, used to send and check uncertain receipts,
deleted and revoked at Google on disconnect. Its `work_requests` receipt makes each request send at most
once; a send whose outcome Gmail did not confirm (including transport loss, HTTP 408 and 5xx after dispatch) keeps its receipt so it is never sent twice. Refresh failures before dispatch and definitive send refusals remain retryable.
The card asks the server where the request goes before it takes a yes (`actionPreview`). The answer names the account
and carries an opaque value for that owner, account and exact request. The existing Assistant UI approval response carries
the displayed value back with Send. The server verifies it again under the account lock
before decrypting any token. Switching accounts or reconnecting requires reopening the draft.
The send reuses the existing native Vault connection identity and connected/current owner version under the Google account lock; the stored grant must match the Vault account and send scope. The effect runs inside a current owner-authority transaction. Retained cleanup credentials never authorize sending while disconnecting. Gmail quota and rate limits say "try again later";
only an authorization failure asks the owner to reconnect. The tool sets no limits of its own on recipients, subject or message. Until the owner
reconnects Google to grant sending, Connections says "reconnect to send email" and Send explains why it cannot send.

### Delivery verification and commitments

The app includes an opaque Message-ID when dispatching an approved email.
A successful HTTP response without a Gmail message ID counts as uncertain.
A second approval after an uncertain result can look up that exact ID in
Gmail Sent with the existing grant. It requires one result, the matching
header and the Sent label. A missing, ambiguous or inaccessible result
remains on hold. Reconciliation never issues another send.

An ordinary email remains suitable for an inquiry. Structured orders, event
leads and customer outreach add a single verified recipient, the current
plan revision and a separate owner confirmation. The app calculates the
maximum commitment in currency minor units. It uses the same text for
preview and dispatch. Expired terms cannot be sent. Leads and campaigns
carry the source, date, reason and contact history in the private approval.
The owner confirms audience and authorization. The system does not infer
consent from a purchase or classify arbitrary free text as a contract.
The shared receipt excludes private addresses, contacts and message text.

### Instagram and Facebook

Both are connected through Composio's own app, so the café sets nothing up. Managed employee sessions receive only the
read tools of each. The app resolves the active account and original content for each owner
request. A post uses the café's photos in their order, the full words and a time window; Instagram needs at least one photo, Facebook none. A reply
requires the exact current parent comment on the connected account's
own post. Changing the content, account or linked plan invalidates approval.
A timer can prepare the draft. Only an authenticated owner can publish it. A Facebook connection must share exactly one Page:
with more, nobody has said which is the café's, so the card says to connect it again.

Composio receives an expiring, signed URL for each photo after approval.
The app checks the destination again before publishing the container.
A confirmed receipt can be replayed. A lost response after dispatch stays
on hold, including across new calls with the same content. An owner can
check a linked, confirmed post in Work. The app reads the current visible
comments and replies, counts unique parents with a response from that
account and computes time to first reply when timestamps are available.
Review sites with read-only browser access have no publishing permission.

## Waiting for replies and time-sensitive work

An in-app owner answer arrives through the original tool result. Staff replies use the existing colleague delivery queue. The general manager can see outstanding staff requests in the same working context as owner questions. Another employee cannot read the manager’s private staff texts through their own profile.

For a one-time employee follow-up, an explicit `reply_check` returns `not_scheduled` before creating an automation. Scheduling an independent action, a real deadline or an escalation remains available. An identical active employee follow-up in the same session returns `already_scheduled`. For an earlier client omitting purpose, a pending human request makes a new timer ambiguous. The resolver returns `not_scheduled` with a reason. An existing receipt stays recoverable and an explicitly independent deadline remains eligible. No text classifier guesses intent. Already scheduled timers require separate inspection. No owner routine is paused or rewritten by this check.

## Workforce reliability investigation for #146 · 2026-12-16

Reproduced on the `3da9333` tree (initial branch `0ecd5d2`). The [original report](https://github.com/killbill2792/aicafe-next/pull/142),
[measurements](https://github.com/killbill2792/aicafe-next/pull/142#issuecomment-7754833526) and
[corrections](https://github.com/killbill2792/aicafe-next/pull/142#issuecomment-7755275262)
describe an earlier deployment. #119 introduced contact holds. #124 and #132 inform the native lifecycle.
#141 and #143 moved owner follow-up onto the account. #144 shared the wait. #145 added evidence checks.
The distinction in #65, #23 and #66 still matters. Recovery cannot manufacture a human decision.

| Observation | Reproduction and change | What could disprove it |
| --- | --- | --- |
| Two terminal sessions and five paused recurring targets were reported separately from five past one-time jobs. | A current revision stayed cached after failure. The failed webhook skipped renewal. Both now use the same predecessor receipt and idle successor. Recheck healthy metadata after ten minutes. Move the existing schedules. Only a verified native failure pause on a recurring target qualifies for automatic resume. Skip expired occurrences, retain custom instructions and avoid all replay inputs. | An idle session with a failed turn, an intentional pause or spending limit needs a different response. Reconcile existing inputs and destination effects before any manual retry. The change does not diagnose why the provider originally failed. |
| The scoped read-only database check found 25 open records sharing a timestamp, each with two claims. | The record used discovery time. The server accepted an immediate claim. Importing 25 delayed calls now reads their shared completed turn once, with zero new model inputs. Two transactions against 25 due questions returned 25 and 0. Desktop and mobile Chromium each displayed one summary in a separate presentation fixture. | A missing or still-running turn leaves age unknown. The old native turn times and whether the owner actually saw a notice cannot be established from database rows. |
| An unrelated settlement released a duplicate. Last-text routing could cancel another task. | Match owner identity and normalized content, original staff message or colleague reply ID. Use the existing owner lock, staff admission transaction and queue. Two concurrent identical staff asks produced one chat insertion. Retrying each linked answer produced one manager input per request and zero additional sender turns. | A paraphrase or changed text can be genuinely new. No text heuristic can prove a business fact changed. An unresolved approval is never answered by this logic. |

### Sources and boundaries

Checked [OpenAI errors](https://developers.openai.com/api/docs/guides/agents-api/errors),
[automations](https://developers.openai.com/api/docs/guides/agents-api/sessions/automations),
[events](https://developers.openai.com/api/docs/guides/agents-api/sessions/events) and the
[SDK release history](https://github.com/openai/openai-node/blob/master/CHANGELOG.md) through 7.75.0.
The installed OpenAI SDK 7.71.0 exposes `target_session_failed`, invocation delivery status and
turn completion. Queued delivery can still target the predecessor. The receipt for an accepted input
and a verified effect in its owning service answer different questions. No SDK upgrade is required.

[Claude’s human approval example](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/CMA_gate_human_in_the_loop.ipynb)
binds approval to an action. [Grok Bot initiative](https://docs.grok.com/grok-bot/initiative) and
[routines](https://docs.grok.com/grok-bot/skills-routines-and-automations) distinguish ongoing initiative
from scheduled work. [Slack event retries](https://docs.slack.dev/apis/events-api/) show why repeated delivery
needs a stable identity. These comparisons confer no permissions or execution guarantees on this café.
[PostgreSQL 17 transaction locks](https://www.postgresql.org/docs/17/explicit-locking.html) and
[Supabase row security](https://supabase.com/docs/guides/database/postgres/row-level-security)
keep existing receipt ownership. Checked the [17.11 release advisory](https://supabase.com/changelog/postgres-15-19-17-11-breaking-changes)
and used PostgreSQL 17.11, pinned PGMQ, Supabase JS 2.119.2, Assistant UI React 0.15.38 and Node 26.14.0 locally.
[Apple accessibility guidance](https://developer.apple.com/design/human-interface-guidelines/accessibility)
informed the labeled reply control and persistent decision cards.

### Acceptance still open

Apply `20261220000000_workforce_replies.sql` before releasing this app. It preserves the previously
visible wait for each existing staff chat. Check administrator test designations before enabling outreach.
The read-only baseline found five assignments and no current staff memberships. Earlier staff traffic
cannot prove live staff performance. No production mutation, outbound contact or paid inference was used.
The local calendar check observed a single active native `0 9 * * *` in America/Los_Angeles and simulated
a delivery and repeated idle event. Only native scheduling and the destination can prove the next real
outcome. Use the [trace runbook](native-openai-trace-audit.md) under the existing authorized preview,
compare equivalent weekdays and assignments for seven days and count each scheduled occurrence,
accepted input, completed action, duplicate effect, visible notice, sender and recipient turn separately.
Count unknown outcomes separately and keep them open. No savings estimate is supported.
Recheck the meeting handoff in #121 when integrated. #147 owns chat delivery and #148 owns knowledge evidence.

### Independent review on 6e234b9

All three findings reproduced locally. A lost resume response followed by owner activation created session 14
instead of rejoining 13. The activation path now checks the same predecessor receipt first. Answering a
matching copy in chat left the old background row able to suppress a new question. Hold admission now
checks settlements for the same owner, employee and question. An early claim returning zero prevented
a later notification. Chromium now exercises a refusal followed by a successful claim one minute later.
The portable outcome checks run on every platform. The deterministic job additionally verifies the named
PostgreSQL cases from the same test report. Missing database evidence fails that job.

### Independent review on 86c1414

The next native occurrence arrived after a lost resume acknowledgement and before owner activation
in the fixture. A pending routine action could not settle until the successor became current, while
the retry required idle. Check the dispatched receipt, requester, employee, session ID and predecessor
before binding a running or action-required successor. The original routine action then receives one
result. A separate regression retained 25 cards after a matching answer when only 24 should remain.
Discovery bounds matching settlements even if the native date is missing. It never starts a reminder clock.

### Missing or interrupted sources

An employee's work is called interrupted only when something may be half done: a step that can change something failed and
the same step has not worked since. A failed read, card or drawing changes nothing, so it is not (`interrupts` in
`mcp-calls.ts`). The café computer says with each failure whether the step may have been done (`desktopFailed` in
`vercel-desktop.ts`); one it refused before starting is not counted.

The owner can check a source directly from an authorized employee conversation.
The same private browser works when a connector is missing, a tool fails or
the café has no stored sales history. One control covers repeated failures in
a turn. A successful retry clears the warning for that tool. A pending question
continues to use the original request. No scheduled work acquires browser
access. Checking status or viewing the conversation starts no sandbox.

A private start uses the existing site and account grant. A waiting handoff
still requires its own call ID. A manual start cannot answer a waiting tool.
When a browser is unavailable, the owner can still choose a short fact, source
reference and effective date for the shared café record. The form starts empty.
It never copies a private page, screenshot or URL. The owner sees the revision
after the existing writer acknowledges it. Private details should stay in chat
or the original system. A public reply, purchase or submission remains with
the owner in private control on sites without an authorized write connection.
Returning control says nothing about whether the action succeeded, so it does not answer a waiting request either: the card
stays until the website is signed in, or the owner says they are done, allows it or declines. A request that names a
website's sign-in page takes the login on the card itself, and a login the owner saved is tried before they are asked.
Everyone who waits for the same website is one card, and one answer goes to all of them
([how](cafe-computer-plan.md#4a-signing-in-with-a-login-the-owner-typed-or-saved-dec-29-2026)).

At an authenticated due review the application checks linked Gmail and post
receipts using the current grant. Only a unique Sent header match confirms
previously uncertain mail. A direct incoming In-Reply-To match contributes to
the reply count. A reply may be automated and cannot prove a sale, booking or
agreement. The observation references the delivery revision, so it cannot
change ordered quantities or invalidate an invoice solely because mail arrived.

### Owner follow-through in Work

A failed source left unresolved at idle creates one owner-only entry for
its session when no native question is waiting. It records the tool name
and thread reference. The owner can reopen the work or share a dated
observation and resume with that confirmed revision. Only the original
authorized employee receives the owner-selected fact. This cannot retry
an external action or grant browser access.

An unsent email or post can link to an open, accepted plan.
The server checks the exact revision, grant, account, draft and current
basis when the owner acts. A calendar event can prepare a draft. Only
a separate owner action authorizes dispatch. Check uncertain deliveries
before considering another attempt.

A completed review can outlive the original plan. Historical review reads
preserve its basis while ordinary work ignores expired facts. A later
owner correction revises the same finding and keeps the earlier version.
Repeated comparable periods can produce a proposed playbook with the
number of successes and contrary results. A correlation never establishes
causation. Daily delivery is private to the owner and local café date.
