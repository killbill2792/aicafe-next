# Issue #21 — production token-usage investigation (Dec 8, 2026)

**Status: implementation in PR #53; exact-head CI, independent review and production token measurement remain open.** This report began as an evidence checkpoint. The implementation below is on the PR branch only; it is not merged, and no production saving is claimed until the same read-only inventory question is measured after merge.

## Implementation now on PR #53

The following minimum runtime changes are now present on the PR branch:

- **Saved-agent/session instruction separation:** the saved employee retains its reusable responsibility/objectives as base instructions. Each new session appends only the session-specific Assistant UI presentation guidance. The application no longer appends the saved responsibility block again to every session. Missing/stale saved-agent responsibility is reconciled before session creation; existing native session history is not replayed or replaced.
- **Toast operation discovery:** the model-facing `toast_operations` catalogue result and generic `toast_read` arbitrary endpoint selector are removed. The business MCP server publishes fixed, read-only Toast operation tools, and the Agents API uses native MCP discovery to load the relevant capability rather than injecting the 26,820-byte operation catalogue as a tool result. The connector retains the existing location, grant, provider request, pagination and complete-payload boundaries.
- **Menu-item detail reads:** the `config/v2/menuItems` tool description tells the model to inspect collection fields first and request individual details only when a required field is absent. The provider payload is not truncated, capped, rewritten or filtered; the actual necessity of the 17 historical detail reads still requires the sanitized request trace.
- **Existing function discovery:** the configured `prompt_user`, `preview_widget` and document-draft function definitions use native deferred loading and native `tool_search`; MCP discovery is separate and native. The historical production readback showing an eager 40,483-byte `prompt_user` definition must still be reconciled against the exact incident session's tool readback.
- **Unchanged native state/cost controls:** the app continues using Agents API saved agents, sessions and new-message events; prompt caching remains configured at its existing 12-hour setting; native compaction remains provider-owned. No Responses API `previous_response_id`, transcript replay, custom cache, custom compactor, custom tool router, arbitrary token cap, or new history store was added. Private notes, shared memory and confidentiality boundaries were not changed.
- **PTC remains unclaimed:** native PTC remains available, but the prior inventory probes (including the 22-direct-call run) did not select it. No generic PTC coaching or custom executor was added. A bounded native MCP PTC test on the new fixed-tool surface and a real `exec`/program item are still required before claiming that PTC reduces this flow.

**Measurement status:** the production before baseline is 337,117 logical input tokens, including 252,731 cached and 84,386 uncached input tokens. The 26,820-byte catalogue and 65,539-byte menu-items result are observed source sizes. After-merge request-level usage and the exact same question/source state are not yet available; no percentage or token-saving claim is made.

## Executive finding

The Dec 7 production inventory turn used **337,117 logical tokens**, of which **252,731 were cached input tokens**. Cached tokens are part of input usage, not tokens to add on top of the total and not free processing. This is not a final billing total.

The available production evidence points to **tool-result/context amplification** as the leading explanation: the model received a 26,820-byte Toast operation catalogue and a 65,539-byte menu-item response, then issued many individual menu-item detail reads and attempted an unsupported `menus/v3/menus` operation. This can cause successive model generations to reprocess prior tool results. The evidence does not yet quantify the contribution of each generation or prove that every detail read was unnecessary.

This is not presently attributable to subagents, custom transcript replay, or missing prompt caching:

- The incident session was configured with `multi_agent.enabled=false`; no subagent work was observed in the acceptance evidence.
- AI Cafe creates and continues an OpenAI Agents API session and submits native session events. The app does not rebuild and resend the full transcript on every follow-up.
- Prompt caching was already active; approximately 75% of the reported total is cached input. Caching reduces processing price for eligible reused prefixes, not logical input volume.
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

### Comparison: individual preference/private-note operation

- OpenAI session: `sess_05bd08728fe1cc84806b1747a395b4819894f821f5370183cf`
- Root turn: `turn_05bd08728fe1cc84806b1747a8c30881989d5f9f706ad7373b`
- Reported usage: **52,710 logical tokens**, including **50,091 cached input tokens**
- This is a useful contrast for the same acceptance run, not a matched task or a causal control.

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

The 17 detail reads and failure evidence are from the independent diagnostic reconstruction associated with the incident; do not present that reconstruction as a per-generation token ledger for the original production turn. Exact OpenAI request/trace records are required to tie each call and result to each generation. The synthetic fixture used in the new PTC route probe deliberately omitted item active-state fields from the list, so its 16 detail reads were required by that fixture and are not evidence that the production reads were redundant.

## Per-cause assessment

