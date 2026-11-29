# AI Cafe Development Kit

Start from repository root: `node dev/verification/kit.cjs setup`, then `node dev/verification/kit.cjs check`. Node 22+, Git, npm, tar, Python 3, Bash, Java 11+ (Bun pinned by bootstrap) and access to npm/GitHub are prerequisites. Full integrated toolkit supports Linux x64 and Apple Silicon macOS; native Windows portable checks are retained, full setup uses WSL2 Linux x64; unsupported RTK platforms use raw Git. `setup --core` installs only the compiler and measurement dependencies for offline/backend hosts with a populated npm cache. No root manifest, global config, hooks, provider credentials or runtime dependencies are changed. Full setup installs actual GBrain/GStack/PStack and official Chromium. Use brain-search, gstack-check, skill, pstack-log and browser commands per DEVELOPMENT.md; verify-tools executes integration smoke. The checkout-specific cache printed by doctor can be removed to uninstall. All tool revisions and integrity pins are in the two lockfiles. Ordinary application PRs run the core Linux checks; tool changes and manual workflow dispatch run the full OS matrix.

Use `context` for feature ownership and current Git revision; `review <base-ref>` for the exact diff review starting point; `design-search "keyboard focus" --domain ux` or `design-search "AI conversational business management" --design-system -p "AI Cafe"` for the pinned UI/UX Pro Max search, plus Apple HIG for design. The kit does not persist a design choice automatically. Use `rtk git status`, `rtk git log` or `rtk git diff` for mandatory compact output for eligible reads; raw Git for complete diagnostics and raw tests/builds always. `benchmark` reports actual o200k_base output tokens, bytes, exit codes and diagnostic preservation; not billed tokens.

## Architecture and native checks

The feature map is Git-backed, not a runtime registry. Assign actual source directories to one of the five owning blocks as they land. New files under a mapped directory are covered automatically. Paths are exceptions, not registration per file. Only the owner-declared public interfaces can receive a cross-block import; a connection names the consumer block, public file and reason, not every consumer. No application module is assumed; excluded historical files may be deleted. Feature map status is active or not implemented. New functionality outside this PR is an implementation task.

The checker resolves literal imports/re-exports, require and import types using TypeScript and root tsconfig. It rejects uncovered application source, overlaps, cross-block imports lacking public contracts, and application imports of development/test or excluded code. Computed imports, external unresolved dependencies, actual package exports, non-TS/JS and additional configs require build/semantic review; it is not a security sandbox. CI runs locked native npm checks when the root manifest and lock exist, otherwise reports not implemented. Adapt to the application-selected package manager as part of the first real slice, not a product restriction. A dependency name is not evidence of architectural duplication; inspect actual dependency additions and native alternatives.

## Review and evidence

Use the PR template to record agreed scope, feature IDs, ownership, actual code/contract, checks, and acceptance evidence. Compare the actual diff for duplicate provider infrastructure, unnecessary middleware, dependencies, tool schemas, SQL admission/timeout/row caps, tool-call limits, reasoning/output constraints, privacy and permissions. Justify any new restriction with demonstrated security, correctness, provider or resource evidence, native alternatives and the narrowest execution boundary. Do not impose reasoning or SQL shape, tool choices or output formats. Fix root causes; add a deterministic regression only for an actual defect or owned invariant. Consider formal verification for concrete race/idempotency/security state invariants where ordinary tests cannot reach meaningful cases. No speculative proof suite.

One agent per assignment; independent Codex review is a separate assignment. Reconcile every agreed requirement; obtain clean review and all relevant verification on the exact final head, resolve findings, request fresh review after substantive changes and coordinate merge. Do not self-approve or silently narrow scope. If review/verification unavailable, leave open with concrete blocker.

## Runtime acceptance for implemented slices

