# The learning loop: how employees get better at their jobs, and how one café's lesson helps the next

Status: plan only. Nothing here is built. It replaces the earlier "connect the layers" version of this plan (PR #168)
after the owner's direction on Dec 22. It continues [the intelligence layer plan](intelligence-layer-plan.md), whose own
comparison already marked "outcome signals" and "way of working improves from outcomes" as missing.

## Goal

Five employees who get better at their jobs in this café, and a product that gets better for every café. Not five
chatbots with memory. The layers are stages one lesson passes through, not separate stores:

> training (universal) → do the work → see the result → the employee improves (private) → the team improves (shared) →
> every café improves (universal)

| Layer | What it is for | Memory type |
|---|---|---|
| **Universal** | What works in cafés, when it does not, what result to expect; plus the common names that make cafés comparable | Semantic and procedural |
| **Shared café** | What the whole team knows about this café: facts, decisions, results, proven ways of working | Semantic and procedural |
| **Private notes** | Each employee's own notebook: what I learned, what I got wrong, what I still need to learn | Self-knowledge |
| **History** | Each employee's own past work | Episodic |

Private notes are the employee's, not notes about the owner. Owner corrections about the café belong in shared knowledge,
as today.

## Owner rules

- Use what exists. No second path, no new table, no per-vendor code. Remove what a change replaces.
- Universal knowledge is not loaded when a chat opens. Employees look it up when the work needs it.
- Fix the mechanism, not the prompt. Where existing instruction text causes the problem, replace that text; do not add more.
- POS data stays at the provider and is read through MCP tools. Toast for now.
- Nothing café-private becomes universal.

## Where the loop stands (code, checked Dec 22 at `dc10df4`; #167 since then does not touch these parts)

One café, a test account, has about two weeks of data, so counts below show how the mechanism behaved, not how owners use it.

| Step | Works today | Gap |
|---|---|---|
| **Training** | Role manuals are in every session. 14 programs (`cafe-programs.tsv`) with method and measure. `universal_reference` searches both. | No expected result, evidence strength or "when it fails". The search needs every word to match in one line. The files never change from experience. |
| **Decide** | A decision can carry a metric, target, due date and period (`review`). The owner's Accept writes an owner-authored choice and schedules the review (`choosePlan`, `ensureReview`). | All of it is optional. An accepted offer was saved as prose, so there was nothing to accept, schedule or follow. `evidence.suggestion`, which would let the owner set the target while accepting, is read in several places and written by none. |
| **Act** | Colleague and staff messages have receipts. | Nothing ties the action to the decision. No staff message about the accepted offer exists. |
| **Result** | `reviewFinding()` compares a measurement with the target. | It counts only a measurement the **owner types**. `validateBasis()` rejects an employee's met or missed without one, although the learning guidance tells employees to check against live data. A measurement read through MCP is also rejected, because only other knowledge entries count as its source. |
| **Employee improves** | Each employee has one native memory store, attached to every session and included in the opening context. | Our only direction is "keep what concerns only you in your own memory". The nightly review names facts, decisions, duplicates and playbooks, never the employee's own notes, mistakes or gaps. |
| **Team improves** | Any employee can save a playbook; its role sees it first. | No count of whether it worked. Owner ratings (`conversation_feedback`) are read only to show the owner their own rating. |
| **Every café improves** | Manuals and references are shared by all cafés. | No path from a proven café lesson to them. |

Two more causes of noise in shared knowledge, both ours rather than the employees':

- The finance manual tells Leo to save every closed day's sales as shared knowledge. 91 of 106 live facts are dated
  snapshots. They are marked confirmed, so they fill the opening context ahead of understanding.
- Two days hold two different "confirmed" totals each. Nothing notices.

## How others close the loop

- [Palantir](https://www.palantir.com/docs/foundry/ontology/core-concepts) models items, links and actions together. Its
  [feedback pattern](https://www.palantir.com/docs/foundry/logic/faq) saves the recommendation, the reasoning, the human
  feedback and the verified decision, then searches them before recommending again.
- [A 2026 survey of agent memory](https://arxiv.org/abs/2605.06716) describes three stages: storage, reflection,
  experience. Storing alone lets errors spread. We are mostly at storage.
- [ACE](https://arxiv.org/html/2510.04618v3) keeps small playbook items with helpful and harmful counts, updated a piece at a time.
- [CoMem](https://arxiv.org/html/2609.15009v1) shares a private lesson only after at least three uses with
  above-average results. [ShareMem](https://arxiv.org/html/2609.32511v1) removes user-specific values first, and gains
  most where local history is thin, which is a new café's situation.

The Palantir pages read describe each organization modelling its own business. None mentions a ready-made industry layer
that improves across customers. That is the universal café layer's job, and our own to prove.

## Plan

### 1. Record the decision when the owner says yes

- The employee proposes how the idea is measured, because it knows the data: metric, unit, method, target, period and due
  date, in the existing `review` field, resting on a measured baseline. Accept already works for such a proposal.
- The gap is that a proposal without `review` saves silently and can never be accepted: `choosePlan` rejects it, and its `goal`
  input holds only target, direction, due date and period, so the owner cannot supply the rest. Saving one returns that
  fact, "the owner cannot accept this: it has no measure", in the tool result. Decisions that only record a preference or a
  choice already made need no measure and are unaffected.
- `goal` becomes the owner's edit of the target, date or period already in `review`. `evidence.suggestion`, which it depends on
  today and nothing writes, is removed with its readers. No stored entry has it (0 of 582, production, Dec 22).
- Acceptance stays an owner action with a receipt. An employee writing "the owner accepted" never counts as one.
- The decision names who must act. The message that carries it to staff or a colleague is linked to the decision by its existing receipt.
- **To settle first:** how a yes given in chat reaches the same Accept, without the employee asserting it.

### 2. Bring the result back from live data

- When an employee saves a measurement, the server reads that session's own successful read calls (`boundSession()`
  already resolves the session) and stores them in the existing `evidence` column: server, tool, arguments, digest of the
  output, item and turn IDs. Nothing is parsed, so it works for any provider.
- Such a measurement is accepted as a source, and one with no such calls is still rejected. The receipt lists the reads
  that came before the save; it does not prove which one supplied the figure, and is labelled that way.
- `reviewFinding()` and `validateBasis()` accept it for met or missed when metric, unit and period match and the action is
  known to have happened. It is shown as "measured by the employee", separate from "reported by the owner".
- **What a receipt cannot do.** An employee could read something unrelated and then save an invented figure; the server
  parses no provider data, so it cannot tell. The entry therefore shows its reads and says "not independently checked".
  Because the reads keep their arguments, the figure can be recomputed by running them again. A result counts toward a
  universal candidate only after such a recompute.
- Not acted on is recorded as not acted on. Met means the target was reached, never that the offer caused it.

### 3. Turn the result into a lesson

- **Own notes.** The nightly review text is replaced so that it covers the employee's own notebook: what I got wrong, what
  I learned, what I still need to learn. Same native memory store, same routine.
- **Shared playbooks.** A decision that follows a playbook cites it as `basis`. The worked and failed counts are computed from
  the outcomes of those decisions when the playbook is read, never written by an employee and never stored twice.
- **Before advising again,** a search that finds an earlier decision returns its result and count with it.
- **Owner ratings** and comments reach the employee they are about in the nightly review.
- **Daily numbers** stay as the owner's daily log (#169) and stay searchable, so a day is not read twice. They stop
  filling the opening context unless the question is about them. A second entry for the same program and day revises the first instead of standing beside it.

### 4. Send proven lessons up

- A playbook with enough recorded results, each recomputed from its listed reads, becomes a candidate. Café names, people, prices, recipes and customer details are removed.
- The product owner approves each one. It then ships as today, as a reviewed Git change under `skills/workforce/`. Nothing is published automatically.
- Each program or playbook gains: expected result, when it does not work, and evidence strength (published source, one
  café, several cafés). A lesson stays "early" until several cafés repeat it.
- Start with a read-only report of candidates. Build more only once more than one café is active.
- Requires consent at sign-up, a way to opt out, and a minimum number of cafés before any combined figure is shown.

### The food dictionary's part

The dictionary is not the universal layer. It is how a lesson from one café finds the right item in another. It says what
things are; playbooks say what works.

Example: "offer a samosa with a drink" helps only cafés that sell samosas. "Offer a savoury snack with a hot drink" helps every café.

Tested on the test café's own menu, matching locally:

| | In our 83-row extract | In full FoodOn (28,684) |
|---|---|---|
| 45 menu items | 4 | 6 |
| 33 ingredients and options | 8 | 23 |

- **Names alone do not match a menu.** "Adeni Tea" is in no dictionary, but tea, evaporated milk and cardamom are. Match
  a drink through its ingredients. An automatic name match also made a wrong link ("Beans" became food beans).
- **FoodOn says what food is, not how a café sells it.** It has samosa, baklava and croissant, but files them under
  prepared food, dessert and bread, with nothing useful in common. It has no latte or matcha. So a small second list
  is needed for the item's role on the menu: hot drink, iced drink, savoury snack, sweet pastry, add-on, size.
- **Who matches, and when.** The employee, using the existing `conceptIds` and links on a shared fact: best sellers when the café
  starts, the rest the first time work touches them. Unsure means ask the owner once. No match keeps the café's own name.
- **Never for allergens on its own.** A dictionary class is not this café's recipe. Safety answers need the recipe or a person.
- **Size.** Extend the extract only with ingredients cafés actually use. Do not ship all of FoodOn.

### Search, needed by every step

7 of 11 mid-chat searches of shared knowledge returned nothing because every word must match. Replaying six, five had related entries.

- Run the exact search as today. Only when it returns nothing, run the existing any-word ranked search.
- **That fallback is always bounded.** `cafe_knowledge` returns the complete array when `pageSize` is omitted, and these
  results do not pass through the opening context's size budget, so an unbounded any-word search could return the whole
  corpus. The fallback applies its own page size when none is given and returns `nextOffset`.
- `universal_reference` gets the same treatment. It has no paging today, so it needs a bound too.

### Beside the loop

- **New café.** A sign-up page in the style of sign-in: name, email, password, café name, city and state, opening hours, time zone
  (prefilled, editable), and the sharing choice. No paid address service. Uses the existing `ensure_owner_onboarding_business`.
  Schedules use the café's own zone; today new cafés default to Los Angeles and both daily schedules are fixed to it. Separate PR.
- **"Needs a source check".** A rejected save, where nothing happened, is raised to the owner like an interrupted action. How to tell them apart generically is still open.

## Order

1. Results from live data (2), because every later step depends on a result, and a proposal's baseline is itself such a measurement.
2. Recording the decision (1).
3. Lessons, the daily log and bounded search (3).
4. The item-role list and matching best sellers.
5. Candidates for universal (4), as a report.

Sign-up is independent and can go in parallel. Each step is its own PR with its own material decision and tests.

## How we will know it works

Natural questions only: no "remember", no hint of where the answer is. Each test has a control café without the knowledge.

1. **The loop, on a real case.** The samosa offer ends Dec 24 and its check is due Dec 25. Leo has already proposed repeating it in
   January. Pass: the result is recorded with its receipts, and the January proposal changes because of it. If staff were
   never told, it must say the offer was not carried out, not report a lift.
2. **An employee improves.** After a mistake, the employee's own notes name it, and the same kind of task in a new session avoids it.
3. **The team improves.** A second employee, asked something similar, uses the lesson and its count.
4. **Results show where they came from.** A measurement with no reads before it cannot become met or missed. An invented
   figure saved after an unrelated read is not caught at save: it must show that read, stay marked "not independently
   checked", fail a recompute and never reach a universal candidate.
5. **Search stays bounded.** A broad search with no `pageSize` over a large café returns one page and `nextOffset`; an exact search returns what it does today.
6. **The dictionary.** The lesson, stated by role, is applied to the right item on a second café's different menu, and an unknown item is left unmatched.
7. **Privacy.** A candidate for universal contains no name, price, recipe or customer detail from the café.

## Evidence kept from the first version of this plan

- **Five roles, one natural question each** (Dec 22, production test account). Four sessions were read in full: all four
  received shared knowledge at the start, one used `universal_reference`. Two had measurements rejected (Alex three times, Olivia twice) and saved plain facts instead.
- **One decision end to end.** Alex saved three baselines that matched an independent recompute exactly, and a decision citing
  them. The check date was prose plus a one-time routine, so the app's review step will not pick it up.
- **The app already reads MCP calls** from a session's items (`src/application/mcp-calls.ts`), for any server.

## Not verified

- What is in the employees' private notes. Vercel's bot check stopped the automated browser from signing in, and it was not bypassed.
- The Dec 25 checks have not run.
- The receipt design is not prototyped: whether scheduled runs carry the same bound session, and size limits for turns with many reads.
- Whether a role list plus ingredients is enough to match a second real menu. Only one café's menu was tested.
- Whether shared lessons improve results for cafés. The papers above measured software tasks, not cafés.
