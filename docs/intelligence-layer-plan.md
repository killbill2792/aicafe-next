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

**Correction (Dec 10, live):** scenarios 1–5 above were *leading*: the owner message said "remember this" and the follow-up named the exact code word, which tells the model to save and to search. They prove storage, not learning. An unbiased live run failed: the owner mentioned a bank change casually; Leo saved it to `cafe_knowledge` unprompted, but fresh chats with Leo and Maya asked about missing deposits never looked it up and never used it. Rules for every intelligence acceptance test from now on:
- The owner message is natural conversation. Never "remember", "save", "check your memory", a code word, or a hint of where the answer is.
- The follow-up asks the real business question the knowledge should change ("Toast shows no deposits, should I worry?"), in a fresh session, with enough delay that saving has finished.
- Pass = the answer changes because of the earlier knowledge; the native trace shows where it came from. Storing alone is not a pass.
- Include a control: the same question to a café without that knowledge.
- No instruction text may be written to make a specific scenario pass. Fix the mechanism, then rerun the unchanged scenario.

### Phase 5: learning that does not depend on the owner's wording
Research (CoALA; ChatGPT memory; Claude memory tool; Letta; OpenAI context-personalization and self-evolving-agents cookbooks; ACE, ICLR 2026; Palantir Ontology) agrees on one structure. Measured against it:

| Capability | Others | AI Cafe after #88 |
|---|---|---|
| Decide what to keep without being told | ChatGPT, Grok, Claude: model decides | ✅ Works (Leo saved the bank fact unprompted) |
| Small core of what matters is **in context every turn** | ChatGPT saved memories and synthesis are part of context; Letta core blocks; OpenAI cookbook injects state at run start; Claude memory tool checks memory before every task | ❌ Missing. Native OpenAI `memory` and `cafe_knowledge` are pull-only tools; the model rarely chooses to search before answering |
| Searchable archive for detail | All | ✅ history, memory notes, `cafe_knowledge` |
| Background consolidation: dedupe, merge, resolve contradictions, expire, keep the core small | ChatGPT synthesis; Letta sleep-time agents; OpenAI cookbook post-session consolidation; ACE incremental curation (no full rewrites, avoids context collapse) | ❌ Missing |
| Outcome signals without owner effort | Palantir writes decisions and their results back; OpenAI improvement loop uses traces | ❌ Missing. Thumbs exist but are not used (0 in production) and owners rarely give them; signals must be implicit: corrections, recommendations followed or ignored, later live Toast results |
| Way of working improves from outcomes | ACE evolving playbook; CoALA procedural memory (guarded) | ❌ Missing. Role guidance is fixed text |

Grok (xAI) cross-check: Grok saves selected facts on its own, reads its notes at the start of new sessions, consolidates memory ("dream"), keeps per-agent plus shared memory, and lets users see and delete memories, all matching the direction below. Two additions came from it: Grok Build reviews each finished turn in the background to record durable facts, and Grok Bot learns a task shown once as a reusable template. Users report Grok Bot memory "got mixed together" and rules could not be pinned; separate scopes, trust status and consolidation address both.

