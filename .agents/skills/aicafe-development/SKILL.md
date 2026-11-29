---
name: aicafe-development
description: Develop and independently verify AI Cafe changes with the project development kit; use for implementation, debugging, review, or runtime acceptance.
---

Read the authoritative AGENTS.md and ARCHITECTURE.md for this assignment. Run `node dev/verification/kit.cjs context` for current feature ownership and evidence. For the first shell session run `node dev/verification/kit.cjs setup`; then `node dev/verification/kit.cjs check`. Connector-only hosts can read the same files and inspect GitHub Actions instead of pretending to have a shell.

Work on one assignment, one agent, one PR. Use actual native platform contracts and existing business infrastructure. Extend existing ownership directories in the map rather than registering every file. Add narrow regression tests for implemented behavior; correct root causes. Run actual native app checks when the app exists. For UI use the pinned design reference from `node dev/verification/kit.cjs design`, Apple HIG and real rendered verification. Do not execute unreviewed external scripts. Do not add runtime limitations, orchestrators or test-only dependencies to product execution.

Before review run `node dev/verification/kit.cjs review <base-ref>`, inspect the actual diff, and apply the evidence guidance in dev/verification/README.md. Record what was observed, exact commit, commands, redacted receipts and remaining specific gaps in the PR. No secrets or real customer content in logs. Request independent review as a separate assignment; resolve findings and rerun. No automatic merges or production effects. Prefer raw commands on failure; RTK is optional and never canonical. No GBrain store or multi-agent workflow.
