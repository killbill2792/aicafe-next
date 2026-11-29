---
name: aicafe-development
description: Use for AI Cafe implementation, debugging, independent review, or runtime acceptance. Reproducible development setup, shared context, native design and verification.
---

Read AGENTS.md and ARCHITECTURE.md. Run `node dev/verification/kit.cjs context` to locate the current feature and evidence, then `node dev/verification/kit.cjs setup` once per checkout and `node dev/verification/kit.cjs check` after changes. Setup installs the pinned compiler, RTK OSS where supported and UI/UX Pro Max search and guidance; no global configuration. Use `setup --core` for backend-only hosts without Python or RTK support. Connector-only hosts use Git files and actual CI evidence, not invented shell results.

For UI, use `node dev/verification/kit.cjs design-search "AI conversational business management" --design-system -p "AI Cafe"` or a targeted UX/stack query, inspect the installed SKILL.md path printed during setup and apply [Apple HIG](https://developer.apple.com/design/human-interface-guidelines/). Verify the actual rendered preview. Use raw commands for tests/builds and failure diagnostics; optional RTK for Git status/diff/log. No subagents.

Map actual owning directories and public interfaces in feature-map.json. Run owned native checks, verify real provider connections and business outcomes for implemented slices, add narrow regression tests for concrete defects. Do not introduce runtime AI restrictions or redundant infrastructure. Run `node dev/verification/kit.cjs review <base-ref>`, inspect actual diff, record scope/evidence in PR template. Reconcile all agreed requirements, obtain clean independent Codex review and final-head CI, resolve findings and request fresh review after substantive changes. Do not self-approve or merge incomplete scope. See dev/verification/README.md for acceptance and scope. No additional production services, credentials or effects.
