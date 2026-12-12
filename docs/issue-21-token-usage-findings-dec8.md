# Issue #21 — production token-usage investigation

## Dec 12, 2026 production measurement (supersedes the open questions below)

Read-only inventory of all 145 production sessions since Dec 2 through the native `sessions.list` / `sessions.turns.list` usage fields (temporary read-only preview probe, removed after use). One model: `gpt-6-luna`.

| Bucket | Sessions | Input tokens | of which cached | Output |
|---|---:|---:|---:|---:|
| Standing work ("Ongoing work") | 16 | 108.4M (60%) | 100.2M | 1.02M |
| Owner conversations | 81 | 55.6M | 51.3M | 0.53M |
| Colleague (peer) sessions | 18 | 6.8M | 6.1M | 0.09M |
| Acceptance/test sessions | 30 | 10.0M | 8.7M | 0.23M |
| **Total** | 145 | **180.8M** | **166.4M (92%)** | **1.87M** |

What one model step costs and what multiplies it:

- **Floor.** A fresh one-step answer (Luna, no tools) used **17,437 input tokens**, 0 cached. The 88 MCP tool definitions (171k characters) are not all sent eagerly; the floor is instructions plus the native tool surface.
- **Steps per turn.** Every step re-reads the whole session. Owner chats used 6–41 steps (168k–1.7M tokens). Standing-work turns used **45–115 steps** (0.7M–6.3M tokens each).
- **Context per step in standing work.** Every routine run and colleague message for an employee lands in one long-lived standing session, so each step re-reads prior runs: **35k–204k tokens per step**, until native compaction.
- **Page-by-page Toast reads.** The most expensive turn (Leo, 6.3M tokens, 115 steps) was a colleague message that made **73 `toast_orders_v2_ordersbulk` calls**, one model step per page.

