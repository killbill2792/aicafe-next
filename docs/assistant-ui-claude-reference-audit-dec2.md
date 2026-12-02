# Claude Managed Agents × Assistant UI — functional source comparison

2026-12-02. Pinned [Claude upstream 4a4224b](https://github.com/anthropics/claude-quickstarts/tree/4a4224bdf0e9cfb3332167b69c90457403813625/managed-agents/assistant-ui), [AI Cafe baseline a4964d4](https://github.com/killbill2792/aicafe-next/tree/a4964d42330ba9aea82d1c53f8d362c54a79a944), [Assistant UI core d640d51](https://github.com/assistant-ui/assistant-ui/tree/d640d5107d1e12d90047768d2bc6ff6ffbfd0e4b). Ranges refer to the pinned baselines. This is a function and line-range review of behavior, not a claim of literal equivalence of every line. Do not copy the demo's branding, CSS, sample data, prompts or provider-specific API.

## Provider, state, streaming

| Claude source (within managed-agents/assistant-ui) | AI Cafe source | Disposition |
|---|---|---|
| lib/managed-agents/runtime-provider.tsx 1–62, 64–133, 135–151 | src/presentation/conversation-runtime.tsx 1–133; managed-conversation-adapter.ts 423–end | Native remote list and external store match. Previous change gates tails by selected thread and removes second publishing registry in favor of native extras. Preserve tenant and employee metadata. |
| lib/managed-agents/session-controller.ts 1–134, 135–291 | managed-conversation-adapter.ts 423–590; src/application/conversations.ts 307–460 | Claude durable event replay differs from OpenAI saved item recovery. Keep authenticated snapshot and buffered native tail; no duplicate controller or synthetic provider events. |
| lib/managed-agents/reducer.ts 299–408, 480–701 | managed-conversation-adapter.ts 15–104, 105–284 | Current-turn status and native turn identity previously corrected. Match the actual new user echo and retain mounted UI key; remove arbitrary 15-second echo eviction. Provider IDs remain unchanged. |
| lib/managed-agents/session-controller.ts 294–346 | managed-conversation-adapter.ts 639–end | Optimistic user row is required by ExternalStoreRuntime (core append 1201–1303). Keep one projection; preserve native idempotency. |
| lib/managed-agents/session-controller.ts 347–519 | managed-conversation-adapter.ts 620–end; src/application/conversations.ts 545–595 | Native interrupt/approval/results. Do not copy Claude batching without OpenAI contract evidence. |
| lib/managed-agents/events.ts; api.ts | src/application/conversation-contract.ts; src/ai/managed-agents.ts | Provider-specific typed projection and SDK calls required. No second execution runtime. |
| app/assistant.tsx 40–115 | conversation-runtime.tsx 92–end; thread.tsx 272–end; workspace.tsx 247–end | One backend toolkit, status and files. Transport failure differs from execution state. Prior duplicate progress controls removed. |

## List, layout and composer

| Claude source | AI Cafe source | Disposition |
|---|---|---|
| lib/managed-agents/session-list-adapter.ts 21–87 | managed-thread-list-adapter.ts 17–end | Adopt native externalId and lastMessageAt; remove custom timestamp. Return confirmed native mutations without waiting for separate business overview reads. |
| components/assistant-ui/thread-list.tsx 116–204, 211–237, 266–326 | workspace.tsx 105–198, 304 | Render each native thread once by index with existing date groups. Native New owns selection; remove duplicate navigation. Keep rename/delete dialogs and native archive/unarchive. |
| components/assistant-ui/thread.tsx 93–163 | workspace.tsx 258–339; home.tsx 32–145; thread.tsx 295–end | Reference single ThreadRoot and ViewportFooter. AI Cafe separate home dashboard and docked thread are intended UX; draft transition still depends on pending native composer state and may remount Home/Thread. Single-root consolidation remains pending visual regression/first-send test. |
| components/assistant-ui/thread.tsx 229–315 | thread.tsx 157–268 | Native input/dropzone/send/cancel/dictation/quote already present. OpenAI steering, employee slash commands and mentions are retained product features. |
| components/assistant-ui/thread.tsx 446–596 | thread.tsx 60–145 | Copy/export/feedback/speech native. Edit/reload/branch controls not exposed for linear hosted history; don't fake branches. |
| components/assistant-ui/follow-up-suggestions.tsx; thread.tsx 205–223 | home.tsx 119–130 | Native suggestions already registered; no separate generator. |
| app/assistant.tsx 87–104; components/analyst-sidebar.tsx | workspace.tsx 201–366 | Preserve responsive sidebar, colors, theme, avatars, existing layout. |

## Tools, gates and files

| Claude source | AI Cafe source | Disposition |
|---|---|---|
| components/assistant-ui/thread.tsx 337–441 | thread.tsx 28–145 | Adopt upstream grouping rule: unresolved gates outside collapsible tools. Native data parts rendered; stable AssistantMessage retained. |
| components/tool-uis/index.tsx 1–55 | rich.tsx 113–187; thread.tsx 108–125 | Existing backend toolkit; register computer/terminal links there instead of special message renderer dispatch. Retain native chart, widget and prompt tools. |
| components/tool-uis/approval-bar.tsx 18–97; components/assistant-ui/tool-fallback.tsx | assistant-ui/elements/tool-fallback.aui.tsx; rich.tsx 75–90 | Native approval and result handlers. Distinguish absent provider output from genuine null. No client tool executor. |
| components/tool-uis/bash.tsx 17–87; file-tools.tsx 26–229; web-tools.tsx 25–140; show-chart.tsx 32–160 | hosted-computer.tsx; managed-conversation-adapter.ts 153–187; rich.tsx 150–187 | Native terminal, browser and chart components retained. Provider-specific Claude tools not aliased to OpenAI; specialized search/file rendering requires actual OpenAI evidence. |
| components/assistant-ui/reasoning.tsx; tool-group.tsx; markdown-text.tsx 29–260; message-timing.tsx | thread.tsx; rich.tsx 21–38; assistant-ui/elements/reasoning.aui.tsx; tool-group.aui.tsx | Native GroupedParts and MarkdownTextPrimitive already in use; no duplicate Markdown parser. Optional timing card isn't execution authority. |
| components/assistant-ui/attachment.tsx 40–98, 137–278 | thread.tsx 38–65, 216 | Stable attachment components and object URL lifetime per File; retain chips and preview. |
| lib/managed-agents/attachments.ts 15–88; session-files.ts 15–106; components/session-files.tsx 17–79 | document-attachment.ts 1–85; conversation-contract.ts 114–120; hosted-computer.tsx 128–end; src/ai/managed-agents.ts 205–224 | Gap: Claude uploads native mounted documents; AI Cafe extracts PDF/Office text and separately supports native environment uploads. Verify OpenAI native upload/reference for first-turn and existing sessions before replacing extraction; no invented file API. |
| app/api/sessions/[id]/files/route.ts 18–44; files/[fileId]/download/route.ts 17–38 | src/application/conversations.ts 526–564; hosted-computer.tsx; workspace.tsx 377–396 | Authorized native upload/download exists. OpenAI artifacts and environment files distinct; preserve current auth and export formats. |

## Server APIs and product boundaries

| Claude source | AI Cafe source | Disposition |
|---|---|---|
| app/api/sessions/route.ts 24–71 | workforce.ts 642–653, 758–837; managed-agents.ts 150–181; workforce-http.ts 136–141 | Native list/create. OpenAI atomic create+first input avoids two calls; keep existing draft bridge for this provider difference. |
| app/api/sessions/[id]/route.ts 14–68; archive/route.ts 13–36 | conversations.ts 495–506; workforce.ts | Native metadata and delete/archive with scoped access. |
| events/route.ts 15–36; stream/route.ts 27–85; lib/sse.ts 16–86 | conversations.ts 167–242, 307–460 | Native history, live stream, screenshot and access refresh; do not fake replay of transient OpenAI events. |
| messages/route.ts 20–67 | conversations.ts 482–600; workforce.ts 655–709; managed-agents.ts 234–240 | Native input and idempotency. |
| confirm/route.ts 28–64; interrupt/route.ts 13–21; tool-results/route.ts 21–50 | conversations.ts 565–595; managed-agents.ts 242–260 | Native approval, tool result, interrupt. |
| lib/owned-session.ts 10–67 | workforce.ts 711–757, 838–end; conversations.ts 482–end | Keep production membership, authorization and revocation; demo ownership check insufficient for multiple businesses. |

AI Cafe-only: Home decisions, Team and profiles, appearance, Work and routines, business connections, original records, learned lessons, Supabase Auth, native automation lifecycle. Keep these features, but do not use business catalog history to render the active conversation. Workspace history census, employee-wide pause/uncertain-receipt reconciliation, deferred tool loading, native document mounting and single-root draft transition remain open; no direct equivalent to whole-employee pause in the Claude sample. Do not invent provider states or copy Claude API events. 

## Verification

No stylesheet, visual assets, dependencies, production data or deployment changed in this pass. Regression additions cover true input matching, missing tool output and confirmed mutation without unrelated refresh. Prior run 46986820135 failed before browser launch in production retirement migration 20261202073257 because disposable fixture lacks public.toast_poll_leases. Deterministic gate also has incomplete earlier Toast experiment evidence. Do not restore retired production tables or skip those checks merely to pass. Exact-head CI and integrated owner acceptance still required; no claim that every behavior or visual transition is validated.

## Guide-wide capability crosswalk — continuation at dc5a3b8

Reference: [implementation guide](https://www.assistant-ui.com/docs/runtimes/claude-managed-agents), upstream pinned README.md and skill.md in the quickstart above. Interpret each capability by ownership and supported OpenAI equivalents, not textual duplication of Claude's API.

| Guide requirement | Existing AI Cafe choice and why | Native-first decision / evidence needed |
|---|---|---|
| One conversation = one hosted session | OpenAI session identity with business and employee metadata; SQL business records are not a second chat transcript | Keep native authority. Verify reopen, reload, restart and archive. |
| RemoteThreadListRuntime and ExternalStoreRuntime | Native hooks via managed-thread-list-adapter and conversation-runtime | Keep; selected thread and native IDs own rendering. |
| Session creation and title, list, rename, archive, delete | OpenAI native session operations and scoped owner endpoint; atomic initial input differs from Claude create-then-send | Keep provider-specific API, no new CRUD store. |
| Stream before posting; replay and reconnect | Claude event-log replay is not the same as OpenAI live stream plus saved items | Keep one reducer and authorized native snapshot/tail. Test reconnect and no duplicate parts. First-send stable root remains open. |
| Optimistic echo and status | Assistant UI requires a pending projection, matched to native user input | Keep one temporary row and stable key, no invented provider message or timer-based eviction. |
| Text/reasoning deltas | OpenAI event projection and safe summary; Claude thinking signal is not a reasoning transcript | Native output only; no fabricated reasoning or artificial stream. |
| Tool approval and custom result | Provider approval request and result events plus native Assistant UI toolkit | Keep approval ID and call ID distinct, unresolved gates visible. No local executor, no copied Claude batching absent equivalent contract. |
| Stop, resume, errors | Native interrupt/steer and provider failure mapping | Keep. Transport errors do not mean execution failed. Employee-wide pause remains a separate authority boundary with active-session checks. |
| Render-only tool UIs | Assistant UI registered backend toolkit, browser, terminal, chart, widget, prompt, generic fallback | Keep. Search/file/edit specialized cards must use actual OpenAI payloads; do not alias Claude-only tool names. |
| Original attachments before execution | Previous browser PDF/Office extraction had no native mount | Replaced active path in abce75e/dc5a3b8 with initial environment.files and subsequent native upload. Historical attachments still render. Existing non-hosted sessions cannot receive mounted files. Verify byte fidelity and first/follow-up sends. Dead parser modules/dependency cleanup remains. |
| File previews and generated outputs | Existing Assistant UI chips and authorized native Artifacts API | Keep; mounted uploads and output artifacts differ. Verify output download and cross-tenant denial. |
| Server-held credentials and session/file ownership | Supabase Auth, business/employee membership, native session scope | Required production boundary; retain, unlike single-user demo's simpler owner check. |
| On-demand tools | Large configured prompt_user definition previously eager | Native tool_search + defer_loading on new agent/session tool configuration; SDK supports both. No routing layer. Verify compatibility and token/latency impact in actual run; existing sessions are unchanged. |
| History paging | Native SDK item iterator used default page size | Request 100 items per page (native documented limit); still consumes all pages, no history truncation. |
| Install/env/setup/golden turn | Existing package, provider configuration and owner acceptance | No copied demo CSS, sample prompts, secrets or dependencies. Need exact-head successful acceptance before claiming full parity. |

Additional AI Cafe-only areas: workspace history census still reads business overview histories; do not remove profile files, decisions or work evidence without replacing their native source. Single-root Home-to-thread transition, safe employee-level pause reconciliation, and specialized native search/file rendering remain unverified/open. Production data and design are not changed in this continuation. Latest completed run 46991967418 fails architecture evidence (including new file changes) and disposable database migration before browser launch. Do not bypass the gate. Added SDK tool discovery test is not yet executed.
