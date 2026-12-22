# Product outcomes strategy (draft for owner review, 2026-12-12)

Status: proposal, with the programs catalogue built (2026-12-12). Other parts are not built yet. It follows the repo rules: native capability first, one path per capability, no per-scenario cards or forms, no new instructions that compete with existing ones.

## What AI Cafe is
A team of AI employees that runs the routine work of an independent café and proves, in dollars and hours, what it changed. The owner connects the café's own systems (Toast or Square, Google, Instagram, supplier email or sheets) and the team works from those sources. Nothing is re-entered into AI Cafe.

The product is sold on four outcomes. Each one has a number, a baseline, a source and an owner on the team.

| Outcome | Number shown to the owner | Baseline | Source | Employee |
|---|---|---|---|---|
| More sales | Net sales, checks, average ticket per week | The 4 weeks before the team started | Toast/Square | Leo (finance), Alex (marketing) |
| Better marketing | Posts published, reach, sales on promoted items vs the weeks before | Same items, 4 weeks before | Instagram + Toast | Alex |
| Less waste | Estimated waste in $ per week (bought minus what sales should have used) | First 2 weeks of estimates | Supplier invoices/sheets + Toast + recipe yields | Maya |
| Time saved | Tasks done without the owner × minutes each | Zero | Native run records (routines, colleague requests) | Luna |

The monthly "what we saved you" card is Leo's routine reading these four numbers. It is the thing the owner pays for.

## Programs: what every café gets out of the box
The product (not each owner) defines a catalogue of programs: responsibilities with an outcome and a measure. It lives in Git at `skills/workforce/cafe-general-management/references/cafe-programs.tsv`, one row per program, read by every employee through `universal_reference`. Every employee starts with the list of names; the method is looked up when the work is done.

How it works, using only existing native pieces:
- Product level (AI Cafe decides for all cafés): add or improve a program in the catalogue and deploy. No per-café setup.
- "Runs" programs start within the employee's delegated authority and only report or ask (snapshot, cash watch, waste estimate, staffing).
- "Offered" programs publish, contact customers or need a connection (posts, outreach, win-back, loyalty wallet card). The employee proposes each once with the existing question card; the owner says yes or no.
- The owner's choice is a `decision` in `cafe_knowledge`; an accepted program runs as a native routine; the café's own adaptations become `playbook` entries. No new table, settings page or card type.
- The owner's side (Dec 22 owner decision): the employee screen lists each starter's responsibilities, read-only, from the row's `label` and `summary`. The method, measure and needs are never sent to the owner's browser. Each opens a short log by day.
- The log is not a second store: a result is an ordinary `cafe_knowledge` fact carrying the program's ID in `conceptIds`, one per program per day, written by the employee in its existing daily work session.
- To add or teach a responsibility: add or edit its row (`role` is a starter title, several joined by `|`, or `Everyone`), update the file hash in `lib/luna/workforce/native-skills.test.ts`, deploy. New chats use it at once; standing work reads the current method on lookup and lists a new program from the next café day.
- With no connection for a system, the employee uses the café computer; the existing hand-off card carries sign-ins and the owner's Allow for each send.
- A program added later (for example a loyalty wallet card) reaches every café the same way: each employee sees it in the catalogue and offers it once.
- The owner can still ask for anything not in the catalogue, and stop or change any program.

## What owners care about (beyond sales, marketing and waste)
| Owner worry | Program | Measure |
|---|---|---|
| Thin margins | Prime cost check | Food + labor % of sales |
| Supplier price creep | Supplier price watch | $ of increases caught |
| Labor | Staffing against demand | Labor %, overtime, uncovered busy hours |
| Missed catering/wholesale revenue | Catering and wholesale outreach | Leads → orders → $ |
| Reputation | Review replies | Reply rate/time, rating trend |
| Regulars | Win-back, loyalty wallet card | Repeat visits of contacted vs held-back guests |
| Stockouts | Stockout watch | Stockout days |
| Cash and theft | Cash and voids watch | Discrepancies found |
| Owner time | Monthly results | Hours returned |

## Proving the sales we cause
1. Tag everything: a named POS discount or button per offer, post or outreach (owner sets it up once, because the app never writes to the POS). Each order is then traceable.
2. Keep a comparison: hold back part of a customer list, or compare promoted items and days with similar ones in the same weeks. Attributed orders alone overstate impact (restaurant marketing guidance: FSR, Olo, QSR Web).
3. Track outreach as a pipeline: sent → replied → quoted → ordered → $, each order tied to an email thread.
4. Report contribution after discounts and costs, not just sales.

