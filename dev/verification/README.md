# Development verification foundation

Scope: PR #1 proposed architecture at b2d9f173b49f06b06ec49ccac92059c54fdfb0cd; this directory is development-only, not a product contract or runtime framework. No application, architecture or engineering instruction files changed. Git is authoritative. This branch is stacked on the architecture proposal so review sees only verification additions; retarget after PR #1 lands (rebase if squashed).

## Launch / doctor / drive / evidence / cleanup

- Launch: no runnable app or root package manifest at the reviewed tree. Use Node 22.16.0 and TypeScript 5.8.3. Install the compiler in a disposable external directory: `npm install --prefix /tmp/cafe-verification --ignore-scripts --no-audit --no-fund --save-exact typescript@5.8.3`. Then from the repo root run `NODE_PATH=/tmp/cafe-verification/node_modules node dev/verification/run.cjs`. On Windows use the equivalent environment-variable syntax. A global reviewed compiler works with NODE_PATH set to its module directory. CI uses pinned action commits and exact compiler version; npm artifact integrity lock and updated tool versions should be reviewed when a root dev manifest exists.
- Doctor: verify Node and compiler versions, Git checkout, feature map coverage and successful exit. No provider keys needed for deterministic CI. No auto-install hooks.
- Drive: check.cjs maps tracked TS/JS source files to one feature/block, resolves literal imports with TypeScript, rejects cross-block imports absent an explicitly documented public connection and rejects production imports of quarantine/dev/test paths. It also tests itself. Then compile only the four reviewed pure modules and run independent Node tests for owned financial math, pagination and access-change behavior. Existing Vitest files are not executed or edited.
- Evidence: record commit SHA, command, actual output/exit, feature IDs, environment, redacted provider receipts if relevant. A green check does not prove live integration, semantic review or autonomous behavior.
- Cleanup: run.cjs removes its temporary build on success/failure; remove your disposable compiler directory if desired. No production writes, credentials, external agent calls or database setup.

Scope limitations: source inventory covers tracked JS/TS (not test/spec or this dev directory or GitHub workflow scripts). Literal imports, re-exports, require and import types are checked; computed imports and unresolved package specifiers are reported for review, not treated as proof. Root tsconfig only; add monorepo/config-aware resolution when concrete layouts exist. No AST rule for reasoning, token limits or prohibited words. No broad legacy test suite, model mocks, paid service or application runtime dependency. A malicious change to the map/check itself needs independent review; CI is not a security sandbox or branch protection. Future actual package-manager lint/type/build/tests must be wired in when the app exists. The compiler is isolated, with no transitive dependencies; pin registry integrity in a future locked dev manifest. No claimed runtime coverage.

## Shared feature map and handoff

feature-map.json is a small machine-readable inventory, not a second architecture document. Entries carry stable feature ID, block, status, mapped source paths and evidence pointer. Candidate means reviewed for reuse, not product-accepted. Quarantined means do not wire into runtime until independently reconciled. Not-implemented means no evidence of code at this baseline. Map source when it lands; mark a path public only after its owning block documents identity, input/output, failure behavior and replacement impact. Record only necessary cross-block public imports and their reason. Remove obsolete entries. The map is not consulted at runtime.

Current handoff: pure calculations and pages are candidates. Existing fixed workforce roster is quarantined: fixed EmployeeKey union, fixed reporting defaults, ignores new keys, and permits Luna rename; existing roster tests assert fixed specialists/reporting and a Luna rename. No edits made. Application owner must replace or independently redesign it under the dynamic workforce specification. A stale money.ts comment references docs/05-calculations.md (absent in baseline); not a new source of authority. Transfer inventory is historical only.

## Independent semantic review (separate single-agent assignment)

For each change: link feature IDs, owned block and existing journey; identify new/reused public contract; review changes to prompts, tool schemas, SQL/authorization, memory, renderer, constraints, dependencies and imported tests. Any restriction needs concrete security, correctness, provider or resource evidence plus boundary and alternatives. Check that no hidden routing, duplicate execution or content suppression was added. Test unfamiliar objectives by authorized business outcome, not a tool choice, model text, SQL shape or arbitrary budget. Automated checks supplement independent semantic diff review; no automatic merge, protection changes or agent delegation.

## Integration and runtime acceptance

No live checks are claimed or scheduled. Use the infrastructure discovery report to fill exact environment, account scope, endpoint, contract version and redacted test identity before execution. Launch only an authorized disposable/staging or preview deployment; never reuse production service-role keys, change real data, send actual staff messages, enable duplicate sync or schedule production jobs. Missing prerequisites => BLOCKED, never PASS. Prefer provider sandboxes and a read-only discovery probe before any approved synthetic effect. Verify a real connection rather than a mocked SDK.

| Boundary | Evidence once implemented | Current state |
| --- | --- | --- |
| Supabase Auth and app | Real sign-in/recovery, session mapping, two synthetic tenant identities, denied cross-tenant access, revoked access denied; inspect RLS/grants and role used | BLOCKED: disposable schema and identities |
| Business/Toast/Square/MCP | Official endpoint + scoped auth; bounded read/pagination matches source totals/provenance; revoked permission rejected. Approved synthetic effect with durable receipt and provider read-back; replay does not duplicate effect | BLOCKED: connector contracts, credentials, sandbox |
| App/OpenAI managed agents | Actual account capability and native execution/session IDs, streamed events, history after reconnect, cancellation and recovery; check authorization and effect receipts rather than sequence or prose | BLOCKED: verified platform and application adapter |
| Native autonomous work | Synthetic objective set before closing UI; evidence of execution with no open chat or new owner message, useful unsolicited result on return; native schedule/trigger/receipt, follow-up and actual verified closure; change objective and observe outcome; pause/revoke prevents future unauthorized effects | BLOCKED: managed capability, synthetic environment |
| Assistant UI | Real authenticated preview on mobile and desktop, keyboard/focus/accessibility, loading/error/recovery; stream and reopen, render rich and readable fallback without losing authorized content; placement in existing conversation/account journey | BLOCKED: runnable preview |
| Workforce | Add unfamiliar employee/role without code change, edit/pause/remove, verify separate authorized state and collaboration; Luna identity and owner authority preserved | BLOCKED: dynamic implementation |
| Replacement | Replace a presentation or connector through public interfaces in isolated branch; unrelated block internals unchanged; run owned checks and real contract smoke | BLOCKED: implemented interfaces |

Record each result as PASS/FAIL/BLOCKED with exact SHA, date, target environment, command or manual steps, expected observable business outcome, actual outcome, redacted evidence link and cleanup. No snapshots of customer data or secrets. For paid or effectful tests obtain reserved approvals; no hidden auto-activation. Do not add speculative mocks for nonexistent adapters. Use standard browser testing when a real surface exists; choose a maintained tool based on the app.

## Development context and tools

See TOOL-EVALUATION.md. Use targeted Git reads and this map instead of an extra memory service. Update this handoff as actual capabilities land. Tool adoption is optional, development-only and measured; raw CI remains canonical. No product workforce restrictions are introduced.
