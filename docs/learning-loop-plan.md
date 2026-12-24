# The learning loop (Phase 7 of the intelligence layer plan)

Status, December 23, 2026: all seven steps are live, and so is the fix for daily work
and scheduled checks that stopped after a new day's chat (#183, see step 3). This is the next phase of [the intelligence layer plan](intelligence-layer-plan.md),
not a second plan. Phases 1–6 built the layers. This phase makes results flow back through them.

## Goal

Five employees who get better at their jobs in this café, and a product that gets better for every café.

> training (universal) → do the work → see the result → the employee improves (private) → the team improves (shared) →
> every café improves (universal)

| Layer | What it holds | Who writes it |
|---|---|---|
| **Universal** | What works in cafés, how to do it, what result to expect; common names that make cafés comparable | Us, as reviewed Git changes |
| **Shared café** | What the whole team knows: facts, decisions, results, proven ways of working, where things are kept | Employees, the owner and the app |
| **Private notes** | Each employee's own working notebook: what to do, how I do it, what I learned, what I still need to learn | That employee, and the app for its results |
| **History** | Everything that employee did and said | OpenAI, automatically |

## Owner rules

- **Do not solve this with prompt text.** The owner said so in #152. #89 measured it: knowledge was recalled 2 of 4 times
  when employees chose to look, and 2 of 2 when the app loaded it. Writing needs the same treatment.