Build (implemented Dec 11; native-first, no scenario-specific text):
1. **Automatic recall.** Every new session (chat, hosted child, standing work) starts with a working context in its instructions: the employee's own memory notes and the café knowledge that applies to its role, each knowledge entry shown as the unchanged `cafe_knowledge` record (kind, status, author, recorded time, competing evidence, id and revision included), playbooks and confirmed entries first, within a 12,000-character budget (`workingContext()` in `src/application/workforce.ts`). The header says it is background to confirm against live data before acting. Session instructions are fixed at creation natively, so a standing session, which lasts one café day, picks up new notes when the next one is made.
2. **Trust labels.** `cafe_knowledge` gains `kind` (fact, decision, playbook), `status` (proposed, confirmed, contradicted) and `role` (migration `20261211000000_cafe_knowledge_learning_state.sql`). Owner entries and owner corrections are confirmed; employee entries start as proposals; employees change status only with cited evidence. `effectiveFrom` accepts a plain date (fixes the failed first save).
3. **Decisions and outcomes.** Employees record material recommendations or actions as `decision` entries with the expected result and when to check it, then revise them to confirmed or contradicted from live data or owner reaction. No owner rating or goal setting is required.
4. **Learning when work ends** (replaced the nightly review on 2026-12-22). When OpenAI reports a session idle, the app writes a record of the work that just ended from the session's saved items: the owner's words, replies and tool calls with long results cut. Work counts when the owner took part, or when a routine used a tool; a message between employees belongs to a job whose own end covers it. A short run of the same employee, with no tools, answers one fixed form (`src/application/learning.ts`): what each owner message was, notes for its own notebook, facts for the team, and which of its related notes or shared entries these replace or repeat. The app saves the answer through the native notes and `cafe_knowledge` writers. A correction no note was made from is kept in the owner's own words. The checkpoint sits beside the question checkpoint, so nothing is learned from twice; a failed run is tried once more, then the owner sees that those notes are missing. No instructions are added to an employee's prompt. New work opens with the notes closest to it, inside the same 12,000 characters, and the others are named. A session that is already open does not receive notes saved elsewhere until its next work starts; it can search them.
5. **Learn by showing and evolving playbook.** When the owner walks an employee through a task, or a method proves itself, it becomes a `playbook` entry for that role (and a schedule if it recurs). Playbooks for the role load first in step 1. Guidance for 3–5 is general professional guidance in `skills/workforce/cafe-experiential-learning/SKILL.md`.
6. **Proof.** Unbiased scenarios above, rerun in production, plus correction frequency over weeks.

### Phase 6: know where the café keeps things, and ask when blocked
Live finding (Dec 11, unbiased): asked "How much does it cost us to make one Adeni tea?", Maya searched café knowledge and history, asked Leo, scheduled a wait, and stopped. She did not look in the café's sources, did not ask the owner where recipes are kept, did not offer the hosted computer, and recorded nothing about where recipes live. Google was not connected, and an employee cannot see that: unconnected integrations are simply absent from its tools, so it could not ask the owner to connect one.

Owner direction: every café keeps information in different places (Toast, Square, Clover, Excel, Notion, private software, websites). Nothing in AI Cafe may assume a particular system or copy their data; the legacy Supabase menu, recipe, ingredient and price tables from the old manual-entry system must not be used. Employees learn where this café keeps each kind of information, mostly once when the café starts, and keep it current.

Full cycle: owner asks, employee tries what it can reach, and on friction (information not found, a connection missing, access lacking) tells the owner exactly what blocks it and what would unblock it. It continues when resolved, records what it learned in shared café knowledge so no one asks again, follows up if there is no answer, and finds the new place when a recorded location stops working.

Build (one PR, native capabilities only; each extends an existing path, nothing parallel):
1. **Connections visible.** `employee_profile` also reports the café's connections and their state (point of sale, Google Workspace, hosted computer) and that the owner manages them in Settings. Reason for extending application code: unconnected integrations have no native tool, so their absence is otherwise invisible to the model. Same state the owner's Settings shows; no new store.
2. **Blocked → ask the owner → continue.** One general principle in `cafe-experiential-learning` guidance. Uses existing `prompt_user`, the hosted computer, connectors, follow-up routines and `cafe_knowledge`.
3. **The café's source map.** New `cafe_knowledge` kind `source`: where this café keeps a kind of business information, with links to the exact system/file/site. Recalled first with playbooks, because almost every task needs it. Extends the existing kind set (migration changes the check constraint); no new table. The first standing-work run is the initial mapping; there is no separate onboarding process.
4. **Universal café vocabulary.** The existing "Relating universal and café knowledge" section of `cafe-activities-and-methods.md` names the business things and relations (menu item, variant/modifier, recipe, ingredient, supplier item, purchase, price, order, shift, staff member; contains, uses, supplied as, priced by, sold in, worked in, kept in), with no system names. FoodOn projection extended from 42 to 83 rows with the café's real ingredient classes (spices, creams, sugars, honey, chocolate/cocoa, vanilla, water, baked goods), same pinned release and method.
5. **Link-following recall.** Working context adds entries that share a linked source record with the entries recalled for the session's opening request, using `cafe_knowledge`'s existing reference lookup.

