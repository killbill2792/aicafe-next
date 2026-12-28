# Workforce context and cost

## What happens when a person is needed

If Olivia has already recorded yesterday’s closed sales, Luna can use the dated fact. An employee who needs a current shelf count can use a trusted live record or ask an authorized person. Searching public sources cannot establish how many cartons are on this café’s shelf.

New sessions receive the same scoped snapshot through the workforce. Open questions, notes and shared evidence compete within 12,000 characters, including the omission notice. A current decision can still be missing when a record exceeds the available space or falls outside the retrieval scope. An existing session can request a fresh snapshot through employee_profile. It does not receive a paid synthetic message to refresh it. A model can still make an unnecessary inquiry.

An in-app answer resumes work. An explicitly declared reply check creates no wake. Creating that request still used an employee turn. A genuine deadline, an authorized recurring job, a previously created timer and a legacy request without a purpose can still run. See [waiting semantics](owner-requests.md#waiting-for-replies-and-time-sensitive-work). A blocked reply does not cancel unrelated work.

## Reproducible input comparison

On 2026-12-14 the common professional guidance measured 14,736 characters and 2,798 estimated tokens at 093af1a. The revised guidance measures 11,111 characters and 2,031 estimated tokens. This removes 767 estimated tokens (27.4%) from this component. A meeting that opens five new employee sessions would include 3,835 fewer estimated tokens in their combined initial guidance. Reusing a thread is not another session opening.

To reproduce, evaluate professionalGuidance() at each revision and measure its string length and the length of encode(text, [], []) using the verification kit’s js-tiktoken 1.0.21 o200k_base encoder. Run the native-skills test to verify every included body and the exact referenced files. The estimate excludes tool definitions, working context, hosted computer observations, repeated model calls, caching and provider accounting. Fetching a detailed method adds input on the turn that needs it.

## Team meeting compatibility

At meeting draft 000d507, the floor choice receives the current segment, previous speaker and team choices. Pauses can cause partially repeated floor inputs. Quiet segments still incur routing. The selected employee uses an ordinary conversation. Further questions reuse that employee’s thread. An explicit quote can add another answer. Native colleague delivery can involve more employees. The UI reading history for reconnect does not itself send that history as new employee input. Transcription, speaking preparation and voice delivery are separate from employee reasoning. Elapsed meeting time alone cannot establish token usage.

For a rollout compare matched business days with the same employees, owner activity and scheduled responsibilities. Separate background, conversation, floor selection and audio usage where the provider exposes them. Compare fresh and cached input, output, turns per completed task, repeated requests, actual deliveries, overdue work and missed replies. Check costs using provider billing. Do not infer savings from raw input totals or infer a model decision from a transport test.

## Native choices checked on 2026-12-14

- [Anthropic on context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) describes just-in-time retrieval and durable notes. Safety boundaries and program commitments stay in every session. Detailed methods and their attribution remain in the existing versioned reference search.
- [OpenAI sessions](https://developers.openai.com/api/docs/guides/agents-api/sessions) and [automations](https://developers.openai.com/api/docs/guides/agents-api/sessions/automations) own execution and scheduling. In OpenAI Node 7.71.0 hosted Skills require a hosted environment. Ordinary chats need access too. Session updates cannot replace the initial instructions. [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) benefits from stable prefixes. Cache reuse does not eliminate the wake.
- [Grok Bot initiative](https://docs.grok.com/grok-bot/initiative.md) describes moving suitable checks to events. [How Grok Bot works](https://docs.grok.com/grok-bot/how-grok-bot-works.md) distinguishes per-bot memory from current evidence. [Grok multi-agent research](https://docs.grok.com/developers/model-capabilities/text/multi-agent.md) describes the extra token cost of parallel research. These are design references. AI Cafe continues using one native OpenAI workforce.

## Dated evidence and human collection · 2026-12-16

Scope for #148 on 3da9333. The shared business record remains in Supabase. [PostgreSQL 17](https://www.postgresql.org/docs/17/textsearch-controls.html) ([17.6 release](https://www.postgresql.org/docs/release/17.6/), also the connected server and disposable test version) gives web search AND semantics for plain terms. Compare to_tsvector('english','2026-12-14') with websearch_to_tsquery('english','December 14 2026'). The former has adjacent 2026, -12 and -14 lexemes. The latter requires decemb, 14 and 2026. Stemming cannot bridge those dates. ISO substitution alone can still find a comparison date in another day's explanation. #88 and #123 needed broad recall for new sessions, but splitting the request into individual alternatives loses the period before ranking. #111 and #112 put closed-day findings in reach of colleagues. #133 serialized physical observations, yet the blanket collection guidance also covered provider reads. #124 and #144 own independent deadlines and waiting.

- Keep PostgreSQL phrase search and ranking, the current-grant transaction and immutable revisions. Supply calendar aliases for unambiguous dates, retaining the original subject, exact source links and explicit as-of semantics. A ranked candidate never proves identity, completeness or currentness. Test date, units, location, role, conflicting evidence and corrections independently. No migration or new index of private information. [Supabase changelog](https://supabase.com/changelog) shows no applicable replacement for these application-owned facts.
- [OpenAI history and memory](https://developers.openai.com/api/docs/guides/agents-api/sessions/memory-and-history) save agent context. They don't implement per-café source permissions, effective revisions or correction precedence. [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) reuses common prefixes but cannot recover an omitted fact. Keep the stable guidance and bounded snapshot, existing on-demand detail and [Managed Sessions programmatic tool calling](https://developers.openai.com/api/docs/guides/tools-programmatic-tool-calling), enabled by default. Node SDK 7.71.0, [changelog](https://developers.openai.com/api/docs/changelog) checked through Dec 11. No duplicate handler, tool routing or generation. Existing saved sessions may retain prior guidance until native renewal. Inspect those before rollout.
- [Claude context engineering](https://github.com/anthropics/claude-cookbooks/blob/main/tool_use/context_engineering/context_engineering_tools.ipynb) distinguishes memory, compaction and tool clearing. [Programmatic calls](https://github.com/anthropics/claude-cookbooks/blob/main/tool_use/programmatic_tool_calling_ptc.ipynb) can keep large page processing outside model context. [Grok](https://docs.grok.com/grok-bot/how-grok-bot-works) and [Team Bots](https://docs.grok.com/grok-bot/team-bots) distinguish personal and shared learning. [Slack search](https://docs.slack.dev/reference/methods/search.messages/) uses caller permissions. None supplies a verified café ledger with source authorization and periods. No account access to these alternatives assumed.
- [Toast Orders v2](https://doc.toasttab.com/openapi/orders/operation/ordersBulkGet/) and [pagination](https://doc.toasttab.com/doc/devguide/apiOrdersGetDetailedInfoAboutMultipleOrders.html), [updates](https://api-updates.toasttab.com/). Business date follows local open or promised time and closeoutHour. Modified-time ranges are different. Reuse the connector's sourceBusinessDay and original payload with provider continuation. Reconcile through the terminal page, including quantity, exclusions and unresolved items. A matching date does not establish a covered source. A corrected, incomplete, out-of-scope, stale or disputed figure needs authorized current evidence or explicit uncertainty. A live provider lookup needs its own current grant. The sync writer and analyst access stay separate.

### Verification on 16 December 2026

[Original investigation](https://github.com/killbill2792/aicafe-next/pull/142#issuecomment-7754833526) and [correction](https://github.com/killbill2792/aicafe-next/pull/142#issuecomment-7755275262), checked against the three authorized conversation receipts and existing Vercel preview audit logs (deployments ending in 5Fz, yDPh and RigFj). Counts below are historical only. The two Finance chats used different prompts and source instructions. Luna's follow-up reused its session. These are individual root turns, with no additional hosted session identified in the summaries. They cannot establish savings or a healthy scheduled workload.

| Historical turn | Click to completion | Native creation to completion | Model / tool calls | Bulk reads | Cached / uncached input | Output |
| --- | --- | --- | --- | --- | --- | --- |
| Ordinary Finance | 89.32 s | 85 s | 8 / 10 | 5 | 453822 / 60496 | 3740 |
| Exact subject Finance | 25.66 s | 21 s | 4 / 3 | 0 | 125526 / 35580 | 883 |
| Luna | 141.17 s | 136 s | 16 / 17 | 5 | 1002639 / 67470 | 8682 |
| Luna follow-up | 25.96 s | 23 s | 3 / 2 | 0 | 203012 / 1595 | 861 |

The two Finance cards arrived at 83.90 and 22.36 seconds respectively. First useful content and charges are unknown. Only the Luna pair has verified tool failure counts (two then zero). The first turn used two dates and three distinct date/page pairs. UUID and expired-window failures occurred in collection. The five reads could include an inspection and programmatic processing of the same page. The retained events lack a per-call link to exec. Large outputs, timing and cache hits cannot establish that link. No paid rerun. See [#21](https://github.com/killbill2792/aicafe-next/issues/21) for prior context accounting. At release compare ordinary inputs on healthy workloads, verify final quantities first, then measure acceptance, first useful response, completion, failures, duplicate arguments, tokens and billing per distinct native session. Keep #147 preparation and browser timing separate.

**Read-only production check.** On the connected café, five active employees and one verified Pacific location were observed. For the December 14 closed day the confirmed unexpired fact has no role restriction or structured links. A replay of the original terms missed it. The calendar phrase and remaining terms matched. The old any-word replay of “How many drinks did we sell on December 14, 2026?” ranked it 14th in the observed active set. Its effective start did not exclude it. A later observation window would exclude it from physical checks, but neither Finance question reserved one. Keep the freshness test for a new physical observation. A previous shelf count is insufficient.

Independently joined the current, unsuperseded Toast order originals for that location and business date to the same account's configuration groups by provider ID. Order identifiers matched the payload identifiers. Checked void and deletion state on orders and checks, voids on top-level selections and refund information. Summed quantities, excluding food, modifiers and an unresolved ungrouped item. The result agrees with the confirmed count and preserves that uncertainty. No row for that date in day status and no page numbers on the stored originals. This verifies the captured records only. It does not certify a terminal live page or rule out a subsequent correction. No private records, identity values or trace payloads are included here. These developer checks confer no employee access to raw tables.

**Local evidence.** Replayed the changed tests against the unchanged product at 3da9333 with Node 26.15.0 and PostgreSQL 17.6. The dated MCP search returned an empty array after the exact key hit, the crowded startup omitted the record, the earlier ranked version hid a correction, and Toast locations lacked a business date. On the branch, run the full disposable suite including these cases.

- In business-records.test.ts, “shares source-backed café knowledge” checks two concurrent readers, exact controls, alias and comparison dates, an unrelated meter, an expired entry, source reference, tenant, role, correction, a concurrent human claim, retry, dispute and zero staff messages. “gives each employee its own native memory” exercises actual new-session instructions under pressure from thirty other records.
- The recorded learning driver uses real Next HTTP, MCP and PostgreSQL and emulated OpenAI sessions. An existing chat and another employee's standing session find the same record and corrected follow-up. This checks the grant and reader used by routines, without firing a scheduled model turn. At #121 dad20c2, meeting-call.ts uses startConversation or submitConversationInput. Main has neither voice acceptance nor automatic reranking of every follow-up. Existing sessions can search or refresh.
- The Toast HTTP fixture verifies both sides of local closeout, two complete pages, one request per page, 200 distinct orders and 204 units. The consumer sums delivered quantities independently. No inference or live provider choice is simulated by that assertion.

**Boundaries.** Calendar expansion covers one explicit ISO, compact or English written day. Native explicit search operators remain available. Relative wording, synonyms and ambiguous dates require judgment with the location clock and source definitions. Unstructured evidence cannot prove a metric or location from text alone. An exact reference still brings competing claims on the same subject and topic. Matching a role does not grant access to private memory or live provider data. A claim requires a current observation window and matching scoped identity. Differently worded topics without a shared identity may still diverge. Historical sessions are retained. Audit saved instructions and standing renewals before rollout, verify independent review and healthy comparable live runs before closing. No deployment or schedule change in this work.

### Toast page completion audit · 16 December 2026

The [Orders v2 guide](https://doc.toasttab.com/doc/devguide/apiOrdersGetDetailedInfoAboutMultipleOrders.html) and [pagination reference](https://doc.toasttab.com/doc/devguide/apiResponseDataPagination.html) use the next relation on the Link header. The [API updates](https://api-updates.toasttab.com/) through November 13 do not replace this contract. At ff2cf88 the live MCP reader already used the validated continuation in client.ts. The independent archive writer and normalized POS adapter still inferred completion from page length. The new short-page fixture lost the second order in the adapter and the archive returned a null cursor despite a next link. A missing transport receipt was treated as completion. Reuse the client's validated page metadata, the existing durable cursor under the original scope and the existing page traversal. Retire length checks and fixed page counts for bulk orders. Preserve the request deadline, provider limits, location and grant checks, and the raw payload boundary.

**Production evidence boundary.** As of 04:01 UTC, Vercel production still served 3da9333. There were zero new owner conversation receipts since that deployment. The four turn measurements above were rechecked against the retained native audit summaries. They predate the fix. The ordinary Finance turn took 85 seconds from native creation and the control took 21 seconds. Their four-second start waits are already included. The tool counts are native tool executions, independent of the number of HTTP transport requests. First useful response, per-read execution lineage and post-fix performance remain unknown.

The archive provides stronger evidence than the legacy day-status table. For the incident day, the verified location's Toast order checkpoint in external_sync_checkpoints recorded completed revision 2 at 12:00:27 UTC the following day with no pending observation. All members of last_complete_observation_id joined to unique current originals on business, account, provider and record identity. Every observed hash matched, every payload ID matched its source key and every payload carried the requested business date. Repeating the selection calculation on that membership produced the same count and uncertainty. The old writer committed by row count. The checkpoint does not retain the HTTP Link header, so it cannot prove terminal pagination on the historical live calls. Do not recertify old checkpoints solely because the reader changed. For a fresh authorized run verify the location and business date, follow each next relation through its absence, and reconcile all distinct identities and quantities to that same observation.

**Billing.** [OpenAI Organization Costs](https://platform.openai.com/docs/api-reference/usage/costs) reports monetary amounts in aggregate buckets. The installed SDK's session spend_control.consumed is best effort, floored to whole USD cents when available. The retained audit contains token usage without attributable settled amounts. Different prompts, missing per-call lineage and unhealthy routine targets preclude attributing savings. Compare matched healthy workloads after release and reconcile the same project, attributable usage and billing windows before reporting a monetary difference.

**Cross-check after #146.** The deployed external_commit_page function writes the observation members and advances the checkpoint in the same transaction. Grouping these members by the PostgreSQL [row version's inserting transaction](https://www.postgresql.org/docs/17/ddl-system-columns.html) showed two batches. The second shared the completed checkpoint write. Both contributed distinct orders and beverage quantities. All eligible checks were closed. One ungrouped paid open item had a beverage-like display name but no sales category or matching named catalog entry. The saved fact already distinguishes the grouped count and the inclusive possibility. Neither a display name nor a database transaction is a provider pagination receipt. The existing daily checkpoint needs no rewrite.

## Connected evidence in employee sessions, 18 December 2026

A correct recipe and a price can both be saved while the employee only sees the recipe. In the #150 reproduction a new employee asked about one Saturday tasting tray. The recipe cited the supplier record by its café ID. Twenty-five other Saturday entries matched the question. On 131a46c the price fell outside the 12,000-character working context. The same read after the change put the price beside the recipe. Both snapshots fit 17 records (11,567 and 11,590 characters in that run).

### What an existing citation means

* The reader matches a UUID in a source only against an accessible café record. A structured café endpoint must also name this café. Other structured references use the full system, scope, kind and ID. Only explicit concept IDs use the pinned reference vocabulary. The text index includes endpoint IDs and the published label. A search hit can be ambiguous. A restaurant name, date or bare vendor ID cannot establish a relationship.
* New work interleaves each match with its closest available neighbor. Profile refresh without a question starts with the latest decision. The reader resolves direct references in both directions, includes competing claims, keeps complete records and preserves the existing context limit and source reservations. It rechecks the revision against the final authorized listing. No recursive expansion or old relationship carried into a replacement.
* The existing café knowledge tool and owner GET accept relatedTo with one café knowledge ID, optional asOf and paging. Resolve the anchor against the authorized snapshot before paging. The existing effective date rules include announced future changes for planning unless asOf is specified. Check dates, status and competing evidence before acting. A citation establishes provenance only. Private notes and OpenAI session history remain personal.
* This replaces up to twelve serial endpoint lookups with an in-memory index over the role-filtered listing already read for startup. A question uses one ranked query and one listing. Refresh uses one listing. Explicit relatedTo also needs one full authorized snapshot, even for a short page. There is no persistent graph, backfill, new model call, chat reopen work, archive read or change to standing employee prompts. Large-catalog latency and monetary savings have not been established.

### Boundaries checked

[Palantir link types](https://www.palantir.com/docs/foundry/object-link-types/create-link-type) use keys to join objects. [Action types](https://www.palantir.com/docs/foundry/action-types/overview) apply controlled changes. Here the existing scoped identities, grants and versioned writes provide those boundaries. [OpenAI memory and history](https://developers.openai.com/api/docs/guides/agents-api/sessions/memory-and-history) and [MCP](https://developers.openai.com/api/docs/guides/agents-api/tools/mcp) provide native personal context and tool access. Neither specifies which café revisions and roles may join. The installed openai 7.77.0 and MCP server 2.5.0 provide this transport. The available MCP 2.6.0 release does not supply tenant data or business semantics. PostgreSQL 17 [text search](https://www.postgresql.org/docs/17/textsearch-controls.html) continues to rank the document we provide.

The disposable learning test covers owner HTTP, employee MCP, PostgreSQL and native session construction with recorded transport. Four separate live OpenAI sessions used the saved model and instructions of Maya and Leo, one per employee per condition, with a projection of the synthetic evidence and a $0.50 cap each. No production tools, memory, history or business writes. Neither baseline produced $4.35. Both changed runs showed $17.40 / 12 = $1.45 and three cups cost $4.35. All four sessions were deleted. This is a small controlled test of evidence use. It does not measure autonomous discovery in an operating café, actual provider spend or repeated performance.

Calculations never saved, unclassified text and later refunds still require source evidence. A missing link is unknown. An employee must verify current figures through the authorized source. This change does not infer sales, automatically record an action result, or turn proposed decisions into verified outcomes.

### Connected evidence, 2026-12-19

[Handoff](https://github.com/killbill2792/aicafe-next/pull/150#issuecomment-7832429301).
Checked openai-node 7.77.0 (installed) and 7.79.0 (npm latest)
[Agents sessions](https://github.com/openai/openai-node/tree/v7.79.0/src/resources/beta/agents/sessions).
Programmatic tool calling is configurable. Neither session item contract delivers the private
program or a verified aggregate. The Responses item type belongs to another API.
Keep native execution and use the existing knowledge write for published results.
The failing three-thousand-record regression on dd99638 returned 2,999 neighbors
for one invoice. PostgreSQL 17 revision keys and the current scoped snapshot
already supply ordering and isolation. Retire unqualified shared-key expansion.
Use the existing native automation request receipt for a dated decision review.
No new scheduler, ingestion, inference or action authority.

#### What this build can establish

* Apply the additive 20261224000000_knowledge_evidence.sql migration before deploying the reader. It adds a nullable column on the existing RLS-protected revision. No backfill, job, new connector or operator credential. The fixture used a fresh PostgreSQL 17.12 cluster with the CI-pinned PGMQ SQL.
* A dated fixed-page Toast response can carry a signed reference under the current grant. The existing knowledge contribution accepts a published measure and page references. Only the selected windows, counts and fingerprints survive the write. The application checks account, sequence and coverage. An employee's result remains proposed. Neither arithmetic nor consumption of every row follows from possession of a receipt. The employee may still calculate privately. No card, prose or private program is mined.
* The isolated MCP regression calculates 889 + 2 + 1 from two synthetic pages. Finance recalls the result without a third read. Explicit recheck compares fingerprints. A verified change on the same account flags the exact revision and dependent results until corrected. An unavailable source cannot produce a change flag. A late void changes the total to 891. The prior version stays readable and the modeled estimate loses its current basis. The quantities are synthetic controls, not a replay of fourteen real trading days. Physical stock and waste remain unknown. Existing role, tenant, competing claim, withdrawal and current-grant controls still apply.
* The owner can choose a saved proposal in Work or use a bound chat option with the displayed proposal and review method. Free text, ambiguous choices and dismissals stay in native history. The owner's recorded choice and the assigned native routine use the existing revision and request identities. A retry can reconcile a missing acknowledgement. An expired proposal remains historical. Scheduled work does not grant an external action. Gmail Send still requires its own matching approval and provider receipt. A linked stale decision prevents dispatch. Delivery, adoption and impact are different observations.
* The synthetic second choice leaves two proposals untouched, schedules once on retry and reports an inconclusive result when adoption is unknown. A second outcome for the decision is refused. Work derives a single dated group from the current records when opened. A separate local Chromium check used synthetic stored rows at 1440 and 390 pixels, opened the baseline and reloaded each view. This checks rendering independently of agent behavior.

#### Open acceptance from #150

No live provider action, production change, paid inference, unsolicited brief delivery or autonomous learning is certified here. The deterministic program supplied the write and links. A private-only calculation still has no receipt. Tool schema metadata adds some discoverable context. Existing unlinked routines cannot be deduplicated by meaning. A source recheck is explicit, with no continuous invalidation. A changed provider result needs a published correction. A scheduled check needs confirmed native delivery to the assigned work session and a settled idle event. The app can record the finding if the employee omits it. A daily group in Work is not proof of yesterday's complete financial narrative.

The owner acceptance matrix remains open for the unhinted employee run, full closed-day and holiday reconciliation, physical inventory, engagement and review delivery, supplier commitments and receipts, events, customer authorization, staffed hours, changed provider grants, cross-device recovery, live scheduled delivery and attributable benefit. No extra browser, posting, customer or mailbox capability was enabled. Reconcile live behavior and costs under separate authorization. Keep the draft open for those results and independent review.

The disposable Google journey also joins an owner-supplied quote, the employee contribution, an exact selected option, one native automation and two concurrent presses of the same Send. The fake Gmail provider sees one request. Its result carries the message ID and accepted decision revision. A corrected quote prevents a new send. Advancing the review clock admits an inconclusive result and preserves the original input. This checks the delivery boundary with a synthetic grant and a recorded provider. It establishes no real supplier response or financial savings.

### D1 · Application persistence on completion (2026-12-19)

On #152 two isolated handoffs failed when the first employee omitted the result from shared knowledge. [The 86246f5 replay](https://vercel.com/stylits-projects/aicafe-next/6FDMZpf5CzKDfb3sv1GuzNT3z4k5) tested an optional measurement field on the card. Maya rendered three cards and supplied no measurement. Leo pulled 57 pages directly and 31 through rechecks. This revision removes the optional field. Generative Frame continues to own rendering and replay, including old cards. Employee instructions and tools for explicit knowledge contributions are unchanged.

The application handles completed results on the existing native idle delivery for conversations and standing work. It reads incremental session history under the employee's current authority. A completed first-party MCP response must include the signed page and matching payload. The Toast adapter projects nonvoid parent selection quantities grouped by menu item and modifier combination. It discards guest and order content. Distinct order IDs are transient duplicate checks. Only completed continuation chains for one source, location and period are eligible. Repeated calls do not multiply quantities.

The first version used an additional tool-free Managed Session to match completed output. That path has been removed. Application code now selects source groups from signed complete chains and computes the amounts independently. A named subset can be preserved even when only a derived estimate appeared. The employee’s text and cards can narrow the candidate set. Neither supplies a confirmed amount. This adds no model call or instruction. Arbitrary private program output remains unavailable.

The app checks the result against the independently summed source groups and the employee's reported amount. It rechecks the source account and employee authority, then writes the contributor's proposed revision and history cursor in one transaction. The source, windows, item breakdown, coverage, cutoff and limitations remain available to the existing knowledge reader. The application never promotes assumed ingredient use, physical waste or a closeout from these counts. A missing or ambiguous result, unsupported provider response, missing page or changed authority can prevent capture. Diagnostics carry categories only. Access to the visible record uses existing café grants. A completed private computation without a matching observable result remains unavailable.

The disposable PostgreSQL test uses two real MCP pages of synthetic tea orders. It checks unrelated estimates, voids, replay, interrupted commits, explicit prior publication, account replacement, isolation and a second employee’s lookup with zero additional order reads. The test also checks that capture opens no additional session.

#### Live handoff on December 19

[The isolated 856704c replay](https://vercel.com/stylits-projects/aicafe-next/3926tebfwkq7njYfehMmok57MBMe) used live managed employees, the original owner exchange, a restricted function bridge, simulated order pages and disposable PostgreSQL. Maya read 76 pages. Her only successful explicit write was a waste note. The app saved four proposed measurements from two turns, 889, 2, 1 and a duplicate 2. A second completion left the record count unchanged. Leo read the shared records and answered 892. He issued no direct orders call but rechecked 31 pages. That fails the zero-read test.

The application now verifies each reported component within a calculation, rejects overlap and sums the distinct source groups. The total can be application-derived even when the employee reports only the breakdown. A given employee, business, dated source snapshot and set of menu dimensions determine the durable ID. A turn ID identifies an inference attempt only. The PostgreSQL regression covers equivalent totals across turns, separate components and overlapping groups. The existing explicit source recheck still performs a live read.

[The aeb3c87 replay](https://vercel.com/stylits-projects/aicafe-next/CHuVcYV8tiQmXinp1skb2zACfKCU) started empty. Maya made 63 order calls and no save calls. One of two matches was rejected because only the combined amount was visible. The app committed 889 + 2 + 1 as a single proposed 892 with 14 complete source windows and partial-day coverage. Replaying completion left one revision. The same revision (redacted reference 358a3227df80) appeared in Leo's opening context and his recheck request. He answered 892, with zero direct order calls and 31 provider reads through the recheck. He did not include a visible revision citation.

Verification of a recorded calculation and refresh of current source data are separate operations on the same authorized reader. The application records the input labels and quantities in the immutable evidence JSON. Employee and owner writes cannot supply this field. A verified sum needs source agreement and either the overall amount or every component in the reported result. A recorded calculation check recomputes the sum under the current reader and source account, identifies the cutoff and returns liveSourceChecked=false. It cannot attest to later adjustments. Records without the app's calculation are unavailable for this check. A live source check still reads every required page, including when an older caller omits the check target. No freshness caching, prompt change or order access restriction was added.

#### Verified handoff at 1709292

[Live isolated preview](https://vercel.com/stylits-projects/aicafe-next/Eby8Fs9Td38XD8TWcNWQ3d1Z78yX) ran the employee profiles and the app's structured matching with the configured managed model. The fixture bundle SHA-256 was `ef833c11a085e029910013a12b53a8594eb6155f9416188382d94c7326d42bcf`. It used simulated Toast data, disposable PostgreSQL and a restricted function bridge to the application MCP tools. The bridge mapped completed calls back to session items and invoked the real settled history handler. This exercise did not test production webhook delivery or the full remote MCP inventory.

* Maya began with no shared records, made 107 bulk calls covering 2,362 distinct orders, rendered three cards and made no knowledge writes. Just before settlement, the store still contained zero records.
* The app checked both turns against the same 14 signed source windows. It saved **one** proposed measurement of 892 from 889 + 2 + 1, retaining the partial-day qualification. A repeat delivery left one revision. No estimate of ingredient use or waste was saved as a measured fact.
* Before Leo started, his working context contained Maya's exact revision 1, identified in these logs by the truncated digest `3923219c02ab`. His first request combined a search and a live recheck. Validation rejected the incompatible filters before any order access. His subsequent recorded calculation check targeted that same revision, returned verified, and his subject search returned it again. Leo looked up locations and displayed 892 with the breakdown. Direct order calls, source recheck pages and total order pages were all zero. His card contained no explicit employee name or revision citation. The evidence of reuse is the trace.
* This establishes one unhinted handoff. A request for a live refresh can still read orders. Both disposable employee sessions were removed. No production state was changed.


### Owner approval and scheduled review on PR 152

The existing shared evidence store holds the proposal, exact baseline revisions,
choice, owner report and finding. The published concept catalogue still supplies
universal names. A real menu item or modifier ID is linked to its restaurant.
A matching name alone never creates a recipe or supplier link. Personal notes and
private session history stay private. No employee instruction changed.

The application accepts a proposal only from its current version. An approval
creates the existing one-time routine with a stable request ID. Work shows a
retry when scheduling needs confirmation. Declining schedules nothing. Gmail
requires its own Send on the exact draft and the current displayed Google grant.
The shared decision carries delivery status. The provider ID remains in the
owner's request receipt. Recipients and message text stay out of the shared record.

On the native idle event, the app verifies the scheduled occurrence, request,
session, employee and original review instructions. An existing outcome wins.
Missing adoption stays unknown. An owner report can establish that the plan was
never applied. A late report revises the application finding without adding a
second brief entry. A reported numerical comparison requires an owner report,
one matching baseline and one linked result, equivalent signed source windows,
a known target direction and comparable closed business days. A partial source
or missing comparison gives an inconclusive result. Signed pages establish
provenance. Employee arithmetic and causal impact require separate verification.

The local integration run used the built app, real PostgreSQL, browser and
employee MCP endpoints with simulated provider sessions. A proposal submitted
using Maya's fixture grant was accepted in Work. Two signed idle events yielded
one result for the one scheduled review. Leo's separate grant found it. The
simulated Gmail tests cover concurrent approval, changed evidence, reconnect and
ambiguous delivery. These checks do not establish a new live employee run or
a real send. Free-form suggestions with no saved proposal, automatic reconciliation
of every connector and complete financial reporting remain outside this evidence.

### Application capture and follow-up · December 19

A signed, complete chain can support quantities, check counts, check amounts,
taxes, line prices or a selection on qualifying checks. The app selects
dimensions. Only the application supplies amounts, denominators, currency,
location and closeout. It retains grouped arithmetic and signed window digests.
Matching pages in a different batch size do not establish a different metric.
The same employee, account, location, date range and dimensions identify the
measurement. The original remains readable after a newer observation advances
its revision. Owner edits and complete results are protected from late writes.

When a single baseline can be identified in a completed response,
the app offers subsequent sentences as private excerpts. A suggestion
is visible only to its owner in Work. The owner chooses the comparison, target
and review time before sharing the plan. A proposed action, an approval, a
Gmail delivery and an owner implementation report have separate receipts.
Only the current standing work session and the owner's conversation can
propose a Gmail draft. Neither the timer nor a saved plan sends it.

Before approval or a linked Gmail send, the app follows the exact input
revisions, validates the current grant and rechecks the original signed
windows. Source changes flag dependent decisions. Missing access blocks
the effect without claiming a correction. A recorded arithmetic check does
not re-fetch orders. Scheduled comparison uses the latest matching closed
weekdays at the due time after reported adoption. Whole business days only.
No eligible adoption or comparable evidence means no claim of impact.
Daily Work entries reuse saved measurements, show coverage and identify
missing prior weeks. A gross amount alone cannot establish profit or causality.

#### Isolated checks

* [Fresh Maya and Leo sessions](https://vercel.com/stylits-projects/aicafe-next/BR59pwqDWAhqAGwATWEvdTnGXx1P)
  used live managed sessions with a restricted function bridge to disposable
  PostgreSQL and synthetic paginated orders. Maya issued 76 bulk calls over
  2,362 distinct orders without a knowledge write. Leo checked the exact
  application calculation for 892 units with zero order requests. Two records
  showed 892 in this intermediate run. The later identity change removes page
  boundaries from a calculation's identity.
* [One-time native review](https://vercel.com/stylits-projects/aicafe-next/2MgWVWd5KD71a5kg5MHF44oL6EBy)
  used a controlled employee answer, a live structured match, an isolated
  owner action, a simulated historical adoption date and a real OpenAI
  automation. The review session had no tools. The harness called the normal
  settlement handler on idle. It observed 60 against a minimum of 62 after a
  baseline of 63. The result was missed, linked to the native invocation and
  available to a separate employee. Replaying settlement generated no
  additional reads or outcomes. The disposable automation and agent session
  were cleaned up.
* No production deployment or real customer contact. The connected database
  still needs the existing PR migration for the evidence column. The account
  check found an existing Gmail grant and no completed Instagram receipt.
  Live publication, engagement, external review replies and reconciliation
  after a lost provider response remain unverified. There is no automatic
  inference of measured depletion, recipe yields, net profit or causality
  from sales. The controlled checks do not prove every PR 150 scenario.
* [Repeat after changing pagination](https://vercel.com/stylits-projects/aicafe-next/HN2q6pQASF7qz2Vo1Rrj9DS6VHtj)
  read the same 158 synthetic orders over two then four pages. One 63-unit
  measurement and one suggestion remained. Recorded arithmetic cost zero
  order reads. Approval checked two pages. At review the app rechecked
  those two and read two for the follow-up. Both idle events ended with
  twelve total reads and a single missed result for 60 units.
* [A separate run](https://vercel.com/stylits-projects/aicafe-next/Bu6pL5iUMwGXm5UAQZZzBxtc29mz)
  showed why zero new order requests is insufficient. Maya had also saved
  a shorter estimate. The initial context selected 828 over 13 days even
  though the 14-day calculation of 892 was present. The reader now prefers
  the signed observation covering the requested date over a textual mention
  of that date. A PostgreSQL regression test includes both candidates.

#### Recorded acceptance for 9f5799a

[The final isolated run](https://vercel.com/stylits-projects/aicafe-next/9Wj7a2PFhGa91g2x7QPkdsADkSi2)
used the same restricted bridge, real Maya and Leo profiles, configured model
and disposable fixture. Maya made 64 bulk requests over 2,362 distinct orders.
Three employee contributions succeeded without structured measurements.
The application preserved the 14-day observation of 892 units, including the
partial-day qualification. The 15-day observation and the 14-day observation
had the same total and different source windows. The shorter period requested
by the owner was the sole measurement loaded into Leo's initial context.
His recorded arithmetic lookup returned that exact revision (log digest
`b88b1bcd398c`). He returned 892 and made zero order calls. The call trace
establishes reuse. The final text did not cite the revision. Replaying both
settlements left the count unchanged. Both test sessions were removed.

The local run passed the project gate, 467 unit tests, 54 PostgreSQL tests
and 10 desktop and mobile Playwright cases. A built-app test using simulated
sessions also replayed two signed idle events, once with an early owner report
and once with a late one. The late report changed an unverified result to
unimplemented. Each run showed one finding to the second employee.

### Operational evidence and delivery · December 19

Work can fill a missing preceding period using the original authorized
location, account, selection and filters. The dates move back by enough
whole weeks to avoid overlap. Reopening a brief or checking recorded
arithmetic reads no orders. An explicit comparison reads the missing
period. A second press reuses the saved revision.

| Starting evidence | Follow-up available in Work | Remaining uncertainty |
| --- | --- | --- |
| Closed sales amount | Record adjustments and period costs to calculate margin | Missing costs or adjustments can change profit |
| Signed selection quantities | Enter yield ranges per variant and stock counts, receipts, transfers and non-sale use | The difference can include count errors and timing differences |
| Signed selection quantities | Model replenishment from usage, allowance, available stock and pack size | An estimate does not place an order |
| Confirmed structured order | Compare delivered packs and invoiced total with approved terms and record stockout hours | The invoice and count are owner reports |
| Confirmed lead or outreach email | Separate responses, quotes, bookings, visits and realized money | The app cannot infer incremental impact |
| Accepted shift plan | Check an optional private staff request and exact reply, then record required, assigned, confirmed and covered hours | A reply alone cannot establish agreement or attendance |
| Confirmed linked Instagram post | Recheck account and media, collect engagement, response count and mean time | Visible comments can change and sales impact is unproven |

The application validates the source revision and computes each result.
The owner explicitly shares aggregate inputs. A correction creates a new
revision and preserves the old one. A team reader receives no private staff
message, recipient list or approval token. The existing café evidence
migration and the publication request constraint must be applied together
before release. No production migration was made.

The period-cost form identifies item refunds already included in signed
net sales. It asks for the remaining adjustments and keeps the source
amount and period with the margin. In a disposable signed-source and
owner HTTP replay, $100 in check amounts and $8 in refunds gave $92 in
net sales. A further $1 adjustment and $15 in recorded costs gave a
$76 margin. A corrected refund changed the source to $90, marked the
old margin stale and required the corrected revision for a $74 margin.
The earlier result remained readable. The synthetic amounts establish
the calculation and revision history. Profit still depends on complete
costs and adjustments.

An inventory report keeps the signed sales period with its modeled usage.
Once opening stock, receipts, transfers and closing stock are recorded,
Work shows depletion even if non-sale use is unknown. Work asks for that
one remaining input before calculating the unexplained difference. A
disposable owner HTTP replay preserved a 28 oz depletion result, then
recorded non-sale use and a revised recipe as separate revisions. A peer
read the earlier result by revision with zero new POS reads. Actual waste
remains unverified.

The shift coverage report accepts worked hours above the staffing
requirement. In a disposable Work replay, an owner corrected a timesheet
from eight to ten hours against nine required. The app saved the full
ten hours, showed one hour above the requirement, and updated the one
daily brief. A repeated submission returned the saved revision. A second
scoped employee could still read the eight-hour finding by exact revision
and open the corrected finding. The totals came from an owner report.
Individual attendance and coverage across specific times remain unverified.

[Isolated verification](https://vercel.com/stylits-projects/aicafe-next/7k2wbsDh5hGd7ABacH3jf1A2MQgb)
used a disposable database, synthetic receipts and a real native scheduled
review. The fixture generated 63 sales. The app retained the partial model,
the count and a corrected yield as revisions 1, 2 and 3. Retrying the count
returned revision 2. A second employee read the original and corrected
results with zero additional order reads. Depletion was 7,400 mL, known
non-sale use was 150 mL and the difference after correction was 5–950 mL.
A separate estimate rounded the requirement to ten packs after stock.
The scheduled comparison on the next matching closed weekday recorded 60
against a minimum of 62. Repeated idle settlement kept one missed result.
Both disposable OpenAI resources were removed.

[Fresh Maya and Leo repeat](https://vercel.com/stylits-projects/aicafe-next/Cf68bTZ6xnN4bcWuAtWXtYv6bYss)
used the real managed models and a temporary tool adapter with disposable
PostgreSQL and synthetic Toast responses. Maya started with zero shared
records. Across two turns she read 73 pages covering 2,362 distinct orders.
One invalid knowledge write failed validation. Two ordinary notes existed
before idle settlement, neither with the sales measurement. Application
capture added six supported measurements, including one 892-unit revision
with 14 source windows and an incomplete final day. Leo received that exact
revision, explicitly checked its saved arithmetic, and returned 892 with
zero bulk order calls and zero new provider reads. Replaying settlement
kept eight records. Both temporary sessions were deleted. This establishes
a managed-session handoff with a controlled source. The trace, rather than
a citation in the final prose, identifies the reused revision.

The publication, delivery, invoice, customer and staff tests use isolated
accounts or simulated providers. The engagement check covers authorized
Instagram media and comments. The existing Composio reply read can omit
the author. The disposable owner HTTP replay read a confirmed simulated
publication receipt and recorded three engagement revisions. One retained
the original five-minute average. The next omitted the average when an
earlier reply had no author. The last retained one confirmed account reply
across two visible comments and marked the other comment's account response
as unverified. The approved photo published once at the simulated provider
despite retry. Google Business Profile review access and changes in customer
behavior remain unverified. A provider-specific
lost response with no matching receipt remains unresolved. Unattended
weekly content preparation and owner-offline recurring brief delivery still
need live acceptance evidence.

### Application recovery and owner handoff · December 20

[The repeated Maya and Leo check](https://vercel.com/stylits-projects/aicafe-next/2WtmMdSGeS8YnNfuDjTaG2S9iDod)
started with no shared measurements. Real OpenAI sessions used the disposable
MCP adapter and PostgreSQL with 2,362 controlled orders. Maya requested
75 pages. One attempted write failed validation and another saved a waste
note. Neither saved the quantity. The application saved revision 1 of the
892-unit calculation over fourteen business dates, marked partial. The
reference in Leo's saved-arithmetic check matched that revision. He used
zero bulk calls and zero new provider reads. The final answer included the
quantity. The reference was visible in the tool trace. The two sessions were
deleted. This measures reuse with simulated sales, not production revenue.

[The isolated one-time review](https://vercel.com/stylits-projects/aicafe-next/6VSa53zfBKZUimbVs51SwzUFWHBE)
checked the original 63-unit observation, recorded reported implementation
and compared 60 with a minimum of 62 on the matching closed weekday.
Two idle settlements retained a single missed finding with no second read.
The same run timed out waiting for a separate periodic occurrence. Its
temporary session and employee were removed.

The repeatable application tests cover a standing delivery linked to a
receipt and signed closed measurement, a prior-period comparison with no
owner request, and retrieval from Work. Two different employee requests for
a review with the same visible decision and instant reuse the existing
assignment. The app does not guess a match from a restaurant, an instant or
similar words. A superseded or private reference is ineligible. The change
does not cancel previously created production routines.

The shift transport reproduces the provider trace with an explicit offset
and a missing fractional part. Both map to the original instants in UTC
milliseconds. Ambiguous timestamps fail validation. A resource HTTP 400 is
classified as a rejected request. No live staff records were accessed.
When a paired measurement has line prices and a known currency, the review
can show eligible checks and source line sales. Missing prices stay unknown.
These amounts alone establish neither incremental revenue nor profit.

[The periodic retry](https://vercel.com/stylits-projects/aicafe-next/HSgMbwtg6qhFWpkit1m2Snuau8TK)
waited for a completed native OpenAI automation invocation before settling
controlled, signed MCP history in its work session. The app compared the
77-unit result with 60 from the previous matching weekday. It fetched two
pages for the missing comparison. A repeated settlement stayed at two.
This exercised a real timer and app persistence with a controlled source
and injected history. It did not test autonomous selection of the source,
a production POS, a weekly social post or public delivery. The temporary
routine, employee and session were removed.

The shared-browser journey exercised the app and real Chromium with a local
shop and simulated sandbox provider. An owner used private control, returned
the page and, in the form the app had then, shared a separate verified fact. In a fresh employee session
the fact and reference were present, while the password, sign-in cookie,
site and screenshot were absent. Desktop and mobile also covered a failed
source, one private-start control and a confirmed team revision.

### December 20 · Saved calculations, delivery and review

An [isolated negative control](https://vercel.com/stylits-projects/aicafe-next/Fp5A8VmhrCpUcmiAZWcf2xC38k91)
withheld the two voluntary knowledge writers. The app captured a proposed
892 units over 14 business dates. Leo used the exact reference. His direct
order count was zero but live fingerprint verification fetched 31 pages.
This failed the no-repeat condition. Counting only direct tool calls hides
this cost.

A business-date query cannot reproduce a partial trading day at an earlier
cutoff. For application calculations in that situation the knowledge reader
returns the recorded arithmetic, the observed time, a false live-check flag
and the unavailable live comparison. Full-window live checks, explicit
fresh source queries, approvals and scheduled reviews remain separate.
A different account cannot verify the recorded inputs.

The [isolated expiry run](https://vercel.com/stylits-projects/aicafe-next/81ArQxsgm7CTiq3Eb6xfQeuTCyeK)
used a live one-time OpenAI automation and controlled source pages, owner
responses and social effects. The original decision expired before review.
The app found 60 against a minimum of 62, wrote a single missed finding,
and included it and the two uncovered hours in one owner brief. Replaying
idle kept the same finding. A peer could read the finding by revision.
The harness invoked the application settlement handler after observing
native delivery. This does not measure production webhook reliability.
One simulated publication survived two approvals. The simulated account
had one reply after seven minutes. No public post or business order was made.

The [repeat control](https://vercel.com/stylits-projects/aicafe-next/GXLsPf6grevRr2bfL1QLUuwA8iJX)
started with empty shared knowledge. Real Maya and Leo managed sessions
used a restricted function bridge, signed synthetic order pages and
disposable PostgreSQL. Voluntary save tools were absent. After Maya read
76 pages the app saved two distinct windows, including the requested
14-day partial period. Leo opened its exact revision 1 (trace digest
`4cd0a3c3f9ef`), verified the recorded calculation and answered 892.
Direct order calls, verification page reads and total provider page reads
were all zero for Leo. The trace identifies the revision. The final prose
did not name it. Idle replay retained two records. Both sessions were removed.

[Ordinary tools enabled](https://vercel.com/stylits-projects/aicafe-next/8F5R1n24jbRHJ1L6aGie4gWfLfwQ)
also passed. Maya made 95 page reads. One write failed validation and one
note persisted before settlement. The note contained no measurement. The
app saved 892 over 14 dates at revision 1 (trace digest `98baf08e7f5b`).
Leo recovered from a rejected combined version and recheck request, then
verified that exact calculation. He returned 892 with zero provider reads.
Replay kept five records. The test used the same isolated source boundary.

[After a late correction](https://vercel.com/stylits-projects/aicafe-next/DRN8beurFFSN7PUrStFxz3wBSaLx),
the review advanced to revision 2. One uncovered hour remained. A fresh
managed employee received the finding on open and refresh and reported
the 63 baseline, 62 target and 60 result with zero order reads. A separate
database regression showed that normal search incorrectly marked the
finding stale when the original plan expired. The dependency check now
retains the approved historical choice for result lineage. The expired
choice stays out of normal search. Changing the original source still
flags the result for recheck.

### PR #150 E6 · Explicit observation dates and target evaluation

The regression reproduces the Dec 18–24 samosa trial against Dec 3–16 as its
baseline. At 03:59 Pacific on Dec 25 the final trading day is still open.
At 04:00 and 09:00 the application can collect the same seven closed days.
With synthetic signed-source data it evaluates 96 paired units against a
target of 94. A comparable 178-unit, 14-day baseline can be expressed as
89 per seven days. The original café trace established only an eligible
check baseline, so historical attachment and incremental impact remain
unknown in that case. The test also covers a missed target, missing day,
late adoption, unknown implementation and qualified owner evidence.

Work can approve the period and record an adoption date separately from the
later report. The disposable PostgreSQL test exercises owner HTTP, scoped
MCP, a recorded native occurrence, duplicate delivery, historical expiry,
one Work result and peer access. Native Automations in OpenAI SDK 7.77.0
provide scheduling and occurrence state. The automation contract has no
café closeout, approved trial period or measurement comparison. These
remain in the existing application review and evidence records. This
regression uses controlled providers and does not verify a café’s sales.

A separate owner HTTP regression uses a closed POS observation whose metric
differs from the trial target. Work previously accepted and scheduled the
review at 03:59 when it fell back to the profile calendar. It now uses the
verified POS closeout, refuses 03:59 and accepts 04:00 once.

The approved trial can pin a signed observation as its measurement source.
That exact revision supplies the location and paired-item calculation. Its
sample is distinct from the historical comparison. A disposable owner HTTP
replay accepted the Dec 18–24 trial using a Dec 3–16 check-count baseline
and a separately verified Dec 17 paired sale. After the plan expired, the
recorded native occurrence produced 96 paired samosas across seven closed
days, 14 eligible checks, and USD 502.08 in recorded line sales. The target
of 94 was met. The brief still reported no historical paired comparison
and no verified incremental revenue or profit. Reload and repeated
settlement preserved one result revision and one brief entry. A second
employee's signed MCP reader opened the exact saved result. This uses
controlled orders and recorded native delivery.

### PR #150 · Exact inputs, missing days and retry evidence

Pinned versions now precede competing claims in the authorized reader and
working context. The application retains signed page provenance and records
separate fingerprints of the measured fields. An explicit check still
reads the authorized source. A changed page layout or unused field does
not by itself invalidate a new projected observation. Old observations
without these fingerprints keep their previous verification behavior.

A prior-period fill can reuse an unambiguous saved daily projection and
pull only the remaining dates. Disposable PostgreSQL verifies that filling
two dates with one saved date reads just the two pages for the missing date.
The result retains the exact saved input revision and replay reads no more.
When a recorded standing occurrence corrects a closed observation, its new
revision also receives the prior-period comparison. The disposable replay
keeps the earlier observation readable, fills only the missing comparison
day, and reads no more on repeated delivery. Before the change, the same
occurrence saved the correction but left the comparison missing.

The existing Gmail receipt also reserves identical outreach across plans
for the same sender scope, recipient, purpose date and approved content.
The application can reconcile a lost source-resume acknowledgement from
the matching native owner input. A retry of the same answer returns the
stored receipt. A different answer still needs its own handoff. The
regressions use disposable PostgreSQL and controlled provider effects.

When OpenAI records a failed delivery for the exact scheduled review,
the app records one inconclusive Work finding and includes it in the
owner brief. It can attribute the failure to the saved routine target even
if the invocation has no session ID. A skipped or unrelated occurrence
does not create a finding. The disposable replay
asserts that a failed delivery reads no provider pages and creates one
brief entry across repeated settlement.

A disposable supplier quote replay now connects the exact owner approval,
one simulated Gmail send with a lost acknowledgement, a later source
correction, and the recorded native automation invocation while the owner
is offline. The app matches the original Sent header, saves the delivery
receipt, and reports the changed basis without publishing a measurement.
The original approval remains pinned to its revision. Previously measured
findings still become stale when their inputs change.

The replay also interrupts the brief write. PostgreSQL rolls back the
finding with the brief, so retry can save both. The confirmed delivery
receipt survives and Gmail is never called to send again. The owner HTTP
endpoint returns one current brief after retry and redelivery. A second
employee reads the exact finding through signed MCP. OpenAI SDK 7.77.0
supplies the recorded automation state. It has no transaction for the
app's findings and owner briefs. This replay uses disposable PostgreSQL and
simulated providers, including recorded Managed Agents SDK responses.

If a finding or brief write loses a revision conflict, the existing idle
handler leaves the delivery pending for its normal retry. The same fixture
forces both conflicts, checks that neither publishes a finding, then
recovers one brief and the original receipt. Missing or revoked authority
still settles the notification without recording work.

The fixture sends a signed idle webhook through the app's existing HTTP
handler and lets the PostgreSQL queue hold the delivery. It advances only
the disposable queue's retry visibility to exercise retries immediately.
The worker leaves each interrupted write pending, acknowledges the
successful retry once, and ignores a duplicate webhook. Work and the
second employee's signed reader still return the exact recovered finding.

### PR #150 E7 · Toast retry status

The existing Toast client honors the provider's `Retry-After` response.
When all five allowed attempts returned 429 in the fixture, the client
used to wait after the final attempt and report a generic outage. It now
returns the final 429 and retry time through the existing MCP failure path.
The final cooldown stays with the same connection, a request during that
cooldown makes no provider call, and no page is emitted from the failed
reads. The reproduction uses simulated HTTP responses and an isolated clock.
The provider contract is documented in [Toast API rate limiting](https://doc.toasttab.com/doc/devguide/apiRateLimiting.html).

### PR #150 E5 · Gmail replies from filtered metadata

Gmail's existing thread lookup requests only `In-Reply-To` headers. In the
disposable receipt replay, the original Sent message appeared in the
thread with no matching header or payload. The app now still counts the
one direct incoming reply and preserves that count across repeated checks.
An outbound receipt lookup still requires the exact `Message-ID` header
on a Sent message. The existing endpoint reads metadata only. [Gmail thread get](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/get)

Repeated reviews can share one lesson across employees when an approved
decision has a scoped `repeats` relationship to a previous approved
decision and pins that decision's revision as an input. The measured scope
and target must still match. Separate reports for the same source dates
count as one period. Contradictory results within that period stay visible
as disputed, with both revisions retained. The unit regression covers two
employees, reworded proposals, a different café, and a disputed period.
