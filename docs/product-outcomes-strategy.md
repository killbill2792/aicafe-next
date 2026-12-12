# Product outcomes strategy (draft for owner review, 2026-12-12)

Status: proposal. Nothing here is built yet. It follows the repo rules: native capability first, one path per capability, no per-scenario cards or forms, no new instructions that compete with existing ones.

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
- Five keys to controlling AI token costs: https://www.infoworld.com/article/4217150/five-keys-to-controlling-ai-token-costs.html