Why programmatic tool calling did not absorb those loops: it is enabled by default on saved agents ([OpenAI PTC guide](https://developers.openai.com/api/docs/guides/tools-programmatic-tool-calling)), but the guide says to keep a tool direct when its return shape is not known in advance, and to return structured data with an output schema. None of the 71 generated Toast tools declared an output schema. **Change in this PR:** every live Toast read tool declares the MCP `outputSchema` of the envelope the server already returns (payload unchanged, `hasMore`, `nextPageQuery`, `nextPageToken`). No instruction, cap or custom router was added.

Open, not changed here: standing routines run in `existing_session`. OpenAI documents `new_session` for independent work and `existing_session` for follow-up that needs previous findings ([automations](https://developers.openai.com/api/docs/guides/agents-api/sessions/automations)). Recall now comes from memory, cafe knowledge and the auto-loaded working context, so a fresh session per independent run would start each run at the floor instead of 35k–204k per step. That changes owner-request, colleague-reply and pause lifecycles wired to the standing session and needs its own change and live test.

### After PR #104: what a work run actually re-read, and the change that follows

- PR #104 cut Leo's "this week vs last" from 2.11M input tokens (98 steps) to 0.50M (24 steps). Live runs showed no code-composed reads, so the outputSchema did not cause programmatic tool calling.
- Since 6am PT Dec 11, background work turns were 66% of input tokens (36.7M), and owner conversations 34%.
- Leo's 6.3M-token turn (Dec 11, 9:02am PT) came from his own 6:30 follow-up. He checked Toast cash 10 times for one $4 open check and a −$18.84 difference that only a drawer count can settle, ran about 30 Gmail/Drive searches for one tea cost, and ran 13 empty history searches. Luna's and Maya's messages were folded into that same run.
- His single standing session had reached 1.34M tokens of history: 87–89% old Toast results, and under 1% his own messages. Those conclusions were already saved to shared knowledge and his notes. Native compaction kept each step at 20–90k tokens, but what survived compaction was mostly old Toast data.

Change (one PR):

1. **A fresh work session after every finished run.** When a work session goes idle after a run, `renewStandingWork` creates the employee's next work session idle, with no turn. It moves the session's routines there with the native `automations.update` (`moveRoutine`), and moves the standing receipt to the new session. Each later routine run or colleague message then starts with only the working context loaded at session creation (shared knowledge, notes, role), not earlier runs. The finished session keeps its history and is retitled after what started it ("Standing responsibilities", "Request from Luna"), so each run is listed and readable on its own.
   - Why not the automation's native `new_session` target: the business MCP admits only sessions the app created, with a signed per-session scope and receipt, and loads the working context into instructions at creation. A provider-created session would have neither. Renewing through the existing receipt path keeps one authorization path, and the routine stays native.
2. **Toast results reach the model once.** Toast results now return text only. The structuredContent copy and outputSchema are removed, because the stored result kept `structuredContent: null` and only the text reached the model. (A tool-description line about a 65,000-character limit was added here and later withdrawn; see the correction below.)
3. **No recheck sweeps.** The standing routine wording and the successor start text no longer ask the agent to "identify unfinished responsibilities" and "verify previously completed effects". Anything only a person can settle is asked of the owner once and then rests with them. Moved standing routines carry the current wording.

### First fresh-session run (after PRs #105–#106)

- The handover works live. Leo's finished session handed over to a fresh idle session, and his routines moved. A used-up one-time follow-up stayed behind: OpenAI refuses to update it with a 409, which PR #106 handles.
- His first run in the fresh session still used 1.33M input tokens over 34 model steps.
- **Correction (superseded by the Dec 12 live tests below):** the page-shrinking change and the #105 description line were withdrawn, which remains right, but for a different reason than first given. Direct reads are cut; complete pages are read through generated code, which the agent already uses for totals.
- **A misleading tool error.** When a colleague message hit a busy lock, `message_coworker` answered "awaiting authorization". Leo read that as needing the owner and sent the owner a card instead of retrying. It now says the sender or colleague is mid-update and that resending with the same request ID is safe.

### Dec 12 live tests: what the model actually sees from a Toast page

Three live tests on Leo, Dec 12, settle the 65 KB question. Each was traced item by item with a read-only probe.

- **Direct reads are cut in the middle.** OpenAI keeps the first and last ~32,000 characters of an oversized MCP result and replaces the rest with a marker ("…999489 chars truncated…"). Oversized results are stored nested inside two more result envelopes, so every quote is escaped repeatedly and a ~200KB page becomes ~1M characters. Our server sends one envelope; small results (a restaurant, an empty refunds list) show one envelope. Asked for orders 41–50 of a 100-order page with code forbidden, Leo answered: "the output was truncated before orders 41–50." His earlier "100 orders, looked complete" answer was inferred from the first and last orders, not read.
- **Code reads are complete, and the agent already uses them.** Asked naturally for Dec 10 net sales, checks and average ticket, Leo read page 1 once directly (to see its shape), then read pages 1–3 together from generated code (Programmatic Tool Calling, on by default). The answer was exact and matched a second run: 244 orders, 243 paid checks, $2,696.42, $11.10. The turn used 147k input tokens. The same question with an explicit "read the pages in code" used 218k. So this is the earlier investigation's result, made precise: complete pages are read through code, not through direct calls.
- **No connector change for page size.** Shrinking pages would push every order through the model's context; code reading keeps raw orders out of it. Pagination stays the single native path. Dec 13: orders are ~10,000 characters each (a 50-order page is ~530,000), so large Toast results now say at their start that a direct read is partial ([pagination investigation](toast-live-pagination-investigation.md#dec-13-the-notice-moves-from-tool-descriptions-into-large-results)).
- **Leo's 1.33M run was detours, not pages.** 34 model steps: a colleague message to a mistyped employee ID failed with "This employee's grant is inactive" (now "No employee has this ID."), a busy lock answered "awaiting authorization" (fixed in #107), then four history searches, a routine list, a new recheck routine and an owner card. Each step re-reads the run's context (instructions, tools and earlier items).

### Dec 12: what a relayed question costs, and why

Direct questions to an employee now cost 120k–220k input tokens. Questions the owner routes through Luna to a colleague cost 650k–840k. Traced (Luna, "average ticket from Leo"):

- Turn 1 (370k): list colleagues, message Leo, a history search, then **create a routine to check whether Leo replied**.
- That recheck routine ran on its own session (285k): history and notes searches looking for the reply.
- Turn 2 (469k), started by Leo's reply arriving: delete the recheck routine, list routines (an 11k-character result), then answer.

Leo's reply already returns to Luna's session as a new message and starts her next turn, but `message_coworker` told only the replier where a reply goes, not the sender. Its description now also says the reply arrives in the sender's session and needs no scheduled check.

### Cards: why render_spec failed and present was the fallback (fixed on PR #104)

- Leo's standing session: the first `render_spec` card succeeded; every later one failed with the generic business-service error, and the agent fell back to `present` (15 of 17 `present` calls were in standing sessions).
- Root cause: the Agents API stores tool results as `{_meta: null, content, structuredContent: null}`. `CallToolResultSchema` rejects `_meta: null`, so the history replay that restores card state threw "Unrecognized native presentation result". The same parse in conversation history dropped `isError`, which is why the app reported 0 failed cards.
- Fix: one shared `nativeToolResult` reads null top-level fields as absent. Replaying Leo's real calls locally, every failed call now validates except one with genuinely bad input, which the tool explains how to fix. `present` is retired: new sessions list only `render_spec`, and old `present` cards still render.

### Toast pages: pagination works; saved copies of large pages are shortened

- Pages advance (1, 2, 3 seen), so the earlier pagination fix holds.
- Large results (menus, ordersBulk at 100 orders, about 200KB of Toast data) have their saved copy shortened to about 65,535 characters, with `structuredContent` null. Direct reads show the model the same cut copy; reads from generated code get the full page (see the Dec 12 live tests above). The agent re-reads the same day and page (Dec 4 about 8 times), and that re-reading is a repeat-cost loop whose cause is not established.
- Our result carries the Toast data twice (text plus structuredContent), so a 200KB page becomes about 406KB.
- Some calls failed because `page` and `pageSize` were sent as strings.
- Next step: after the outputSchema change is live, re-run a week-of-orders question and inspect stored results before changing result size or page size.

### Compaction and session growth

- The Agents API compacts history automatically as context fills. It exposes no threshold and no manual trigger. Automations offer `new_session` for independent work, and that is the native way to stop standing routines re-reading 35k–200k tokens per step.

## Dec 8, 2026 investigation

**Status: implementation in PR #53; exact-head CI, independent review and production token measurement remain open.** This report began as an evidence checkpoint. The implementation below is on the PR branch only; it is not merged, and no production saving is claimed until the same read-only inventory question is measured after merge.

## Implementation now on PR #53

The following minimum runtime changes are now present on the PR branch:

- **Instruction safety after #51:** retain main’s complete employee responsibility and presentation instruction override unchanged. OpenAI documents that provided session fields override saved fields; default harness instructions are not the saved employee instructions. The former presentation-only override could lose role, objectives and #51’s authorization/follow-through guidance. No duplicate effective model context has been proven. Measure the actual session readback and trace before changing instruction delivery.
- **Toast operation discovery:** the model-facing `toast_operations` catalogue result and generic `toast_read` arbitrary endpoint selector are removed. The business MCP server publishes fixed, read-only Toast operation tools, and the Agents API uses native MCP discovery to load the relevant capability rather than injecting the 26,820-byte operation catalogue as a tool result. The connector retains the existing location, grant, provider request, pagination and complete-payload boundaries.
- **Menu-item detail reads:** the fixed `config/v2/menuItems` tool preserves complete provider records and pagination. No custom instruction tells the model to skip detail reads; whether the 17 historical detail reads were necessary remains unproven until the request trace shows the required fields, duplicate GUIDs and result dependencies.
- **Existing function discovery:** the configured `prompt_user`, `preview_widget` and document-draft function definitions use native deferred loading and native `tool_search`; MCP discovery is separate and native. The historical production readback showing an eager 40,483-byte `prompt_user` definition must still be reconciled against the exact incident session's tool readback.
- **Unchanged native state/cost controls:** the app continues using Agents API saved agents, sessions and new-message events; prompt caching remains configured at its existing 12-hour setting; native compaction remains provider-owned. No Responses API `previous_response_id`, transcript replay, custom cache, custom compactor, custom tool router, arbitrary token cap, or new history store was added. Private notes, shared memory and confidentiality boundaries were not changed.
- **PTC remains unclaimed:** native PTC remains available, but the prior inventory probes (including the 22-direct-call run) did not select it. No generic PTC coaching or custom executor was added. A bounded native MCP PTC test on the new fixed-tool surface and a real `exec`/program item are still required before claiming that PTC reduces this flow.

**Measurement status:** the primary inventory root reports 337,117 logical tokens, including 252,731 cached input tokens. Do not subtract cached input from that reported logical total to infer uncached input: the exact per-request input, output and reasoning split is unavailable. A separate Leo hosted standing-work root reported 1,246,522 logical tokens, including 1,123,692 cached input, with 58 Toast reads and 32 exact repeated argument sets across saved function/MCP calls. It is a different root and must not be added to or attributed to the inventory turn. No post-change production measurement exists.

## Executive finding

The Dec 7 production inventory turn used **337,117 reported logical tokens**, including **252,731 cached input tokens**. Cached input is part of input usage, not a separate add-on; it is not a final billing total, and the exact uncached-input/output/reasoning split is still unavailable.

A separate telemetry audit on a Leo hosted standing-work root (not the inventory session) reported **1,246,522 logical tokens**, including **1,123,692 cached input**, **26 native chat spans**, **76 tool spans**, **58 `toast_read` calls**, approximately **2,781,613 recorded serialized Toast output bytes**, **32 exact repeated argument sets across saved function/MCP calls**, and one failed call. It reported six Skills and `multi_agent=false` at readback. The audit comment does not include this root's session ID, root turn or time window. Serialized output bytes do not prove that every byte entered model context; repeated argument sets are not automatically redundant and may reflect pagination, freshness or dependencies.

The available production evidence points to **tool-result/context amplification** as the leading explanation: the model received a 26,820-byte Toast operation catalogue and a 65,539-byte menu-item response, then issued many individual menu-item detail reads and attempted an unsupported `menus/v3/menus` operation. This can cause successive model generations to reprocess prior tool results. The evidence does not yet quantify the contribution of each generation or prove that every detail read was unnecessary.

This is not presently attributable to subagents, custom transcript replay, or missing prompt caching:

- The primary inventory session was configured with `multi_agent.enabled=false`; the separate Leo root was also `multi_agent=false` at readback. These records do not show subagent fan-out as the cause of either root.
- AI Cafe creates and continues an OpenAI Agents API session and submits native session events. The app does not rebuild and resend the full transcript on every follow-up.
- Prompt caching was already active; the primary inventory root reported 252,731 cached input tokens and the separate Leo root reported 1,123,692. The uncached-input/output/reasoning split is unknown without request-level records. Cached input remains logical input usage; caching lowers processing price only for eligible reused prefixes.
- Agents API owns session context and automatic compaction. Its compaction threshold is not an application configuration knob; do not add a custom compactor or use Responses API `previous_response_id` as a second state mechanism for an existing Agents session.

## Production incident identifiers

### Primary inventory question

- Run: `R13851e43e3`
- OpenAI session: `sess_0c7f3d96e83606e5806b17474f5ec8819a9eb7a75fee469736`
- Root turn: `turn_0c7f3d96e83606e5806b174752eab0819ab0158ade15e72921`
- Model: `gpt-6-luna`
- Environment: production-connected diagnostic preview; actual Toast was read-only
- UTC window: **2026-12-07 23:54:44–23:57:24**
- Pacific window: **2026-12-07 15:54:44–15:57:24**
- Turn completion recorded at **2026-12-07 23:56:25.669 UTC**
- Reported usage: **337,117 logical tokens**, including **252,731 cached input tokens**
- Vercel run: https://vercel.com/stylits-projects/aicafe-next/G9Wb5eLBCFT9pbAz6BXE2TQM84dU
- Independent trace audit: https://vercel.com/stylits-projects/aicafe-next/3iRJpTUnp7PqAe5BA84pJTJNiW3V
- Exact user question:
  > I want to improve the café's sales opportunities without changing anything in Toast. Review our actual menu availability and current stock records, distinguish unavailable items from mere absence of data, then recommend the most useful next action. Use relevant existing evidence and ask a colleague only if it genuinely helps. Present the finding in a clear form I can use in this conversation. Do not change prices, inventory or menu, buy anything or contact anyone. No need to analyze all historical orders.
- The native turn completed at 23:56:25.669 UTC after the 75-second observation window. The separate private-note turn used 52,710 logical tokens; together the two known turns totalled 389,827. The acceptance harness stopped fresh_recall because its combined-usage guard was 350,000. The Vercel run recorded fullBrowserAcceptance=false and cleanup success; the build failed with bounded_fanout_or_usage / acceptance_interrupted. This is a harness budget stop after the two known turns, not evidence that the primary native turn was rejected.

### Comparison: individual preference/private-note operation

- OpenAI session: `sess_05bd08728fe1cc84806b1747a395b4819894f821f5370183cf`
- Root turn: `turn_05bd08728fe1cc84806b1747a8c30881989d5f9f706ad7373b`
- Reported usage: **52,710 logical tokens**, including **50,091 cached input tokens**
- This is a useful contrast for the same acceptance run, not a matched task or a causal control.

### Separate Leo hosted standing-work root (not the primary inventory turn)

- Historical audit comment: https://github.com/killbill2792/aicafe-next/issues/21#issuecomment-7501500878
- Reported root usage: **1,246,522 logical tokens**, including **1,123,692 cached input**; **26 native chat spans**; **76 tool spans**; **58 toast_read calls**; approximately **2,781,613 recorded serialized Toast output bytes**; **32 exact repeated argument sets across saved function/MCP calls**; one failed call.
- Six Skills were present and multi_agent=false at readback.
- The comment and its public audit page do not publish the session ID, root turn, exact UTC window or req IDs. Those must come from the CTO's Platform trace export.
- The recorded serialized output bytes are not proof that every byte entered model context or was billed. The 32 exact argument matches are not proof of 32 unnecessary reads; compare operation, pagination token, result revision, parent generation and freshness before removing any call.

The OpenAI `req_...` request IDs are **not present in the Vercel logs** retrieved for these runs. The session and turn IDs above are the reliable lookup keys for the Platform Logs → Agents trace export.

## Synthetic native selection probes (not production savings)

All probes used the same synthetic inventory question, model, synthetic fixture sizes and read-only tool semantics. They are useful for observing tool selection, but **none selected PTC**, so their token differences are not a PTC A/B result:

| Probe | Logical tokens | Cached input | Observed route |
|---|---:|---:|---|
| PTC available, no routing guidance | 103,625 | 80,340 | Direct function calls; 17 item-detail reads; no `exec` span |
| PTC disabled | 64,587 | 50,448 | Direct function calls; 16 item-detail reads; no `exec` span |
| PTC available, generic data-join guidance | 86,604 | 63,349 | Direct function calls; 17 item-detail reads; no `exec` span |

The tool sequence differed between runs, including one extra detail read in the PTC-enabled run. The numbers therefore show run-to-run variation, not that disabling PTC saves tokens. A short follow-up in the first native session used 21,430 logical tokens (20,665 cached) with no further tools, demonstrating that native session history carries prior context into later turns; it is not application transcript replay.

A fourth probe used the same synthetic inventory question and added generic guidance to use PTC for predictable multi-result joins. It used `environment: none` (which OpenAI documents as supported for Agents API PTC) and included `programmatic_tool_calling` in the session tools. It still made 22 direct function calls (operation discovery plus 21 reads) and had no `exec` span or program item. The saved turn items contained 4 messages, 9 reasoning items, 22 function calls and 22 function-call outputs; the trace endpoint returned 200 with no spans, and no `command_execution` item was present. The answer correctly distinguished 7 out-of-stock, 6 in-stock and 3 missing-row items. The tool outputs were function-tool stand-ins, not the production MCP server. Its turn usage was `null` when the diagnostic script deleted the session, so no token count is available; this was a cleanup mistake and must not be interpreted as zero usage.

The successful separate PTC test in `docs/toast-live-pagination-investigation.md` used the actual native MCP boundary for a different multi-page data task. The next test should use the same MCP tool path as production and a bounded, explicit PTC stage, preserve the session until usage settles, and verify an `exec` span. Do not infer PTC model support or production benefit from the function-tool stand-in probes.

## What the production trace establishes

From PR #47's production-connected acceptance and its independent read-only audit:

- The Toast operation-discovery result was **26,820 bytes**.
- The `config/v2/menuItems` result was **65,539 bytes**.
- The model then made many `config/v2/menuItems/{guid}` detail reads (the audit recorded 17 in the synthetic trace reconstruction), including at least one repeated detail read.
- It attempted `menus/v3/menus`, which failed.
- It also read menu-level availability, menus, and `stock/v1/inventory`.
- The original production run's observation window expired at 75 seconds, but the native turn completed afterward. A response/answer quality and complete pagination certification were not established by that observation alone.

The 17 detail reads and failure evidence are from the independent diagnostic reconstruction associated with the primary inventory incident; do not present that reconstruction as a per-generation token ledger for the original production turn. The 58 toast_read calls and 32 repeated argument sets belong to the separate Leo root above, not the 337,117-token inventory turn. Exact OpenAI request/trace records are required to tie each call and result to each generation. The synthetic fixture used in the new PTC route probe deliberately omitted item active-state fields from the list, so its 16 detail reads were required by that fixture and are not evidence that the production reads were redundant.

## Per-cause assessment

| Candidate | Current evidence | Status |
|---|---|---|
| Oversized instructions | Existing instruction payload needs exact byte/token measurement on the incident session. No evidence yet that it dominates 337k. | Open |
| Tool schemas | Historical Dec 1 audit measured a 40,483-byte eager `prompt_user` schema in sampled sessions. However, the production app code at both the incident base commit `2e7828333dc3a19fe039ee807bac9afdbee47e10` and current main `f98503e21912b327f6f7a880dff986423c745311` already configures `prompt_user` with `defer_loading:true`. New sessions also receive native `tool_search`. The older audit finding must not be assumed to apply to this specific incident; verify the exact session's saved tool readback and each generation's discovered tools. | Discrepancy to resolve |
| History replay | New sessions use `sessions.create`; follow-ups use native session input events. No custom transcript replay path was found in the main request flow. Native session history remains in context. | App replay not evidenced |
| Repeated reads / large tool results | Primary inventory root: large catalogue/menu-item results, multiple detail reads and a failed endpoint. Separate Leo root: 58 toast_read calls, 32 exact repeated arguments across saved function/MCP calls, ~2.78 MB recorded serialized output and one failed call. The latter root's session/turn/time identifiers and per-generation attribution are missing; repeats may be required by pagination/freshness/dependencies. | Platform trace required |
| Subagents | Primary inventory session had `multi_agent.enabled=false`; separate Leo root was `multi_agent=false` at readback. #48 retired default subagent behavior. | No evidence of subagent fan-out in these roots |
| Prompt caching | Already active; 252,731 cached input tokens on the primary inventory root and 1,123,692 on the separate Leo root. Uncached input/output/reasoning split requires per-request records. | Already active; measure cost and logical usage separately |
| Compaction | Agents API manages compaction automatically; no app-owned compaction path or threshold exists here. | Native behavior |
| Native Programmatic Tool Calling (PTC) | Agents API PTC is enabled by default and official documentation explicitly supports it with `environment.type: none`. The initial probes and the explicit-routing probe all used this supported environment and had PTC available; none produced an `exec` span or program item. The latest explicit-routing probe made 22 direct function calls (operation discovery plus 21 reads), including 16 detail reads because the synthetic menu list omitted active-state fields. Its answer correctly separated 7 out-of-stock, 6 in-stock and 3 unknown items. Usage was still `null` when the script deleted the session, so no token comparison is available for that run. This proves PTC was not selected in that test, not that the capability is unavailable. The existing `docs/toast-live-pagination-investigation.md` documents a successful native PTC exercise over the production connector's native MCP boundary using synthetic multi-page Toast-like data (300 orders, complete page-tail checks). Its Dec 7 Vercel trace for session `sess_0f7ab34e7489a990806b16c84a58b8819b8a537ab35bcbf227` records model `gpt-6-luna`, tools `mcp` and `programmatic_tool_calling`, and one `command_execution` item; the follow-up corrected acceptance build passed. Thus the model and MCP+PTC route have worked for a different data task. The new inventory probe used native function-tool stand-ins rather than the production MCP server, so it does not settle why the exact inventory turn did not use PTC. | Exact inventory PTC routing and MCP/model support still require trace evidence |

## Repository-wide native PTC / session-state pattern inventory

The source search found no application-owned PTC executor, transcript compactor, or second agent tool router to remove. The relevant existing files/functions are:

| File | Relevant function or pattern | Finding |
|---|---|---|
| `src/ai/managed-agents.ts` | `withNativeDiscovery`, `sessionTools`, `createSession`, `steer`, `ensureSessionModel` | Native `tool_search` for deferred functions, native session create/input events, native session tool/model reconciliation; no custom PTC loop or transcript replay. PTC is not explicitly disabled. |
| `src/ai/managed-agents.test.ts` | session creation test | Explicitly asserts the configured agent tools do not include `programmatic_tool_calling: enabled:false`. |
| `src/application/workforce.ts` | `employeeInstructions`, `responsibility`, `requestedSession`, `createConversation`, `promptUserTool` configuration | Preserve #51’s full role/owner objectives and presentation guidance in the native session override. Native session continuation; `prompt_user` remains deferred. No mandatory PTC route. |
| `src/integration/business-mcp.ts` | `toast_locations`, generated per-operation Toast tool registration | Publishes 74 fixed read-only Toast operation tools through the existing MCP server; the model-facing `toast_operations` catalogue and generic `toast_read` selector are removed. The internal read dispatcher is only called with a server-bound operation, not a model-supplied endpoint. |
| `src/integration/pos/toast/live-read.server.ts` | provider read operation and payload preservation | Existing connector reads provider data; no model-side custom PTC executor. |
| `skills/workforce/cafe-experiential-learning/SKILL.md` | native capability guidance | Explicitly says native PTC is available but no prescribed tool sequence or mandatory PTC is necessary. |
| `docs/native-workforce-capability-audit-dec6.md` | architecture decision | Generic instructions that prescribed tool routes and PTC were intentionally removed; no mandatory PTC, custom tool selector or quota. |
| `docs/toast-live-pagination-investigation.md` | native MCP/PTC acceptance | Successful native PTC with the existing Toast MCP boundary and synthetic multi-page results. |
| `docs/managed-workforce.md`, `docs/assistant-ui-capabilities.md` | architecture docs | Describe native PTC as an upstream capability, not an app-owned workflow. |
| `src/application/conversations.ts`, `src/application/conversation-contract.ts`, `src/presentation/managed-conversation-adapter.ts`, `src/presentation/hosted-computer.tsx` | native `command_execution` event/item projection | These are UI/event projections for native terminal activity, not a duplicate PTC execution engine. |
| `src/business/business-records.test.ts`, `src/ai/managed-agents.test.ts` | Native state and authorization regression | Preserve #51’s approval and instruction tests; add a native continuation test verifying only new messages are submitted. Do not assert a presentation-only session override. |
| `src/integration/business-mcp.test.ts`, `src/integration/pos/toast/live-read.test.ts`, `tests/business-intelligence/evidence.test.mjs` | fixed MCP surface and integrated read-only evidence | Verify old model-facing tools are absent, fixed read tools preserve authorization and pagination, and the existing MCP path returns synthetic provider evidence. |
| `src/integration/pos/toast/configArchive.server.ts` | `TOAST_READ_ENDPOINTS` configuration subset | Retains a separate archival configuration read path; it is not a model-facing generic selector. |
| `dev/verification/owner-app.spec.cjs` | native on-demand hosted handoff screenshot | Waits for the final parent acknowledgement and idle composer before capturing the parent-completed screenshot. |

**Historical reason to preserve:** the Dec 6 architecture audit found that generic workforce instructions repeated specific tool routes, profile lookup, PTC and subagent method advice despite native defaults. Those prescriptions were deliberately removed in favor of professional outcomes, confidentiality and authorization. Do not re-add a global mandatory PTC instruction as a quick token fix. The exact inventory task must first be shown to have a bounded predictable stage and a real PTC execution span, or the platform trace must identify another cause.

## Relevant prior decisions — preserve them

- **PR #47** is the production evidence owner for this incident. Its Dec 7 run used actual Toast read-only, native managed sessions, six mounted Skills and subagents disabled. It also recorded the separate private-note comparison. The report explicitly says the 337,117 figure is logical usage, not a final bill, and the answer/pagination outcome was not fully certified.
- **PR #48** merged as `ff7495e461b59948141e574a10d2f12f2cbb81ad`. It disables default subagents and removes forced subagent coaching. It intentionally preserves private notes, native memory/history, shared confidentiality guidance, employee assignment/result handling and the authorization boundary. Do not undo it or use it as the token fix.
- **PR #51** is merged at `d567bacddbde0b226bc87f400df80e5439ff0569`. Preserve its exact employee objectives, standing reminder, removal of unrestricted automation grants, and native `manage_routine` required-action authorization. #53 does not own those changes.
- **PR #49** merged after the incident to main. It owns native conversation continuity and UI lifecycle changes, not this token incident. Rebase from current main; do not reimplement its UI work.
- **Existing Toast connector research** in `docs/toast-live-pagination-investigation.md` preserves full provider records, authentic pagination semantics, and the existing read-only security boundary. It specifically rejects arbitrary truncation, payload caps, a second runtime and an agent-side pagination loop. The native trace audit found the saved large MCP result as text content with `structuredContent:null`, so there is no evidence that structured and text payloads were both charged as duplicate copies. Do not remove structured-content compatibility or truncate provider data without new evidence.

## Native OpenAI capability conclusions

1. **Agents API Sessions** is already the correct stateful interface. Use its session events, turn items and provider-owned history. Do not add a parallel app transcript store/replay mechanism.
2. **Prompt caching** is active. Preserve stable instruction/tool prefixes; compare cached and uncached input separately. Cached input is still included in input usage. OpenAI's guide confirms that a cache hit reuses a matching prefix and that Agents API uses the same prompt-caching behavior as Responses API.
3. **Compaction** is native and automatic in Agents API. The harness compacts history as context fills; the threshold is not exposed as a tuning option. Do not create a custom compaction algorithm.
4. **Tool search + deferred function loading** is supported in Agents API. The current app already uses it for `prompt_user`, `preview_widget`, `document_draft` and `run_hosted_task`. MCP discovery is also native. Verify actual per-session provider readback rather than changing code based on stale historical configuration.
5. **PTC** is native to the Agents API, enabled by default, and works in conversation-only `environment.type: none` sessions. It gives the agent an `exec` tool and makes existing tools available inside generated JavaScript. It is not automatically guaranteed to be selected just because it is enabled. OpenAI's guide says generic instructions such as “use PTC efficiently” do not identify the intended workflow boundary; the route guidance must name a bounded stage, eligible tools, reduced result shape and stop condition. In the Dec 8 synthetic inventory probe, PTC was present and generically recommended, but the model still used 22 direct function calls and produced no `exec` span. That probe used function-tool stand-ins rather than the production MCP server, and its usage was `null` at cleanup. A separate existing native MCP test proves `gpt-6-luna` can use PTC for a different multi-page Toast task. Do not add a global mandatory PTC instruction: the Dec 6 architecture audit intentionally removed method prescriptions. Test a narrowly defined, evidence-backed stage on the real MCP route before changing instructions.
6. **MCP `allowed_tools`** is a native Agents API option that restricts which tools the agent can discover and call from a server. The current AICAFE MCP connection does not set it, so there is no explicit per-session allowlist. This can be useful when a session's safe tool scope is known, but it cannot filter records inside the `toast_operations` result; the 26,820-byte catalogue is tool output, not a tool schema. A global Toast-only allowlist would also remove private-note, memory, routine, widget and other employee capabilities. Do not add a fixed allowlist until a safe per-session scope is proven. `tool_search` plus `defer_loading:true` defers native function definitions; it does not defer MCP tools. MCP has its own native discovery and `allowed_tools` controls its exposure.
7. **`previous_response_id` and `allowed_callers`** are Responses API request patterns, not reasons to replace the existing Agents API session model. Agents API Sessions preserve the conversation and continue with session input events; its PTC is enabled by default and its own MCP config exposes `allowed_tools`. Do not mix state models or rewrite the application around Responses without a measured upstream gap.

Official references:
- https://developers.openai.com/api/docs/guides/agents-api/sessions
- https://developers.openai.com/api/docs/guides/agents-api/tools/mcp
- https://developers.openai.com/api/docs/guides/agents-api/observability
- https://developers.openai.com/api/docs/guides/agents-api/tracing
- https://developers.openai.com/api/docs/guides/tools-tool-search
- https://developers.openai.com/api/docs/guides/tools-programmatic-tool-calling
- https://developers.openai.com/api/docs/guides/prompt-caching

## Exact Platform export requested from the CTO

For the primary inventory session and the separate Leo standing-work root, please provide:

1. **Every `req_...` generation/request ID** belonging to the root turn, in timestamp order. Include all generations, not just the final response.
2. Per request: input, cached input, uncached input, output, reasoning tokens, model, finish/status and latency.
3. Native trace ID and all span IDs/names/timestamps, including every `chat gpt-6-luna`, tool-search, `exec`/PTC and MCP span.
4. Ordered tool calls with safe arguments, output/result byte sizes, error/retry status and the parent generation/request ID. Redact actual menu/business payloads.
5. The effective session configuration at turn start: instruction bytes/token count, tool names and schemas (including `defer_loading` readback), discovered tool definitions, model/reasoning settings, environment/Skills, and native memory/history attachments.
6. Any compaction event and the context/token counts immediately before and after it.
7. The private-note comparison per-request export if available; its session and root turn IDs are included above.
8. For the separate Leo root: session ID, root turn ID, exact UTC window and root task prompt. The published audit comment does not include these lookup keys.

Do not send API keys, secrets, full customer data, payroll or unrestricted Toast payloads. Request IDs and the sanitized trace are sufficient.

## Next acceptance gate

Before merge and production acceptance:

1. Reconcile the primary incident's effective session configuration against current source, especially the historical `defer_loading:false` observation versus current deferred function definitions. Use the exact session/turn IDs and Platform request export below; do not infer production behavior from source alone.
2. Attribute the primary 337,117-token inventory root across every generation, distinguishing cached prefix, uncached instructions/tool schemas, native history, newly appended results and output/reasoning. Separately obtain the Leo root's missing session/turn/time IDs and attribute its 58 Toast calls, 32 exact repeated arguments, 2,781,613 serialized output bytes and failed call. Do not combine the roots or assume repeated arguments are unnecessary without comparing operation, pagination token, result revision, parent generation and freshness.
3. Native upstream controls already establish Agents API session continuity, automatic compaction, prompt caching, deferred function discovery and native MCP discovery; the separate native MCP/PTC control succeeded on a different multi-page task. #53 adds no PTC executor or routing instructions. The post-merge Platform trace must confirm that the new fixed MCP surface is natively discovered and show which definitions were loaded; do not create Vercel preview loops or claim PTC savings without a real `exec`/program item.
4. Search the whole codebase and exact PR diff for every old catalogue/selector call, duplicate instruction assembly, eager configured function definition, transcript replay, repeated reads and redundant custom execution path. Record every file/function and prove the remaining old-path list is empty. Keep historical docs as evidence, not executable paths.
5. Request Codex review on the exact final head only after that replacement inventory is empty; resolve findings and rerun checks. All CI must be green on the exact head. Do not treat the shared `Raw verification` step name as proof of one shared failure: inspect the actual failing assertion for each run.
6. After merge, run the same real read-only inventory question in production against equivalent source state. Capture all per-generation request IDs, logical/cached/uncached input, output/reasoning, request count, tool sequence, result bytes, latency and answer quality. Compare with the 337,117-token baseline; do not compare a synthetic probe to production or call it a saving. If production fails, open a follow-up PR with sanitized evidence.
7. The private-note session is a comparison only, not a matched inventory control. Preserve its confidentiality boundaries; request its complete session/turn export separately if token attribution is needed.

No production secret, key, alias, merchant data, database record or application setting has been changed by this PR branch. The reconciled #53 branch preserves #51’s instructions and routine authorization; it retains the fixed read-only Toast MCP tool surface for evaluation, native continuation regression and completed screenshot wait. The former presentation-only instruction change is retired pending provider evidence. No post-merge production token-saving measurement exists yet.

## Dec 8 reconciliation with merged #51

- Base: `d567bacddbde0b226bc87f400df80e5439ff0569`; previous #53 head: `d19c65391c771a2342e4ac47cb09470baeec8bf3`. The earlier instruction-delivery hypothesis was unsafe: [OpenAI configuration](https://developers.openai.com/api/docs/guides/agents-api/configuration) and [session creation](https://developers.openai.com/api/reference/resources/beta/subresources/agents/subresources/sessions/methods/create) describe supplied session fields as overrides. The reference's default base instructions refer to the managed harness, not an additional copy of saved employee instructions. Preserve the full #51 instruction and native automation authorization paths; do not claim token savings from removing a duplicate request field. Existing sessions retain their configuration; #51's historical cutover gate remains.
- Re-evaluate whether the custom Toast operation registry is necessary. Prefer a suitable official provider MCP or maintained OpenAPI-to-MCP adapter using Toast’s official specifications, with proven read-only scope, location/employee authorization, credential rotation, native pagination and complete payload parity. Do not remove the currently working connector until these are verified. The 74 fixed registrations remain a candidate, not a final native-only architecture or proven token reduction.
- Exact-head CI, architecture inventory, independent review, real MCP/PTC acceptance and the original question's per-generation trace remain release gates. No local test or production execution was performed during this reconciliation.

## Dec 8 maintained connector comparison and review correction

Exact rebased baseline `fb65efea947152275581f6a26712bb363514b6bc` passed all seven [development verification jobs](https://github.com/killbill2792/aicafe-next/actions/runs/48180863707), including desktop/mobile owner journeys, platform compatibility and integrated toolkit. [P1](https://github.com/killbill2792/aicafe-next/pull/53#discussion_r4848964925) requires concrete maintained-connector evidence; [P2](https://github.com/killbill2792/aicafe-next/pull/53#discussion_r4848964935) identifies the duplicate historical acknowledgement locator. Neither previous green CI nor source review alone proves live token savings.

### Exact maintained alternatives

| Candidate inspected | Actual finding | Disposition |
| --- | --- | --- |
| [Toast official configuration OpenAPI 2.5.0](https://doc.toasttab.com/openapi/configuration/overview/) and [API reference](https://doc.toasttab.com/openapi/) | Official downloadable specifications exist (configuration YAML at https://doc.toasttab.com/toast-api-specifications/toast-config-api.yaml). No Toast-owned remote MCP endpoint was located in official developer docs; absence in public docs is not proof no private service exists. The local connector-only host cannot resolve the spec host or npm registry; downloading the exact YAML failed. | Prefer authoritative spec-driven generation once the spec bytes and compiler are available; no invented spec or new provider credential. |
| [FastMCP v4.28.2](https://github.com/punkpeye/fastmcp/blob/v4.28.2/src/openapi/requestBuilder.ts) ([converter](https://github.com/punkpeye/fastmcp/blob/v4.28.2/src/openapi/fromOpenAPI.ts)) | `ExecuteRequestResult` contains only `json` and `text` (requestBuilder blob `5696d7c3bbf4d654976c245c00e3aadaef952916`); success projection reads Content-Type, not Toast continuation headers. `fromOpenAPI` expects a FastMCP server, not the existing native SDK McpServer, and `resolveToolResult` returns body/structured content without the headers (blob `bb15b7dcc1f00892ba007af8553351cf7a3aed68`). The source-level Node 22.16.0 reproduction below loses both continuation types. A custom fetch/envelope could bridge that gap, but would still need the existing per-call credential/location fences; default replacement is not parity. | Do not install a second server or replace secured transport with this default. |
| [mcp-from-openapi v2.11.0](https://github.com/agentfront/mcp-from-openapi/blob/v2.11.0/package.json) (blob `dc93178919179d54bf5882a68ea6d7e3b405b006`), v2.9.2 and v2.8.0 | Each examined manifest requires Node >=22.19.0, while [the existing CI](https://github.com/killbill2792/aicafe-next/blob/d567bacddbde0b226bc87f400df80e5439ff0569/.github/workflows/development-verification.yml) and local host pin 22.16.0. The compiler generates schema/mappers and builds HTTP requests, not AI Cafe credential revocation, employee release fencing or Toast response continuation. Its SDK example uses SDK v2; we have @modelcontextprotocol/sdk 1.32.2 and zod 4.6.7. | Strong candidate for isolated build-time generation or separately approved compatible platform upgrade; do not claim it is unusable in all environments. Exact installed package/spec parity is not established. |
| [mcp-from-openapi v2.7.0](https://github.com/agentfront/mcp-from-openapi/blob/v2.7.0/package.json) (also examined 2.4.0 and 2.5.0) | Compatible Node engine >=20, but [CVE-2026-115751 / GHSA-wfcf-h98w-gp9m](https://github.com/advisories/GHSA-wfcf-h98w-gp9m) affects 2.2.0 through versions before 2.9.0; earlier [GHSA-65h7-9wrw-629c](https://github.com/advisories/GHSA-65h7-9wrw-629c) also affects 2.3–<2.5. | Do not introduce a known affected version simply to satisfy the current Node pin. Do not fetch untrusted specs from production. |
| [Truto Toast MCP](https://truto.one/integrations/detail/toast) | Advertises existing Toast integration, scoped methods/locations, managed credentials and normalized pagination. New third-party account/credential authority; no authorized linked account, raw payload/opaque continuation parity, or in-flight employee revocation proof here. | No credential transfer, new service, cost or production account changes. Evaluate only with owner-approved service access if useful. |

**Reproducible failed default transport contract (source-level, not installed package):** Fetch pinned FastMCP `requestBuilder.ts` at the above tag. Extract the response-success projection starting at `const text = await response.text()` through its final `return { text }` (only substitute a built-in Error for unused UserError error branch). Execute under Node 22.16.0 with three synthetic HTTP 200 JSON responses with identical array body and respectively (1) no continuation, (2) `Toast-Next-Page-Token: opaque-page-token`, (3) `Link: <https://toast-api.example.test/orders/v2/ordersBulk?page=2&pageSize=100>; rel="next"`. Assert full body remains intact, and compare JSON-serialized projected results. Observed locally: `{"identicalWithOrWithoutNativeContinuation":true,"resultKeys":["json","text"],"bodyPreserved":true}`. This is a deterministic source-excerpt reproduction, not a full installed-package/server test or a claim custom fetch could never fix it. Toast [requires its page-token header](https://doc.toasttab.com/openapi/configuration/operation/menuItemsGet/) and [ordersBulk Link continuation](https://doc.toasttab.com/doc/devguide/apiResponseDataPagination.html); identical projected terminal/nonterminal results fail the necessary contract. The old AI Cafe connector already handles both, so reuse that boundary rather than introduce a parallel transport or reimplement upstream discovery.

**Existing connector evidence on exact baseline:** `src/integration/business-mcp.test.ts` uses official SDK MCP HTTP and synthetic Toast/Supabase fixtures. Wrong restaurant and recorded denied family yield errors before any vendor request; expired bearer refreshes through existing client; credential rotation mid-read denies the stale result and a fresh read succeeds; disconnect denies further results. Two full 100-record bulk pages keep complete nonsecret provider payload, the original Link continuation and terminal absence, and two menu pages preserve exact opaque token encoding. `src/business/business-records.test.ts` exercises in-flight employee/owner grant revocation and release fence against disposable PostgreSQL. All passed baseline CI. These are actual existing connector fixtures, not evidence that a third-party package passes the same contract. Fixed operation names are derived by one native SDK registration loop from the pre-existing operation inventory and relocated request contracts, not 74 independently coded executors. The same provider client still owns credential pins, location and scope enforcement, error translation, pagination and payload retention. Public operation names may be discoverable even when a specific source permission is denied; runtime denies before vendor transport. No new access or provider methods are granted. Do not introduce a second policy/transport solely to optimize discovery.

**Decision at this gate:** Current fixed-tool surface is the bounded native SDK discovery change over already existing provider metadata and secured execution boundary. The evidence supports retaining that boundary and rejects a drop-in default FastMCP transport, a known affected compiler release and an unapproved hosted service. It does not establish that every maintained spec compiler is unsuitable. A verified safe spec-generation replacement remains preferred; do not expand the custom registry or claim this is a direct Toast MCP. Isolated compiler/spec parity, exact request mapping, auth and complete response comparison remain a merge gate if the reviewer concludes the fixed surface is still redundant. No new dependencies, runtime parser or external credentials added in this correction.

**Native instruction evidence reconciliation:** [#58's live comparison](https://github.com/killbill2792/aicafe-next/pull/58#issuecomment-7530895140) observed saved responsibility 1,420 bytes and supplied session field 1,591 vs 169 bytes, but does not publish the effective recorded model instructions for both roots. The native configuration guide says omitted session fields inherit; supplied settings override, and managed harness base instructions are distinct. Both turns completed; 60.4 vs 66.3 seconds, candidate 13 reads/385,349 recorded bytes versus control 8 reads/236,192 bytes, usage null. Both used the legacy Toast tools. This is not proof of preserved effective employee objectives, lower model context, total tokens, or cost. Keep #51 instruction text and delivery unchanged unless effective trace proves a safe reduction. No new paid inference or production mutations performed.

**P2 correction:** In the existing owner journey, capture the count of assistant message roots containing the repeated acknowledgement before sending the final follow-up; require one additional matching assistant root, the acknowledgement in the latest assistant root, and the idle Send control. This prevents an older response from satisfying the wait and avoids strict-mode ambiguity. Exact new-head browser CI and review are required.

## Dec 8 native replacement candidate

[Run 48210256721](https://github.com/killbill2792/aicafe-next/actions/runs/48210256721/job/147984344088): official v2 codemod and npm install succeeded on Node 26.14.0; SDK 2.5.0, Apps 2.1.0, generator 2.11.0. Actual lock bytes verified against runner SHA-256. 71/74 current operations matched across 11 official specs; 3 Kitchen paths retain a narrow adapter because its overview did not yield a downloadable YAML and attempted spec URL returned 403. No deleted capability or new grant. Generated input schemas and pure native request serialization replace handwritten request descriptions/query whitelist for the 71 covered operations; existing scoped transport, payload, continuation and release fences remain. Mechanical migration had one schema type inference error and 8/9 tests passed; v2 rejects unknown tools by ProtocolError. Corrected generated schema registration and negative fixtures; exact-head CI and independent review required. No native OpenTelemetry exporter configured (no existing provider verified), no live token savings claimed. #51 instructions unchanged.
