# Development architecture

This specification governs software developers and coding agents building AI Cafe. ARCHITECTURE.md governs the product and its autonomous employees. Engineering gates do not constrain product reasoning, SQL or native capabilities.

## Required environment
Before implementation, run `node dev/verification/kit.cjs context` and `node dev/verification/kit.cjs setup` once per checkout; run doctor to confirm availability. Use `node dev/verification/kit.cjs rtk git status|diff|log` (choose one command) by default for eligible Git reads. Use raw commands for tests, builds, diagnostics, unsupported operations or incomplete output. A genuinely unsupported host must document the limitation and use raw equivalents; do not silently skip setup. For UI work use the installed UI/UX Pro Max search and Apple HIG, and local Playwright browser verification, not Vercel preview deployments. Keep all tools development-only.

## Environment-first repair loop
Apply the environment-first principles recorded in dev/verification/TOOL-EVALUATION.md: architecture and deterministic checks first, runtime evidence and selective formal verification next, independent judgment last.
1. Identify the owning block, intended outcome, existing interfaces and acceptance evidence.
2. Implement the smallest coherent change using native capabilities.
3. Run deterministic architecture, dependency and native checks. Exercise actual behavior, including rendered desktop/mobile UI and relevant failure cases.
4. On failure, reproduce and identify the root cause. Repair the underlying design, implementation or development environment as appropriate, not just symptoms. For UI defects inspect actual rendering, interaction, accessibility and layout; correct the design and rerun browser checks.
5. Add a narrow regression test or deterministic guard for recurring concrete defects. Do not weaken tests to pass or introduce product reasoning restrictions. Material architecture changes require owner approval.
6. Repeat verification until the agreed scope is complete. Record commands, results, RTK usage or concrete exceptions, browser evidence where relevant, and limitations. Run kit review against the base and obtain independent Codex review of the exact final head. Resolve findings and repeat affected checks before merge.

One coding agent per assignment. No automatic merge, extra paid infrastructure or production deployment without authorization. CI enforces observable boundaries and checks; repository instructions cannot guarantee external host behavior. Do not claim execution without evidence.
