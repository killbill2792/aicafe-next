# Engineering authority

## Fundamental rule: enable intelligence, do not engineer it again

Luna already possesses intelligence. Our job is to enable it, not to dictate how it thinks. Give it authorized information, native model and infrastructure capabilities, discoverable tools, durable execution and reliable presentation. Let Luna independently determine how to understand, investigate, reason, plan, analyze, delegate, learn and accomplish unfamiliar objectives.

Do not hardcode task categories, reasoning sequences, analytical restrictions, tool selection, business investigation workflows or response formats merely to make particular examples pass. Do not reject valid model output because our presentation layer cannot handle it; adapt the presentation and preserve readable content. Prefer native capabilities and maintained upstream implementations to custom substitutes. When a capability fails, investigate the actual missing capability or infrastructure defect rather than adding question-specific instructions or restrictions.

This applies to every present and future capability. Enforce genuine authorization, tenant isolation, confidentiality, integrity, resource protection and effect safety at the appropriate execution boundary, not by trying to control Luna's reasoning. Any additional restriction must have an independently justified safety, correctness or resource requirement and evidence that it is necessary. Reviewers must reject unnecessary restrictions and verify generalization to unfamiliar tasks, not just the motivating example.

The north star is to replace the owner's day-to-day operational management, not merely assist when asked. Read the product outcome in ARCHITECTURE.md and the [approved research](docs/approved-research.md) before designing work. The prior research decisions remain valid; historical migration and legacy implementation assumptions do not. Evaluate every capability by whether Luna can proactively manage and verify outcomes without repeated owner prompts.

AI Cafe is a development-stage AI-native business operating system. Read ARCHITECTURE.md before implementing or reviewing any capability. The sole target is one Luna runtime, not a migration or compatibility project. This decision supersedes historical AI architecture. The old repository is not a development authority and ordinary workers must not consult it as an implementation blueprint.

Luna owns reasoning, investigation, planning and tool choice. Engineering supplies authorized data, native capabilities, reliable execution and presentation. Prefer established upstream implementations and native infrastructure. Do not hardcode question categories, analytical grammar, task workflows or answer formats. Do not recreate obsolete AI mechanisms under new names. Security, privacy, authorization, correctness, resource and spending protection are mandatory outcomes, not mandates to inherit particular implementations.

Reuse business services only after independent dependency and outcome review. A designated transfer integrator may inspect historical source for that purpose; import only reviewed components and their necessary dependencies. No wholesale copy, legacy AI runtime, compatibility routing or historical instruction corpus. Record provenance and tests for transferred components. Review new capabilities against the target architecture, including transitive dependencies; tests must establish outcomes rather than obsolete implementation behavior.

Use existing Supabase, OpenAI and Vercel infrastructure. Never commit secrets. No live migration, paid verification, production deployment, destructive changes or activation of duplicate jobs without explicit owner authorization. Develop with disposable databases and simulated external effects. Preserve original provider data, business history and tenant boundaries. Do not mistake a simulated or attempted effect for a confirmed outcome.

Own work through implementation, tests and review; report actual evidence and remaining gaps. Keep instructions consistent, concise and current. If a design conflicts with this authority, resolve it before coding rather than silently adding a compatibility layer.
