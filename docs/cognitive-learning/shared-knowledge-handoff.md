# Café-owned knowledge — implementation coordination and acceptance evidence

Status: design-only catalog and implementation-decision addendum to #43, separated from #35 per Rule 21. Current production capability is private employee learning only. This is a scoped implementation handoff for [owner requirement](https://github.com/killbill2792/aicafe-next/pull/35#issuecomment-7396948716), not a production architecture approval or a completed feature. Main inspected at f1c1b08963d8d98f41eede3430b5f03b83f738e7. Reuse the research in [#43](https://github.com/killbill2792/aicafe-next/pull/43); do not reopen the overall architecture.

## Read-only catalog inspection (2026-12-04)

An authorized Supabase connector query inspected information_schema.columns and pg_constraint for the named existing relations. The matching project contains the actual workforce and legacy café relations. No row values, identities, secrets, archived POS records, changes, or production execution were retrieved or performed. Metadata shows:

| Relation | Keys and provenance/scope fields | Treatment |
| --- | --- | --- |
| aicafe_workforce.lessons | PK business_id, employee_id, id; composite FK to employees; topic, lesson, source, revision, author, created_at, updated_at, revoked_at | Preserve private contract; employee-owned identity is not a café-owned key. |
| public.owner_facts | PK id; business FK; fact_key, value_json, unit, period_scope, source, created_by (auth.users FK), created_at, updated_at, superseded_at, forgotten_by | Candidate canonical owner knowledge; explicit period/source and supersession must be preserved. Do not duplicate or directly expose private owner rows. |
| public.cafe_notes | PK id; business FK; topic, note, basis, created_at, confirmed_at, retired_at, retired_by | Candidate enduring confirmed notes; no employee contributor or revision field. Do not repurpose as an unreviewed shared write store. |
| public.ingredients; ingredient_unit_conversions | Ingredients have business FK, archived_at; conversions use ingredient FK and unique ingredient/unit | Preserve canonical references; tenant scope derives from ingredient ownership. |
| public.ingredient_prices | Ingredient FK; effective_from, source, recorded_at, source_expense_line_id, source_stock_line_id, original_pack | Preserve date and source; do not assume all prices are owner-entered. |
| public.recipe_lines | PK menu_item_id, ingredient_id; FKs to menu items and ingredients; quantity, display units | Preserve relationships; verify both parent scopes and provenance before exposure. |
| public.menu_items; modifier_recipes | business FK, POS identities, catalog_source, catalog_last_synced_at, POS metadata, publication state/version/observation fields | Mixed provenance; do not wholesale copy, expose or treat provider history as owner knowledge. |
| public.catalog_cost_history | business FK, kind, entity_id, row_id, observed_at, effective_from, price_recorded_at | Observation history, not automatically owner-authored fact or current value. |

Column/constraint metadata is not evidence that every row is owner-entered or that current grants authorize an employee read. Content provenance and canonical source writers still require domain-owner verification; unknown origins remain excluded. Preserve provider writer, sync and archive unchanged.

## Proposed minimum implementation contract for domain owners

The current [store](../../src/business/workforce-store.ts), [grant-bound application](../../src/application/workforce.ts) and [MCP](../../src/integration/business-mcp.ts) already implement current employee authorization, idempotent exact-ID writes, compare-and-swap revisions and owner precedence. Reuse these within the same private database/application boundary, with separate explicit business ownership for shared records, not a removed employee predicate. No direct employee SQL, legacy reader, automatic transcript capture, scheduler, vector service or second runtime.

- Team 1/data-access: choose a business-owned stable key and preserved contributor attribution independent of employee replacement; reuse revision/retirement semantics, existing current-grant transaction and protected response release. Explicit contribution and discovery scope, owner correction and retirement; maintain private lessons and task assignment independently. Agree on the actual MCP and owner API contract, and prove separate tenant/grant boundaries. No broad grants or production migration from this PR.
- Team 3: classify canonical legacy owner knowledge and mixed provenance; maintain source references, effective periods, correction and conflict handling; never import replica records. Confirm whether a narrow authorized interface can reuse canonical facts in place.
- Team 6: universal expertise stays separate, no café-derived data in shared Skills.
- Team 5: independent verification after actual integration and exact-head green; not a review request yet.

## Future implementation verification contract

[The existing test-only evidence oracle in #35](https://github.com/killbill2792/aicafe-next/blob/6285bb7bd90f8b013af1d205c7b4668539a193ca/tests/cognitive-learning/shared-knowledge-evidence.cjs) is an API-name-independent, test-only normalized evidence oracle. It verifies cross-employee fresh recall without delegation, business ownership and contributor attribution, owner correction, replacement survival, retirement, private/task separation, cross-café isolation, revoked access, no resurrection, duplicate prevention, current-evidence use and no authorization from memory. It expects observed retrieval calls, response bytes and elapsed time; tokens must be reported only if measured.

[Its existing self-checks](https://github.com/killbill2792/aicafe-next/blob/6285bb7bd90f8b013af1d205c7b4668539a193ca/tests/cognitive-learning/shared-knowledge-evidence.check.cjs) exercise this oracle using constructed observations, including eleven negative controls. These are NOT production or disposable-app shared learning results. The existing private learning acceptance remains real MCP/DB when executed. Do not report shared acceptance as passing until a real two-café disposable adapter supplies independent DB snapshots, actual grant/HTTP/MCP responses, fresh session IDs and emulator execution counters to this oracle. The normalized shape is test-only, not a new model-facing schema or a new runtime. In the actual adapter, verify owner correction precedence with conflicting new IDs, exact current vendor reads, contributor replacement and revocation at protected response release; record all missing coverage explicitly.

The owner-required shared capability remains a future implementation/review gate for the separate café knowledge work, independent of CI infrastructure. Per Rule 21, #35 finishes its existing recorded test-only slice; no shared runtime is asserted or required for that slice. This addendum does not duplicate #43's architecture comparison and does not authorize production changes. Do not make the current private tests pass by simulating sharing or relaxing isolation. CTO and owning blocks must coordinate production implementation and exact architecture evidence before final review.
