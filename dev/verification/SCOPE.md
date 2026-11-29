# PR #7 — full development architecture and kit scope

PR #5 merged with GBrain omitted, GStack/PStack replaced by local practices, Apple HIG linked only, Playwright absent, RTK only optional, UI/UX search installed but not mandatory, runtime proof procedures not executable, and single-run token benchmark. PR #7 owner expanded the scope; these are gaps, not accepted substitutions.

| Requirement | Implementation | Required evidence |
|---|---|---|
| RTK | Existing checksum-pinned OSS, mandatory eligible Git reads, raw failure paths | Five alternating actual tokenizer benchmark pairs and failure rejection |
| GBrain | Stable release binary, local PGLite no embeddings, allowlisted Git snapshot, sync on content hash | Actual init, import, keyword recall and measured context output |
| GStack | Actual pinned upstream source and single-agent skills; upstream check detector configured using CLAUDE.md | Run native detector and trusted upstream verify gate; load original review/design skills |
| PStack | Actual pinned upstream source, original verification/root-cause/TDD/benchmark skills, decision log and statechart parser | Execute upstream ledger and parser; use skills where applicable |
| UI/UX Pro Max | Existing pinned real search engine/data | Actual UX and design-system search |
| Apple HIG | Current primary design guidance mandatory for UI | Review primary guidance and verify keyboard focus, control sizing, reflow and reduced motion against real browser fixture; apply to actual UI slices; no executable Apple package |
| Microsoft Playwright | Locked official package and Chromium, loopback-only local inspection and executable fixture | Actual browser interaction, screenshot, trace, desktop/mobile, cleanup |
| Development enforcement | Directory boundaries, actual contract metadata, raw checks, local acceptance, review/evidence workflow | Core and portable matrix plus integrated tool run |
| Single agent and isolation | No model delegation, no global hooks, no customer context, cache-only development tools | inspect actual environment, scope and CI |
| Final merge | exact-head CI and independent Codex review | clean independent findings and all scope evidence |

Application behavior, provider effects, and formal product invariants are verified with their implementing slices; the actual toolkit is in scope now. Full support is Linux x64 and Apple Silicon macOS; native Windows uses the portable subset and WSL2 for full kit. Any failed or unavailable required capability is a merge blocker. No self-approval.
