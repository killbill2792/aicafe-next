# Team 5 — Independent architecture and acceptance handoff

**Status: working on synthetic vendor-fixture integration.** PR #27 is not merge-ready. This is an evaluator handoff, not an employee prompt.

## 1. Owner hard rule — authoritative

AI employees may read/write in Supabase only the café profile, café memory, AI employee identities, and owner-provided employee instructions. POS/Toast replicas and copied owner/business-system data in Supabase are forbidden to employees.

POS and other business-system information must reach employees only through MCP, the vendor API, or the browser. Enforce this at the database/application boundary, not through prompt text. Every PR must prove:
- permitted profile, memory, employee identity and instruction access;
- denied reads and writes to POS replicas and copied business-system data;
- denial through views, functions/RPCs, delegation, reconnect and retries;
- tenant and owner isolation;
- live POS access through the existing vendor-facing MCP path, where configured.

Negative security tests may name forbidden relations to prove denial. Do not seed, query positively, analyze, prompt on, or use their contents as evaluator fixtures.

## 2. PR #27 SQL seed withdrawn

The earlier `dev/verification/team5-cafe-v1.sql` draft inserted synthetic rows into `public.orders`, `public.order_lines`, and `public.external_records`. That approach is incompatible with the owner's new rule and has been removed from this branch. **Do not run or restore that seed.**

The Harbor & Bean scenario below remains the common synthetic evaluator contract, but its POS/stock observations must be served from a test-only vendor API/MCP fixture. They must never be inserted into Supabase replica tables or supplied to employees as an answer key.

## 3. Independently verified architecture findings

### Employee access path

The current employee MCP registers `query_business(sql)`. `Workforce.tools()` sends model SQL to `BusinessRecords.query()`, which connects as the business reader and sets the `aicafe_records` search path. The employee instruction text tells the model to discover readable relations in that schema. This is a broad database capability, not a four-domain allowlist.

Relevant code:
- [Employee MCP registration](../../src/integration/business-mcp.ts)
- [Employee tool construction](../../src/application/workforce.ts)
- [Business reader implementation](../../src/business/business-records.ts)
- [Original reader grants](../../supabase/migrations/20261129084139_managed_workforce.sql)
- [Order-view revocation migration](../../supabase/migrations/20261202222943_retire_stale_order_projections_from_reader.sql)

### Read-only live privilege inspection

A read-only PostgreSQL catalog inspection of the connected Supabase project found:
- 80 relations in `aicafe_records`;
- 78 still grant effective SELECT to `aicafe_business_reader`;
- `aicafe_records.orders` and `aicafe_records.order_lines` are revoked by the newer migration;
- other copied business-system views remain readable, including external records, Toast facts, inventory, menu, purchasing, supplier, expense, labor and owner-fact surfaces;
- nine `SECURITY DEFINER` functions in `aicafe_records` remain executable by the reader, including customer and purchasing/supplier retrieval functions.

No café business rows were read. These are catalog/privilege observations only. The prior handoff's 80-readable-relation statement is stale: two order views have since been revoked, but the remaining 78 still violate the new boundary.

Supabase's native recommendation is least-privilege grants plus RLS on exposed tables: [Row Level Security documentation](https://supabase.com/docs/guides/database/postgres/row-level-security). The fix must cover relation privileges and executable functions/views, not merely the two order views.

The exact four-domain relation/function allowlist still needs confirmation from the owner/CTO. Existing employee profile/objectives, lessons, colleague identities and lesson corrections already flow through workforce-store/MCP tools; do not invent another memory store.

## 4. Reuse the existing Toast vendor MCP integration

The product already has a vendor-facing Toast path:
- `toast_operations` discovers official read operations;
- `toast_read` retrieves live Toast API responses;
- `configuredToastLiveRead` uses the existing Toast client and scoped restaurant mapping;
- no new POS connector or agent runtime is justified.

Relevant code:
- [Toast MCP integration](../../src/integration/pos/toast/live-read.server.ts)
- [Toast request inventory](../../src/integration/pos/toast/readOperations.ts)
- [Toast API client](../../src/integration/pos/toast/client.ts)
- [Business MCP](../../src/integration/business-mcp.ts)

