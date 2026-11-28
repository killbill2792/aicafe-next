# AI Cafe — target architecture

## North star: replace the owner's daily operational role

The owner should be able to step away from day-to-day management. Luna and its management workforce should independently understand the business, observe authorized information, identify problems and opportunities before being asked, research causes and options, decide and act within delegated authority, coordinate employees who perform physical work, follow up until outcomes are verified, adapt to changes and proactively tell the owner what matters, what was done, what remains unresolved and which decisions genuinely need the owner. This is not a dashboard, reactive chatbot or collection of fixed automations. Success is sustained business management without the owner having to prompt each step. Ownership, legal responsibility and reserved decisions remain with humans.

The already agreed upstream decisions and inspected revisions are retained in [approved research](docs/approved-research.md). Use them as the architectural research baseline, not historical application code. Do not restart the comparison unless a concrete new requirement or upstream change warrants it.

## Product
A proactive AI management workforce for owner-led retail businesses, starting with cafes. Owners delegate outcomes, inspect evidence and make decisions; staff perform physical work. Luna is the default general manager. Persistent specialist roles share the same authorized capabilities and runtime, with stable identities, editable names and remits, private conversations and accountable delegation. No fixed departmental workflows or mandatory multi-agent fanout.

## Execution
One durable assignment lifecycle for chat, staff input, verified events, schedules and follow-ups. Bind tenant, actor, audience, origin, request identity and return destination. Commit input before acknowledging; deduplicate admissions, fence claims and effects, persist ordered steering, tool receipts and output. Resume after interruption, release workers while waiting, cancel safely and recover without duplicate publication. Use existing PostgreSQL and Vercel infrastructure; size execution windows from measured host capacity. One active scheduler and operational writer per responsibility. No legacy engine routing.

## Intelligence and data
Use configured OpenAI capabilities, native tools and dynamically discoverable authorized business capabilities. Preserve original provider payloads, revisions, source grants, coverage and provenance. Discover accessible schema and use native PostgreSQL SQL for unfamiliar analysis. Do not impose custom analytical allowlists or question-specific rules. Enforce database-native least privilege, tenant isolation, live authorization, read-only execution and resource containment; verify actual isolation and resource behavior, including expensive aggregates, before live use. Use bounded transport, explicit incomplete results, recoverable evidence and model continuation rather than silently truncating. Keep legitimate business calculations and transactional effects in shared services. External research must not disclose private business information without authorization.

## Proactive work
Standing Watch observes authorized sources and business-local schedules, investigates material changes, follows up with staff and closes on evidence or escalates. Persist obligations, due instants, source revisions, outcomes and next checks. Quiet outcomes need not notify. Recheck grants and mandates at access, dispatch and resume. Bind approvals to exact operation, account, recipient and artifact revision. Distinguish attempted, acknowledged and confirmed effects; reconcile ambiguous delivery rather than blindly retrying.

## Learning and interaction
Scoped memory, source lineage, corrections, editable skills and revision history. A learned instruction cannot grant permissions. Use Assistant UI with official AG-UI integration and applicable JSON Render capabilities; render original valid content with generic text/Markdown fallback. Support mobile, desktop, accessibility, locales and voice. Private editable PDF, spreadsheet, Word and CSV artifacts with versioned sources, authorized access and shared chat/file identity. Preserve original conversation history.

## Acceptance
Prove unfamiliar complex business objectives, source accuracy, tenant isolation, revocation, recovery, concurrent work, cancellation, corrections, scheduling and actual outcomes. Demonstrate unattended observation through investigation, authorized staff communication, verified closure and owner report. Test real migrated disposable PostgreSQL and deterministic provider/effect fixtures; distinguish live acceptance from offline proof. Measure latency, resource use and cost per completed assignment before activation. No duplicate operational execution during cutover.

## Research basis
Owner-approved replacement design from historical PR #594, source-first data from #593, foundation #595. References for independent implementation: OpenClaw durable execution and scheduling; Hermes agent loop, memory and skills; Grok Bot product experience; native OpenAI Responses; Vercel AI SDK and OpenAI Agents SDK as interoperability options; Assistant UI, AG-UI and JSON Render. Inspect maintained upstream source and documentation before selecting dependencies. Historical migration and legacy compatibility requirements are superseded. This is a target specification, not proof of implementation.
