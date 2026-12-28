# Retire the app's own Toast pull: one path, MCP only

Status: plan, then implementation in the same PR. Owner direction (Dec 22): the app must not pull, copy, parse or
schedule anything from Toast on its own. Employees get POS data through MCP tools only, because every café may use a
different POS (Square, Clover, …) and the app must not add tables or parsing per vendor.

## Goal

1. **One path to POS data:** an employee calls an MCP tool, reads the provider's answer, and reasons about it. Nothing in
   the app reads, archives, schedules or interprets a POS vendor's data on the employee's behalf.
2. **Delete what is not used.** No second path is kept "just in case" next to the MCP path.
3. **Rules match the direction.** `AGENTS.md`, `ARCHITECTURE.md` and `DEVELOPMENT.md` currently tell agents to keep
   provider synchronization and the source archive, which contradicts `docs/intelligence-layer-plan.md:92`
   ("Nothing in AI Cafe may assume a particular system or copy their data"). Agents following the first three files
   rebuilt exactly what the owner now wants removed.

## Findings (evidence)

| # | Finding | Evidence |
|---|---|---|
| 1 | A scheduled job pulls Toast every minute in production | `vercel.json` cron `/api/cron/pos-sources` → `runPosSourceTick`. The newer archive tables are written now: `external_sync_checkpoints` 390 completions and `external_records` 118 source updates in the last 24 h (latest 02:33 and 02:27 UTC, Dec 22; 3,604 checkpoints and 21,280 records in total) |
| 2 | The older Toast sync already stopped | `toast_sync_runs`: last `daily` run Dec 1 12:05, last `repull_modified` Dec 1 18:10, last `backfill` Nov 25. Nothing runs against the 50-odd `toast_*` tables |
| 3 | The app parses Toast pages itself after each turn | `completedObservations` (`workforce.ts`), `observed-results.ts` (592 lines), `toast/observations.ts` (108 lines): items, modifiers, selections, checks, order bulk. Vendor-specific, and the D1 live test (Dec 22) produced no row from it; the only saved fact was the employee's own optional save |
| 4 | The app reads Toast again at review time and on "Compare" | `collectPeriod`, `comparePeriod`, `recheck`/`readWindow`, `flagSourceChange`, `ComparePeriod` button in Work. All depend on `evidence.windows`/`projection`, which only the capture in (3) creates. Production has 0 rows with `evidence.measurement` or `windows`, so none of it has ever run on real data |
| 5 | The written rules conflict | `AGENTS.md:41`, `ARCHITECTURE.md:36,66` keep "provider synchronization" and the "external source archive"; `docs/intelligence-layer-plan.md:92` forbids it |
| 6 | The MCP read path is separate and is what employees use | `business-mcp.ts` registers `toast_locations` and the generated read tools served by `toast/live-read.server.ts`, backed by `toast/client.ts` (credential, token lease, rate budget) and `readOperations.ts` |

The account is a test account nobody uses, so production data says nothing about whether any of this works for a real
café. These findings are about what the code does, not about usage.

## What is removed

**Scheduled pull and archive (nothing else calls these):**
- `app/api/cron/pos-sources/route.ts` and the `vercel.json` cron entry (the `/api/managed-lifecycle/supabase` cron stays).
- `src/integration/pos/source-sync.ts`, `toast/sourceSync.server.ts`, `toast/credentialHandoff.server.ts`.
- Archives: `toast/operationalArchive.server.ts`, `configArchive.server.ts`, `orderArchive.server.ts`,
  `paymentArchive.server.ts`, `externalData/archive.server.ts`, `externalData/pages.ts`.
- Normalizing adapter and helpers: `toast/adapter.ts`, `types.ts`, `stableOrder.ts`, `redact.ts`, `restaurantInfo.ts`,
  `webhookSignature.ts`, `readAllPages.ts`.
- Their tests. Env flag `AICAFE_POS_SOURCE_SYNC_ENABLED` is no longer read.

**App-side parsing and the evidence layer built on it:**
- `toast/observations.ts`, `application/observed-results.ts`, `completedObservations` and the `ObservedResults` plumbing
  in `workforce.ts`, and the `toastQuantities` re-export in `business-mcp.ts`.
