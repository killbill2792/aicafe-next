## Change and ownership
Feature / user journey, owning block, public connections, and why the smallest native implementation is sufficient.

## Fresh upstream evidence (material capabilities)
Date checked, official release/API reference, installed/effective version or service contract, availability, current code owner, replacement/deletion or concrete gap, and parity evidence. Refresh before final independent review/merge and after relevant upstream changes. Link existing architecture decision; no separate implementation authority.

## Verification evidence
Commit and environment, actual command/exit or observed business outcome, sanitized evidence links, and any not-implemented or specifically blocked checks. Distinguish test fixtures from live services.

## Independent review
Review the actual diff for unnecessary infrastructure or dependencies, authorization/data integrity, native capability preservation (SQL gates/timeouts, tool or output limits, orchestration, middleware), and feature placement. Justify any added restriction by concrete evidence and native alternatives; no arbitrary model-behavior constraints. Record findings and corrected root causes. Request separate single-agent review; no self-approval. Future functionality is not a blocker.

## Mandatory merge readiness
- [ ] Every agreed scope item is implemented and linked to verification evidence; no silently deferred requirements.
- [ ] Relevant tests and actual integration checks pass for the agreed scope.
- [ ] Independent Codex review confirms scope completeness and correctness; all findings resolved and final head reviewed.
- [ ] Material native-capability evidence is current at final review; relevant releases reconciled and superseded executable paths retired (or concrete gap recorded).
- [ ] Required checks pass on the exact final head. Any scope reduction has explicit owner approval.
Do not merge if any required item is incomplete or unverified.

## Mandatory development evidence
Record GBrain query/source, GStack detector/review and applicable original PStack skill/decision evidence, RTK use or raw diagnostic exception, and for UI changes UI/UX Pro Max search, Apple HIG references and local Playwright interaction/screenshots. Do not substitute fixture evidence for app behavior. Explain any concrete unavailable required capability; do not merge incomplete agreed scope.

Record actual native environment initialization and lifecycle evidence where applicable, PStack correction or maintenance findings, Bombadil property/trace or TLA+/Lean statechart proof when relevant. Never mark unverified host activation or app behavior as passed.

## Material architecture decisions
Record `kit architecture-audit --inventory` and decision IDs (or no candidates). For each material decision link necessity evidence, actual native alternatives, authoritative capability owner, identity and cross-block contracts, duplicate capability risk, replacement impact and material owner authorization if outside approved architecture. Independent Codex review must explicitly assess these at final head; author-supplied evidence is not approval.

For conservative audit candidates with no architectural effect, record exact-fingerprint non-material disposition, rationale and evidence; independent reviewer confirms materiality. Do not invent native alternative comparisons for static assets.

Account for every exact Git artifact change with grouped evidence (routine non-material or material decision). Inspect explicit non-runtime role changes and actual runtime reachability; no path/launcher-based waiver. Independent review evaluates actual scope and rationale.
