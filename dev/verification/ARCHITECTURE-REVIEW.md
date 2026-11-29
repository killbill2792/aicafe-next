# Architectural change evidence gate

This is a development-only correction, not a runtime policy. ARCHITECTURE.md remains the product specification. The authority inventory is a small machine-readable projection of its existing five blocks and native authorities, not a new provider abstraction. Use one authority for each capability; thin adapters may translate without owning the provider's state.

Before adding a dependency, protocol, service boundary, persistence/scheduling/identity mechanism or public connection, run the shared command:

```sh
node dev/verification/kit.cjs setup --core
node dev/verification/kit.cjs architecture-audit --inventory
```

The comparison includes the trusted base (CI PR base SHA, or merge base with origin/main locally; explicit --base accepted for local investigations) and current tracked/untracked source. It identifies additions, changes and removals in runtime dependency manifests/lock closure, external imports, service/SQL and declarative infrastructure configuration (including Terraform, Kubernetes, HCL, JSON, YAML, TOML and common deployment manifests outside explicit development/test paths), environment accesses, transport calls/wire formats, endpoints/client surfaces outside the presentation owner, capability-bearing operations, public interface code, actual cross-block imports, ownership and connection metadata, and architecture proposal documents. The gate uses hashes instead of printing source values. Coverage is default-on for repository artifacts outside known development and explicit test surfaces, not an allowlist of supported product languages or filenames. Known non-JavaScript source and dependency manifests receive explicit candidates; unfamiliar files, extensionless launchers, binary artifacts, Git links and symlinks receive conservative candidates rather than disappearing. Package startup/build commands, workspace/export configuration, overrides and deployment workflow additions are reviewed as possible runtime changes. The native JS/TS scanner remains targeted so ordinary internal source changes do not require an architecture record. The existing import gate prevents runtime JS/TS imports from exempt test/fixture paths. An unclassified artifact is a prompt to identify its purpose and actual architecture impact, not a conclusion that it introduces a service. Group related changes in one decision. Fingerprints preserve sorted file/value occurrences, including repeated occurrences in a file: copying or moving an existing boundary into another source file changes the fingerprint. Configuration candidates are conservative; document the actual service impact rather than inferring a new service from the extension. It is conservative: a candidate is not a verdict, and arbitrary semantic duplication, aliased/dynamic operations, nonliteral wire contracts or undocumented decisions cannot be inferred perfectly. The reviewer checks actual diff, provider capabilities, identity/data ownership and replacement impact. No hardcoded protocol prohibition. Ordinary internal code, client components within the existing presentation owner, and dev-only npm dependencies are not decision candidates.

For every material change append one record to architecture-decisions.json. Use a concise group of related changes rather than a record per package; copy exact id, before and after fingerprints from inventory. Evidence must reference existing repository artifacts (tests, measured comparisons, source or a design proposal); cite primary native alternative sources and observed comparison. Required record fields:

| Field | Meaning |
|---|---|
| id, title, owner | Unique decision and responsible block |
| necessity | Demonstrated product gap; not convenience or a speculative future service |
| nativeAlternatives | Array of {name, reference, result}; actual native options tested/researched and what was observed |
| ownership | State/authority owner, adapter responsibilities, identity/data boundary, no second authoritative implementation |
| capabilities | IDs from architecture-authorities.json; identify all affected capabilities and duplicate-authority risk |
| replacementImpact | What would change if either adjacent block were replaced; why unrelated blocks stay unchanged |
| authorization | Owner approval reference for material decisions outside approved architecture, or precise existing approved scope; independent reviewer verifies |
| evidence | Array of {path, observation}; specific actual evidence and its limitations, distinguish design-only evidence from executed product checks |
| changes | Array of {id, before, after} from actual inventory (null for absent side) |

Existing records are immutable historical evidence. New records must cover exactly the current change fingerprints; no stale acceptance or blanket waiver. The gate does not grant architecture approval, attest evidence truth, or replace independent review. Request independent Codex review explicitly of the decision, scope, native alternatives, duplicate authority, ownership and replacement impact on the exact final head. Do not merge with unresolved findings, unapproved material decisions or incomplete required evidence. No branch-protection or automatic merging changes.

## Incident evidence and correction

PR #6 at 1ed1b58 introduced @ag-ui/client and @assistant-ui/react-ag-ui, HttpAgent/useAgUiRuntime in the client, AG-UI history/stream/A2UI action contract, and a runtime INTELLIGENCE_ORIGIN HTTP boundary carrying the user bearer and selected business ID. The existing feature map puts app/ under application ownership even when presentation and application responsibilities are combined. PR #9 at 1f322d7 is design-only: its document commits to translating managed history/events into that proposed contract. Its author subsequently suggested in-process composition to avoid needing a deployed origin; that is not yet implemented at the audited head. Neither PR is merged. AG-UI may be justified; the defect is adoption/propagation without an explicit native-first architecture comparison and replaceability evidence.

Root cause: the prior verifier checked mapped local TypeScript imports, accepted arbitrary runtime manifest packages, skipped external/unresolved dependencies, treated same-block files as harmless and did not check proposals or changes to public contract declarations against the base. The old checker remains useful for private imports but cannot enforce necessity. PStack correct prioritizes architecture, then types/lint, then regression and docs. Since the product is greenfield, introducing another runtime abstraction would worsen the defect. The new diff gate is the highest effective development layer. Reduced regression tests demonstrate the prior omission, and CI replays both immutable historical PR heads without executing their source or installing their dependencies. The actual gate fails before native app npm install.

Run kit check or finish locally/CI; use normal independent review for material decisions. A connector-only contributor reads actual CI inventory/logs and uses the same exact-head gate. No service or proprietary agent integration required.