- Evidence that only exists to verify a Toast read: `windows`, `projection`, `calculation`, `contentDigest`,
  `eligibleChecks`, `lineSales`, the signed `pageReceipt` returned by `sourceRead`, `collectPeriod`, `comparePeriod`
  (route, `canCompare`, the Work "Compare" button), `recheck`/`readWindow`/`flagSourceChange`, and the matching
  branches in `decision-review.ts` and `follow-up.ts`.
- What the user can see go with it: the Work "closed figures" list and its Compare action, the Toast-quantity stock,
  supply and margin forms in `follow-up.ts`, and the learned-review loop (`repeatedReviews`) that only ever ran on
  Toast evidence (no production row carried it). No vendor-neutral replacement is built here (added on 2026-12-28 for every source: phase 7 of the [intelligence layer plan](intelligence-layer-plan.md)). Reviews now compare the
  owner's reported measurement for the same metric, unit and period.
- `application/observed-results.ts` becomes `application/mcp-calls.ts`: only the generic MCP failure/recovery tracker
  that feeds the owner "Source check" handoff is kept. It reads no provider data.

## What stays (and why)

- **The MCP read path employees use:** `live-read.server.ts`, `client.ts`, `readOperations.ts`, `generated-tools.json`,
  `sourceDates.ts`, `retainPayload.ts`, `security/tokenCrypto.ts`, and the `toast_locations` / generated read tools in
  `business-mcp.ts`. Removing them would leave employees with no way to read sales. They are a vendor tool served over
  MCP, not an app-side pull. Making a second vendor pluggable (for example a Square MCP server) is a separate change and
  needs no new tables.
- **Everything vendor-neutral in the café knowledge loop:** the `cafe_knowledge` table, employee `remember`/`revise`,
  decisions with `review` and `choice`, owner reports, scheduled reviews, `outcome` and the daily brief.
  A review now rests on the employee's own reading through MCP and on the owner's report, not on an app re-read.
- **Database tables and data:** no table, function or row is dropped in this PR (AGENTS.md: no destructive migration
  without owner approval). The `toast_*` and `external_*` tables stop receiving writes from the app. Listed below as a
  follow-up that needs approval.

## One path, not two

- Reads: employee → MCP tool → provider. No app archive beside it.
- Saved evidence: the existing `cafe_knowledge` writer (`remember_cafe_knowledge`). No new table, tool or route is added.
- Reviews: the existing scheduled-review routine and owner report path. The automatic period re-read is deleted, not
  replaced.

## Rule changes (exact intent)

- `AGENTS.md` and `ARCHITECTURE.md` (duplicate sentence at `:41` / `:66`): replace "Provider synchronization runs
  independently through its existing authorized writer" with "AI Cafe does not synchronize, archive or parse POS data.
  Employees read it live through granted MCP tools."; replace "archived replicas" with "copied POS data".
- `ARCHITECTURE.md:36`: delete the external-source-archive and "transfer source ingestion" text; keep the rules on owner
  facts, no predefined financial views and no analytical router; state that POS access is MCP-only and vendor-neutral and
  that no per-vendor tables or parsers are added.
- `ARCHITECTURE.md:29` and `:48`, `DEVELOPMENT.md:25`: drop "historical data and synchronization", "duplicate
  synchronization" and "Verify independent provider synchronization".

## Rollout and production effect

- The cron stops on deploy. The 390-per-day archive writes stop. Nothing the owner sees depends on them today
  (0 consumers in the app after this change; the app never read the archive back).
- No migration. No env change is required; `AICAFE_POS_SOURCE_SYNC_ENABLED` can be deleted from Vercel afterwards.
- Existing decisions have no `windows`, so none lose a feature. Older rows that carry the removed fields are only read as
  plain JSON by the existing knowledge reader and are ignored.

## Verification

- `tsc`, unit tests and the architecture audit; the removed code must leave no dangling import.
- The business MCP still lists and serves the Toast read tools (`business-mcp.test.ts`), and an employee can still read
  and save a fact (`business-records.test.ts` for the generic knowledge loop).
- After deploy: confirm `/api/cron/pos-sources` is gone from Vercel crons and that no new `external_*` writes appear;
  ask Maya a sales question on the test account and confirm she answers through the MCP tools.

## Follow-up that needs owner approval (not in this PR)

- Drop the unused `toast_*` tables (about 50) and the `external_*` archive tables/functions (21,280 records, 3,604
  checkpoints today), after a backup decision.
- Decide whether the live Toast tools should become a vendor-pluggable MCP connection so a café on another POS needs no
  app code.