| Candidate | Current evidence | Status |
|---|---|---|
| Oversized instructions | Existing instruction payload needs exact byte/token measurement on the incident session. No evidence yet that it dominates 337k. | Open |
| Tool schemas | Historical Dec 1 audit measured a 40,483-byte eager `prompt_user` schema in sampled sessions. However, the production app code at both the incident base commit `2e7828333dc3a19fe039ee807bac9afdbee47e10` and current main `f98503e21912b327f6f7a880dff986423c745311` already configures `prompt_user` with `defer_loading:true`. New sessions also receive native `tool_search`. The older audit finding must not be assumed to apply to this specific incident; verify the exact session's saved tool readback and each generation's discovered tools. | Discrepancy to resolve |
| History replay | New sessions use `sessions.create`; follow-ups use native session input events. No custom transcript replay path was found in the main request flow. Native session history remains in context. | App replay not evidenced |
| Repeated reads / large tool results | Large catalogue and menu-item results, multiple item detail reads and a failed operation are directly evidenced. Their repeated inclusion across model generations is likely material, but per-generation attribution is missing. | Leading hypothesis |
| Subagents | Incident session was configured with `multi_agent.enabled=false`; #48 retired the default subagent behavior. | Not causal for this turn |
| Prompt caching | Already enabled and high cached-input volume recorded. Cached input remains input usage. | Already active |
| Compaction | Agents API manages compaction automatically; no app-owned compaction path or threshold exists here. | Native behavior |
| Native Programmatic Tool Calling (PTC) | Agents API PTC is enabled by default and official documentation explicitly supports it with `environment.type: none`. The initial probes and the explicit-routing probe all used this supported environment and had PTC available; none produced an `exec` span or program item. The latest explicit-routing probe made 22 direct function calls (operation discovery plus 21 reads), including 16 detail reads because the synthetic menu list omitted active-state fields. Its answer correctly separated 7 out-of-stock, 6 in-stock and 3 unknown items. Usage was still `null` when the script deleted the session, so no token comparison is available for that run. This proves PTC was not selected in that test, not that the capability is unavailable. The existing `docs/toast-live-pagination-investigation.md` documents a successful native PTC exercise over the production connector's native MCP boundary using synthetic multi-page Toast-like data (300 orders, complete page-tail checks). Its Dec 7 Vercel trace for session `sess_0f7ab34e7489a990806b16c84a58b8819b8a537ab35bcbf227` records model `gpt-6-luna`, tools `mcp` and `programmatic_tool_calling`, and one `command_execution` item; the follow-up corrected acceptance build passed. Thus the model and MCP+PTC route have worked for a different data task. The new inventory probe used native function-tool stand-ins rather than the production MCP server, so it does not settle why the exact inventory turn did not use PTC. | Exact inventory PTC routing and MCP/model support still require trace evidence |

## Repository-wide native PTC / session-state pattern inventory

The source search found no application-owned PTC executor, transcript compactor, or second agent tool router to remove. The relevant existing files/functions are:

| File | Relevant function or pattern | Finding |
|---|---|---|
| `src/ai/managed-agents.ts` | `withNativeDiscovery`, `sessionTools`, `createSession`, `steer`, `ensureSessionModel` | Native `tool_search` for deferred functions, native session create/input events, native session tool/model reconciliation; no custom PTC loop or transcript replay. PTC is not explicitly disabled. |
| `src/ai/managed-agents.test.ts` | session creation test | Explicitly asserts the configured agent tools do not include `programmatic_tool_calling: enabled:false`. |
| `src/application/workforce.ts` | `employeeInstructions`, `requestedSession`, `createConversation`, `promptUserTool` configuration | Outcome/security-focused employee instructions; native session continuation; `prompt_user` is deferred for new sessions. No mandatory PTC route. |
| `src/integration/business-mcp.ts` | `toast_operations`, `toast_read` registrations | Two native MCP tools: full operation discovery plus generic read. `toast_read` retains serialized JSON and structured MCP content for compatibility. |
| `src/integration/pos/toast/live-read.server.ts` | provider read operation and payload preservation | Existing connector reads provider data; no model-side custom PTC executor. |
| `skills/workforce/cafe-experiential-learning/SKILL.md` | native capability guidance | Explicitly says native PTC is available but no prescribed tool sequence or mandatory PTC is necessary. |
| `docs/native-workforce-capability-audit-dec6.md` | architecture decision | Generic instructions that prescribed tool routes and PTC were intentionally removed; no mandatory PTC, custom tool selector or quota. |
| `docs/toast-live-pagination-investigation.md` | native MCP/PTC acceptance | Successful native PTC with the existing Toast MCP boundary and synthetic multi-page results. |
| `docs/managed-workforce.md`, `docs/assistant-ui-capabilities.md` | architecture docs | Describe native PTC as an upstream capability, not an app-owned workflow. |
| `src/application/conversations.ts`, `src/application/conversation-contract.ts`, `src/presentation/managed-conversation-adapter.ts`, `src/presentation/hosted-computer.tsx` | native `command_execution` event/item projection | These are UI/event projections for native terminal activity, not a duplicate PTC execution engine. |

