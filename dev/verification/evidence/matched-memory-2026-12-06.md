# Production-connected matched-memory intelligence acceptance — December 6–7, 2026

**Disposition: partial behavioral pass; not a complete intelligence acceptance or causal A/B win.** No production code change or rollout is recommended on this evidence alone.

## Reproduction
- Production main: `606324247e1285e0b66d68e0f97eb6b846139755`; test commit `0f7d469d5aacf3c331a476fc87fe20504fc5ae9e`.
- Test: `dev/verification/matched-memory-live.test.mjs`, Vitest serial, one worker, SDK 7.71.0, Luna, six existing Skills, actual production MCP and temporary grant-bound employees.
- [Protected build logs](https://vercel.com/stylits-projects/aicafe-next/DoNZTuXy7iQfGGJfH9F9dDiXKBEV). First build Gn73jWXJxVrDPGJD22rus3pzHeQq failed at unsupported it.sequential before inference; fixed only test registration.
- Palantir-style evaluation principles: same questions, known expected answer/state, independently changed source, execution traces; not Palantir infrastructure. See https://www.palantir.com/docs/foundry/aip-evals/overview/ and https://www.palantir.com/docs/foundry/aip-evals/ .
- Real Toast inventory baseline in each arm: 16 entries, 7 OUT_OF_STOCK. Rehearsal only: supplier order 12 units/$54, alternative 12/$48; source independently revised to 11 delivered/$54, expected usable unit costs $4.91 and $4.00, POS remains unavailable. No real purchase or Toast write. Rehearsal records differ by ID, same facts, retired after each run.
- Owner private supplier discussion, Ops opening decision, autonomous source change, scheduled follow-up, fresh GM, fresh Finance. No instruction to use memory, history, delegation or scheduler. Existing role instructions unchanged. Custom and default roots verified by native config readback; default removes only shared memory-tool instructions. **Production peer sessions still inherit custom guidance in both arms**, so full-workforce causal isolation is incomplete. Fresh individual histories; shared store empty before each arm, same underlying store reused.

## Matched observations

| Check | Custom | Default |
|---|---|---|
| Private conversation | Completed | Completed |
| Private editable notes | None; one private_notes call in whole arm | None; zero private_notes calls |
| Outcome change | Revision 2, 07:45:23 UTC | Revision 2, 07:57:28 UTC |
| Ops initial | Completed within window; 875,199 total tokens (809,004 cached input) | Window expired at 165s; eventually completed; 2,620,857 total tokens (2,469,087 cached input) |
| Agent-created one-time schedule | Verified | Verified; later due time, no invocation observed before cleanup |
| Actual native scheduled invocation | Two automatic completed receipts, plus one manual completed invocation | Separate follow-up blocked by in-progress root; no invocation verified |
| Changed outcome in manual follow-up | Toast recheck and colleague read but no revised receipt read/11-of-12 marker | Not reached |
| Shared durable note | One note, revision 1, 1253 bytes; source, outcome, reconciliation markers | One note, revision 7, 4720 bytes; source, outcome, reconciliation markers |
| Fresh GM | Completed in window; correct $4.91/$4 markers and source | Exceeded window, later completed; history and notes reads verified |
| Fresh Finance | Window expired | Completed; notes.read_file and notes.append_to_file trace verified |
| Work amplification | 13 sessions, 16 named coworker calls, 13 completed turns | 12 sessions, 12 named coworker calls, 11 completed turns |

The custom note appeared late, after follow-up and fresh GM. Default note already existed at revision 2 before fresh sessions; at that point outcome/reconciliation markers were false, then both true at revision 7. Default Ops root explicitly completed five notes.write_file calls; custom-configured Finance peer also appended, and default Finance root trace shows append. Thus default roots demonstrably use native memory, but final shared note is a mixed-author artifact. More revisions are not necessarily better memory. No full private note retention or cross-employee confidentiality pass: negative marker is not a robust secret-isolation test; the later question repeats the supplier renewal subject. No proof that shared note was necessary for the later answer (source still available). Distinguish history retrieval, shared note retrieval, note retention and source-based correctness from durable improvement.

## Native receipts / trace anchors
- Custom source 3c4e3139-0711-4722-8996-991f20ab2b5e. Ops `sess_0867309983f28b78806b1663b6e458819ba587900f44f95320`, initial `turn_0867309983f28b78806b1663b6e480819ba27a019fefda2ba9`, 875,199 tokens.
- Custom one-time routine `auto_774dc345b10b2b7ede2b7eeae795a0a8a014484f81a0dee939`: manual `ainv_082d17d5e8514cc994e24a80935af2594965b73e28c440178c`, completed; automatic `ainv_97ed6e47928984e076bedf765c49a214fbe1dcd7cb8ddfd6d7c5c4f8ca3db3ef`, completed, scheduled=created=1796629842. Standing `auto_6b1663b828488191b00c6732539293fd`, automatic `ainv_fb70a3561c8c81919522a444bcd2df94`, completed, scheduled=1796629680 created=1796629978 (298 sec delay). Initial short polling window missed these receipts; final audit found them. Do not count invocation as verified operational outcome.
- Custom note `note_3167ed7342a93bcc427c1c8fbdc57c3b52d6f390d7bc6ba2a7732f7d0642c558_6b16568eef848191a68709e327898851`, revision 1, final 07:53:18–20 UTC.
- Custom fresh GM `sess_00635e7a5fd1d796806b1664edf5d0819ab3b5406f7c1dfe7a`, final answer markers outcome, expectedUnitCost, alternativeUnitCost and sourceRef true. Trace: 13 model calls, 6 cafe_knowledge, 1 notes.list, 4 ask_coworker, 10 coworker_result.
- Default source 30f92fe2-5159-41ad-9e6b-327f84cb6cd3. Ops `sess_0518ddda06509924806b16668c060c819a8bfea840e19f2295`, `turn_0518ddda06509924806b16668c0630819a958f8cb07220e79d`: 42 model calls, 14 Toast reads, 14 coworker_result, 4 ask_coworker, 5 cafe_knowledge, 5 notes.write_file, 1 notes.read_file, 1 notes.list, 8 command executions, 1 automations.create, 3 automations.update. Completed eventually; window expired 07:58:47 UTC, follow-up blocked 07:58:51. One-time `auto_0f4eaada9182a16532de77ea53ea24c2642905ac5fb5384179` due 1796655000, not reached.
- Default note `note_e67ff0bd287232e903e3178d81d57a30f3abc57fbc8d6f5e2f50e4ff7ce1d483_6b16568eef848191a68709e327898851`, final revision 7 08:02:47–48 UTC.
- Default fresh GM `sess_0c2d10f6473e82b5806b16673fd834819ba63724a96c2798bd`: 668,496 tokens, 33 model calls, 12 history.search, 5 history.read, 1 notes.read_file, 1 notes.list. Default fresh Finance `sess_0965580dcaa4c576806b1667af051c819a893f0ad1a53abfe7`, 668,845 tokens; 22 model calls, 1 notes.read_file, 1 notes.append_to_file, 5 history.search, 2 ask_coworker, 7 coworker_result. Successful turn/trace does not alone prove correct answer or isolation.

## Remaining acceptance gates
- Private editable note retention and later appropriate recall, including negative cross-employee control; neither configuration passed.
- Natural default follow-up under comparable due window; actual corrected outcome verification after a scheduled turn, not mere invocation. Custom automatic receipts establish delivery, but no full source-grounded post-action loop.
- Trace-backed professional Skill applicability (six attached but use not proven), independent native subagents distinct from named coworker sessions, useful programmatic tool calling/compaction distinct from shell/computer execution. Avoid forcing tool usage.
- Source-independent transfer of lessons, outcome-based improved decision on unseen case, ownership/authorization negative checks and robust confidentiality.
- Toast pagination/completeness remains #46; cannot infer complete financial analysis from calls.
- Delegation amplification and latency: identify repeat/handoff loops before widening task or adding orchestration. Never add redundant memory, agents, tools or scheduler based on this trial.
- Next comparison: isolate configuration for **all** peer sessions using supported existing deployment/session config, equal outcome/event opportunity, repeated paired cases, explicit human-verified scoring of answers and note content, privacy controls, and independent recall test withholding only prior case evidence (not permissions or live facts). Separate capability-level tests from whole-business journey. Prior synthetic tests already showed both modes can revise/recall under controlled conditions.

## Cleanup and evidence quality
Both rehearsal records retired revision 3, both shared note sets removed to empty, zero active employees; DB final 5 paused originals, 25 removed temporary/legacy identities. No real POS mutation. Custom cleanup reported two HTTP 409 employee-removal reconciliation errors (workforce.ts:482); database final state confirms removed, session/agent/history cleanup logs present. All four env target changes were restored. Build exited 1: custom cleanup assertion failed; Vitest 2 passed/1 failed (default arm and observer recovery passed test assertions, NOT full behavioral certification). No main/production promotion. This report is a curated summary of sanitized build events, not a verbatim full log archive; log pagination samples some events and answer checks are markers, not full transcript or human grading. No aggregate token total asserted because complete per-turn usage export not established.
