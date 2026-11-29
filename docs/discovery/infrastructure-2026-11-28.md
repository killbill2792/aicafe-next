# Infrastructure baseline — 2026-11-28

Consolidated discovery evidence from PRs #3 and #4. This is a factual snapshot, not an implementation specification. AGENTS.md and ARCHITECTURE.md govern development.

## Starting conditions

Owner-confirmed: configured Vercel deployment, server-side OpenAI API key, connected Supabase project, existing email/password accounts, continuously updated Seiyun Cafe business records. Develop the greenfield application against these connections. No additional account-management access or direct POS credentials are prerequisites for initial implementation.

## Observed evidence

- Supabase business project was healthy; read-only SQL succeeded. Database size approximately 326 MiB. Eleven auth users and email identities observed. Business membership and RLS exist; actual authorization must be verified through the application.
- Exact SQL counts in PR #4: 46,962 canonical orders (July 1–November 27), 14,318 raw Toast records (August 22–November 28), 986 completed synchronization runs, one credential, one POS connection and one location mapping. Latest source update November 29 04:28 UTC. Date bounds do not prove complete coverage. Last time-entry fetch: November 29 04:40:31.718 UTC. Recorded partial-source failure: operational:kitchen_fulfillments:unavailable; fresh raw records do not establish that this source is healthy. Exact counts supersede approximate statistics in PR #3.
- Major allocated relations: raw records 156.7 MiB, order lines 57.5 MiB, orders 31.5 MiB, raw changes 15.2 MiB, payment facts 9.5 MiB. Allocation alone does not prove duplication or reclaimable bloat.
- A Vercel preview was reported READY by the GitHub integration. Direct project metadata access was unavailable to one discovery agent; this does not contradict owner-confirmed deployment. Runtime connection verification remains an implementation task.
- No direct OpenAI API or POS provider request was made during discovery. No production writes, secret retrieval or new paid infrastructure.

## Native capability references

The discovery reports inspected official managed Agents API documentation for sessions, automations, streaming, webhooks, MCP, configuration and delegation. Documented support is not proof of account entitlement or actual integration. Verify through the configured server environment as functionality is implemented. See docs/approved-research.md for current upstream references.

## Implementation verification

The owner-selected managed Agents API architecture is defined in PR #1; retarget this report after that authority lands. Do not treat the current main branch as an alternative runtime specification. Verify existing account sign-in and business membership; authorized SQL/MCP access and source freshness; managed agent session creation, streaming, reopening, cancellation and native scheduling; Assistant UI rendering and interaction. Verify independent employee collaboration, learning, artifacts and usage as those capabilities are implemented. Preserve tenant isolation and actual effect authorization. Do not activate additional ingestion jobs initially. Direct provider integration is a later independent capability.

Discovery is complete within its read-only scope. Future application functionality and live integration checks belong to implementation assignments, not discovery prerequisites. Historical detailed evidence remains in PRs #3 and #4.