**Historical reason to preserve:** the Dec 6 architecture audit found that generic workforce instructions repeated specific tool routes, profile lookup, PTC and subagent method advice despite native defaults. Those prescriptions were deliberately removed in favor of professional outcomes, confidentiality and authorization. Do not re-add a global mandatory PTC instruction as a quick token fix. The exact inventory task must first be shown to have a bounded predictable stage and a real PTC execution span, or the platform trace must identify another cause.

## Relevant prior decisions — preserve them

- **PR #47** is the production evidence owner for this incident. Its Dec 7 run used actual Toast read-only, native managed sessions, six mounted Skills and subagents disabled. It also recorded the separate private-note comparison. The report explicitly says the 337,117 figure is logical usage, not a final bill, and the answer/pagination outcome was not fully certified.
- **PR #48** merged as `ff7495e461b59948141e574a10d2f12f2cbb81ad`. It disables default subagents and removes forced subagent coaching. It intentionally preserves private notes, native memory/history, shared confidentiality guidance, employee assignment/result handling and the authorization boundary. Do not undo it or use it as the token fix.
- **PR #51** remains a separate draft initiative for Grok-like idle/initiative behavior. Its authors explicitly state that token causality belongs to #21 and is not established by #51. Do not duplicate its scheduling, idle/required-action or Add/Dismiss work in this PR.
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

For the primary session/turn above, please provide:

1. **Every `req_...` generation/request ID** belonging to the root turn, in timestamp order. Include all generations, not just the final response.
2. Per request: input, cached input, uncached input, output, reasoning tokens, model, finish/status and latency.
3. Native trace ID and all span IDs/names/timestamps, including every `chat gpt-6-luna`, tool-search, `exec`/PTC and MCP span.
4. Ordered tool calls with safe arguments, output/result byte sizes, error/retry status and the parent generation/request ID. Redact actual menu/business payloads.
5. The effective session configuration at turn start: instruction bytes/token count, tool names and schemas (including `defer_loading` readback), discovered tool definitions, model/reasoning settings, environment/Skills, and native memory/history attachments.
6. Any compaction event and the context/token counts immediately before and after it.
7. If available, the same per-request export for the private-note comparison turn. Its IDs are included above.

Do not send API keys, secrets, full customer data, payroll or unrestricted Toast payloads. Request IDs and the sanitized trace are sufficient.

## Next acceptance gate

Before merge and production acceptance:

1. Reconcile the primary incident's effective session configuration against current source, especially the historical `defer_loading:false` observation versus current deferred function definitions. Use the exact session/turn IDs and Platform request export below; do not infer production behavior from source alone.
2. Attribute the 337,117 input tokens across every generation, distinguishing stable cached prefix, uncached instructions/tool schemas, carried native history, newly appended tool results, and repeated outputs. Inspect the 58 Toast reads, 32 repeated argument sets, result byte sizes, retries and the unsupported endpoint attempt; do not assume a repeated read is unnecessary without comparing arguments, result revisions and dependencies.
3. Run one bounded, low-budget native Agents API test against the **new fixed MCP tool surface** with synthetic read-only fixtures. Confirm native MCP discovery loads only relevant tools, and separately test PTC only if the model selects a real `exec`/program item. Retain the session until usage settles. A synthetic result is capability evidence, not production savings.
4. Search the whole codebase and exact PR diff for every old catalogue/selector call, duplicate instruction assembly, eager configured function definition, transcript replay, repeated reads and redundant custom execution path. Record every file/function and prove the remaining old-path list is empty. Keep historical docs as evidence, not executable paths.
5. Request Codex review on the exact final head only after that replacement inventory is empty; resolve findings and rerun checks. All CI must be green on the exact head. Do not treat the shared `Raw verification` step name as proof of one shared failure: inspect the actual failing assertion for each run.
6. After merge, run the same real read-only inventory question in production against equivalent source state. Capture all per-generation request IDs, logical/cached/uncached input, output/reasoning, request count, tool sequence, result bytes, latency and answer quality. Compare with the 337,117-token baseline; do not compare a synthetic probe to production or call it a saving. If production fails, open a follow-up PR with sanitized evidence.
7. The private-note session is a comparison only, not a matched inventory control. Preserve its confidentiality boundaries; request its complete session/turn export separately if token attribution is needed.

No production secret, key, alias, merchant data, database record or application setting has been changed by this PR branch. The only code change made during this continuation so far is the session-instruction separation correction; production validation remains pending.
