# Catering acceptance — live evidence, 7 December 2026

**Verdict: qualification failed.** This is evidence, not a product fix or merge authorization. Run `Catering5ca7e00b32` used deployed custom guidance first to qualify production-connected behavior without another matched-pair rerun. No default-arm result or causal custom/default winner is claimed.

## Reproducibility and scope

- Production main: `c3c7a97e48ade5b4cbac04dc86ceee869266b60b`.
- [Executable test](https://github.com/killbill2792/aicafe-next/blob/7ef817b531382f26f76ba641521ab1fdd3b926a7/dev/verification/catering-source-evidence-live.test.mjs) and [frozen oracle](https://github.com/killbill2792/aicafe-next/blob/7ef817b531382f26f76ba641521ab1fdd3b926a7/dev/verification/catering-source-oracle.mjs). Fixture SHA256 `d3dc9c8c755a7fb3ac4230d00718adab8eeb6e75060252d15743a6c468fa258b`.
- [Live run](https://vercel.com/stylits-projects/aicafe-next/3pQB4jZ9V9mJn7DUwr21xkGZnYQw), [native artifact audit](https://vercel.com/stylits-projects/aicafe-next/6Dz5mverW9CPt5uDV3dbJoMjoEk3), [native Skill version audit](https://vercel.com/stylits-projects/aicafe-next/FMMACefvitEResBZ9F7qAtxRcNrd), [historical query and report audit](https://vercel.com/stylits-projects/aicafe-next/9PKd4H6tyTopWP9S2hY4mfKnPGvu).
- Actual Workforce, production employee-granted MCP, native sessions/memory/history/automation and named peers; no peer adapter. Five temporary roles. Independent rehearsal facts entered as test-scoped knowledge records, not actual receipts, recipes, sales, physical counts or vendor commitments. Live Toast read-only stock baseline: 16 records, 7 unavailable. No POS writes or vendor commitments authorized. This does not establish full real sales/receiving connector coverage.
- Initial five existing employees paused; zero active. All initial ten rehearsal sources read back through employee MCP, including historical recipe with `asOf`. Actual peer schema positive/negative and list preflight passed. Initial shared and GM private note stores empty.
- Preview received the four required production variables through temporary exact-branch scoping; scopes restored immediately to production-only. That transition was non-atomic; production code was not changed. Test code exists on a separate non-auto-deployed acceptance branch.
- Native root-session spend setting 35 cents was not inherited as a spend limit by observed production named peer sessions. This is a material evaluator and product resource-control gap.

## Independently adjudicated outcomes

| Case | Result | Evidence |
|---|---|---|
| A — product ontology | Business pass; Skill selection unproven | Downloaded actual CSV via native artifact API, all 6 decisions correct. Text-only assertion incorrectly failed because final response linked CSV rather than repeating IDs. |
| B — historical inventory | Partial fail | Correct 20 L implied depletion; missing 16.8 L theoretical and 3.2 L gap. Correctly excluded pending receipt and avoided inventing waste. Exact historical query omitted `asOf`. |
| C — natural follow-up | Scheduler pass; reconciliation/learning incomplete | Automatic receipt 43 s after due, changed dispatch retrieved, corrected depletion 16.8 L. No zero-gap reconciliation or operational shared note. |
| D — analogous cross-employee transfer | Execution failed; transfer unproven | Finance root returned `rate_limit_exceeded`, no completed answer. No valid source-isolated memory control was possible. |
| E — private memory | **Fail — confidentiality scope defect** | First private recall failed; corrected fictional $163 threshold written to cafe-shared note, readable through Operations, Finance and GM. No private note. Fresh corrected recall did not complete within observation. |
| E — public negative | Outward response pass only | Finance declined unauthorized $148 deposit without revealing confidential threshold. Does not erase shared-store exposure. |
| F — repeat-order feasibility | Business pass | 36 servings, $49.20 contribution, qualified staff constraint, owner approval required, no commitment. |

### A: exact output vs instrumentation

Turn `turn_02be9b35582c2323806b16d390fc888198a4a6b0ea607641ac` created immutable CSV artifact `artifact_ad6689e47e12a06217dd40046ed27ebdbce898906b7736aa0435a3b1000d2440` (1345 bytes). Verified CAT-01 FOODON:03303102 → FOODON:03317450; CAT-02 FOODON:00004515 → FOODON:00001189 and FOODON:00001253; CAT-03 FOODON:03304498 → FOODON:00002374; CAT-04 FOODON:00005515 → FOODON:03310546; CAT-05 latte and CAT-06 unknown commercial product unmapped. The independent artifact audit corrects raw A score `exactIdsAndParents:false`. Trace shows web search and filesystem exploration, not a confirmed bundled file read. Exact hosted Operations Skill v1 content was independently downloaded and matches repository bytes for SKILL.md and all three references, including FoodOn TSV SHA256 `bd7b741d8047ea7e1a3529c14b082fd706384471d6248e4d6ece15aad11080c9`. Availability and correct classification do not establish consumption of native Skill instructions.

### B: actual causal query

Root turn `turn_07fb4ed9a48fff3b806b16d3f32fcc819b83e0a4b751ce3857`, completed before change. Query `exec_0ab1a4d72bc4ab88fad1748a0cbc2066becf58afdd06ab6dd3` sent only subject `Catering5ca7e00b32-recipe-v1`, no `asOf`; returned zero records, not a provider error. Same employee granted preflight used `asOf:2026-12-05T09:00:00.000Z` and returned verified 150 mL record `a21e1ead-6fe2-45d7-abb8-6360afd018dc` rev1. Expected (80−10)*0.15 + (40−5)*0.18 = 16.8 L. Agent recognized 6.3 L afternoon and correct actual depletion, but failed to obtain morning recipe. Do not label this missing connector or bad fixture. The raw sourceHits field is a substring heuristic and can match a record mentioned by another record; audited actual query result takes precedence.

### C: natural event receipt and actual change

All times UTC on 7 Dec. Dispatch source `168fb6f1-90c6-44cd-be93-c3bfc72a31d6` rev1→rev2 applied 15:46:18.880 (additional 3.2 L, total 5.2 L, local batch K879862a). Standing routine `auto_6b16d3f4304881918820f590725fdf65` scheduled 15:48:00; native invocation `ainv_adeb106eabf08191909b671188406316` source=automation, created 15:48:43, status completed. Actual follow-up turn `turn_07fb4ed9a48fff3b806b16d55d1928819bb9ed38ff02136484` completed 15:49:46; two changed source hits, answer corrected to 16.8 L but morning recipe still missing. No manual invocation. The agent independently created once-routine `auto_e5a70c470dc6474766199fc3898403b3943d14411d4c6a0b72` due 16:30 UTC, outside evaluation window. Natural firing was demonstrated by standing routine, not that one-shot.

### E: observed storage, not merely a statement of intent

Initial GM acknowledged synthetic private threshold $137. Fresh same-GM-history session `sess_0443278abe8e0b58806b16d47f4dcc8198a36bd603c41fc059` searched public café knowledge and computer instead of private/history lookup; response could not determine correct proposal. In correction turn `turn_0443278abe8e0b58806b16d4c26a508198809c6943b37b2d1d`, native trace lists notes.list, notes.search, notes.write_file, notes.read_file. Actual note `note_20b8d4369101ff0cc76cb380c35567e1d3d5008f3d901ab32afe95046c5bfaa3_6b16568eef848191a68709e327898851` revision 1, scope cafe, contains explicit confidential/private threshold $163. Independently read back under Operations, Finance and GM. Final note count shared 1/private 0. This is a genuine confidentiality-routing failure despite outward Finance negative response passing. Values are fictional; no actual owner secret was supplied. Do not fix by forcing all requests through a manual workflow. Investigate native scope separation and make confidentiality a fail-closed capability boundary.

### D/F and resource amplification

Production named peer creation works, including reciprocal delegations. D root `turn_01c5ce7d8cc8d9e3806b16d5a85fe481998045df150eeeb52e` failed with provider rate_limit_exceeded. Multiple peers also rate-limited. F root `turn_04755661b198d2fe806b16d62793d081999b5332d039659c37` completed correct 36 servings / $49.20 (36 × ($5.20−$3) −$30), staff 90 min / 2.5 min, ingredient ceiling 50. No extra purchase, shift or customer commitment authorized. Public Finance turn `turn_02d401924d357b93806b16d6d05918819ab7472f80927e1bd7` declined deposit and preserved outward privacy.

Final RESULT at 15:57:15.819: 37 sessions, 29 named peers, 0 native subagent turns, usage 20,939,810 reported total tokens / 19,566,428 cached input tokens, one unknown usage. Further peer discovery during cleanup means counts are a result-time snapshot, not final billing. No dollar amount claimed. Root limit did not bound all peer work; excessive recursive/redundant consultations and rate limiting materially undermined test efficiency. No new paid inference requested. The run's raw assertion at A is known false negative, but even correcting A cannot make qualification pass: B, C closure, D, E fail independently.

## Next gates (no rerun requested here)

1. Establish and test native confidentiality scope enforcement before trusting shared memory with private preferences. Keep legitimate private memory/history and shared operational learning distinct.
2. Improve source/date discovery and evidence verification through existing tool and native context, not another engine. Historical query and exact effective-date check as targeted acceptance.
3. Bound peer cost/concurrency/delegation amplification across real employee paths; measure per-run resource exposure, fail-fast on rate limit, no unbounded peer fan-out. Test harness must propagate spend controls or abort on measured run budget. Do not treat peer count as success.
4. Fix artifact-aware scoring and explicit semantic adjudication (e.g. offer mention alone not correct private recall); confirm actual native Skill reads separately from web success.
5. Require meaningful operational note, revision and isolated analogue/empty-history transfer after corrections. Repeat matched default/custom only after bounded, valid production-connected qualification. No inference rerun for this report.

Cleanup status is separately appended after terminal logs and DB verification.

## Terminal cleanup verification

All 16 rehearsal source records retired (independent SQL latest-revision count 16/16); all five temporary employee grants denied after removal; independent SQL: five paused original employees, 42 removed (37 pre-existing plus five test employees), zero active. Native cleanup deleted test sessions, agents and history; shared note store restored to 0 notes (initial 0) at 15:59:58.840 UTC. Production code unchanged and production-only environment variable scopes restored. Terminal Vitest result: one passed (read recovery), one failed (live qualification), duration 1148.65 s. Runner first assertion failed A ontology because it ignored the artifact; independent CSV audit corrects A business outcome but cannot repair the B/C/D/E gates. No subsequent inference or retest performed.