## How each outcome is built (native pieces only)

### One daily business snapshot (the base for everything)
Leo's morning routine reads yesterday from the POS in code (programmatic tool calling, already on), and saves one `fact` in `cafe_knowledge`: date, net sales, checks, average ticket, top items, labour if available. No new table: `cafe_knowledge` is already the shared ontology and is auto-loaded into new sessions.

Why it matters:
- Owner questions such as "how did we do yesterday?" or "am I making money?" are answered from the saved snapshot instead of 10–30 Toast reads. A no-tool answer costs about 11–17k input tokens (measured, under 1¢).
- The snapshots are the before/after series for the sales outcome. No separate metrics store.

### Sales
Leo compares the week against the baseline weeks from the snapshots and says why it moved (items, hours, days). Alex proposes one promotion when an item or hour is weak. Owner approval uses the existing generic question card.

### Marketing
Alex's daily routine drafts three post options from café knowledge (brand, menu, what sells). The owner picks one or asks for changes (up to three rounds) in the same generic card. After Instagram is connected, Alex posts through the Instagram connector. Images need one small function tool that sends Alex's description to the OpenAI Images API; there is no image tool in the Agents API (non-native path, reason: no native equivalent). The OpenAI project must first be allowed to use the image model (production returned `403 … does not have access to model gpt-image-2`).

### Waste
1. Maya asks the owner whether a waste log exists and where (she does this today).
2. If none, she estimates: units bought (supplier email/invoice/sheet) minus units that Toast sales should have used (drinks sold × yield per drink). The gap is estimated waste.
3. Yields per drink (milk per latte, beans per shot) are asked once and saved as `cafe_knowledge` facts.
4. Weekly, she reports the gap and asks staff to confirm through the staff screen.

### Time saved
Each routine run and colleague request already exists as a native session/run record. Luna counts runs that finished without the owner, multiplied by a typical minutes value per kind of task stated in the card. No new tracking.

## Staff screen (after the owner flow is solid)
- Supabase Auth invite (native) for each staff member; a `staff` membership role.
- One page per staff member: the same Assistant UI thread, one conversation with Luna, nothing else.
- Luna relays to the owner or other employees only when needed. Owner instructions ("tell Sam to restock cups") go the same way.
- Opening checklist: Luna's morning routine sends a generic generative card with tick boxes; the staff member ticks and submits. No checklist form type.
- New code is limited to: the staff role and sign-in, scoping that conversation to the staff member, and one tool for Luna to post into a staff conversation.

## Token cost: what the data says
Measured from production usage (171 sessions):
- 92% of all input tokens were already cached. Caching is working; it is not the lever.
- Cost per task = steps × context per step. A greeting with no tools: 11–17k tokens. A question that reads Toast: 120–220k (3–5¢). Long reviews: 30–70 steps.
- What others do (sources below): route simple requests away from expensive work, keep a stable cached prefix, and keep the context small by reusing computed results instead of recomputing.

Levers in order:
1. The daily snapshot above: repeated business questions stop reading Toast.
2. Reasoning effort per session kind: the Agents API exposes `reasoning.effort` per agent/session. Test a lower effort for owner chats against the same questions before changing anything.
3. Fewer wasted steps: keep tracing detours (wrong IDs, busy colleague, reply-check routines were fixed in #107/#108).

## Build order
1. Card Markdown fix (#109).
2. Daily snapshot + answer-from-snapshot, measure tokens on the same owner questions before and after.
3. Reasoning effort test for owner chats.
4. Waste estimate (yields asked once, weekly gap).
5. Monthly "what we saved you" card.
6. Image tool (after the owner enables the image model).
7. Staff screen.

## Sources
- OpenAI prompt caching: https://developers.openai.com/api/docs/guides/prompt-caching
- OpenAI Agents API observability (cost per call): https://developers.openai.com/api/docs/guides/agents-api/observability
- Agentic AI token costs: https://thenewstack.io/agentic-ai-token-costs/
- Building token-efficient agents: https://thenewstack.io/building-token-efficient-agents/
- FSR, true incrementality: https://www.fsrmagazine.com/feature/establishing-true-incrementality-your-marketing-efforts/
- Olo, marketing metrics: https://www.olo.com/blog/5-restaurant-marketing-metrics-youre-probably-misreading
- QSR Web, campaign measurement: https://www.qsrweb.com/blogs/3-tripwires-to-accurate-qsr-mobile-e-club-campaign-measurement/
- Five keys to controlling AI token costs: https://www.infoworld.com/article/4217150/five-keys-to-controlling-ai-token-costs.html
