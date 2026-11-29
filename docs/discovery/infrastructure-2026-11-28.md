# Infrastructure discovery — 2026-11-28 (Pacific)

Status: independent discovery, not implementation approval. Reviewed [PR #1](https://github.com/killbill2792/aicafe-next/pull/1), head `b2d9f173b49f06b06ec49ccac92059c54fdfb0cd`, base `135ff95d0842db05965eee7eb6456e356232e68d`. PR #1 was open, unmerged. [Architecture at reviewed revision](https://github.com/killbill2792/aicafe-next/blob/b2d9f173b49f06b06ec49ccac92059c54fdfb0cd/ARCHITECTURE.md) is the proposed authority; this report does not amend it. Historical architecture and UI were not used as design sources.

## 1. Decision summary

Reuse the existing cafe Supabase project and its business data, identity and synchronization services. Keep the legacy application running and leave its currently configured ingestion ownership alone. Implement the proposed five blocks through narrow, independently verifiable interfaces. OpenAI's managed Agents API documentation confirms native persistent sessions, automations, event streaming, webhooks and remote MCP; the configured account's access remains unverified. Do not implement a substitute scheduler, agent loop, session store, memory engine, or agent routing layer to fill an untested gap. Do not activate another Toast poller. Do not introduce a new database, queue, paid connector broker, or sandbox by default.

Evidence classes: **observed** = authenticated connector read or SQL result; **source** = inspected repository code/config, not evidence it runs; **documented** = current official documentation, not account entitlement; **blocked/unverified** = no successful account/runtime test. Snapshot data is not a guarantee of coverage or future freshness.

## 2. Infrastructure inventory

| System | Evidence | Disposition |
| --- | --- | --- |
| GitHub `killbill2792/aicafe-next` | Observed private repo, main default, push permission. PR #1 head reviewed. Root package.json at reviewed head returned 404; not proof of absence of all application code. | Report-only PR against main; no changes to application or authority files. |
| GitHub `killbill2792/aicafe` | Observed accessible public legacy repository; targeted business source inspected at `de3518c3265932d7008bacc1b0bdcf338ae33994`. | Transfer candidates only, not a blueprint. |
| Supabase `My Project` | Observed ref `tpzgflwwsiizudxakdsu`, us-east-1, PostgreSQL 17.6.1.166, ACTIVE_HEALTHY; cafe tables present and SQL succeeded. | Business system of record; do not migrate or duplicate now. |
| Supabase `cafe-menu-generator` | Observed separate ref `tfknuqbaahesuqugfaib`, us-west-2, only three listed public studio tables. | Out of scope; do not co-opt. |
| Vercel | Team Stylit's projects visible. GitHub bot on PR #1 reports a READY preview for aicafe-next, project `prj_HJ2RmxD1bhmQVvjvu2Z1HiG65GQ9` ([deployment](https://vercel.com/stylits-projects/aicafe-next/3pseyeKP43a3rhvLiejwscnSxEDN)). Live project and env reads by name/slug and explicit IDs returned 404; deployment listing returned 403; project search returned no results. | Team access consent needed. Bot status does not verify app runtime or env linkage. |
| OpenAI Platform | No authenticated account-management/API tool exposed here; browser tab access failed (originating browser context unavailable). Official developer documentation reachable. | Project ID, key scopes, allowed models, agent entitlement, usage limits, billing and webhook setup unknown. |
| Toast | Exact DB queries show stored connection, credential and source evidence; legacy sync source inspected. No direct provider request issued. | Existing ingestion is the preferred reusable path; direct provider auth/scopes and completeness remain unverified. |

Vercel team ID `team_63FZz5mZ1t7huyhQ3d2VHaIr`. Do not assume inaccessible projects or environment variables are absent. A team authorization consent link was generated for the owner; it expires and is not recorded in Git. Once granted, list project and environment key names/targets only (decrypt=false), inspect Git production branch, build/install/root settings, protection, regions, runtime limits, domains, deployment and cron state for both repositories. Verify preview does not use production write authority. A docs-only PR may trigger an existing Git preview automatically; no deployment, promotion or cron configuration was requested or changed.

## 3. Authentication and data

Observed via read-only SQL (metadata/aggregate only):
- 11 Supabase Auth users and 11 email identities. No identity identifiers or customer records exported. Email identity evidence does not establish enabled auth methods, password reset delivery, callback allowlists or usable sessions.
- Public `businesses`, `memberships`, `orders`, `order_lines`, `external_records` have RLS enabled in table inventory; policy counts respectively 2, 2, 3, 3, 1. `memberships` includes business_id, user_id, role; orders include business_id, location_id, pos_order_id, business_date. RLS enabled/policy counts do not establish tenant isolation; verify role grants, views, functions, partition access and both positive/negative tenant tests. No policy rows were returned for selected toast_raw_records, toast_sync_health and toast_api_credentials; this is not evidence of public exposure or correct isolation. Check parent partition policies and grants explicitly.
- Private Storage buckets `product-photos` and `ai-chat-private`; latter is not authority for new agent state. No edge functions returned by list.
- Business schema includes sales/order lines/payment facts, menu and modifier recipes, ingredients, labor/timecards, schedules, expenses, inventory, sync metadata and raw provider evidence. Tables are candidates, not proof of populated or correct data.
- Legacy [SSR client](https://github.com/killbill2792/aicafe/blob/de3518c3265932d7008bacc1b0bdcf338ae33994/lib/supabase/server.ts) uses @supabase/ssr, cookie-backed session and public anon key, not service role. Search located auth confirm/callback and middleware. Reuse native Auth and existing users; independently review callback/refresh, sign-out, recovery, membership and redirect safety rather than copying legacy screens or instructions. Use current supported publishable-key/SSR patterns after version review. Never use editable user metadata as authority.

Exact SQL counts, not approximate table statistics:
| Measure | Observed |
| --- | --- |
| Canonical orders | 46,962, business dates 2026-07-01 through 2026-11-27 |
| Toast raw records | 14,318, dates 2026-08-22 through 2026-11-28 |
| Latest source update | 2026-11-29 04:28:43.463 UTC |
| Toast credentials / POS connections / location mappings | 1 / 1 / 1 |
| Toast analytics credentials / webhook subscriptions | 0 / 0 |
| Toast sync runs | 986 completed |
| Last time-entry fetch | 2026-11-29 04:40:31.718 UTC |
| Recorded last failure category | operational:kitchen_fulfillments:unavailable |

Initial table listing indicated 91 orders and zero credentials; exact SQL contradicted those estimates. Use exact counts for decisions; investigate statistics freshness. Dates are bounds, not proof of continuous coverage, order reconciliation or provider availability. Credential-row existence is not valid-token evidence. No direct call or refresh was attempted.

Storage allocation: SQL pg_database_size returned 326 MB. pg_total_relation_size / pg_relation_size / pg_indexes_size (bytes) for major public tables:

| Relation | Total | Main heap | Indexes | Estimated dead tuples |
| --- | ---: | ---: | ---: | ---: |
| toast_raw_records | 164323328 | 12623872 | 23035904 | 362 |
| order_lines | 60293120 | 46948352 | 13295616 | 187 |
| orders | 33021952 | 18014208 | 14966784 | 89 |
| toast_raw_changes | 15990784 | 11214848 | 4022272 | 333 |
| toast_payment_facts | 10002432 | 5185536 | 4775936 | 180 |

Raw record total includes substantial allocation beyond heap/index figures (e.g. TOAST auxiliary storage); exact duplicate content, compression, and reclaimable bloat not measured. Estimated live/dead counts are not reliable exact row counts. Do not infer duplication or propose deletion from sizes. Next: inspect TOAST storage, partition/index usage, row version retention, content-hash duplicates and query plans on a disposable copy; verify recoverable evidence and SQL fidelity before considering compressed archives. No VACUUM, ANALYZE, migration, archive or storage write was performed. Supabase [changelog](https://supabase.com/changelog.md) notes CLI v3 defaults to local and hosted changes need confirmation; branch merge needs production-write scope. Verify environment separation before migrations.

## 4. Toast and other providers

Inspected [cron route](https://github.com/killbill2792/aicafe/blob/de3518c3265932d7008bacc1b0bdcf338ae33994/app/api/cron/toast-sync/route.ts): verifies CRON_SECRET, checks TOAST_AUTO_IMPORT_ENABLED and SQUARE_AUTO_SYNC_ENABLED before creating admin client, calls runToastSyncTick for operations and conditionally Square sync. [Scheduler](https://github.com/killbill2792/aicafe/blob/de3518c3265932d7008bacc1b0bdcf338ae33994/lib/pos/toast/scheduler.ts) imports business-day ingestion, reconciliation, payment windows, rollup retries, optional operational sources and missing-day logic; excerpt shows resumable run state, deadlines, per-day imports. [Optional sync](https://github.com/killbill2792/aicafe/blob/de3518c3265932d7008bacc1b0bdcf338ae33994/lib/pos/toast/optionalSync.ts) checks scope availability, publication metadata, restaurant identity, local dates and durable progress, plus labor and staff operations. These are concrete transfer candidates pending dependency review and isolated outcome tests, not approved bulk transfer. [Legacy vercel.json](https://github.com/killbill2792/aicafe/blob/main/vercel.json) configures /api/cron/toast-sync every 10 minutes and /api/cron/refresh-derived every 15 minutes; other cron entries include legacy AI jobs. Source schedule is not proof of active schedule or flags. Leave all existing jobs untouched; do not port the legacy AI jobs.

Official [Toast authentication](https://dev.toasttab.com/doc/devguide/authentication.html) and [API guide](https://doc.toasttab.com/doc/devguide/index.html) document token/scoped restaurant access and orders, menu, labor and webhooks. No official commercially suitable Toast MCP was established in this search. First reuse the existing business data and read services; only if no suitable upstream server is found, expose narrow authorized service operations through the official MCP SDK. Do not conflate webhooks with historical ingestion or claim an unverified source is covered. Verify credential secret location, scopes, restaurant mapping, API budget and terms without reading secret values. Test duplicate page/event, late corrections, refunds/voids, partial backfill, business-day timezone and stale-source signaling against fixtures and read-only reconciliation. Provider outage currently indicated for one operational source, not entire Toast.

[Square MCP](https://developer.squareup.com/docs/mcp) is official, beta, hosted at https://mcp.squareup.com/mcp with OAuth and granular scopes. Remote accesses production only; local server supports sandbox. Verify client allowlisting/authorization, Agents API compatibility, actual tool inventory, commercial use and licensing before adoption; use local sandbox first, no production action. Square sync code exists as an import, not verified account connection. [DoorDash Marketplace](https://developer.doordash.com/en-US/docs/marketplace/overview/getting_started/general_integration_requirements/) is approval/certification dependent; no verified account or integration. Defer it, not a blocker for initial slice. Check other providers only as needed.

## 5. OpenAI capability matrix

Current official documentation (links below) was read; no paid calls, agent/session creation, webhook registration, schedules or deployment actions occurred. ChatGPT access is not an API project credential.

| Capability | Documented mechanism | Acceptance / unresolved gap |
| --- | --- | --- |
| Persistent execution and independent employee state | [Agents API overview](https://developers.openai.com/api/docs/guides/agents-api/overview), [sessions](https://developers.openai.com/api/docs/guides/agents-api/sessions) | Verify project/model entitlement; create isolated employee sessions, resume after disconnect and map ownership. No parallel runtime. |
| Proactive scheduling | [Scheduled automations](https://developers.openai.com/api/docs/guides/agents-api/sessions/automations): service owns schedules; optional agent scheduling tool | Prove scheduled task starts with browser closed and no user message, then follow-up visible. Verify schedule cost, delivery and pause/revoke; removing tool alone does not delete existing schedules. |
| Streaming and webhook delivery | [Webhooks](https://developers.openai.com/api/docs/guides/agents-api/sessions/webhooks), [architecture](https://developers.openai.com/api/docs/guides/agents-api/architecture) | Verify signing, event identity, duplicate/out-of-order delivery and reconnect/reconciliation using authoritative session state. Do not assume webhook success means business effect success. |
| Remote MCP and no sandbox | [MCP connections](https://developers.openai.com/api/docs/guides/agents-api/tools/mcp), [configuration](https://developers.openai.com/api/docs/guides/agents-api/configuration) | Test remote server discovery/call without sandbox, actual OAuth/token support, reauthorization and revocation. Do not expose a service-role token to agents. |
| Delegation | [Multi-agent](https://developers.openai.com/api/docs/guides/agents-api/multi-agent) | Native delegation documented; whether it reaches independent named persistent employee sessions, grants, history, and cross-session collaboration is unverified. Do not equate session child agents with durable employees. |
| Learning, skills, artifacts, image generation | Overview/configuration describe skills and artifacts, retained session state | Durable cross-session scoped learning, skill update lifecycle, image generation within selected Agents API model, artifact access/lifetime and ownership not established. Test separately; no custom memory store until gap confirmed. |
| Usage | [Observability and usage](https://developers.openai.com/api/docs/guides/agents-api/observability) | Verify root/delegated model accounting, cache and tool usage, sandbox charges, platform pricing and invoice reconciliation. Some cache details are not exposed; exact cost may require billing data. Use no sandbox initially. |
| Rich presentation | [Assistant UI generative UI](https://www.assistant-ui.com/docs/tools/generative-ui) documents model-composed specs and maintained component vocabulary | Verify a thin managed event adapter, history/reconnect, readable unknown-part fallback, mobile accessibility and action authorization. No second agent runtime or mandatory answer schema. |

[Quickstart](https://developers.openai.com/api/docs/guides/agents-api/quickstart) documents api.agents.read, api.agents.write and api.responses.write scopes; verify actual project requirements and least privilege. [Configuration](https://developers.openai.com/api/docs/guides/agents-api/configuration) calls out chosen-model access and applicable access program. Verify data retention/residency/deletion policy and business confidentiality before sending real data. Model usage billed at selected API rates; exact account spend, model, sandbox and other charges not verified. No new spend approved or incurred by this discovery. Keep weekly allowance/reset and 75% warning as application/accounting concerns, not model instructions.

## 6. Proposed connection contracts (not implemented)

| Boundary / owner | Minimal contract | Failure / verification |
| --- | --- | --- |
| Presentation → application | Authenticated conversation/employee selection, user input and approved actions; stream authorized event/history with stable event/session IDs, content/artifact references and explicit status. | Reconnect resumes from cursor; unknown rich content remains readable; no secrets or private traces. Server checks actual action authority. |
| Application → Supabase Auth/business | Validate session, membership, business/employee grant; identity from server context, not model-supplied tenant. Persist only mapping, grant, effect receipt and needed UI metadata; provider owns agent state. | Unauthorized/missing/revoked grant fails closed. Test two tenants, role differences, callback recovery and stale session. |
| Application → managed Agents API | Map local employee and conversation to provider agent/session IDs, submit request with stable correlation/submission key, stream/retrieve authoritative events, accept signed webhook and reconcile. | Idempotent delivery, dedupe event identity, verify live mapping, no extra model call or reasoning restriction for routing. Pause/cancel schedules and work on revoke. |
| Agent → integration MCP | Native discovery and execution with scoped short-lived authorization bound to business, employee and permitted account/capabilities; list/call and typed results, source provenance/freshness, pagination and explicit errors. | Recheck authority at invocation even after discovery; revoke promptly; upstream rate limits and retryability explicit. No model-controlled tenant ID or raw privileged credential. |
| Integration → business data / provider | Existing canonical and raw source evidence; scoped native PostgreSQL investigations through least-privilege read-only role / verified RLS context; business functions for authorized effects, stable request ID, provider receipt and reconciliation. | Bound statement time/resources for safety, not analytical syntax; prevent duplicate effects, stale grants and cross-tenant reads; preserve original source and disclose gaps. |

Use existing Vercel/Next endpoints and Supabase as needed. For remote MCP, choose existing Vercel-hosted stateless endpoint only after testing its transport/lifecycle and auth; do not add a separate service by assumption. If a provider effect outcome is unknown, reconcile before retry. The above describes service authorization and transport, not prescribed agent reasoning or tool selection.

## 7. Sequencing and owner decisions

1. Merge/settle PR #1 before implementing blocks. Confirm Vercel team grant and read only deployment configuration; verify which app owns production ingestion, actual env keys/targets and secret provision. No direct credential values in Git/chat. Obtain appropriate access to the configured OpenAI API project (read-only metadata first, scoped nonproduction key in secret store when needed). The OpenAI Developers plugin is discoverable but not installed and its ability to inspect the user's account is not established; browser context unavailable here. Use an approved execution environment with account credentials, not a pasted key.
2. Establish disposable database fixtures or approved nonproduction isolation (no new paid project without approval); inspect existing RLS predicates/grants, views, RPC, storage and auth callback settings. Verify membership, location linkage, coverage and source freshness; don't import historical AI state.
3. Build login/recovery and employee identity + managed session vertical slice with no-sandbox default. Verify native event and webhook contracts, cancellation, duplicate delivery and streamed/reopened Assistant UI. Confirm access and cost budget before any billable test.
4. Connect existing read-only business data via scoped remote MCP and native SQL; prove source-backed unfamiliar business questions and tenant separation. Test Toast read reconciliation with existing source evidence; only transfer ingestion modules after independent dependency review. Keep one ingestion owner, no duplicate jobs.
5. Prove proactive offline execution via native scheduling, named collaboration, learned context, native artifacts and visible unsolicited updates. Include pause/revoke and confirmed effects using simulated staff/provider endpoints. Where official functionality falls short, document exact failure, alternatives, costs and owner decision before introducing infrastructure.
6. Verify native usage and provider bills; only then enable an approved limited production rollout and effect permissions. No changes to production during discovery.

Genuine blockers: Vercel project access, OpenAI configured project entitlement/credentials, isolated runtime verification budget/environment, Toast provider scope/credential health and partner permissions (latter only before live provider use). Missing versus unverified credentials are distinguished: analytics credentials and webhook subscriptions were absent in exact SQL; standard Toast credential row exists; OpenAI and Vercel secret availability is unknown. Need account owner action for access, not routine engineering decisions. No owner decision requested for every implementation detail.

## 8. Reproducibility and limits

Authenticated reads: GitHub get_repo, fetch_pr and fetch_file; targeted legacy code search; Supabase list_projects/list_tables/list_edge_functions and SELECT-only queries; Vercel list_teams, get_project/filter_project_envs/list_deployments with exact IDs; official docs above. SQL reproduction (run in existing authorized read-only session, not app code):

```sql
select count(*), min(business_date), max(business_date) from public.orders;
select count(*), min(business_date), max(business_date), max(source_updated_at)
from public.toast_raw_records;
select count(*) from public.toast_api_credentials;
select count(*) from public.toast_analytics_credentials;
select state, count(*) from public.toast_sync_runs group by state;
select last_failure_category, last_time_entry_fetch_at, last_time_entry_poll_at
from public.toast_sync_health;
select pg_size_pretty(pg_database_size(current_database()));
select relname, pg_total_relation_size(relid), pg_relation_size(relid),
       pg_indexes_size(relid), n_live_tup, n_dead_tup
from pg_stat_user_tables where schemaname='public'
order by pg_total_relation_size(relid) desc limit 15;
select provider,count(*) from auth.identities group by provider;
select name,public from storage.buckets;
```

No app build/runtime test, login, MCP call, live POS API request, paid OpenAI inference, agent creation, job invocation, database write, production deployment or credential disclosure. No exhaustive transitive dependency, licensing, cost or tenant policy review; these are explicit next-step verification requirements, not completed findings. This assignment used a single agent, no subagents. Report contains project identifiers, source links and aggregate counts only, not customer records or credentials. Keep report in private repository.
