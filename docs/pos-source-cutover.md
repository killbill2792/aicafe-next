# POS source-only cutover — owner-directed continuation of #14

Status: partial extraction; not active ingestion, not merge-ready. Owner directive 2026-12-01: retire legacy AI Cafe completely; retain source data, business information and required Next infrastructure; no canonical metrics or predefined financial calculations. Reuse existing provider connections and source capture. Existing PR #14 owns retirement/cutover while #13 remains application integration. No competing writer.

Exact legacy source: [PR #618 at 86a853d6b3299d589b8075176e50b64040b61e9b](https://github.com/killbill2792/aicafe/tree/86a853d6b3299d589b8075176e50b64040b61e9b). Live read-only census: one Toast mapping, one Toast credential row, one POS connection, latest original Toast observation 2026-12-01 19:30:25 UTC, 30 public cv_ views; replacement payment reconciliation and four-argument fee writer absent. No secret values read. Existing external_commit_page, external_read_observation, external_discover_resources, external_note_availability, toast_claim_auth_lease, toast_commit_auth_token, toast_release_auth_lease, toast_claim_client_budget, toast_invalidate_token_if_match and toast_ingest_order_revisions are installed; existence does not establish source-only semantics. No deployed Supabase Edge Functions observed.

Legacy vercel.json schedules /api/cron/toast-sync every ten minutes; existing route also conditionally dispatches Square. Current Next architecture originally deferred independent ingestion. The owner's referenced Toast plugin endpoint must be identified before creating another connector. Official provider docs: https://doc.toasttab.com/doc/devguide/apiOverview.html and https://doc.toasttab.com/doc/devguide/authentication.html.

## Extraction and exclusions

Preserve existing provider API authentication, encrypted credential compatibility, source payload redaction, source archive/checkpoints, per-record source facts, provider webhook validation and original tests. The first extraction contains common source archive and credential primitives, not an activated route. Path layout follows the existing integration block; test-only credential environment isolation added. No new runtime dependency, schedule, provider call, production migration, or credential transfer.

Do not apply legacy #618 unchanged: its four-argument pos_refresh_daily_fees writes daily_rollups and sums sales/quantity, its payment reconciliation view retains estimated fees, and its import paths still invoke rebuildSalesFactRollups, afterToastImport/refreshDerivedForBusiness and the rollup refresh queue. These are not the desired final source-only model. Preserve actual provider observations, identity, revisions, coverage and authorization. Replace #14's existing retirement guard only when independent source capture and actual payment evidence work without those legacy paths. Existing source routines may themselves call legacy derivatives; inspect bodies and triggers.

## Remaining acceptance

1. Identify the existing Toast plugin/config and reuse one authorized connection. Reuse encrypted credential key only through protected deployment secrets if required; no secrets in Git.
2. Transfer independent ingestion and webhook/scheduling ownership, preserving native checkpoints, leases, pagination, source permissions, revision and retry semantics; inspect Square before shutting down the shared route. No duplicate writers or employee-controlled routine synchronization.
3. Separate actual source/coverage/recovery records from daily_rollups, estimates, legacy analytics, alerts and derived refreshes. Classify historical non-reproducible derived values before deletion. Retain native RLS/identity and Next workforce records. No CASCADE or original business data deletion.
4. Reconcile all 30 public CVs and dependencies (not just nine currently targeted). Resolve source/customer helper dependencies. Extend the existing disposable source regression and Next lifecycle test for source parity, repeated/revised events, failure/recovery and no metrics dependencies.
5. Exact-head TypeScript/build/test and architecture ledger verification against #13, then deploy and prove real source ingestion before disabling legacy cron/webhooks and retiring database objects. Do not request another Codex review without owner approval.

## Immutable original blobs

- `lib/externalData/retainPayload.ts` — `a3951846193876435dc700eabd13ef6a8ebfa5f0`
- `lib/externalData/retainPayload.test.ts` — `5837e4de082acca385b4f1aaff2f04a302aed3bd`
- `lib/externalData/pages.ts` — `db506def84c56cfa1c7d2e5d89f50f97e4906a1e`
- `lib/externalData/archive.server.ts` — `e3f503992307faa24bf20a19f87203e8dc538777`
- `lib/externalData/archive.test.ts` — `bdfce8439506f2a24ab5773f51aec637b3eca35b`
- `lib/security/tokenCrypto.ts` — `62a1730fd9974589b0943436de5b9ddbe0275d96`
- `lib/security/tokenCrypto.test.ts` — `5f9c5ac43321714742f7662ef0fcb0849fa67a03`

Developer documentation only, never injected into employee prompts.

## Universal source architecture (owner reaffirmed December 1)

The authoritative foundation is merged legacy [PR #593](https://github.com/killbill2792/aicafe/pull/593), merge dcd9e2d853ab479d4f62c67e26782d690b5c4d48: provider/account/resource/stable key, original JSON and changes, observation membership, native checkpoint/permission/relationship metadata. Its existing public external_commit_page is the writer. Do not recreate it or require a normalized POS-specific financial schema. The previous screen/metric parity requirement is superseded for Next, not the source-retention or tenant boundaries. Source payloads retain unfamiliar fields, null versus missing, and source order. Provider connectors handle only authentication, scope, pagination, source identity and transport. AI employees calculate with authorized native SQL.

A read-only live census found 13,128 unsuperseded Toast order originals, no duplicate scoped source keys; 12,710 historical originals lack an indexed source_updated_at even though every record has original modifiedDate, guid and businessDate. Preserve exact historical capture keys; do not start a second order resource. The new source-only order observation uses the existing universal archive, reuses scoped existing identity and refuses stale unindexed history. No call to legacy import/rollup RPCs. The existing payment source reader no longer calls the derived fee writer. Official Toast ordersBulk businessDate vs modification-time window and numbered pagination: https://doc.toasttab.com/doc/devguide/apiOrdersGetDetailedInfoAboutMultipleOrders.html. The source path is not activated, and no completeness claim is made for the remaining labor/catalog/void/refund/backfill scheduler, real provider acceptance, or native database parity. Stop the legacy writer before activation; two writers cannot guarantee the same capture key. Verify immutable history and source_context semantics on the real migrated database.

Remove the employee-facing aliases for persisted daily/hourly/employee sales rollups and daily fee candidates/facts as part of the existing retirement migration (no production DDL yet). Historical source evidence must be classified before physical deletion. No new application analytical layer.

## Transfer of operational ownership

Reuse the original PR #593 historical parity, [exact source baseline](https://github.com/killbill2792/aicafe/actions/runs/46085389352) and [#618 passing DB regression](https://github.com/killbill2792/aicafe/actions/runs/46717812095/job/142894833415). No full historical order reimport. The current production archive is still populated by legacy (December 1 source receipts for orders, labor, configuration, stock, payments and cash). Only the demonstration POS connection is present in pos_connections; actual Toast uses its separate verified credential/location tables; no active Square merchant discovered. Do not add a fake Square account.

Next now includes one default-off Vercel cron route /api/cron/pos-sources with the same ten-minute cadence. It uses the existing Toast verified mappings, provider client, universal observation writer/checkpoints, native toast_claim_poll/finish_poll lease, original order watermark, source payment list/point receipt recovery, labor and menu source capture, original operational source collection through the already deployed toast_stage_operational_batch (which calls external_commit_page), restaurant/configuration source capture. No calculated fee or rollup refresh. The old operational state is retained for existing source timing/retry only. The route is server-only and validates the existing CRON_SECRET. It requires existing credential compatibility secrets TOKEN_ENCRYPTION_KEY and SUPABASE_SERVICE_ROLE_KEY in the Next production environment and AICAFE_POS_SOURCE_SYNC_ENABLED=true only after disabling legacy ingestion. Inspection of accessible Next environment names found neither credential key. Never put them in Git or chat. Vercel connection lists only Next, so legacy stop/credential transfer is not verified. Existing provider webhook transfer, full historical payment detail coverage, source-specific recovery edge cases, exact-head test and production proof still required; do not claim completion from copied code. Source parity recheck is incremental only.

### Exact cutover blocker disposition

Legacy Vercel project is **cafe-profit**, not a project named aicafe. Its production environment contains sensitive (write-only) TOKEN_ENCRYPTION_KEY and SUPABASE_SERVICE_ROLE_KEY; Next has neither. Reuse the same key securely through the Vercel project environment configuration; the GitHub/Vercel connector cannot recover a write-only value. Existing webhook subscription table has zero rows; the active Toast path is polling. Do not invent a live webhook or block the current polling transfer on setting up a new subscription. Keep the existing signature verifier for future configuration. Old order watermark verified at 2026-12-01 20:38:19 UTC. Prior source parity is not being rerun wholesale.

The two public retirement migrations now check the actual Next universal incremental receipt, not obsolete fee writer existence. The prior fixture's fake fee RPC/view is replaced by an explicit disposable checkpoint receipt. This is only a necessary database precondition, not proof that Vercel legacy jobs stopped. Apply public retirement separately after verified live source transfer. Never install legacy #618 financial SQL just to satisfy a guard. No production database mutation or secret access.
