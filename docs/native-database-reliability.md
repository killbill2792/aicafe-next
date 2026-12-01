# Native database reliability and cost efficiency — implementation scope

Status: draft incident remediation and acceptance specification. This document does not implement or certify the fix.

## Evidence and root cause

The November 30, 2026 live workforce incident generated 6,104,835 tokens across Luna and Maya's exported OpenAI traces. 108 of 178 tool execution spans failed. The same operations sometimes succeeded without changing their inputs. AI Cafe Next's Vercel logs for December 1 00:01–00:32 UTC (November 30 16:01–16:32 Pacific) show PostgreSQL SQLSTATE 53300 (connection limit), connection timeouts and XX000 failures on POST /api/employee-mcp. The deployment at commit [928bb88](https://github.com/killbill2792/aicafe-next/commit/928bb888582652146560487e664a7c5ea37e121e) introduced attachDatabasePool and serialized catalog reads, but 53300 failures continued afterward. The exact contribution of each pool, role and transaction is not yet measured; distinguish confirmed exhaustion from hypotheses about its distribution.

In that revision:
- src/business/postgres-connection.ts uses native pg Pool, up to four connections per pool per Vercel instance, and Vercel attachDatabasePool. This is not a global connection limit. The comment explicitly requires session pooling for session advisory locks.
- src/business/workforce-store.ts lock uses pg_try_advisory_lock and holds the session until completion; withGrant holds a transaction and grant checks during the callback.
- src/application/workforce.ts query holds a grant connection while business-records.ts acquires its separate scoped reader connection; coworkerResult holds the grant connection while listing native OpenAI turns and items.
- PR #9 review identified a real revocation/effect race; the solution protected grants using native row locks. PR #11 and #12 subsequently released database locks during some provider writes, but the above reads remained. The earlier deterministic PostgreSQL/API-emulator tests and browser journeys did not prove capacity under real distributed workloads.

The product's autonomous employees and native capabilities are not the defect. Repeated attempts against a saturated dependency amplified costs. Do not hardcode workflow, tool selection, employee roles, query shapes or reasoning limits to mask this.

## Scope to implement

1. Inventory the current branch and existing fixes, all pools/roles and direct/session/transaction endpoints (redact credentials). Inspect native Supabase pooler metrics and pg_stat_activity/pg_locks, database plan limits and Vercel execution regions. Establish baseline connection occupancy, concurrency, latency, failure reasons and cost. Do not alter shared production configuration.
2. Prefer Supabase's native transaction pooler for compatible serverless traffic. Use official pg and Vercel lifecycle capabilities, PostgreSQL transaction-scoped locks, constraints and atomic operations where appropriate. Keep a narrowly justified session-bound path only if verified semantics require it. Do not merely change the port or replace session locks with transaction locks without checking transaction boundaries.
3. Shorten connection and transaction lifetime. Remove avoidable nested acquisitions and database connections held across slow external reads/writes. Preserve current grant and membership revocation semantics, tenant RLS, scoped reader roles, native cancellation, idempotency and uncertain provider outcome reconciliation. In particular, a check before an external operation is not sufficient for authorized effects or delivery; prove appropriate atomic authorization or recheck and reconciliation. Preserve isolation from arbitrary model SQL, transaction/session state cleanup and cancellation safety when evaluating transaction pooling. A session-bound query/cancellation path may be necessary if safe semantics cannot be demonstrated with transaction pooling.
4. Return meaningful sanitized typed errors at the existing MCP boundary, distinguishing resource exhaustion, transport/timeouts, invalid SQL and authorization failures. Preserve raw safe diagnostic identifiers in existing logs, not secrets, credentials or private data. Verify upstream SDK retry/backoff and error semantics first; use native controls where available and avoid nested retry amplification. Any additional resource protection must be evidence-based, narrow and consistent with ARCHITECTURE.md. Do not create a second pooler, scheduler, agent harness or mandatory router.
5. Verify saved agents, fresh and existing sessions, routines and peer work comply with the owner's Luna-only model directive; do not silently fall back to Astra/Sol. Verify native session spend controls and usage reporting as separate cost safeguards, without inventing an arbitrary global cap or changing paid settings without approval.
6. Reconcile implementation with PRs #9, #11 and #12; one authoritative owner for each capability. Keep existing native product behavior, including proactive independent work, collaboration, arbitrary authorized SQL and existing UI. No new runtime infrastructure or paid service by default.

## Acceptance evidence before merge

- Reproduce incident mechanisms against a disposable PostgreSQL/Supavisor or equivalent faithful environment with real pooler semantics; exercise multiple independent application instances, distinct roles, overlapping SQL and provider reads. Measure connection peaks, occupied/idle-in-transaction durations, acquisition latency, failures and recovery. Local unlimited database or API fixtures alone are insufficient.
- Exercise five and ten concurrent employees and a representative 100-request MCP burst as test scenarios (not runtime limits), with mixed business reads, coworker results, authorization changes and deliberately slow provider calls. No avoidable exhaustion under validated capacity; overload is explicit and recoverable, no uncontrolled retry loop. Demonstrate sufficient capacity for the measured workload or document the gap.
- Simulate database outage, transient errors, invalid SQL, and recovery; prove no retry storm, no duplicate provider operation, and useful error information.
- Prove strict tenant isolation, revocation races, cancellation/no orphaned statements, session/transaction state isolation, no cross-tenant connection contamination and recovery from lost provider responses. Preserve all relevant existing regressions.
- Compare the same inventory and operating-review tasks using approved Luna model and equivalent evidence; record cached/uncached/output tokens, tool failures, calls, latency, quality and estimated/billed cost when authorized. Use deterministic provider emulation first; no live paid agent activity or production activation without authorization.
- Obtain exact-head required checks and independent Codex review; keep draft/open if verification or review is unavailable. Record actual evidence, not just test counts. Follow AGENTS.md, DEVELOPMENT.md and the architecture ledger for material changes.

## Upstream references

- [Supabase connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres)
- [Supabase serverless drivers](https://supabase.com/docs/guides/database/connecting-to-postgres/serverless-drivers)
- [Supabase pooling and limits](https://supabase.com/docs/guides/database/connecting-to-postgres/pooling-and-limits)
- [PostgreSQL advisory and row locks](https://www.postgresql.org/docs/current/explicit-locking.html)
- [PostgreSQL native lock functions](https://www.postgresql.org/docs/current/functions-admin.html)
- [Existing PR #9](https://github.com/killbill2792/aicafe-next/pull/9), [PR #11](https://github.com/killbill2792/aicafe-next/pull/11), [PR #12](https://github.com/killbill2792/aicafe-next/pull/12).

This is an incident-specific implementation plan, not a change to the approved product architecture. No production configuration changes, paid executions, migration, or remediation tests are represented as complete by this commit.


## Consolidated release acceptance

The integration PR targets main and preserves the workforce, native UI, and document work in its ancestry. Verify the combined exact-head changes against main, not against any historical stacked base. Owner-authorized merge requires passing combined checks, without another per-PR Codex review. The PostgreSQL regression exercises overlapping owner history, independent MCP SQL, revocation and restoration, native receipt reconciliation, and prepared external effects. Real Supavisor cancellation and POS source parity remain separate deployment evidence. Do not remove public canonical views or source data as part of this release.
