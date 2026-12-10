# Architecture review: complete change coverage, not a runtime policy

ARCHITECTURE.md is the product specification. PR #6 added AG-UI dependencies, a conversation wire contract and INTELLIGENCE_ORIGIN HTTP proxy; PR #9 inherited that contract in a design proposal. Existing import-only checks passed. The defect was introducing and propagating architecture without native-first necessity, authority and replacement evidence—not the choice of AG-UI itself.

## Invariant and workflow

Run `node dev/verification/kit.cjs setup --core`, then `node dev/verification/kit.cjs architecture-audit --inventory` against the trusted main/PR base. Every added, modified or deleted Git artifact receives an exact before/after fingerprint, including source, tests, tooling, configuration, documents, unknown formats and nonregular entries. No filename, extension, directory, workspace, package manager or launch syntax suppresses this coverage. Committed snapshots use Git blob bytes and entry kinds; local snapshots use the index for unchanged files and actual changed/untracked nonignored files. Stage/commit to obtain the same Git-normalized bytes on every host. Ignored local artifacts and external deployments are not repository evidence.

The sole self-referential exception is architecture-decisions.json: its schema, immutable historical records, exact current candidate coverage and stale/duplicate rejection are directly validated, instead of hashing its own new hashes. The feature map, native authority inventory, scope declarations and verification code themselves are fingerprinted. The initial migration uses the explicit reviewed scope/authority projection for semantic comparison of the existing baseline; the added metadata still has raw fingerprints.

A small second layer provides useful JS/TS AST, ownership, dependency, package configuration/command, infrastructure, environment, transport, wire, native capability and contract diagnostics. These are signals, not a proof of runtime reachability or semantic necessity. Package scripts are recorded verbatim, not parsed. Arbitrary commands, aliases, future package managers and unknown languages cannot cause a changed artifact to disappear. The existing boundary checker enforces public imports for mapped product JS/TS.

`architecture-scope.json` declares exact individual non-runtime paths, with role and concrete reason. No directory or filename patterns are exemptions. New paths are product/unknown by default. These declarations affect semantic diagnostics and the JS/TS ownership checker only; **all bytes of declared test/development artifacts still need coverage when changed**. Invalid, duplicate, missing or framework-entrypoint claims fail. Product JS/TS imports of declared non-runtime files fail the boundary checker. An independent reviewer must verify each new/changed role and whether actual deployment, entrypoints or indirect execution makes it runtime; a role assertion is not proof. When a command/config changes which files run, its fingerprint requires fresh review even if the target bytes are unchanged. Do not invent a runtime reachability parser.

## Evidence, proportional to materiality

Group related candidates in one record in architecture-decisions.json. Routine work can use a single concise non-material record covering its exact fingerprints; no owner approval or fabricated provider comparison. A material decision needs actual evidence and existing approved scope or explicit owner authorization where required. Strong structural signals cannot be covered by non-material dispositions.

| Field | Material record |
|---|---|
| id, title, owner | Unique ID, concise description, one of five product blocks |
| necessity | Demonstrated gap; not speculative future infrastructure |
| nativeAlternatives | Array of {name, reference, result}, primary HTTPS references and actual comparison |
| ownership, capabilities | Authoritative owner, identity/data boundary, affected authority IDs, duplicate-authority risk |
| replacementImpact | Which adjacent adapters change, why other blocks remain independent |
| authorization | Approved scope or material owner approval reference |
| evidence | Array of {path, observation}, actual repository evidence and limitations |
| changes | Exact {id,before,after} from inventory, null for absent side |

For a non-material record use id, title, owner (product block or development), disposition: "non-material", rationale, evidence and exact changes. Explain why actual contents, role and execution/contract impact introduce no material architecture change; e.g. a static asset or existing unit test correction. Only candidates marked nonMaterialEligible can use this form. Group ordinary internal code and tooling changes rather than fabricating a decision per file. Existing records are immutable; fresh content fingerprints need fresh evidence. The gate validates coverage and schema, not truth of the author's rationale.

Review the full actual diff, scope claims, evidence and materiality. Independent Codex review is mandatory for substantive and uncertain changes as specified in AGENTS.md, including changes to this gate, scope, CI workflow or review policy. Inspect native alternatives, duplicate authority, service boundaries, identity/data ownership and replacement impact. Routine non-executable editorial edits do not need a separate Codex request; a mechanical rebase can retain applicable review only when unchanged reviewed semantic diff and relevant base context are demonstrated. The enforcing audit and exact-head applicable CI never disappear. No required clean review or checks, no merge. This is portable repository development verification, not restrictions on product AI reasoning, SQL, tools, outputs or execution.

## Root-cause correction

Repeated reviews exposed that guessing runtime scope from paths, frameworks, package fields, workspace selectors and launcher commands creates an unbounded exception list. The correction is the coverage invariant, with targeted semantic diagnostics and explicit reviewed roles. Real Git regression tests vary names, languages, commands (including pnpm recursive execution and hypothetical launchers), artifact kinds, additions/deletions and unchanged entry declarations. CI also replays immutable historical PR #6 and #9 without executing their source or installing their product dependencies. These tests establish candidate visibility, not a universal semantic classifier. Record actual native comparisons, tests and limitations; no additional product infrastructure.
