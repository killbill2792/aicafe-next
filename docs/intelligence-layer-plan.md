# Intelligence layer plan (owner-approved direction, 2026-12-10)

Status: in implementation on branch `claude/beautiful-fermat-eunvez`. This is the single plan for employee intelligence. It supersedes the evidence-only draft #47 and is the implementation lane for #50. Next agents: read this first, then the phase you are working on. Keep this file current; record what landed and what is pending.

## Goal
Every employee, in every session (owner chat, standing work, colleague message), knows the business, remembers what it was taught, finds what colleagues learned and improves after each verified outcome. It must keep working when the owner is absent. Comparable references: Grok-style personal memory, Palantir-style shared ontology reached through MCP.

## Owner rules for this work
- Use native/upstream capability first. Keep connecting code minimal.
- One authority per capability. Every replacement removes the superseded code, tool, flag, setting and tests in the same change.
- Meta/Instagram and other new external MCP connectors are owner-owned (app approvals). Agents only keep the MCP attachment path ready.

## Verified constraints (evidence in the Dec 10 audit)
- OpenAI SDK 7.71.0 `AgentToolParam`: one `memory` tool (`store_id`, `instructions`) and one `history` tool per session. No read-only mode. Live provider rejected two memory tools (`src/ai/managed-agents.ts`).
- Skills (`HostedSkillParam`) attach only to hosted environments. Live owner chats ran with no sandbox, so the pinned Skill template was unreachable there. The live FoodOn answer used an ID that is not in our reference file.
- Main attached one café-wide memory store to every session; individual notes sat behind the optional `private_notes` MCP tool, which the model skipped (#50). Café memory also received owner-private content (#47).
- `cafe_knowledge` (PostgreSQL, RLS per business) is readable through MCP, but employee writes were disabled. Production has no current employee contributions.

## Target layers
| Layer | Authority | How every session reaches it |
|---|---|---|
| Personal memory (corrections, preferences, own lessons) | One OpenAI memory store per employee, native default guidance | Attached as the session's native `memory` tool in every session kind |
| Personal experience | One OpenAI history store per employee (existing) | Attached as the native `history` tool in every session kind |
| Professional judgment (how each role thinks) | `skills/workforce/*/SKILL.md` in Git | Included in the employee's native agent instructions |
| Universal reference (FoodOn, O*NET activities, methods) | Versioned files under `skills/workforce/*/references/` in Git | Read-only `universal_reference` search on the existing business MCP (records carry source file and release); add a reference set by adding a file |
| Shared café knowledge / ontology (facts, verified lessons, mappings, links to source objects) | `aicafe_workforce.cafe_knowledge` | `cafe_knowledge` read, `remember_cafe_knowledge` / `revise_cafe_knowledge` write, in every session; owner correct/retire through the owner surface |
| Live business objects and actions (Toast, Google, future Meta) | Provider via MCP | Existing granted MCP tools; owner-added connectors |

Ontology = business objects stay at their source; `cafe_knowledge` holds the typed links `{system,scope,kind,id}` and `{from,relation,to}` between them plus learned facts. Agents create links when they learn; no manual mapping is required. Large external ontologies are referenced by ID only when a task needs them.

Privacy model: personal memory is visible to that employee in all its sessions (chat corrections reach standing work). Cross-employee sharing happens only through `cafe_knowledge`, which is attributed, source-backed and owner-correctable. Learned material never grants permission.

## Phases
### Phase 1: personal memory in every session (fixes #50)
- `requestedSession`: attach employee memory (`private` receipt identity) and the existing employee history store to every session; no custom memory instructions.
- `restoreNativeLearning`: reattach the same pair for existing sessions, including legacy sessions that carried the café store.
- Remove: `private_notes` MCP tool, its schema and adapter, café shared-memory custom instructions, café memory attachment, `LearningScope` branching for sessions.
- Keep (unique data): owner "Learned from you" listing of legacy café-scope notes until Phase 3 migration is reviewed.

### Phase 2: professional judgment everywhere; retire sandbox-only Skill template
- Employee instructions include the SKILL.md guidance for all roles (no role-based routing; roles are dynamic).
- Remove: the environment template ID constant, env var, template checks (`hasCurrentHostedCapabilities` Skill comparison, `workforceSkillsConfigured`), native-skills tests that assert the template. Hosted environments remain for browser/computer work.
- Pending owner production step: retire the provider-side template `envtmpl_6b15c3e4942081918f3f9a56f4aa46da` after deploy.

### Phase 3: one shared knowledge layer
- Enable employee `remember_cafe_knowledge` / `revise_cafe_knowledge` in all sessions (current-grant checks unchanged).
- Universal reference records from the versioned Git files are searched through a separate read-only `universal_reference` MCP tool, keeping the `cafe_knowledge` contract unchanged; `cafe_knowledge` entries link to them by `conceptIds`.
- Owner facts (`public.owner_facts`) are private owner records: they are not exposed directly; the owner moves needed facts into `cafe_knowledge` through the existing owner surface.
- Legacy café memory notes: owner reviews and moves useful notes into `cafe_knowledge`; then remove the café-scope listing and store receipts path.

### Phase 4: prove learning
Scenarios (synthetic, disposable, one live run each, outcome and native trace graded separately):
1. Owner corrects employee A in chat; fresh chat with A applies the latest correction.
2. A's next standing work applies the same correction.
3. A records a verified café fact; employee B finds it via `cafe_knowledge` without messaging A.
4. B cannot see A's private note; another café sees nothing.
5. A task needing FoodOn returns the referenced ID from our file.
6. Marketing weekly loop (after the owner connects Meta): posts with approval, measures, writes a lesson, next week changes.

## PR coordination
- #50: closed by Phase 1 after deployed verification (scenario 1).
- #47: evidence-only draft; its findings are carried here. Recommend closing it as superseded (owner action).
- #27 integrated acceptance and #58 token measurement consume Phase 4 scenarios; no competing runtime.

## Progress log
- 2026-12-10: plan written; Phase 1 started.
- 2026-12-10: Phase 1 committed (per-employee memory in every session; `private_notes` and shared café memory attachment removed). Tests: unit 167, DB 43/43, real-app disposable learning journey passed.
- 2026-12-10: Phase 2: all `skills/workforce/*/SKILL.md` bodies are loaded at runtime into every session's instructions (`professionalGuidance()` in `src/application/workforce.ts`; files traced into the build by `outputFileTracingIncludes`). Removed the Skill template constant, `AICAFE_WORKFORCE_SKILL_TEMPLATE_ID`, `workforceSkillsConfigured`, the Skill comparison and the routine hosted guard that only existed for Skill currency. On owner activation, standing work without the current guidance is replaced (session instructions cannot be updated natively). Owner step after deploy: retire provider template `envtmpl_6b15c3e4942081918f3f9a56f4aa46da` and unset the env var if set.
- 2026-12-10: Phase 3: `remember_cafe_knowledge` / `revise_cafe_knowledge` available in every session (the `nativeLearning` gate and `EmployeeTools.nativeLearning` removed). Added read-only `universal_reference` (search words or exact ID; returns the concept and records linked to it) over `skills/workforce/*/references`. Real-app journey now proves: owner fact shared; one employee writes a sourced lesson from a chat; a brand-new replacement employee finds it and resolves its FoodOn concept. Remaining owner steps: review the legacy café memory notes in the owner lessons view, re-enter the useful ones through `POST /api/workforce/cafe-knowledge`, then a follow-up PR removes the legacy café-scope listing; move any needed `owner_facts` the same way.
