# Team 1 handoff

Team 1 owns the managed conversation adapters, execution connector and their acceptance tests. The CTO authorized removal of the retired employee PostgreSQL wiring and related tests across the application boundary. The change builds on [Team 2's MCP registry PR](https://github.com/killbill2792/aicafe-next/pull/29) and relies on the separate [database revocation PR](https://github.com/killbill2792/aicafe-next/pull/30) to close legacy database grants. Production is a holdout. Use fictional browser reports or synthetic vendor API or MCP responses for business-system data.

## Native execution and presentation

| Boundary | Verified behavior |
| --- | --- |
| Session, transcript and thread list | The Claude reference uses the native session as the conversation and replays its event log into Assistant UI's external store. OpenAI exposes saved items and a live stream. AI Cafe already uses one native session per thread, native thread-list and external-store adapters, and one snapshot plus live tail. [Assistant UI guide](https://www.assistant-ui.com/docs/runtimes/claude-managed-agents) · [Pinned Claude reference](https://github.com/anthropics/claude-quickstarts/tree/4a4224bdf0e9cfb3332167b69c90457403813625/managed-agents/assistant-ui) · [OpenAI events and items](https://developers.openai.com/api/docs/guides/agents-api/sessions/events) |
| Streaming, recovery and turn outcome | Claude attaches before sending and reconciles previews with persisted events. OpenAI recommends buffering while fetching saved items, folding by item ID and using root-turn events for completion, failure or cancellation. The recorded OpenAI run returned an idle session with an in-progress root turn. AI Cafe used idle to clear active work and unanswered gates. The connector now carries the active root turn through idle and uses the existing authorized refresh to resolve state. [Recorded native run](https://vercel.com/stylits-projects/aicafe-next/Eos69AhqLwHrter4J9Rk4pHfZgiN) · [OpenAI recovery contract](https://developers.openai.com/api/docs/guides/agents-api/sessions/events#how-to-recover-a-disconnected-stream) |
| Human questions and approvals | Claude confirms with its tool-use event ID. OpenAI blocking functions resume with the call and turn IDs. Browser approvals have a separate request ID and result event. The current connector already uses native pending actions and persisted results for blocking prompts. Historical async sessions have their existing compatibility path. [OpenAI functions](https://developers.openai.com/api/docs/guides/agents-api/tools/functions) · [OpenAI computer use](https://developers.openai.com/api/docs/guides/agents-api/tools/computer-use) |
| Widgets, browser and files | Assistant UI owns the widget and form components. OpenAI owns the browser session and its approvals, mounted files and published artifacts. Current main wires these capabilities separately and registers hosted computer for new sessions. Historical native execution demonstrated a persisted function answer, cancel and reopen, and one published artifact. The hosted browser experiment reached its origin gate. [Assistant UI generative UI](https://www.assistant-ui.com/docs/tools/generative-ui) · [OpenAI computer use](https://developers.openai.com/api/docs/guides/agents-api/tools/computer-use) · [Native execution logs](https://vercel.com/stylits-projects/aicafe-next/HLhBxxYb6ffFboLb8X4ovSZgezxu) |

## Issue disposition

| Issue | Evidence and remaining acceptance |
| --- | --- |
| [#20](https://github.com/killbill2792/aicafe-next/issues/20) | Main already projects confirmed pause state before workspace refresh and removes redundant pause reads. The owner-reported latency remains unmeasured on current production. [Current pause implementation change](https://github.com/killbill2792/aicafe-next/commit/0edd139) |
| [#21](https://github.com/killbill2792/aicafe-next/issues/21) | Historical sessions eagerly loaded the upstream prompt schema. Main now wires native tool search and deferred function loading for new sessions. Existing session configurations and the post-change savings need verification. [Deferred tool commit](https://github.com/killbill2792/aicafe-next/commit/135224e) · [Native usage guide](https://developers.openai.com/api/docs/guides/agents-api/observability) |
| [#22](https://github.com/killbill2792/aicafe-next/issues/22) | The historical payload omitted a dispatchable action and a valid button label. The pinned renderer control dispatched with the documented properties, and the malformed payload dispatched zero times. Separately, the idle transition could make a valid question appear closed. The connector corrects that state change. Unguided generation of a valid and answerable form still needs live verification. [Pinned renderer reproduction](https://github.com/killbill2792/aicafe-next/issues/22#issuecomment-7331788254) |
| [#23](https://github.com/killbill2792/aicafe-next/issues/23) | Both isolated tasks surfaced missing inputs in text using a restricted tool bridge. They completed without a structured decision or continuation. That evidence leaves the cause open. Retest with the authorized production-equivalent tool surface and synthetic work, including the owner's actual response and outcome. |
| [#24](https://github.com/killbill2792/aicafe-next/issues/24) | Main already made commentary visible, stabilized tool groups and consolidated the composer. This PR removes another possible premature working-to-idle transition. Mobile Safari paint flicker still needs a reproduction and a measured cause. [Earlier consolidation](https://github.com/killbill2792/aicafe-next/pull/26) |

## Token evidence

The historical logs were read with the existing authenticated Vercel connection. These are native turn totals. Cached input is included in input totals. Output includes reasoning. The provider export leaves the exact per-generation token attribution and effective browser image context unknown.

| Recorded turn | Input | Cached input | Uncached input | Output |
| --- | ---: | ---: | ---: | ---: |
| Event registration, cancelled, 18 generations | 1,220,127 | 1,110,052 | 110,075 | 5,242 |
| Browser follow-up after a staffing turn, two generations | 156,503 | 147,568 | 8,935 | 275 |
| Fresh hosted browser turn, six generations | 222,956 | 174,002 | 48,954 | 1,490 |

The event turn contained an early business tool result of 65,557 serialized bytes and nine hosted computer actions. The follow-up retained 60,741 bytes of preceding item history with no compaction item recorded. Sampled production sessions eagerly loaded the 40,483-byte prompt function schema. These observations identify candidate sources of repeated context. They leave their individual cost contributions and final billing open. [Usage logs](https://vercel.com/stylits-projects/aicafe-next/6EhzWpWkrULtHu8HRd9ow57UJ9Kw) · [Generation logs](https://vercel.com/stylits-projects/aicafe-next/Hr7gQjE1guDAxCV3WnQakHewmFL3) · [Causal audit](https://vercel.com/stylits-projects/aicafe-next/82obQH4xB1q6y4XfrXcVguMpApcj) · [Fresh hosted browser audit](https://vercel.com/stylits-projects/aicafe-next/mruRKU5fDEmxA2JF7k2eaxL2Bfcf)

The historical fresh web-only control used 19,031 input tokens. A hosted session with additional tools used 24,374 for the same question. Multiple variables changed. Compare matched configurations, one variable at a time, across fresh and retained history, eager and deferred schema loading, and equivalent relevant evidence sizes. Measure task completion, generations, model-facing tool bytes, cached and uncached input, output, latency and settled usage. OpenAI owns Managed Agents compaction. The Responses API exposes a separate compaction contract. [Native controls](https://vercel.com/stylits-projects/aicafe-next/Eos69AhqLwHrter4J9Rk4pHfZgiN) · [Managed Agents configuration](https://developers.openai.com/api/docs/guides/agents-api/configuration) · [Responses compaction](https://developers.openai.com/api/docs/guides/compaction)

## Reproduce

```sh
npm ci
npm test -- src/application/conversations.test.ts src/presentation/managed-conversation-adapter.test.ts
npm test
npm run typecheck
```

The focused suite includes one synthetic event replay of streamed text and a widget, a proactive blocking question, its persisted answer, hosted browser activity, an artifact, snapshot recovery, and a later interrupted turn. The replay verifies projection and stable identity. It uses provider-shaped fixtures. The unchanged pinned Claude quickstart passed 25 tests with `npm ci && npm test` in `managed-agents/assistant-ui`.

## Employee data access gate

The prior probe found SELECT access to replica-backed views through the retired SQL tool. The workforce application now has no employee SQL tool callback, no scoped reader credential issuer or SQL cleanup hook, and new employee guidance points to live authorized sources. The MCP allowlist retains profile, lessons, identities and live vendor operations. The Playwright fixture uses the actual HTTP MCP endpoint and all five Vault-shaped employee credentials, checks profile and memory, and calls the retired tool against two existing synthetic views to require denial. [Prior schema and grants](https://github.com/killbill2792/aicafe-next/blob/ba3ec58/supabase/migrations/20261129084139_managed_workforce.sql#L165-L193) · [Live Toast connector](https://github.com/killbill2792/aicafe-next/pull/29)

The exact migration and SQL assertions from PR #30 passed on disposable PostgreSQL 17.12. They revoke legacy reader schema, relation and routine permissions, disable generated reader logins, and preserve workforce memory and independent owner evidence access. All 198 application tests passed with the pinned PGMQ extension. Native receipts, tenant isolation and cancellation remain covered while history is blocked. A separate test delays a synthetic live vendor read through employee or owner revocation and verifies the stale result cannot be delivered. The laptop and mobile browser fixture drives one thread through browser approval and private sign-in, the CSV artifact, widget interaction, cancellation of a pending question, and reload and continuation after a fresh answer.

The first PR CI run found a private Toast import across the application boundary and three unmapped legacy manual live scripts. The application now enters through the public business MCP module. The owner authorized retiring the scripts in a separate shared PR. Playwright now follows the consolidated status element, uses the available Send action after the transport connects, and waits for the held route handler before teardown. The emulator preserves native input content parts in saved messages so Assistant UI can reconcile each draft with one persisted message. [Initial CI evidence](https://github.com/killbill2792/aicafe-next/actions/runs/47081651961) · [Shared retirement PR](https://github.com/killbill2792/aicafe-next/pull/34)

```sh
npm test -- src/ai/managed-agents.test.ts src/integration/business-mcp.test.ts src/application/conversations.test.ts src/presentation/managed-conversation-adapter.test.ts
node dev/verification/kit.cjs playwright test --config dev/verification/owner-app.config.cjs --grep "native hosted computer"
node dev/verification/kit.cjs playwright test --config dev/verification/owner-app.config.cjs --grep "mobile composer remains responsive"
```

## Configurable inference acceptance

Run `npm test -- src/ai/managed-agents.test.ts -t "configurable inference" --reporter=verbose --silent=false` for the default recorded test. The pinned SDK checks a tool call and streams the result from the same synthetic evidence with fresh and retained context. The deterministic transport makes no inference calls and emits no invented usage numbers. For an explicit live run, set `AICAFE_TEST_VERCEL_GATEWAY=1` in a Vercel-authenticated environment. The test uses the Vercel project OIDC token and the documented zero-priced `nvidia/nemotron-3.5-lightning-free` model. [Gateway Chat Completions](https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions) · [Vercel OIDC](https://vercel.com/docs/ai-gateway/authentication-and-byok/oidc) · [Verified model](https://vercel.com/ai-gateway/models/nvidia/nemotron-3.5-lightning-free)

The earlier successful agent test used a protected Vercel preview build with the project's existing OpenAI API credential and native `gpt-6-luna` sessions. The direct free-model Gateway request on December 3 returned HTTP 403 before inference and linked to the team's add-card page. The Gateway usage query showed no rows in the previous 30 days for the project or team. Live Gateway output and current token savings remain unmeasured. [Historical preview run](https://vercel.com/stylits-projects/aicafe-next/HLhBxxYb6ffFboLb8X4ovSZgezxu) · [Gateway error documentation](https://vercel.com/docs/ai-gateway/faq#why-did-my-ai-gateway-request-fail) · [Team Gateway payment verification](https://vercel.com/stylits-projects/~/ai-gateway?modal=add-credit-card)
