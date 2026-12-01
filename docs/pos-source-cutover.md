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
