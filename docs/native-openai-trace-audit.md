# OpenAI Managed Sessions — production trace audit runbook

Developer-only guidance; never inject this document into employee prompts, tool results, or runtime. The OpenAI Agents API is the sole authority for recorded model usage and execution. No new monitoring service, API key, runtime wrapper, or database token ledger is required.

## Reproduce the working access path

Verified on December 1, 2026, using the existing authenticated Vercel connector and the official pinned OpenAI Node SDK 7.65.0. The original prompt/staffing inspection was a Vercel preview build (AJgFr2mdZfkCjoiPQ2AiLdfiJD63). Subsequent read-only audits: [session/turn/token audit](https://vercel.com/stylits-projects/aicafe-next/6EhzWpWkrULtHu8HRd9ow57UJ9Kw), [OTLP generation spans](https://vercel.com/stylits-projects/aicafe-next/Hr7gQjE1guDAxCV3WnQakHewmFL3), [causal tool/result audit](https://vercel.com/stylits-projects/aicafe-next/82obQH4xB1q6y4XfrXcVguMpApcj).

1. Discover the connected Vercel team and Git-linked AI Cafe Next project (project name `aicafe-next`). Verify preview environment authorization and the presence, not the value, of the existing sensitive `OPENAI_API_KEY` variable. It was available in preview in the verified audits. Do not ask the owner for another key, extract a protected secret, copy it out, or create a key as a substitute for trace access.
2. Prefer an already authorized local execution environment if available. For connector-only ChatGPT, reproduce the verified isolated preview build on the **existing** project using Vercel create_deployment with inlined files, omit target (preview), no production alias/promotion, no Git branch deployment, and per-deployment build settings: framework null, buildCommand "npm run build", outputDirectory "public", installCommand "npm install --ignore-scripts --no-audit --no-fund". Never change project-wide settings; verify returned target null and alias empty. This uses the existing project's build environment to call the native API. It is diagnostic build compute, not a new model inference, though Vercel build costs may apply. No public diagnostic endpoint or raw trace artifacts; write only an inert index page. Use this method only within authorized investigation scope and the project's protection rules. Never deploy to production.
3. Inline package.json with type module, scripts.build "node run.mjs", dependencies.openai "7.65.0" (or the reviewed exact current project pin); vercel.json with the same build settings. Use the following reviewed pattern in run.mjs. Restrict session IDs to the authorized business and requested time range; correlate owner/business receipts in Supabase, native session metadata and agent identities. Do not scan or emit unrelated tenant content. Explicit IDs below must be supplied by the investigator, not guessed.
4. Retrieve build events through Vercel list_deployment_events with builds:1, authenticated team, deployment ID, limit and cursor/time/direction as needed. Check final build status. Log one compact JSON line per record to avoid line truncation. No prompts, credentials, actual customer records, payroll data, screenshots, raw SQL literals, or raw OTLP payloads in build logs or public artifacts. Summaries, byte counts, safe schema/table names, status, timestamps and token counts are sufficient. Inspect raw authorized details only in an appropriately secured environment if needed.
5. Use native session and turn usage, cache breakdown, chronological items and traces. Do not rerun a task merely to observe it. Keep production and acceptance tests separate by metadata and receipt. Do not double-count session aggregates plus their turns, root plus already included subagents, or reasoning/cached tokens on top of their parent counts. Null usage is unknown; provider accounting may lag. Trace chat spans observed here had no per-generation token attributes and did not expose complete effective input. Count spans, use turn aggregates and state limitations; never fabricate token attribution.

```js
import OpenAI from "openai";
import { mkdir, writeFile } from "node:fs/promises";
const sessionIds = []; // populate only with authorized IDs from receipts
const since = 0; // supply actual UTC epoch seconds for the requested interval
const emit = (kind, data) => console.log("TRACE_AUDIT " + kind + " " + JSON.stringify(data));
const size = v => Buffer.byteLength(typeof v === "string" ? v : JSON.stringify(v ?? null));
try {
  if (process.env.VERCEL_ENV !== "preview" || !process.env.OPENAI_API_KEY)
    throw Error("preview_key_required");
  const api = new OpenAI({ maxRetries: 0, timeout: 20000 }).beta.agents;
  for (const id of sessionIds) {
    const session = await api.sessions.retrieve(id);
    emit("SESSION", { id, model: session.agent.model, environment: session.environment.type,
      acceptance: session.metadata?.acceptance ?? null, usage: session.usage,
      compaction: session.agent.compaction, reasoning: session.agent.reasoning,
      tools: session.agent.tools.map(t => ({ type: t.type, name: t.name ?? t.server_label,
        schemaBytes: size(t.parameters ?? null), deferred: t.defer_loading ?? null,
        async: t.async ?? null })) });
    for await (const turn of api.sessions.turns.list(id)) {
      if (turn.created_at < since) continue;
      emit("TURN", { id, turn: turn.id, status: turn.status, usage: turn.usage });
    }
    const counts = {};
    for await (const item of api.sessions.items.list(id, { order: "asc" })) {
      const key = item.turn_id + ":" + (item.name ?? item.type);
      const c = counts[key] ??= { n: 0, args: 0, output: 0, failed: 0 };
      c.n++; c.args += size(item.arguments ?? item.action); c.output += size(item.output);
      c.failed += item.status === "failed" || item.error ? 1 : 0;
    }
    for (const [key, summary] of Object.entries(counts)) emit("ITEMS", { id, key, ...summary });
    for await (const trace of api.sessions.traces.list(id, { order: "desc", limit: 10 })) {
      if (trace.created_at < since) break;
      const spans = (trace.otlp?.resourceSpans ?? []).flatMap(r =>
        (r.scopeSpans ?? []).flatMap(s => s.spans ?? []));
      const types = {};
      for (const span of spans) types[span.name] = (types[span.name] ?? 0) + 1;
      emit("TRACE", { id, trace: trace.id, spanTypes: types });
    }
  }
  emit("DONE", { readOnly: true, sessions: sessionIds.length });
} catch (e) {
  emit("ERROR", { status: e.status ?? null, code: e.code ?? null, name: e.name });
  process.exitCode = 1;
}
await mkdir("public", { recursive: true });
await writeFile("public/index.html", "<!doctype html><title>Read-only audit</title>");
```

This is a diagnostic template, not a product integration or independently verified executable test. Adapt explicit pagination/bounds and verify current SDK fields. The successful historical scripts are preserved as preview deployment source. Never call sessions.create, events.create, agent.update, session.update, or other state-changing endpoints in a read-only audit. Do not reproduce earlier scripts that publish raw findings in static output. Do not open temporary public/share URLs to retrieve private traces; authenticated build logs suffice.

## December 1 causal findings and follow-up

All highlighted production tasks were gpt-6-luna, not Astra. Native input totals include cached input. A few high-value observations, not a claim of complete provider-side context accounting:

- Event registration: 18 model generations, 1,220,127 input tokens (1,110,052 cached); two searches and nine computer calls followed seven business queries. A first unbounded cafe_events query returned 65,557 serialized bytes, approximately 83% of the recorded 78.6 KB database result volume; a later bounded query returned 677 bytes. The catalog discovery queries returned another 10,602 bytes. No query failures in that turn. Earlier large tool results can be carried into subsequent generations. Computer screenshots were enabled, but computer outputs in the exported history were null; their effective model input size and screenshot contribution are not known.
- Simple browser follow-up: one native web_search open_page action, two model spans, 156,503 input (147,568 cached), after a staffing turn with 50 items and 60,741 serialized bytes of recorded history. No hosted environment or computer_use tool. The native session retained prior context; no compaction item was recorded. Do not equate serialized bytes with tokens or infer the full effective prompt from exported generation inputs. The current app only enables computer use at session creation when hosted is requested, so a text-only existing session cannot perform browser actions with that configuration.
- Prompt card: two generations, 57,638 input (56,351 cached) after an adaptive-card turn whose preceding saved items totaled 24,426 bytes. A fresh isolated prompt-only test had two generations and 20,375 input; the test used a different instruction and tool configuration, so this is directional evidence, not a controlled causal effect. The adaptive-card request itself performed seven database queries including three catalog discovery calls.
- All sampled production sessions have a 40,483-byte eager prompt_user function definition (defer_loading false), plus MCP in production; isolated inventory/staffing tests registered both prompt_user and present (two 40,483-byte schemas). OpenAI functions load eagerly unless native tool_search and defer_loading are configured. This establishes avoidable model-facing tool context for tasks not using it; it does not measure its exact token contribution. MCP discovery is native; do not assume present is eagerly loaded in production just because it is in the catalog.
- Existing saved-agent configuration is a separate real defect: managed-agents.ts sessionTools preserves existing named function definitions, only appends missing ones; ensureSessionModel updates only model. Main workforce.ts declares async:true while Olivia, Luna and Maya's audited historical sessions had async:false; Leo's audited session and isolated prompt test had async:true. Reconcile saved and existing session tool definitions through supported native updates without replacing historical sessions or altering authorized MCP origins/vault grants. Do not conclude async is the cause of the cost spike or of every prompt issue.
- Native reasoning medium, web context medium, compaction async false in sampled sessions. Native compaction is automatic/blocking; the async parameter is accepted for compatibility and ignored. Responses API compact_threshold is not an Agents API configuration knob. Do not build a second compactor or arbitrarily lower reasoning/cap data.
- Repeated schema discovery is observable: profile and lessons are retrieved through native tools, with catalog SQL before the actual task. This is consistent with generic instructions and tool discoverability, not proof all calls were unnecessary. Do not hardcode task-specific queries, task routing, schema shortcuts, business views or tool-choice rules. Investigate maintained MCP resource discovery and safe concise upstream descriptions/metadata, preserve arbitrary authorized SQL and original records.


### Follow-up: exact event-query failure and result anatomy

Verified [chronological SQL, statuses and tool timings](https://vercel.com/stylits-projects/aicafe-next/Fmk68Y21sFV18h3HZGwYUCegoER7) and [nested response/coverage inspection](https://vercel.com/stylits-projects/aicafe-next/DyhW6M4YZae8z1XWvwhtpjVE8kHp). Seven distinct SQL calls, zero repeated identical statements, no recorded SQL or nested MCP errors, no timeout or connection exhaustion. Employee profile/lessons, 84 visible tables, 124 columns, one business-location row, unrestricted event history, four coverage rows, date-filtered December events (zero rows) and cafe notes (zero rows) preceded two web calls (three and four queries respectively) and nine computer operations. First web span began 37.6 seconds after turn start. SQL tool spans took 1.2–1.7 seconds.

The unrestricted event query explicitly selected 15 columns, including identifiers, URLs, verification fields and venue/address, with ORDER BY start_date,start_time and no date predicate or LIMIT. It returned 196 rows: zero recorded verification dates, two non-null venues and two addresses, zero area labels. Row arrays serialized to 55,092 bytes, the columns/rows object to 55,690 bytes, and the nested provider-retained MCP output to 65,557 bytes (inner isError:false). The 65 KB is therefore predominantly actual records plus serialization/escaping, not a database error message. The nested representation does not prove the model received multiple copies. The later December 2–31 query returned no rows. All four neighborhood source coverage rows had status failed, failure_category invalid_response, retry_eligible true, zero places and no last_completed_at. Those are persisted source failures, not failures of the current SQL calls. Legacy lib/events/ldiIntegration.server.ts records those outcomes from researchNeighborhood; exact historical invalid-response cause remains unverified. The data explains a need for live search, but does not prove the model's private decision process. The generic query_business interface does not force the unbounded history read; do not impose task-specific query routing or arbitrary row limits. Investigate source freshness/quality, native discovery and whether model-facing result serialization is duplicated at the real connector boundary. Compare actual tool results before and after any native changes and distinguish exported bytes from inference tokens.

## Causal verification gate

The evidence shows amplification from retained native context, eager function definition and large early results, not a complete numerical attribution of internal provider context. Verify changes by an owner-authorized controlled test, isolated from live operations: same model/prompt/evidence, fresh vs previous-turn history, eager vs deferred function with native tool_search, small vs large *equivalent relevant* data result where a real source supports it, and hosted computer observation behavior. Preserve the prompt/card native round-trip and approved action semantics. Compare usage deltas, cached and uncached input, model-call/tool sequence, result bytes, latency, quality and actual billing where available; require real native traces. Include a fresh minimal native web-only control to establish the provider-managed harness baseline. If the excessive context persists with minimal tools and no prior history, escalate to OpenAI with authorized session/turn IDs and measured differential. Never claim the native provider defect or token savings until verified. No additional paid model calls were used to establish this incident evidence.

Official references:
- https://developers.openai.com/api/docs/guides/agents-api/tracing
- https://developers.openai.com/api/docs/guides/agents-api/observability
- https://developers.openai.com/api/docs/guides/agents-api/tools/functions
- https://developers.openai.com/api/docs/guides/tools-tool-search
- https://developers.openai.com/api/docs/guides/agents-api/configuration
- https://developers.openai.com/api/reference/resources/beta/subresources/agents/subresources/sessions/methods/create

No production app settings, native sessions or business database rows were changed by these read-only audits. The temporary previews created diagnostic build records only.


## Owner-authorized direct native reference run (December 1, 2026 PST)

This is the provider-only reference, not AI Cafe acceptance. Used the protected preview build path above with official OpenAI SDK 7.65.0 and gpt-6-luna, fresh synthetic sessions, no application runtime/business credentials, no GitHub workflow, and no existing employee reactivation. The two native session spending limits were 30 and 100 cents. Temporary diagnostic source was inlined in preview builds only, not shipped to the application. Three previews were necessary because the observer initially mistook an idle session or unchanged pending-action snapshot for a settled turn; no ambiguous input was automatically replayed. The latter diagnostic explicitly cancelled a test turn and then issued a new test question.

Evidence: [initial](https://vercel.com/stylits-projects/aicafe-next/Eos69AhqLwHrter4J9Rk4pHfZgiN), [same-session recovery](https://vercel.com/stylits-projects/aicafe-next/5atFKhzoQTdRySJSen4s4RgpePSk), [completed diagnostic build](https://vercel.com/stylits-projects/aicafe-next/HLhBxxYb6ffFboLb8X4ovSZgezxu). Final build READY, target null, aliases empty; browser test cancel requested, terminal cancellation not re-read. No production changes.

| Native exercise | Recorded result | Input / cached / output tokens | Observation time |
| --- | --- | --- | --- |
| Fresh web-only, environment none, example.com page title | Correct answer, one web_search call | 19,031 / 9,429 / 62 | 7.793s |
| Same web question in hosted session with native MCP, computer and deferred small function | Correct answer, one web_search call; later settled usage | 24,374 / 12,074 / 163 | 7.958s to initial idle snapshot, not durable completion |
| First human question, answer then diagnostic cancellation | Native required_action + waiting turn; persisted function_call_output; cancelled | 39,079 / 24,765 / 261 | Not comparable due to observer correction |
| Reopened session, blocking synthetic color question and answer | Same turn completed, answer persisted, final text “You prefer blue.” | 28,466 / 28,253 / 111 | 5.625s to pending + 5.491s from answer to completion |
| Official OpenAI docs MCP | Three search calls and one fetch, correct cancellation event | Turn usage unavailable at snapshot | 18.909s |
| Two native subagents and hosted artifact | Two create_subagent calls; native command execution; artifact listed at 106 bytes | Root turn 225,591 / 210,899 / 1,133 | 28.098s |
| Hosted browser | Native browser_origin_access approval observed; not granted; cancel requested | Not settled at snapshot | 22.014s to permission request |

The hosted aggregate at last observed snapshot was 472,305 input, 412,499 cached input and 2,321 output; spend consumed 2 cents at that snapshot. Web-only consumed 1 cent. Accounting visibly lagged and aggregation includes subagent work; do not sum aggregate and child/root totals, or call these final billed amounts. The two web controls have different tool configurations, so the difference is not a controlled estimate of any specific feature.

**Native contracts demonstrated:** creation, web search, persisted history/recovery, exact blocking call and turn identity, same-turn result and continuation, cancellation and reopening, optional direct public service-origin MCP, native delegation and artifact listing, native browser approval. Idle was returned concurrently with an in_progress turn; after tool-result acknowledgement a stale waiting snapshot was visible. In both cases subsequent reads converged. Use native event/turn/result evidence, not inferred ready/closed flags or auto-resubmission. No demonstrated need for a custom lifecycle engine. This does not prove streaming event order or the actual Assistant UI renderer contract.

**Not proven:** browser navigation after approval; native UI form rendering, attachments, widgets and mobile reconnection; independent saved-agent credentials/delegation vs in-session subagents; production business MCP/Vault and tenant authorization; native scheduling, source sync, full resource lifecycle; controlled eager/deferred production schema, history, data volume and hosted screenshot comparisons. No custom limits or tool-choice policy proposed. Keep this reference as developer-only evidence, never inject it into employee prompts. Maintain a source-backed native capability inventory and use direct upstream examples/pinned interfaces before any connector code change.


## Owner demo follow-up — December 1, 2026, 23:05–23:11 PST

Read-only native evidence: [protected preview build dpl_mruRKU5fDEmxA2JF7k2eaxL2Bfcf](https://vercel.com/stylits-projects/aicafe-next/mruRKU5fDEmxA2JF7k2eaxL2Bfcf). Supabase receipt IDs and session metadata verified Luna/business scope before reading; no new inference or native mutation. User screenshots show Starbucks opened, a terminal workspace search, and business query failures. Native items prove two different fresh hosted sessions rather than one browser task looping.

| Session / start PST | Native outcome | Model generations | Tool activity | Input / cached / output / total tokens |
| --- | --- | --- | --- | --- |
| Starbucks, 23:05:09 | completed | 6 | 5 computer_use, zero SQL | 222956 / 174002 / 1490 / 224446 |
| Business investigation, 23:07:58 | cancelled | 9 | 1 command, 37 query_business execution spans, 1 profile and 1 lessons | 275624 / 241523 / 5003 / 280627 |

Both gpt-6-luna, hosted, five configured tools (MCP, web, automations, prompt_user, computer), 40,483-byte eager blocking prompt_user schema, 696-byte employee instructions with no AGENTS.md mention. Business MCP host aicafe-next.vercel.app. Browser calls recorded completed, owner saw browser open, exported computer outputs null; screenshot token contribution unknown. Workspace command in second session searched AGENTS.md, CSV/XLSX/JSON/MD; exit 0, 52 serialized output bytes, no evidence repository mounted or AGENTS.md found. Do not infer private model rationale or that provider requires this command.

36 saved SQL calls, 36 distinct SQL digests, 29 successful and 7 failed, 66,890 serialized output bytes, 673 total returned rows including catalog rows. Trace has one additional query execution span (unreconciled). Catalog discovery: information_schema.tables returned 64 rows (2,431 bytes), pg_tables 297 rows (11,522 bytes), information_schema.columns one empty result and later 28 rows. pg_tables visibility is not effective access. Largest business result: orders 101 rows, 11,378 bytes. Three empty result sets for expense-related records/purchase receipts observed; zero rows is not an error. Failed saved calls:
- public.businesses: permission denied (preserve tenant boundary).
- daily_rollups, employee_sales_rollup, processing_fee_daily_facts, toast_sync_health: relation missing in effective search context. First three intentionally dropped from aicafe_records by 20261201073500_retire_workforce_screen_views.sql lines 116–118. Do not restore retired screen rollups merely to suppress errors; verify actual source coverage and current native schema discovery. toast_sync_health retirement provenance still to verify.
- toast_sync_runs and order_lines join menu_item_cost_fallbacks: column missing. Exact error identifiers not captured by safe classifier.
No recorded connection limit, timeout or transport errors among these saved failures. Distinguish this from earlier connection saturation and from a duplicate application retry. Investigate native resource/schema discovery, permission-aware catalog exposure and concise descriptions, not a task-specific SQL router or blanket query cap. The order of observed operations does not prove private reasoning. Broad business investigation cancelled without completed final response.

Deployment identity issue: aicafe-next.vercel.app resolves to dpl_BYR3e6XQzTfJbkj8bLyASeJFdDws, commit 5935369 (old toggle at src/presentation/thread.tsx:241, initial computerMode false, createSession environment none unless explicitly enabled). Main alias aicafe-next-git-main-stylits-projects.vercel.app resolves to dpl_2QiqWVykppTvt8CRByHgPA88XSZP commit 130f6b5 (no main composer toggle, hosted environment default). Owner explicitly instructed not to change deployment/domain; gave new alias for test. Vercel logs at 23:04–23:08 PST confirm main workspace calls but older-domain POST /api/employee-mcp, matching native session MCP host. Compared exact blobs of business-mcp.ts, business-records.ts and postgres-connection.ts across both commits: identical. Version mismatch is real but no evidence it caused this incident's seven query errors. No promotion or alias change; old domain deliberately preserved. Future release verification must resolve exact user-facing domain AND native configured MCP host to deployment commit, not merely check READY. New hosted sessions confirmed, existing environment-none migration still unverified.

Next direct comparisons: same Luna browser task with comparable environment/tool set eager vs deferred schema and hosted screenshot accounting; official read-only warehouse data analyst example vs current raw SQL discovery; native MCP resource/schema discovery and effective grants; exact failed column provenance; distinguish command workspace inspection from actual data discovery. Preserve all provider tools and authorized SQL; no new model, workflow, guard, runtime or data migration from this audit.


## Exact provenance of retired rollup names — December 1 owner follow-up

[Read-only native catalog provenance build](https://vercel.com/stylits-projects/aicafe-next/HJVbi37QxCvobf3CTnZ5Jzufdojk) retrieved the exact existing Luna session, verified business/employee metadata, and checked saved agent and session instructions, profile/lesson results, and chronological native MCP results. No model invocation, session mutation, DB write, domain change or new runtime. The earlier uncertainty about where the names came from is resolved at the evidence level:

| Native saved item sequence | Recorded result |
| --- | --- |
| 7–8 | Employee profile and lessons: none of the five investigated relation names. Current production Luna has 0 active lessons; objectives contain no rollup references. |
| 9 | information_schema.tables: 64 rows, none of the five names. |
| 11 | pg_tables: 297 rows, returned public.daily_rollups, public.employee_sales_rollup, public.processing_fee_daily_facts, public.toast_sync_health, public.toast_sync_runs. |
| 15 | information_schema.columns: 0 rows. |
| 18,20 | Unqualified daily_rollups and employee_sales_rollup SQL attempts fail. |
| 22 | information_schema.views: 0 rows. |
| 46–48 | Unqualified processing_fee_daily_facts, toast_sync_health, toast_sync_runs queries fail. First two missing relation; last missing column. |

Both saved-agent and session instructions 696 bytes, no investigated relation names. Fresh native hosted session, no prior conversation history. Exact names were delivered by native PostgreSQL catalog results before failed attempts. This establishes exposure, not access to private model reasoning or proof that every attempted query was solely caused by that result.

Live production read-only catalog confirms public.daily_rollups, public.employee_sales_rollup, public.processing_fee_daily_facts and public.toast_sync_health still exist as physical tables; u3_research retains daily_rollups and employee_sales_rollup views. None of the four exists in aicafe_records. Authorized business reader principals have USAGE on public but no SELECT on these four tables, no USAGE or SELECT on u3_research, and SELECT on aicafe_records.orders. Main src/business/business-records.ts:81 uses SET LOCAL search_path = aicafe_records, pg_catalog; native extended-protocol SQL at lines 140–146. No SQL router. Native pg_tables is not permission-filtered like information_schema.tables; database catalog names alone do not establish effective relation access. Main migration 20261201073500 explicitly drops the employee-facing views only, defers physical deletion until source cutover/preservation; 20261201080100 and 20261201083100 retire specified public CVs/functions, not these tables. Git merge is not production DDL. The source cutover docs also distinguish derived retirement from preservation of non-reproducible evidence and source capture.

Correction direction: first inventory remaining legacy physical tables/views/functions, dependent source routines/triggers/jobs and historical source evidence across legacy and Next; prove original record and source receipt parity, classify what is reproducible, then retire verified obsolete objects in the existing consolidation/cutover scope with explicit owner authorization. Do not blindly drop public source tables, restore deleted rollups, hide failures, add a custom catalog/filter/router, restrict native SQL, or revoke shared catalog privileges without verifying PostgreSQL semantics and effects on other users. Evaluate native effective-privilege discovery (information_schema and has_table_privilege/has_schema_privilege) against the exact scoped reader and official OpenAI data analyst example; only minimal descriptive connector metadata if still necessary, no new application workflow. Distinguish true source-only schema cleanup from merely removing employee-facing views; verify actual live database after any approved migration. Keep this finding alongside existing native acceptance and PR #14 cutover evidence. Owner's instruction not to change production deployment domain remains in effect.


## Owner-authorized production cleanup and native saved-agent migration — December 1, 23:19–23:36 PST

Owner asked to complete actual migrations and cleanup, not merely document findings. Preserve the existing AI Cafe Next production alias per explicit earlier instruction; do not reactivate employees. No new model inference or runtime framework.

**Source ownership preflight:** Supabase migration ledger confirms the three #14 retirement migrations applied at 22:50 UTC. One credential handoff activated at 22:41:27 UTC, one verified Toast location and one fresh Next-format incremental order receipt with modifiedThrough (07:20:10 UTC Dec 2); no active poll/auth leases. Next production AICAFE_POS_SOURCE_SYNC_ENABLED=true; legacy cafe-profit TOAST_AUTO_IMPORT_ENABLED=true was stale. Set only that legacy flag false, verified readback at 07:29:41 UTC. Requested Vercel native pause on the explicitly retired separate cafe-profit project; connector returned successful null payload, but get_project live=false was already false and deployment metadata remains READY, so no independent proof of externally blocked legacy endpoint. No watched legacy commitments or staff/purchase deliveries existed; historical tasks/records retained. No changes to either Next alias. New Next order receipt at 07:34:09 UTC after flag/pause and first migration.

**Applied production migration [20261202073257](../supabase/migrations/20261202073257_retire_reproducible_legacy_sales_snapshots.sql):** exact SQL recorded from Supabase migration history, not regenerated. Native existing parity functions matched 96/96 employee-sales days and 96/96 hourly-sales days, 117 + 1,234 snapshot rows. Guard uses native locks, source receipt and no-active-lease checks, rechecks parity inside transaction, removes exactly one obsolete snapshot cleanup call from existing toast_import_day while preserving other function body/ACL, drops four dependent views, nine obsolete functions, two physical tables with RESTRICT. Post-read confirms null regclass for both tables and four views, existing original archive, scoped orders, active toast_sync_health and preserved import function without obsolete call. Original source/owner records unchanged. No CASCADE.

**Applied production migration [20261202073448](../supabase/migrations/20261202073448_retire_unreferenced_legacy_screen_views.sql):** 17 further public cv_* views retired via RESTRICT. First 19-view attempt atomically failed because two scoped customer functions depend on composite row types of cv_customer_products and cv_customer_visits; type dependency checked, excluded those two rather than bypassing protection. Post-read confirms only those two public cv_* views remain. No table rows removed by second migration.

**Remaining physical retirement is not complete:** public.daily_rollups (191 rows, all with staff_tax_source and 41 with voids_source), public.processing_fee_daily_candidates (101 actual connected POS, 118 owner-confirmed estimate rows, all with source references), public.processing_fee_daily_facts, toast_sync_health, and u3_research.daily_rollups remain. Do not erase unique source/owner evidence. Live Next sourceSync.server.ts directly reads toast_sync_health and calls toast_finish_poll which writes it; that table is an operational source/poll dependency, not merely an obsolete analytical rollup. 30 routines referenced candidate names before cleanup, two enabled triggers on toast_location_mappings and toast_void_facts reference daily_rollups; preserve their source/coverage responsibilities before retirement. Two scoped customer functions use security definer and business identity mapping, not safe to drop without native source/tenant parity. Need source-by-source evidence preservation and exact dependency retirement, not blind deletion. PostgreSQL pg_tables still exposes names of retained tables; permission-aware information_schema is the native discovery path (https://www.postgresql.org/docs/17/infoschema-tables.html).

**Native saved-agent configuration:** added a single factual scope sentence in existing employeeInstructions in workforce.ts (no new router, SQL generator, validator, schema cache or workflow). Direct SDK saved-agent update only, preserving previous instructions, tools, model, metadata and multi-agent configuration. Five paused saved employees verified (Alex, Leo, Luna, Maya, Olivia), each guidance exactly once. [Initial](https://vercel.com/stylits-projects/aicafe-next/8VuinSVwdLEcJTEYvjxhrUEtDM8V) observed stale Luna retrieve immediately after accepted update and stopped; [verification](https://vercel.com/stylits-projects/aicafe-next/FjZYhyBzGrhgCdmfFcZ8gbi1deit) found Luna already updated, did not replay, completed remaining two and verified 5/5. No inference or existing-session mutation. Official configuration docs explicitly disallow updating existing session instructions; new sessions inherit saved instructions, old histories preserved: https://developers.openai.com/api/docs/guides/agents-api/configuration. This metadata correction is not proof of model behavior or token savings. No additional paid task requested. Do not use fresh inference until owner wants the acceptance measurement.

**Release boundary:** PR #26 now includes two already-applied production SQL migrations and the one-line native configuration template correction alongside existing research. Historical docs-only PR description superseded. Existing disposable CI does not apply these production-only migrations (fixture lacks complete legacy schema); actual guarded live parity and catalog checks are evidence, not a full fresh replay. No new workflow. Continue remaining source/authorization and legacy evidence retirement in this single consolidation record; keep production and main aliases distinct unless owner changes instruction.
