# The learning loop (Phase 7 of the intelligence layer plan)

Status: plan only. Nothing here is built. This is the next phase of [the intelligence layer plan](intelligence-layer-plan.md),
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
| **Learning review** | Nightly (the existing 02:30 routine) | For the day's work: how I did it, what I would change, what I still need to learn; lessons for the team; for each proposal saved without a measure, its measure or "not measurable" | Own notebook; shared playbooks as proposals; the measure on the proposal |
| **Menu matching** | When a café starts, then for items that are new to work | Role on the menu, main ingredients, reference IDs, or "no match" | Shared fact with `conceptIds` |

- **It is one behaviour for every employee and every kind of work.** The app builds the form from that day's record, so nothing in it
  names a role, a task or a provider.
- **The learning review gets the day's record and the current notebook from the app, and no memory tool.** The app is the only writer.
  With the memory tool attached, 3 of 4 employees that learned something also wrote their own copy.
- **Every owner message needs an entry:** request, correction, preference or other, and what work it applies to. The fields are named after the
  messages, so none can be skipped.
- **If a correction or preference is not used by any note, the app saves the owner's own words** with what they apply to. The app's
  step matters: in the test the employee left the correction out of its notebook in 5 of 6 first reviews. The employee still labels the
  message; it labelled every correction or changed rule properly in all 12 reviews.
- **Evidence is chosen from a list** of that day's real message and read IDs, not typed.
- **A note says which note it replaces,** so a changed rule replaces the old one instead of sitting beside it.
- "Nothing new" and "could not read" are valid answers. A form that forces an answer produces filler.
- Output format cannot be changed on an existing session, so these runs use a new session. They replace today's reminder text in the
  standing session; they do not run beside it. They must not appear as extra chats: the owner sees results, not runs.
- No run for an employee that did nothing that day.
- The notebook is written with the native notes API, which the app already uses for meetings (`createNativeNote`), with a revision check.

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
| Rule changes later, with the design above | 12 of 12 |
| Nothing happened, or the system could not be read | "Nothing new" and "could not read", no invented lesson or number |

What this does not show: the "nothing saved" row had no shared-knowledge tool, so it measures the value of a saved note, not how often
production fails today. The tasks were small, with one clear rule each. Reviews that had to find the day's work in history took 18 to 56 seconds and
two of four found it there, but the test used invented dates, so that is not a fair test of history. Passing the record avoids the question.

## What we implement, in order

### 1. Results
The result check above, for any POS. `reviewFinding()` and `validateBasis()` accept the employee's measurement when metric, unit
and period match and the idea was carried out. Because the run exists only for this check, its reads belong to this check.
Met means the target was reached, never that the idea caused it.

### 2. Decisions
Every proposal gets a measure, target and date, from the employee or from the nightly form. The owner accepts it or edits the target and
dates first; today an edit is refused unless the unused `suggestion` field is present. Who must act is saved, and the message that tells them is linked. `evidence.suggestion` is removed: it is read in
several places, written by none, and no stored entry has it (0 of 582, production, Dec 22).

### 3. The notebook and the team's playbooks
- The nightly form fills the notebook: what to do, how I do it, what I learned, what I still need to learn. The app adds any owner
  correction the form left out.
- The app keeps **one** results note per notebook: what I suggested, what happened, what the owner declined or rated. One note
  that is updated, so results do not crowd out methods in the opening context.
- A playbook shows how often it worked and failed, computed from the decisions that cite it. Nobody types that count.
- An employee that finds an earlier decision sees its result with it.
- Daily numbers stay in the owner's daily log (#169) and stay searchable, but stop filling the opening context unless the question is about them.

### 4. The food dictionary: making cafés comparable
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

### 5. Lessons go up to universal
- A playbook with enough results, each recomputed from its saved reads, becomes a candidate, reworded by role and
  without names, people, prices, recipes or customers.
- The product owner approves each one. It ships as a reviewed Git change under `skills/workforce/`, with its expected result, when
  it does not work, and how strong the evidence is: published, one café, several cafés.
- Starts as a read-only report. Combined figures need consent, an opt-out and a minimum number of cafés.

### Needed alongside
- **Search.** 7 of 11 mid-chat searches found nothing because every word must match. Run the exact search first; only if it is empty,
  run the existing any-word search, always with a page limit, because `cafe_knowledge` returns everything when `pageSize` is omitted.
  The same for `universal_reference`.
- **New café.** Sign-up page in the style of sign-in: name, email, password, café name, city and state, opening hours, time zone, sharing
  choice. Schedules follow the café's own time zone; they are fixed to Los Angeles today. Separate PR.

Each step is its own PR with its own decision record, tests and Codex review of the code.

## How this compares with Palantir

| Palantir | Here |
|---|---|
| [Items, links and actions in one model](https://www.palantir.com/docs/foundry/ontology/core-concepts) | Records stay at the provider; `cafe_knowledge` links decision, action, reads and result (steps 1, 2) |
| The platform records an action when it runs | The app writes the event itself (A) |
| [Recommendation, reasoning, feedback and verified decision saved, then searched before advising again](https://www.palantir.com/docs/foundry/logic/faq) | Decision with its result, returned when an employee looks before advising (step 3) |
| Each customer models its own business, in the pages read | Proven lessons return to every café (step 5). This is the part we add, and it is unproven until several cafés use it |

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
   carried out or missing, and every working day ends with a completed form. Compare with today's reminder.
3. **An employee improves.** The same kind of task in a new session uses the method from its notebook and avoids the earlier mistake.
4. **The team improves.** A second employee uses the lesson and its count.
5. **Results show their source.** No reads in the run, no met or missed. An invented figure after an unrelated read is not caught when saved;
   it stays "not independently checked", fails a recompute and never becomes a universal candidate.
6. **Another POS.** The same check passes with a non-Toast MCP tool and no code change.
7. **The dictionary.** A lesson stated by role reaches the right item on a second café's menu, and an unknown item stays unmatched.
8. **Search stays bounded,** and a universal candidate contains no private detail.

If a step does not beat today's behaviour, it is not kept.

## Not verified

- The form with real café data, a long day's record, many notes, or several corrections in one message. The test used short records.
- Whether employees with the form do better over weeks. The test covered three days of one rule.
- The full cost. A review used about 10,000 input tokens, mostly the standing instructions; dollars were not measured.
- What is in the notebooks today. The automated browser was stopped by Vercel's bot check, and it was not bypassed.
- OpenAI's outcome evaluations were considered and not chosen: the evaluator cannot see the conversation, only files in a shared
  workspace, which these sessions do not use.
- A yes typed as free text is not bound to a proposal. Only Accept and a bound option are.
- Voice meetings describe private notes as what the owner tells the employee, which is narrower than the notebook here. Open.
- One test café, about two weeks of data. The papers above measured software tasks, not cafés.
