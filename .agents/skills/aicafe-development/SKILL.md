---
name: aicafe-development
description: Mandatory AI Cafe development architecture, tool use, local verification, review and root-cause correction.
---

Read AGENTS.md, DEVELOPMENT.md and relevant ARCHITECTURE.md sections. Use `node dev/verification/kit.cjs start`, `context`, `brain-search "<topic>"`, and `gstack-check`. Use the original skills through `skill gstack review|health|design-review|qa-only|build-check` and `skill pstack correct|architect|principle-fix-root-causes|tdd|create-verification-skill|maintain-verification-skill|benchmark-checklist|show-me-your-work|statechart|create-formal-verification-skill` as appropriate (choose one). Read full applicable source skill; no delegation, auto-ship, or external model workflows. RTK eligible Git reads; raw tests/builds.

For UI actually run design-search, apply current Apple HIG and local Playwright. Inspect desktop/mobile rendered evidence and interaction; correct root causes and rerun. Record evidence and material decisions with pstack-log; run check and review, reconcile all agreed scope and request independent Codex review for substantive or uncertain changes under AGENTS.md; record routine-edit or unchanged-reviewed-diff rationale when no new review is needed. No product runtime restrictions or tooling. See DEVELOPMENT.md for complete requirements.

Every terminal host uses the same start and finish commands. Optional native Codex environment/hooks initialize when trusted; neither is mandatory. Connector-only agents read this skill and DEVELOPMENT.md through GitHub, then inspect actual exact-head Actions logs. For repeated mistakes use the discovered aicafe-correction skill. `bombadil-smoke` and `formal-smoke` exercise actual toolchains; `bombadil <loopback URL> <spec>` and `statechart <spec> [args]` use upstream tools for implemented features. See DEVELOPMENT.md for project-scoped hooks and cloud environment limits.

Before material dependency, protocol, service or cross-block choices run `kit architecture-audit --inventory` and follow dev/verification/ARCHITECTURE-REVIEW.md; record exact evidence, not a self-approved architecture decision. Independent review checks native alternatives and replacement impact.

Use complete Git artifact coverage and grouped non-material evidence for ordinary changes; declare exact non-runtime paths with concrete reasons. Never infer runtime role from directory names or launcher syntax; independent review checks actual role and materiality.