- Use native capability and existing paths. No new memory, table or vendor-specific code. Remove what a change replaces.
- The app never pulls, stores or interprets POS data (#166). Employees read it through MCP tools, whatever the POS.
- Universal knowledge is looked up when needed, not loaded when a chat opens.
- Nothing café-private becomes universal.

## What earlier PRs built, and what is missing

| Layer | Built | Missing |
|---|---|---|
| Universal | 83 FoodOn rows, activities and methods (#43, #92), 14 programs (#110, #169), `universal_reference` (#88) | #43 also asked to map the café's actual menu; no path does it. Nothing learned in a café can come back |
| Shared | Facts, decisions, playbooks, trust labels, source map (#43, #88, #89, #92) | Results. Playbooks carry no record of whether they worked |
| Private | One native notebook per employee, native default guidance, loaded at session start (#88, #89) | Nothing ensures that methods and lessons are written |
| History | One native store per employee (#88) | Not tied to results |
| Learning | Nightly review (#89), scheduled decision reviews (#152) | The review is a request in text; the employee may write nothing. A result counts only if the owner types it |

**What was removed, and must not be rebuilt.** #152 made the app parse Toast pages and compare results by itself. #166 removed
that at the owner's direction: it worked only for Toast, and had never saved a result in production. The removal left the
gap this phase fills in a way that works for any POS.

**What stays as it is.** OpenAI's default guidance for the memory tool. #50 and #47 tested custom memory text; the native default
was chosen, and this plan does not reintroduce custom text.

## How the app makes sure things are written

Three ways, strongest first. None depends on an employee remembering to save.

### A. The app writes what it already knows

No model is involved. These are events that already pass through the app.

| Event | What the app saves | Today |
|---|---|---|
| Owner taps Accept, or picks an option bound to a proposal | The decision, target, check date, and the scheduled check | Built (`choosePlan`, `recordChoice`, `ensureReview`), only when the proposal has a measure |
| Owner declines a proposal | The decline, on the decision | Built, only when the proposal has a measure |
| Owner rates an answer or comments on it | The rating, for the employee it concerns | Stored, never reaches the employee |
| A message or email is sent for a decision | Its receipt, linked to the decision | Receipts exist; the link does not |
| Numbers were read for a check | Which tools were called, with what arguments, and a digest of the answers | Calls are visible to the app (`mcp-calls.ts`); not saved with a result |
| A check ends | Met, missed, not carried out, or missing | Built for owner-typed numbers only (`reviewFinding`) |

### B. A required form, where judgement is needed

Only the employee can say what it read, how it did something, or what it learned. OpenAI lets a session require that its final
answer matches a JSON Schema (`agent.text.format`, SDK 7.77.0). So the app starts a short, separate run and gets a
filled-in form back, instead of hoping for a tool call. The app then saves the form through the existing writers.

| Run | When | What the form asks | Where the app saves it |
|---|---|---|---|
| **Result check** | The decision's check date (the existing scheduled review) | Amount, unit, period; how it was read; what could not be read | The result, on the decision |
| **Learning form** | When a piece of work ends (see "When the form runs") | For that work: what to do, how I did it, what I learned, what I still need to learn; lessons for the team; for each proposal saved without a measure, its measure or "not measurable" | Own notebook; shared playbooks as proposals; the measure on the proposal |
| **Menu matching** | When a café starts, then for items that are new to work | Role on the menu, main ingredients, reference IDs, or "no match" | Shared fact with `conceptIds` |

- **It is one behaviour for every employee and every kind of work.** The app builds the form from the record of that work, so nothing in it
  names a role, a task or a provider.
- **The learning form gets the record of that work and the current notebook from the app, and no memory tool.** The app is the only writer.
  With the memory tool attached, 3 of 4 employees that learned something also wrote their own copy.
- **Every owner message needs an entry:** request, correction, preference or other, and what work it applies to. The fields are named after the
  messages, so none can be skipped.
- **If a correction or preference is not used by any note, the app saves the owner's own words** with what they apply to. The app's
  step matters: in the test the employee left the correction out of its notebook in 5 of 6 first reviews. The employee still labels the
  message; it labelled every correction or changed rule properly in all 12 reviews.
- **Evidence is chosen from a list** of that work's real message and read IDs, not typed.
- **A note says which note it replaces,** so a changed rule replaces the old one instead of sitting beside it.
- "Nothing new" and "could not read" are valid answers. A form that forces an answer produces filler.
- Output format cannot be changed on an existing session, so these runs use a new session. They replace today's reminder text in the
  standing session; they do not run beside it. They must not appear as extra chats: the owner sees results, not runs.
- **Methods and lessons only.** Daily figures and job progress do not go in the notebook; they are already in history and the daily log. In the
  test one note mixed the method with that day's sales figure.
- The notebook is written with the native notes API, which the app already uses for meetings (`createNativeNote`), with a revision check.

### When the form runs: at the moment, not at night

Owner decision, December 22. In the Palantir pages cited below, feedback is saved with the decision and looked up on a later recommendation; none
describes a nightly learning step. An employee corrected at 10 AM must not repeat the mistake until the next day.

- **Trigger.** OpenAI already sends `agent.session.idle` when an employee finishes. The app receives it, queues it with retries, and uses it
  to record owner questions and settle reviews (`managed-lifecycle.ts`, `recordOwnerQuestions`). The form starts there. No new queue,
  schedule or route.
- **Which work.** Work with an owner message, and scheduled work that used a tool. Not a message between employees: that is part of a job, and
  the job's own end covers it. Code decides this from the saved items; no model is asked.
- **Why not after everything.** Production, December 8 to 22: 745 pieces of work, 318 of them messages between employees. One form
  each would mean a median of 30 and up to 156 forms a day. Waiting for ten quiet minutes barely helped (29 and 119).
- **The 02:30 learning routine is removed** in the same change, so there is one path. Its other jobs move: due decisions are already checked by
  their own scheduled review; a new note names the note it replaces; duplicate or stale shared facts are handled when a related
  fact is saved, which has to be built and tested before the routine goes.
- **To check first in the build:** whether a chat that is already open sees a lesson learned elsewhere. Notes are loaded when a session
  starts.

### Three limits on size

Owner decision, December 22: learning must not add more context as it grows.

1. **Pick notes by relevance, not by date.** The opening context shows the notes that match the job. Today it shows the newest ones, while shared
   facts are already picked by relevance; notes join that path. Word matching missed the right note in 1 of 24 notebooks, so the opening also
   lists the titles of the notes it leaves out (not tested yet), and the employee can still search its notebook.
2. **Keep the form small.** It gets the role, the record of that one piece of work with long tool results cut, and the related notes. Not the
   standing instructions and not the whole notebook.
3. **Keep the existing limit of 12,000 characters** for the whole opening context. New lessons compete for that space; they never add to it.

**What a form does not guarantee.** It guarantees an answer in the right shape, not a true one. In the test, one check in six said the
action was carried out because sales were high. So "carried out" comes from the app's own record of what was sent or done, and is
"unknown" without one. The app also checks what else it can:
a result needs successful reads in that same run; a reference ID must exist in our files; a team lesson starts as "proposed".
A result shows its reads and says "measured by the employee, not independently checked".

**Saved notes must also be shown.** Notes that were only saved were used in 5 of 12 later tasks; notes also shown when the work started, in
12 of 12. The app already does this for new sessions (`loadWorkingContext`). It must hold for scheduled runs too, and methods must
not be pushed out by daily numbers.

### C. If it still does not arrive

A failed run is retried once. After that the decision shows "result missing" to the owner in the existing review, and stays open.
A missing result is never treated as success or failure.

## What the test showed (December 22, 2026)

Real OpenAI sessions with `gpt-6-luna`, this repository's employee instructions, and made-up café data, run in isolated preview builds. No
production data, employee or code was used. Four kinds of work (finance, supply, staffing, marketing) and one routine check with nothing new.
Evidence: builds `dpl_6BFL4Ps2r3PeqoSjoP8abZGMmSvJ`, `dpl_3MdvtmASX9QNrdaG8ZWo2cZyVUmF`, `dpl_ByZ6xZYzGgby3a8q1EKbDMTFXzom`; 114 sessions, all deleted.

| Question | Result |
|---|---|
| Does the form come back filled in, with tools, MCP, memory and history? | 45 of 45 matched the schema |
| Can a scheduled run carry the form on a new session? | Yes, 1 of 1 |
| Do employees write in their own notebook when left to choose, after an owner correction? | 0 of 12 |
| Do they save the owner's rule for the team when they have the tool? | 6 of 8. Marketing saved nothing, twice |
| Later task, nothing saved | 0 of 12 followed the owner's rule |
| Later task, notes saved but not shown | 5 of 12 |
| Later task, notes saved and shown | 12 of 12 (one caption sat exactly on the word limit) |
| Rule changes later, first form design | 6 of 8. Marketing lost its older rules |
| Rule changes later, with the design above | 12 of 12. The two finance passes prove nothing: counting everything is also the default answer |
| Nothing happened, or the system could not be read | "Nothing new" and "could not read", no invented lesson or number |

What this does not show: the "nothing saved" row had no shared-knowledge tool, so it measures the value of a saved note, not how often
production fails today. The tasks were small, with one clear rule each. Reviews that had to find the day's work in history took 18 to 56 seconds and
two of four found it there, but the test used invented dates, so that is not a fair test of history. Passing the record avoids the question.

### Second test: the small form and picking notes by relevance

Build `dpl_GJpeMn9eZQ2oJgJ9tcLYfaUQyYej`, 102 sessions, all deleted. Same four kinds of work, three times each, starting from a notebook that already held 43
notes: 40 unrelated ones and three long recent logs. The lesson was always the oldest note.

| Question | Full form | Small form |
|---|---|---|
| Form matches the schema | 33 of 33 | 33 of 33 |
| A changed rule replaces the old one, one note left, no unrelated note touched | 12 of 12 | 12 of 12 |
| Several corrections in one message; a correction inside 60 other entries; nothing to learn | 9 of 9 | 9 of 9 |
| Later task follows the rule, notes picked by relevance | 11 of 12 | 12 of 12 |
| Later task follows the rule, newest notes shown (today's way) | not run | 3 of 12, all finance, where the default answer is also right |
| Input tokens, median (longest record) | 13,376 (43,203) | 7,722 (14,320) |
| Output tokens and seconds, median | 636, 9 s | 507, 9 s |
| At list price, per form | $0.0017 | $0.0010 |

- The one full-form miss was the picking, not the form: the note said "shift coverage", the owner asked who to call because someone "can't come in".
- No daily figure ended up in a finance or supply note (12 notebooks).
- About 7,400 of the small form's tokens look like OpenAI's own fixed part: the same amount was cached across unrelated sessions. Our part is a
  few hundred. It cannot get much smaller on this API.
- About 28 forms a day, the volume of the last 15 days, would cost about $0.03 a day with the small form and $0.05 with the full one, before any
  Agents session fee, which the [price page](https://developers.openai.com/api/docs/pricing) does not list. Token usage was reported for 46 of the 66 forms.

## What the real notebooks hold (production, read only, December 22, 2026)

All 535 sessions since December 8 were scanned, without printing note text. Builds `dpl_7qpnpEE8AQ8eYu6ma5RgDaqAzKPf`,
`dpl_6JqBegsAr4qXXqbimrF67uWGZVfH`, `dpl_B8qrGRry1gQqU3NAhUW6Mvf4dKiY`.

- **8 notes:** Luna 7, Leo 1, Maya, Olivia and Alex none. The last three saved shared knowledge in 79 of their sessions, so they do write, elsewhere.
- **By names, headings and counts they are progress logs** of one job (a stock check, a week's staffing), not methods or lessons.
- **Leo's one note is 16,349 characters.** The opening context holds 12,000 in total, so a log like this can push lessons out. Logs that exist are
  left as they are; the form's notes are shown first.
- Writing faded: 6 of 225 sessions wrote a note from December 14 on.

So the notebook works and use is uneven. The 0 of 12 above is about writing a lesson after a correction, not about writing at all.

## What we implement, in order

| Step | What it gives | Depends on |
|---|---|---|
| 1. Search | Employees find what is already known, whatever words they use | |
| 2. Notebook and playbooks | Each employee writes down what it learned when work ends, and starts the next job with it | 1 |
| 3. Results | The app comes back with what actually happened | |
| 4. Decisions | Every idea has a target, a check date and someone who acts | 3 |
| 5. Food dictionary | Lessons fit cafés with different menus | 1 |
| 6. Universal | Proven lessons reach every café | 3, 4, 5 |
| 7. New café | A new owner signs up and all of this works from day one | |

Step 2's results note and playbook counts are added with step 3, which supplies the results.

### 1. Search
Everything below depends on finding what was saved, so this goes first (owner direction, December 22: a safe broad search).

**The problem, measured.** Search needs every word to match. In 535 real sessions (15 days, counts only), 505 of 1,002 searches of shared knowledge
returned nothing, more often the longer they were: 20 of 74 with one word, 114 of 157 with eight or more. In 150 of the 334 pieces of work that searched,
nothing was ever found. Some of those answers may not exist. Of 1,917 pairs of similar searches in the same piece of work, 289 disagreed: one found
something, the other nothing.

**The design,** one search for shared knowledge, the notebook and universal knowledge:

- Entries that match every word come first, as today. Then entries that share some words, where a rare shared word counts more than a common one.
- The search takes other names for the same thing ("shift cover", "can't come in"). The employee supplies them in the call. The learning form also saves
  them with a note, for the opening context, where no employee has searched yet.
- **Safe:** same café and role permissions, corrections and retired entries as today; a page limit always applies; a partial match is labelled as related,
  not as an answer. Dates, quoted phrases and exact IDs keep working as today.

**The test.** Build `dpl_5ufinFeBz5tHsoDNbaB6R34KhBZw`: 120 made-up facts, 240 searches with a known answer and 30 with none, on PostgreSQL's own text search. The model that
wrote the searches did not see the saved names, and the other way round. An employee then had to pick the right fact from the first eight results.

| Search | Few words (60) | Many words (60) | A question (60) | Different words (60) | No answer exists (30) |
|---|---|---|---|---|---|
| Today | 26 | 3 | 10 | 0 | 30 say none |
| Any shared word, only if today's search is empty | 55 | 59 | 59 | 21 | 30 |
| Rare words count more | 59 | 60 | 58 | 20 | 30 |
| Also other names saved with the fact | 58 | 60 | 58 | 45 | 29 |
| Also other names in the search | 60 | 60 | 59 | 56 | 30 |

**Built (#170, #171).** On real use the search above still missed: 3 of 10 searches worded differently from the saved entry found it. Shared knowledge is now
searched by meaning (embeddings), and the same 10 searches found the right entry in the first three results. Dates, quoted phrases and exact IDs stay exact.
Not shown yet: whether employees fill in the other names on their own, and the result on real café data. `history` search is OpenAI's own and does not change.

### 2. The notebook and the team's playbooks
**Built (#172), except the results note and the playbook counts, which come with step 3.** Checked live with one employee on December 23: a correction was
saved in the notebook in the owner's own words within about 30 seconds, a new chat followed it, and work with nothing new to learn added no note. The employee
had also saved the rule as a shared fact, so that run does not show which of the two the new chat used. It also kept a general method nobody asked for. The
other four employees have not been checked live.

- The learning form fills the notebook: what to do, how I do it, what I learned, what I still need to learn. The app adds any owner
  correction the form left out.
- The app keeps **one** results note per notebook: what I suggested, what happened, what the owner declined or rated. One note
  that is updated, so results do not crowd out methods in the opening context.
- A playbook shows how often it worked and failed, computed from the decisions that cite it. Nobody types that count.
- An employee that finds an earlier decision sees its result with it.
- Daily numbers stay in the owner's daily log (#169) and stay searchable, but stop filling the opening context unless the question is about them.

### 3. Results
**Built (#174), with the results note and the playbook counts from step 2.** The owner's word that the plan was carried out is still needed for met or missed.

The result check above, for any POS. `reviewFinding()` and `validateBasis()` accept the employee's measurement when metric, unit
and period match and the idea was carried out. Because the run exists only for this check, its reads belong to this check.
Met means the target was reached, never that the idea caused it.

**The scheduled checks did not run (found and fixed on December 23, #183).** At each new café day the app pauses an employee's routines, moves them
to the new work chat and starts them again. OpenAI's list of the new chat is behind by 1.6 to 3.6 seconds after a move, so the app found none to
start. No employee has done the nine o'clock work since December 21, and the samosa checks due December 25 are paused too. #183 reads a routine
that was just moved directly. The first live proof is the next café-day change with a running
routine. The routines already paused need the owner's go-ahead to start again.

**Live proof (December 24).** The owner had the paused routines started again on December 23. After the change to the new
café day all of them were still on: the daily work of all five employees, Luna's Monday oat milk check and Leo's samosa
check for December 25. All five did their nine o'clock work in that day's chats. The two duplicate samosa checks and the
old December 11 cash check stayed paused, as intended.

### 4. Decisions
**Built (#179, #182).** The owner can change the target or dates while accepting. Checked live on December 23: a plan approved in Work also closes
the question in the chat, and the employee did not do the work twice.

Every proposal gets a measure, target and date, from the employee or from the learning form. The owner accepts it or edits the target and
dates first; today an edit is refused unless the unused `suggestion` field is present. Who must act is saved, and the message that tells them is linked. `evidence.suggestion` is removed: it is read in
several places, written by none, and no stored entry has it (0 of 582, production, Dec 22).

### 5. The food dictionary: making cafés comparable
**Built (#180, #182).** The learning form names the menu items a piece of work was about; there is no separate matching run. Checked live on December 23:
after one question about top foods, four items were saved with their kind and ingredients, and one the employee did not know was left out. In the test
with made-up menus, 61 of 64 entries had sensible ingredients.

It is a translator, not the universal layer. Playbooks say what works; the dictionary finds the matching item elsewhere. "Offer a
savoury snack with a hot drink" helps every café; "offer a samosa" helps only some.

| Matched locally on the test café's menu | Our 83 rows | Full FoodOn (28,684) |
|---|---|---|
| 45 menu items, by name | 4 | 6 |
| 33 ingredients and options | 8 | 23 |

- So match by ingredients, not names, and add a short list of our own for the role on the menu: hot drink, iced drink, savoury
  snack, sweet pastry, add-on, size. FoodOn files samosa, baklava and croissant in unrelated groups and has no latte or matcha.
- Best sellers first. Unsure means ask the owner once. No match keeps the café's own name.
- Never the only basis for an allergen answer. Add only ingredients cafés use, not all of FoodOn.

### 6. Lessons go up to universal
**Built (#181).** The admin page lists results in general words with names, money and contacts removed. A person ticks those that are the same idea. After
three, it offers a row for a reviewed Git change; nothing is published by itself. A close lesson then follows the café's own records in a search.
- Tested with made-up cafés: on three related questions, five runs each, the lesson arrived in 11 of 15 and was used in 8. Without this step, 0 of 15.
- A question about one product by name found the lesson in 1 of 5. A lesson only in the reference file was found in 0 of 16.
- Production has no measured result on an accepted plan yet, so the report starts empty.

What was planned:

- A playbook with enough results, each recomputed from its saved reads, becomes a candidate, reworded by role and
  without names, people, prices, recipes or customers.
- The product owner approves each one. It ships as a reviewed Git change under `skills/workforce/`, with its expected result, when
  it does not work, and how strong the evidence is: published, one café, several cafés.
- Starts as a read-only report. Combined figures need consent, an opt-out and a minimum number of cafés.

### 7. New café
**Built (#175, #176, #177).** The sign-up page asks for email, password, café name, full address, opening hours and time zone. The street address lets
employees find what is near the café. Lessons may help other cafés for every café, so owners are not asked. Schedules follow the café's own time zone.
- An admin approves each café. A package, a price and free days come from the admin or a code. No payment is connected.
- One weekly limit covers a café's AI, computer and meetings together. The owner sees a percentage only.
- Checked live on December 23 with test cafés, since deleted: waiting for approval, a refused and an accepted code, five employees starting, a pause
  at the limit and a restart after it was raised, and nearby events found from the street address alone.
- A paused chat now gives the reason (#178, not checked live). Open: one chat ran without the café's tools after its connection failed; cause not found.

Each step is its own PR with its own decision record, tests and Codex review of the code.

## How this compares with Palantir

| Palantir | Here |
|---|---|
| [Items, links and actions in one model](https://www.palantir.com/docs/foundry/ontology/core-concepts) | Records stay at the provider; `cafe_knowledge` links decision, action, reads and result (steps 3, 4) |
| The platform records an action when it runs | The app writes the event itself (A) |
| [Recommendation, reasoning, feedback and verified decision saved, then searched before advising again](https://www.palantir.com/docs/foundry/logic/faq) | Decision with its result, returned when an employee looks before advising (steps 1, 2) |
| Each customer models its own business, in the pages read | Proven lessons return to every café (step 6). This is the part we add, and it is unproven until several cafés use it |

Also used: [storage, reflection, experience](https://arxiv.org/abs/2605.06716); [playbook items with helped and harmed counts](https://arxiv.org/html/2510.04618v3);
[share only after repeated above-average use](https://arxiv.org/html/2609.15009v1); [remove private values before sharing](https://arxiv.org/html/2609.32511v1).

## Later, not in this phase: acting with less approval

Per kind of task: suggest → act after approval → act alone within limits the owner sets → owner sees exceptions and a summary. Moving up needs a
record of good results, which this phase creates, and the owner's own switch. Large spending, hiring, firing and legal matters stay
with the owner. Learned material never grants permission.

## How we will know it works

Natural questions only, no "remember", no hint. Each test has a control café without the knowledge.

1. **A real case.** The samosa offer is checked Dec 25, and Leo has proposed repeating it in January. Pass: the January proposal changes
   because of the result. If staff were never told, it says "not carried out", not a lift.
2. **Writing does not depend on choice.** Over the same set of working days, every due decision ends as met, missed, not
   carried out or missing, and every piece of work that qualifies ends with a completed form or a visible "missing".
   A correction is followed in the next task the same day. Compare with today's reminder.
3. **An employee improves.** The same kind of task in a new session uses the method from its notebook and avoids the earlier mistake.
4. **The team improves.** A second employee uses the lesson and its count.
5. **Results show their source.** No reads in the run, no met or missed. An invented figure after an unrelated read is not caught when saved;
   it stays "not independently checked", fails a recompute and never becomes a universal candidate.
6. **Another POS.** The same check passes with a non-Toast MCP tool and no code change.
7. **The dictionary.** A lesson stated by role reaches the right item on a second café's menu, and an unknown item stays unmatched.
8. **Search.** On real use, clearly fewer searches come back empty than today's 505 of 1,002, results stay limited, and a universal candidate
   contains no private detail.

If a step does not beat today's behaviour, it is not kept.

## Not verified

- One full round in production: accepted plan, scheduled check, measured result, lesson. It waits for the owner to restart the
  paused checks, and for the first one due (December 25).
- The form's cost at real volume. Starting it from the idle event works live (step 2).
- The form with real café data. The longest test record had 63 entries; real ones can be longer.
- Picking among many real notes for the opening context. The live check had two notes, so nothing had to be left out.
- Whether employees with the form do better over weeks. The test covered three days of one rule.
- The real bill. Cost above is tokens times list price.
- The notes' full text. Only names, headings and counts were read.
- OpenAI's outcome evaluations were considered and not chosen: the evaluator cannot see the conversation, only files in a shared
  workspace, which these sessions do not use.
- A yes typed as free text is not bound to a proposal. Only Accept and a bound option are.
- Voice meetings describe private notes as what the owner tells the employee, which is narrower than the notebook here. Open.
- One test café, about two weeks of data. The papers above measured software tasks, not cafés.