Test our owned code (identity mapping, auth/tenant boundaries, webhook authenticity, cancellation, idempotency, business data/effects, readable fallback); verify actual native provider access/contracts and end-to-end business outcomes. Use existing configured Supabase/Auth/data, Vercel, OpenAI and MCP, authorized Seiyun Cafe business, and safe read-only or synthetic checks. Do not request direct POS/admin credentials as initial prerequisites, modify real data, duplicate jobs or activate production effects. A real authorized read can be verified without provisioning a disposable schema; use synthetic identities or a sandbox for effectful/isolation tests where required. No mocked provider is live evidence.

| Slice | Observable acceptance evidence when implemented |
| --- | --- |
| Auth and business membership | Existing authorized sign-in, correct session/tenant mapping; deny unauthorized scope, revocation and cross-tenant reads |
| Business records/MCP | Official connection and scoped reads, source totals/provenance, continuation, denied revoked access; approved effect receipt and independent read-back; replay does not duplicate |
| Managed agents | Native execution/session IDs, streamed events, reopen, cancellation/recovery; actual business answer against source evidence |
| Autonomous work | Native execution while client closed/no new owner message, unsolicited result, follow-up and verified closure; pause/revoke prevents future unauthorized effects |
| Presentation | Real local app mobile/desktop and keyboard/focus, loading/errors/recovery, rich content and readable fallback in existing chat journey |
| Dynamic workforce | Unfamiliar employee role without code changes, edit/pause/remove, independent authorized state/collaboration, Luna identity preserved |
| Modularity | Connector or presentation replacement through public contracts without unrelated internals changing |

Record commit, environment, feature, expected and actual observable outcome, sanitized evidence/receipts and cleanup as PASS/FAIL/NOT IMPLEMENTED/BLOCKED. NOT IMPLEMENTED is not a blocker. BLOCKED is a concrete external prerequisite preventing an attempted verification. Do not invent tests for unimplemented application behavior. Formal proof and browser tooling are selected when an actual feature warrants them.

See TOOL-EVALUATION.md and SCOPE.md for decisions and scope reconciliation. Git remains authoritative; no shared index service or agent orchestration.

Apple HIG references: [Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility.md) and [Layout](https://developer.apple.com/design/human-interface-guidelines/layout.md). Inspect keyboard navigation, labels, sufficient contrast, target sizes/spacing, text enlargement and responsive reflow, reduced motion and readable non-color signals. Do not treat a screenshot or an automated check as complete accessibility evidence.

The original GStack verification gate uses the same isolated compiler cache as the kit via AICAFE_DEV_CACHE and the single exact canonical command declared in CLAUDE.md. Run `node dev/verification/kit.cjs gstack-verify` before review. Use `node dev/verification/kit.cjs playwright --help` for the official Playwright CLI. RTK benchmark runs five alternating raw/compact pairs and reports medians and individual measurements.

Native Codex project environment and hooks: run `node dev/verification/kit.cjs bootstrap` for fresh or resumed worktrees; `check`, `maintain`, `bombadil-smoke`, `formal-smoke`, `statechart <spec>`, `bombadil <loopback URL> <spec>` are executable capabilities. See DEVELOPMENT.md and CORRECTIONS.md. Hook trust is owned by Codex; cloud account configuration is not repository state.

[Host workflows](HOSTS.md): `start` and `finish` are the common repository-owned entrypoints. Codex hooks are optional; Claude Code and Cursor share canonical skills. Connector-only development uses exact-head GitHub Actions logs and the Git source of truth. Do not claim local execution from a connector.

For implemented app slices, the application-owned `verify:local` script (if declared in the locked native app manifest) runs via the same raw check locally and in CI. Use local deterministic browser checks and actual feature-owned specs, not Vercel previews. No speculative app verification script is required before the app exists.

[Architecture change evidence gate](ARCHITECTURE-REVIEW.md): `node dev/verification/kit.cjs architecture-audit --inventory` compares current source and runtime dependencies/contracts against main. `check` and `finish` reject undocumented material candidates before installing application dependencies. Independent exact-head review verifies necessity, native alternatives, authority and replacement impact. This is not a runtime deny list.
