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
| **Result check** | The decision's check date (the existing scheduled review) | Was it carried out; amount, unit, period; how it was read; what could not be read | The result, on the decision |
| **Learning review** | Nightly (the existing 02:30 routine) | For the day's work: how I did it, what I would change, what I still need to learn; lessons for the team; for each proposal saved without a measure, its measure or "not measurable" | Own notebook; shared playbooks as proposals; the measure on the proposal |
| **Menu matching** | When a café starts, then for items that are new to work | Role on the menu, main ingredients, reference IDs, or "no match" | Shared fact with `conceptIds` |

- The run has the employee's own memory, history and tools, like any other session.
- "Nothing new" and "could not read" are valid answers. A form that forces an answer produces filler.
- Output format cannot be changed on an existing session, so these runs use a new session. They replace today's reminder text in the
  standing session; they do not run beside it. They must not appear as extra chats: the owner sees results, not runs.
- No run for an employee that did nothing that day.
- The notebook is written with the native notes API, which the app already uses for meetings (`createNativeNote`), with a revision check.

**What a form does not guarantee.** It guarantees an answer in the right shape, not a true one. So the app checks what it can:
a result needs successful reads in that same run; a reference ID must exist in our files; a team lesson starts as "proposed".
A result shows its reads and says "measured by the employee, not independently checked".

### C. If it still does not arrive

A failed run is retried once. After that the decision shows "result missing" to the owner in the existing review, and stays open.
A missing result is never treated as success or failure.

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
- The nightly form fills the notebook: what to do, how I do it, what I learned, what I still need to learn.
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

- **The form has not been tried** with our tools, memory and history in one session. SDK types and OpenAI's configuration guide support it; the
  guide does not say how strictly the schema is enforced. This is the first thing to test, before building on it.
- Whether a scheduled automation can carry the format on its new session. The SDK accepts it; the guide does not mention it. Otherwise the app starts the run.
- The cost of the extra sessions.
- What is in the notebooks today. The automated browser was stopped by Vercel's bot check, and it was not bypassed.
- OpenAI's outcome evaluations were considered and not chosen: the evaluator cannot see the conversation, only files in a shared
  workspace, which these sessions do not use.
- A yes typed as free text is not bound to a proposal. Only Accept and a bound option are.
- Voice meetings describe private notes as what the owner tells the employee, which is narrower than the notebook here. Open.
- One test café, about two weeks of data. The papers above measured software tasks, not cafés.