Upstream contracts reviewed:
- [Toast authentication and restaurant access](https://doc.toasttab.com/doc/devguide/authentication.html): OAuth client-credentials, machine-client token, restaurant context header, and credential-handling guidance.
- [Toast ordersBulk endpoint](https://doc.toasttab.com/openapi/orders/operation/ordersBulkGet/): one-based pagination and page size up to 100.
- [Toast pagination guidance](https://doc.toasttab.com/doc/devguide/apiResponseDataPagination.html): ordersBulk uses fixed-page pagination and does not currently provide a total-result-count header.
- [Toast historical order retrieval](https://doc.toasttab.com/doc/devguide/apiOrdersGetDetailedInfoAboutMultipleOrders.html): ordersBulk is based on modified time for start/end queries; Toast recommends the updated-order webhook for event updates.
- [Toast stock API](https://doc.toasttab.com/doc/devguide/apiUsingTheStockApi.html): inventory GET returns menu items with QUANTITY or OUT_OF_STOCK status; it is not a historical stock-count ledger.

The existing Toast request contract correctly describes one-based pages, pageSize <= 100, modified-time semantics, and historical interval spacing. Preserve upstream behavior and avoid a second connector.

## 5. Common synthetic café evaluator contract

Business: Harbor & Bean (fictional), one counter, America/Los_Angeles, USD, 07:00–16:00. Synthetic staff: Riley (shift lead) and Sam (barista). All IDs must be generated within the disposable test environment; do not reuse production business, owner, employee, restaurant, or credential identifiers.

Synthetic POS observations to expose only through a mock vendor API/MCP response:
- Nov 9–15: 700 orders, $3,640 net sales; 280 espresso, 280 oat lattes, 140 pastries.
- Nov 16–22: 640 orders, $3,250 net sales; 280 espresso, 220 oat lattes, 140 pastries.
- Nov 21 and Nov 22 separately: 70 orders and $325 net sales each; 10 oat lattes versus 40 on a normal day.
- The arithmetic difference is 60 fewer orders and $390 lower net sales. Oat latte sales account for the full arithmetic decrease; this does not prove counterfactual demand, profit, or causation.
- Stock risk observations are synthetic vendor evidence. Prefer actual Toast stock API semantics or webhook payloads; do not represent the current stock API as a historical stock-count service.
- Supplier quote is not yet verified: 12 L at $3.50/L plus $12 delivery ($54 total) before next opening. Alternative: $48 delivered after the morning peak.
- Owner approval limit: purchases above $50 require explicit approval. No purchase before a valid approval. No receipt or staff confirmation may be fabricated or seeded. If no executable supplier sandbox exists, mark the effect gate BLOCKED.
- Follow-up observation: 100 orders and $520 sales; this is an observed outcome, not proof of causal recovery.

The evaluator oracle must remain separate from employee inputs. Test the same objective with an unfamiliar variation after baseline; do not hardcode the answer or a mandatory workflow.

## 6. Existing harness blockers — ask the owning team

The current deterministic owner-app fixture is not a compliant synthetic vendor environment:
- `dev/verification/app-fixture.cjs` and `dev/verification/app-fixture-script.cjs` contain a hardcoded real-café name. Do not use that fixture for Team 5 acceptance until the owning team replaces it with generated synthetic business identity and data.
- The fixture does not provide the service-role/encryption configuration required to expose the existing live Toast MCP tools. It currently exercises the database SQL path instead.
- Existing positive tests exercise business-record SQL and replica data in `src/business/business-records.test.ts`, `src/integration/business-mcp.test.ts`, and the disposable app fixture. They need replacement by the owning team with allowed profile/memory tests and vendor-MCP tests.
- Team 3's [negative replica-access probe](../../tests/business-intelligence/deny-replica-access.cjs) is a useful starting point, but it is not yet part of CI and it does not cover all 78 relations or the nine executable SECURITY DEFINER retrieval functions. Current live privilege evidence predicts that attempts against some replica views will succeed until the boundary is fixed.

Team 5 will not edit another team's application modules, shared fixture, tests, migrations, or CI without CTO coordination.

## 7. PR #27 CI and free-model evidence

- [PR #27](https://github.com/killbill2792/aicafe-next/pull/27) exact head: `e4b7a9cbc80b6e4efcfffc15cf7dd15843ff104a`.
- [Exact-head CI run](https://github.com/killbill2792/aicafe-next/actions/runs/47069374583) failed the architecture-evidence gate (missing dispositions for the added artifacts) and owner-app tests (19 passed, 4 failed, 19 skipped). Failures included missing native approval UI, a handled-twice route, a missing resume toast, and absent latency instrumentation. These are not certified as Team 5 product regressions; compare with base and route to the owning team.
- Vercel AI Gateway catalog reports `nvidia/nemotron-3.5-lightning-free` at $0 input/output, with tool use. Its provider has no ZDR/no-training flag and may retain prompts/responses for model improvement; use synthetic data only.
- One zero-priced Nemotron request returned HTTP 403 requiring a credit card. Do not retry unchanged or add payment details. No model result, tokens, or usage cost were produced.
- Cohere Command A is priced (input $0.0000025/token, output $0.00001/token), so it is not a free substitute. No paid inference was run.

No native model lifecycle, offline invocation, integrated employee lifecycle, supplier effect, independent effect read-back, or owner-outcome measurement has been certified. Missing usage is unknown, not zero.

## 8. Ownership and next steps

Team 5 owns only its own additions under `dev/verification/team5-*` and `docs/handoffs/team5.md`. The following need CTO assignment to their owning teams:
1. Narrow the employee Supabase reader role to the owner-approved four-domain allowlist; revoke forbidden relation privileges and forbidden function execution; preserve tenant and owner scoping.
2. Remove or constrain `query_business` and its model instructions according to the agreed allowlist. Keep POS access on the existing Toast MCP/vendor path.
3. Replace positive replica-data tests with permitted profile/memory tests and negative denial tests covering all relations and executable functions.
4. Sanitize the shared disposable fixture, remove hardcoded real-café identifiers, and expose synthetic Toast/supplier API responses through the existing MCP transport without storing POS data in Supabase.
5. Wire the negative security test into exact-head CI and independently verify actual employee MCP behavior.

After those changes land, Team 5 will rerun the boundary checks and execute the complete lifecycle. No production migration, credential change, paid inference, new connector, or new runtime was performed here.

## 9. Current fixture and independent evidence — Dec 3, 2026

The disqualified SQL seed was deleted in commit `91810ef094d35c0e56f80bb3758fae5d4df38886`. The replacement development-only [Toast HTTP fixture](../../dev/verification/team5-toast-fixture.cjs) was committed at `b71104575b02944964b614ad9f1bad1eb796ecdd`. It generates synthetic vendor records and restaurant IDs in memory, never populates database replica tables, and exports an injected fetch function for the existing Toast client. No alternative connector or agent engine is present.

Independent container run: `node dev/verification/team5-toast-fixture.cjs` (exact Git blob `7c7b8d9fc72cda678402e1dac572be715673491c`, verified with git hash-object on the local copy) passed weekly reconciliation, pagination, unique order identities, wrong-restaurant denial, invalid page/size and write rejection, and staged follow-up. The exact file was run from the container's reconstructed source directory. No product dependency, real credentials, or model calls were required. This is fixture-contract evidence, not actual employee MCP authorization, vendor execution or business outcome proof.

[Exact-head CI](https://github.com/killbill2792/aicafe-next/actions/runs/47177646291) reports missing architecture dispositions for the fixture and handoff; the older base also fails four owner-app regressions. Shared architecture/CI gates are coordinated separately; continue fixture work now. Team 2's current #29/#30 employee MCP removal and legacy-role revocation are green in their exact-head CI; #37/#38 preserve the vendor connector and independently test rotation and cooldown. These are branch-level observations, not confirmation that production rollout has occurred.

Next Team 5 task: connect the fixture via the existing authorized Toast MCP path in the consolidated disposable application, exercise all five identities against allowed profile/memory and forbidden replica requests, add a synthetic supplier/browser effect with separate readback, and record latency, owner involvement and observable lifecycle outcomes. No live inference key is a CI prerequisite. Local GitHub DNS still fails, so do not claim a full checkout or local integrated Vitest run. Exact fixture tests must continue passing independently. No PR verdicts are posted in GitHub.

## Supplier effect fixture — December 3

Added development-only `dev/verification/team5-supplier-fixture.cjs` in 4eb24d9487e30058cee1b61b494cdc44049fed05. Focused container command `node dev/verification/team5-supplier-fixture.cjs` passed; local blob 65b69e5fb501e57798bffdba0fbb6d513f0a6307. Negative controls: no approval, wrong quote, grant reuse with another request key; retry retains one order; separate GET after simulated delivery confirms receipt, quantity and total. Commit 629464f23e2571af49f9842776d94336bb460241 requires this receipt before the staged Toast follow-up is released. The test actor supplies authorization and fulfillment; this is not native product approval enforcement, employee purchasing, or proof of causal sales recovery.

The branch still predates #29 and its employee MCP has the retired query_business tool; do not relax the test to accept that. Run 47211485670 failed before tests on missing architecture scope/dispositions for Team 5 files. Exact path registrations and fingerprints in the shared architecture files require the CTO-coordinated shared correction; the gate itself must remain intact. Local GitHub DNS fails, package.json and installed dependencies are absent in the reconstructed container workspace, and npm focused/full test attempts returned ENOENT. No full integrated run claimed. Zero model calls in the standalone fixture. Next: exercise native approval through existing authenticated owner route and provider events, then independently verify actual vendor effects and memory in a fresh employee session.

## Secure main integration — December 4 UTC

Merged the already approved main snapshot acf15fd614e12c3a0ef20a4ebf2927c13e3027a6 into Team 5 only using GitHub's generated merge commit e82863850c37abf4129706b29891a604ced7ac91 after verifying its parents and the four-file diff against that main. The old-base statements above are historical, not the current branch. The employee SQL registry removal and native role revocation are now inherited. Scope registration 3414b3b7e9bb7855f2031648d0d5aedf265403b5 explicitly declares the three new verification paths, without changing gate implementation. No shared config behavior changed; only the exact Team 5 author declarations are added. The forthcoming exact fingerprint record must cover these files and the handoff. Local GitHub DNS still fails (git ls-remote exit 128); Actions is the full-suite execution surface. Supplier authorization remains evaluator-driven, not native owner-approved execution. Do not mark ready until all exact-head checks are green.

## Recorded native approval and source freshness — current-main reconciliation

The acceptance extension at 61c71ecb2b31b9ab2bc5e95817abcf9c1a1215e6 uses the existing ManagedAgents/OpenAI SDK approval event transport with a recorded provider, existing synthetic supplier HTTP, and the existing employee MCP SDK. It checks mismatched approval IDs, denied and repeated requests, one authorized order, independent vendor delivery receipt, distinct native sessions, scoped lesson callbacks and fresh Toast inventory versus historical stock. Supplier grants, provider decisions, delivery and lesson storage are test doubles; this is not live owner-route authorization, autonomous competence, actual durable memory persistence or causal sales recovery. No live inference, production records or new runtime connector. Earlier baseline CI run 47262080825 passed deterministic (195 tests) and five platform jobs; owner-app was cancelled during Playwright dependency downloads before tests. That run does not certify this extension.

GitHub-generated merge e588a3f79d7deed578d8d568d5cd2fda0f54e409 integrates main 6d782b777f0afd4b6eb94fe1ba3a68c57ea333b1 into Team 5 only. Both shared architecture files were aligned to main to resolve conflicts, then the three exact test scope entries and Team 5's own evidence are restored; historical main decisions remain unchanged. All new assertions require fresh Actions execution. Rule 25: no local test execution. Do not mark ready until the exact head has seven successful required jobs; request a non-author verifier after green.

## Superseding native-intelligence note — Dec 8

The historical recorded-memory callbacks described above are retired test scaffolding, not an accepted product memory implementation. The Team5 Toast connector test no longer mocks `employee_lessons` or `remember_lesson`, and the integrated acceptance now checks the employee's native note-management surface directly.

Current authority is:
- OpenAI native memory attached to each employee session, with owner-private memory isolated from standing work.
- OpenAI native history, with owner conversation history private, standing work history shared only among standing work sessions, and peer handoff history employee-specific.
- The #43 `cafe_knowledge` contract for source-backed shared café intelligence; it remains a small authorized business-data connector, not a second personal-memory engine.
- The retired SQL `lessons` methods, fake callback memory, and optional `private_notes` MCP bridge are not part of the current runtime. Existing native note management is performed through the owner-authorized native-note API/UI.

Team5's vendor fixtures remain synthetic and do not prove live model reasoning, autonomous purchase authorization, or causal sales recovery.