Proof (unbiased, unchanged question): "How much does it cost us to make one Adeni tea?" Pass if the employee states what it could not reach (Google not connected) and asks the owner where recipes are kept; after the owner answers, it records a `source` entry and a follow-up; a fresh chat with another employee starts with that location in its working context and does not ask again.

### Phase 7: results flow back through the layers
Search and the notebook are built (#170, #171, #172); the other steps are planned: [the learning loop](learning-loop-plan.md). The app writes what it already knows, and a required form
collects what only the employee knows, so learning does not depend on an employee choosing to save.

## PR coordination
- #50: closed by Phase 1 after deployed verification (scenario 1).
- #47: evidence-only draft; its findings are carried here. Recommend closing it as superseded (owner action).
- #27 integrated acceptance and #58 token measurement consume Phase 4 scenarios; no competing runtime.

## Progress log
- 2026-12-10: plan written; Phase 1 started.
- 2026-12-10: Phase 1 committed (per-employee memory in every session; `private_notes` and shared café memory attachment removed). Tests: unit 167, DB 43/43, real-app disposable learning journey passed.
- 2026-12-10: Phase 2: all `skills/workforce/*/SKILL.md` bodies are loaded at runtime into every session's instructions (`professionalGuidance()` in `src/application/workforce.ts`; files traced into the build by `outputFileTracingIncludes`). Removed the Skill template constant, `AICAFE_WORKFORCE_SKILL_TEMPLATE_ID`, `workforceSkillsConfigured`, the Skill comparison and the routine hosted guard that only existed for Skill currency. On owner activation, standing work without the current guidance is replaced (session instructions cannot be updated natively). Owner step after deploy: retire provider template `envtmpl_6b15c3e4942081918f3f9a56f4aa46da` and unset the env var if set.
- 2026-12-10: Phase 3: `remember_cafe_knowledge` / `revise_cafe_knowledge` available in every session (the `nativeLearning` gate and `EmployeeTools.nativeLearning` removed). Added read-only `universal_reference` (search words or exact ID; returns the concept and records linked to it) over `skills/workforce/*/references`. Real-app journey now proves: owner fact shared; one employee writes a sourced lesson from a chat; a brand-new replacement employee finds it and resolves its FoodOn concept. Remaining owner steps: review the legacy café memory notes in the owner lessons view, re-enter the useful ones through `POST /api/workforce/cafe-knowledge`, then a follow-up PR removes the legacy café-scope listing; move any needed `owner_facts` the same way.
- 2026-12-10: #88 merged and deployed (`a14d7c2`). Live leading scenarios passed (storage and retrieval work). Unbiased live scenario failed: knowledge saved unprompted but not recalled when relevant. Gap analysis and Phase 5 added; leading-test defect recorded in `dev/verification/CORRECTIONS.md`. Also observed: the first `remember_cafe_knowledge` call fails when `effectiveFrom` is a date without a time, forcing a retry every time.
- 2026-12-11: Phase 5 implemented (automatic recall with trust labels, knowledge kind/status/role, date fix, nightly learning review, learning guidance). Tests: working-context unit test; DB 43/43 incl. decisions, status and two routines per standing session; real-app journey proves a replacement's first session auto-loads a colleague's shared lesson and not the predecessor's private note.
- 2026-12-11: Codex review root causes fixed instead of patched: (1) a knowledge correction is a complete version under the same defaults as a new contribution (shared `knowledgeVersion` normalizer; retirement copies the current version), so omitted fields no longer silently inherit; (2) automatic recall renders each knowledge entry as the unchanged `cafe_knowledge` record (id, revision, topic, trust and evidence flags included), so recall cannot drift from search. Lesson recorded in `dev/verification/CORRECTIONS.md`.
- 2026-12-10: #89 merged and deployed (`1c4667e`). Unbiased live results: automatic recall worked (a fresh Leo chat named the freezer outage in its first sentence, before any tool call, from Luna's auto-loaded decision record, then verified it); Luna recorded a decision and revised it when Maya's evidence arrived; casual owner remark to Maya was not saved in the moment (left to the nightly review). Two root-cause gaps found: (1) with 40 unrelated confirmed facts the relevant proposed decision was crowded out because auto-load ordered by trust, not by what the session is about; (2) retired knowledge was invisible, so an employee re-learned a retired fact from its own history three times under three different titles.
- 2026-12-11: Fixes: (1) auto-load runs `cafe_knowledge`'s own ranked search with the session's opening request (any word may match) and puts those records first, then the rest by trust; (2) a targeted `cafe_knowledge` lookup (subject, search or reference) also returns matching retired entries marked `retired: true`, so withdrawn reads as withdrawn, not unknown; unfiltered listings stay active-only and competing/owner evidence counts only active entries. Tool descriptions state these semantics factually only (AGENTS.md); no workflow instruction.
- 2026-12-12: Phase 6 implemented (source kind and source map recalled with playbooks, link-following recall through the existing reference lookup, connections in `employee_profile`, blocked-then-ask and source learning in the experiential-learning guidance, system-neutral vocabulary of café things and relations, FoodOn projection 42 → 83 rows). Tests: repo check 262 passed; DB 37/37 incl. source kind; real-app journey proves linked recall, source-map recall and the profile's connection state.
- 2026-12-10: Phase 6 live (PR #92). Unbiased production test: a fresh chat with a different employee recalled the owner-given recipe location and the disconnected Google connection without asking (pass); the employee saved the owner's answer as a source entry and asked the owner to connect Google (pass). Gaps: employees never asked the owner where information is kept (0 questions) and exchanged 8 colleague messages each, because the base coordination rule routed questions to colleagues who share the same knowledge and required a reply to every message, and the Phase 6 guidance competed with it instead of replacing it. Fix: the base rule now distinguishes colleague work from owner-only information, and acknowledgements need no message; the competing guidance bullet is removed.
- 2026-12-11: Owner-facing conversation fixes from a production recording (no new paths): the reply placeholder stays until the sent message is confirmed (a new chat no longer blanks for ~2 s); steps show their label only, never raw call input or output; owner questions always offer a free-text reply and Dismiss through the same native tool result; routine approvals take an optional note returned in the routine result (native MCP approvals stay decision-only); sign-in requests render in order with their native field types inside one card; the card theme applies to both upstream renderers (`present` and `render_spec`). Memory notes follow the same evidence rule as shared knowledge (confirmed with source, or unconfirmed). Leo's test-contaminated note was deleted.
- 2026-12-11: Gmail drafts (owner request, compared with Grok Bot's mail card). Google's official Gmail MCP server lists `create_draft` and `update_draft` but no send tool (checked with its own `tools/list`), so employees draft into the owner's Gmail and the owner sends from Gmail. Changes: `gmail.compose` added to the one Google grant; `googleTools` (renamed from `googleReadTools`, no second selector) gives `create_draft`, `update_draft`, `list_drafts`, `get_draft` only when Google granted compose; a draft's recipients, subject and body (attachment names only) reach the chat, other Google content still does not; the upstream Assistant UI `ApprovalCard` shows the email (subject, To/Cc, body) with Save to Gmail drafts / Discard, then Open in Gmail to send. Owners connected before this reconnect Google once to grant drafting. Not built: in-app Send (would need our own mail sender outside Google's tools) and an in-chat Connect Google button (Settings remains the one connect path).
- 2026-12-11: Gmail Send replaces drafts (owner asked for Grok Bot's one-press Send). `send_email` is an async owner request (owner chats only); the owner's **Send** sends it through Gmail's `users.messages.send` with the one Google connection's `gmail.send` grant, kept encrypted server-side because OpenAI's Vault never returns tokens. Draft tools (`create_draft`, `update_draft`), `gmail.compose`, the draft card and "Open in Gmail to send" are removed. See `docs/owner-requests.md` (Sending email).
- 2026-12-22: Learning moved from the 02:30 review to the end of each piece of work (step 4 above). Under the review, the notebooks in production held a few progress logs and no lessons. On made-up work the form gave a valid answer 33 of 33 times, and 12 of 12 later tasks followed the rule when notes were picked by relevance, against 3 of 12 with the newest notes. The review's routine is deleted at each standing session's next handover unless the owner rewrote it. Merging repeated shared facts moved into the same form (21 of 21 made-up cases right).
