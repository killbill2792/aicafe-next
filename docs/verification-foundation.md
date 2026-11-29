# Development verification foundation

Baseline: architecture PR #1, b2d9f173. Proposed until merged. Git is authoritative. No application behavior is asserted implemented by this document.

## Toolkit decisions

- RTK (https://github.com/rtk-ai/rtk, Apache-2.0): first optional pilot. Compare identical git status/diff, build and failing test commands with and without compaction. Record output bytes, actual tokens if available, elapsed time, exit codes and whether diagnostics remain recoverable. Raw commands remain canonical for CI. No global hooks initially.
- GBrain (https://github.com/garrytan/gbrain, MIT): defer storage/indexing until Git-based feature map and handoffs demonstrably fail retrieval needs. No customer data or secrets.
- GStack (https://github.com/garrytan/gstack, MIT): consider individual review/browser QA skills only. No orchestration, delegated agents, auto-ship or merge.
- PStack (https://github.com/cursor/plugins/tree/main/pstack): evaluate runtime verification and statechart practices; source/license not verified in this review. No installation.
- UI/UX Pro Max (https://github.com/nextlevelbuilder/ui-ux-pro-max-skill, MIT): approved design resource; pin and inspect source/scripts before installation. Apply Apple HIG (https://developer.apple.com/design/human-interface-guidelines/) to actual rendered journeys; not a runtime dependency.

Repository-level license labels are preliminary, not dependency-level license clearance. Before adopting any tool record exact revision/checksum, license, dependencies, host compatibility, permissions, network/telemetry, uninstall and measured benefit. Disable multi-agent workflows. No installation or token savings claimed.

## CI and architecture

Use existing GitHub Actions, read-only permissions by default, no provider secrets on untrusted PRs. Once manifests and block directories exist, use their native locked install, typecheck, lint, build and focused tests. Explicitly register each block's public interfaces and enforce resolved import boundaries (including aliases, reexports and transitive dependencies) using the actual compiler/module graph; do not guess paths or blacklist names. Add positive and negative fixtures for each implemented boundary rule. Keep semantic review independent: justify new restrictions by security, correctness, provider or resource evidence; reject duplicated runtime and arbitrary AI constraints. No legacy behavioral suites. No automatic merge or branch protection changes.

## Shared feature map (target, not inventory)

| ID | User journey | Owning block | Connection / evidence |
| --- | --- | --- | --- |
| AUTH | Sign-in/recovery | Business infrastructure | Application to Supabase Auth; identity and tenant scope |
| EMP | Employee creation/editing | Application | Managed agent identity/session mapping; independent persistence |
| CHAT | Conversation and reopen | Presentation | Application events/history; readable content and reconnect |
| WORK | Offline proactive work | AI infrastructure | Native scheduling/recovery; durable evidence and owner-visible outcome |
| CONNECT | Account linking and business tools | Integration | Remote MCP; scoped credentials, revocation and external receipt |
| DATA | Business history and sync | Business infrastructure | Incremental ingestion, provenance, tenant isolation |

All rows are unverified targets. On implementation add actual route/component, public interfaces, evidence reference and status to the existing row. Do not create screens or workflows from this map. Record current handoff with commit, changed capabilities, evidence and outstanding blockers in the PR; avoid duplicate context stores.

## Verification boundaries

Test owned code: identity mapping, authorization, webhook authenticity/replay, tenant isolation, revocation, cancellation, idempotency, data integrity, effect receipts, presentation fallback. Add tests only when corresponding implementation exists. Use disposable fixtures, synthetic identities and simulated effects; distinguish simulation from live verification.

Verify connected services: official contracts, real account entitlement, supported native lifecycle, remote MCP discovery/invocation, connector permissions and costs. Use opt-in authorized sandbox/read-only checks with explicit environment and no production mutation. Provider internals are not our test surface. Unavailable capability remains a blocker, never a passing skip.

Runtime acceptance per implemented slice: record commit, environment, feature ID, preconditions, actual observed results, relevant sanitized screenshots/trace/receipt, and pass/fail/blocked/not run. Verify mobile/desktop and keyboard/error recovery where applicable. For autonomous work, close the client and establish native execution and independently confirmed outcome without a new user prompt; reopen and check continuity. Use unfamiliar business objectives; assess business correctness and authorized effects, never exact reasoning, tool sequence, wording or answer format. Verify replacement using actual public interfaces, not speculative adapters.

## Current evidence

PR #1 architecture retrieved; package.json at reviewed revision returned 404. No application build, provider calls, browser acceptance or new business tests executed. No verified token savings. PStack source review blocked. Next step: inspect actual repository layout and existing workflows, then add only executable checks grounded in existing files. Reference: https://ai.engineer/code/2026/talks/lauren-tan .
