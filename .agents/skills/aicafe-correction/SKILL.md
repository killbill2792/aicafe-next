---
name: aicafe-correction
description: Use for recurring defects, owner corrections, regressions and verification-maintenance work in AI Cafe. Loads original PStack capabilities.
---
Run `node dev/verification/kit.cjs skill pstack correct` and follow its actual architecture-first correction workflow. Read relevant recent corrections and evidence in dev/verification/CORRECTIONS.md; reproduce the old failure, fix the highest effective layer, prove negative and positive behavior, update the existing feature map and correction record. For harness drift, load `skill pstack maintain-verification-skill` and run `maintain` (single agent serial source/live pass, no upstream subagents). For complex invariants run `statechart` against actual TLA+ or Lean artifacts; use `formal-smoke` only to check the toolchain. UI properties use `bombadil <loopback URL> <spec>` and actual local Playwright. Follow DEVELOPMENT.md and record verified outcomes in Git. Never change product AI capabilities to satisfy a development check.

For connector-only work, read the upstream pinned PStack SKILL.md through GitHub, use the actual repository correction tests and Actions logs, and report the exact head and run. Native hook activation is never a dependency.

For architectural drift, replay actual past changes with the diff gate and add regression evidence. Read dev/verification/ARCHITECTURE-REVIEW.md; require native necessity, ownership and replaceability evidence, not a provider blacklist.
