# Connect the layers for every role and every café: findings and plan

Status: plan only. Nothing in this document is built. It follows PR #166 (employees read POS data live through MCP
tools; the app keeps no copy) and the owner's direction on Dec 22: the goal is not Toast or one employee. All five
roles must connect universal knowledge, shared café knowledge and live data, and a new café must get this
automatically, for any POS or connector, without per-vendor code, a new table, or a second path next to an existing one.

## Goal

0. **Connect, for every role:** an answer draws on what the café already learned (by any employee) and on the shared
   professional reference, not only on a fresh provider read. A new café gets the same with no developer step.
1. **Observe:** an employee reads a figure through an MCP tool. Whatever it later saves can be traced back to the exact
   calls that produced it, for any provider, with no knowledge of the provider's data shape.
2. **Act:** a recommendation the owner approves is recorded once, in the path that is actually used.
3. **Learn:** the follow-up compares the result with the baseline and records what was learned, without the owner
   having to ask for it.

## Live test 1: all five roles (production, test account, Dec 22 07:10 to 07:26 UTC)

One natural question per employee, in new chats, with no hint about memory, sources or tools. Tool names, arguments and
outputs were read from the session stream the app itself loads.

| Employee | Question | Universal reference | Shared knowledge searches (hits / empty) | Live and other reads | Saved for the team |
|---|---|---|---|---|---|
| Maya | Dairy allergy: which drinks are safe, what to swap | not called | 1 / 2 | 25 POS config reads, 3 Drive searches, 1 web search | nothing |
| Leo | Is food cost healthy, what am I not seeing | not called | 1 / 1 | 5 Drive searches, 1 Sheet, 6 POS reads | 1 fact, 1 link |
| Olivia | Overstaffed on weekday afternoons? | called once: her methods note | 0 / 2 | 37 order pages, 6 labor reads | 1 fact, after 3 rejected saves |
| Luna | The one thing to fix this week | not called | 2 / 2 | 2 POS reads | nothing |
| Alex | What to push, what to stop pushing | not observed | not observed | order pages for three days | 1 fact, 1 decision citing 3 shared entries |

The four finished answers were careful: they separated evidence from estimates and said what could not be known. Every
session also received the automatic working context, which contained shared entries written by other employees. So the
shared layer is reaching all four roles. The universal layer reached one.

## Live test 2: one decision end to end (Dec 22 06:06 to 06:25 UTC)

One natural owner message to Alex, with no "remember", "save" or hint about where anything goes: "I want to try a
pastry-and-coffee bundle for the next three days. Can you set it up and tell me whether it actually lifts morning
sales?" Server-side evidence only (Vercel runtime logs, database rows, the Work screen); the owner card was left
unanswered and no credential was entered.

| Time (UTC) | What happened | Source |
|---|---|---|
| 06:06:18 | Owner message confirmed | `work_requests` |
| 06:07:04 | `toast_menus_v3_menus`: Toast 403 missing scope, 1.6 s | runtime log |
| 06:08:06 | `toast_orders_v2_ordersbulk`: Toast 429 rate limited, 5.4 s | runtime log |
| 06:09:48 | `computer`: "The browser has stopped." (the café computer was off) | runtime log |
| 06:11:11 to :13 | Three `remember_cafe_knowledge` calls rejected: "Measurement has no verifiable source reference." | runtime log |
| 06:11:20 to :23 | Three plain facts saved instead: breakfast sales for Dec 15, 16, 17, status `confirmed`. Each names its exact query in the source text and in a link, but has no structured evidence | `cafe_knowledge` |
| after | Owner card: sign in to the café's Toast Web account on the café computer, with a concrete proposal (two items for a bundle price, Dec 22 to 24, 6 to 11 a.m.); and a one-time routine "Check three-day morning bundle outcome" for Dec 25, 5:00 PM, set up by Alex | Work screen |

Independent check of the three saved baselines, recomputed from the app's own copy of the orders without any employee:
$505.07 over 38 checks, $431.82 over 42, $664.62 over 56. All three match exactly. The numbers were right, and the
source is written down in words. What is missing is a source the app itself recorded and can check.

## Findings

| # | Finding | Evidence |
|---|---|---|
| 1 | **A measurement read through MCP is rejected.** It is accepted only with `basis`, meaning other knowledge entries. A figure just read from a provider is not an entry yet, so the employee falls back to a plain fact with a written source. Two roles hit this today: Alex (3 rejections) and Olivia (2, both 07:16 UTC). | `publication()` in `workforce.ts`; runtime log |
| 2 | **The save can already see its own session's calls.** `Workforce.tools()` resolves the signed request to one verified native session (`boundSession()`) and exposes its items as `presentationHistory`. It does not say which calls supplied a figure. An earlier version of this plan wrongly said the route has no session (found by Codex). | `workforce.ts`, `boundSession` |
| 3 | **The app already reads those calls afterwards.** The history read walks every native `mcp_call` item of a session (server, tool, arguments, output, turn id) in `McpCalls`, for any server, checking only the error envelope. | `src/application/mcp-calls.ts` |
| 4 | **Decisions have no recorded outcome.** Before live test 1, 163 decisions had 0 outcomes; most predate the structured fields (Dec 18 to 19). Both decisions Alex saved today do cite the exact revisions of the facts they rest on (`evidence.basis`), so decision to fact works. Links are rare (12 of 383 facts, 2 of 163 decisions), and the ones read were provider to provider. | production database |
| 5 | **The follow-up date is prose, not a record.** Alex saved the bundle as a decision at 06:40 UTC, citing its three baseline facts, with "complete the readout Dec 25" in the text and a one-time routine for it. It has no structured review, so the app's own review step will not pick it up. An earlier version of this plan said no decision was saved; it was saved after that reading ended. | `cafe_knowledge`; Work screen |
| 6 | **Rejected calls raise "needs a source check" for the owner.** Any `isError` call counts as an interrupted operation, cleared only by a later identical call with identical arguments, and skipped when the same turn asked the owner something. A plain validation rejection did nothing, yet reads "Check for a receipt before repeating any action". Four are open: Luna `computer`, Maya `revise_cafe_knowledge`, Leo and Maya `remember_cafe_knowledge`. All were created 00:27 to 02:21 UTC, before #166 deployed, and sat unanswered after 4 to 6 hours. Live test 1 added two more after #166 deployed: a POS read refused for a missing permission, and a rejected save that had already been retried successfully. | Work screen; `cafe_knowledge` subject "Source check" |
| 7 | **Mid-chat searches of shared knowledge need every word to match.** 7 of 11 searches in live test 1 returned nothing. Replaying six of them against the 151 live entries, five had related entries: Luna searched "bundle breakfast Dec 22 24 owner request decision" and got nothing, while "Proposed Dec 22–24 … bundle test", saved by Alex half an hour earlier, existed. (The sixth, on allergens, has no real answer in the café's knowledge.) The any-word search already exists, but is used only when a session opens or when the search names exactly one date. | `knowledgeSearch()` in `workforce-store.ts`; replay in the database |
| 8 | **The universal layer is not connected to anything saved.** No entry saved by an employee cites a universal record, and none carries a concept ID. `universal_reference` is optional, is not part of the automatic working context, and also needs every word to match within a single line. Its content is thin: about 50 food concepts, and short method notes per role. Maya answered a dairy-allergy question from the web and the POS without opening it. | live test 1; `universalReference()`; `skills/workforce/*/references` |
| 9 | **A new café is only half automatic.** See the next section. | code and database |

## A new café tomorrow: what is automatic today

Read from code and the database; not tested by creating a café. Five businesses exist, and only the test café has employees.

| Step | Today |
|---|---|
| Create the café and its owner | **Manual.** A database function exists (`ensure_owner_onboarding_business`), but nothing in this app calls it, and there is no sign-up screen |
| Owner signs in and sees only their café | Automatic, once the café and owner rows exist |
| Team of five, daily work, nightly learning review | Automatic on the owner's first visit |
| Role skills and universal reference | Automatic: the same files serve every café |
| Shared knowledge, private notes, history | Separate per café, and start empty |
| Connect the POS | **Manual, Toast only.** No screen in this app saves POS credentials; `toast_save_configuration` is not called from it. Employees tell the owner that only Toast can be connected |
| Time zone | **Wrong outside Pacific time.** A new café defaults to Los Angeles, and the 9:00 and 2:30 schedules are fixed to Los Angeles whatever the café's zone |
| Improvements to daily work in later releases | **One café only.** The upgrade runs for the single `CAFE_BUSINESS_ID` |

## Proposal (not built; each point needs the owner's decision)

In order of effect on answers:

A. **Use the existing any-word ranked search for every shared-knowledge search**, exact matches first, instead of only at
   session start. One existing query, no new path. Risk: weaker matches take up context, so keep the page limit and
   measure on the replayed searches above.
B. **Bring universal records in the way shared knowledge already comes in:** the opening search that fills the working
   context also ranks the role's universal records, within the same size budget and with no new instruction text. Fix
   its every-word matching in the same change. Only then judge which content is missing; add content by role, not by scenario.
C. **Make a new café work without a developer:** call the existing onboarding function from a sign-up step; use the
   café's own time zone for schedules, asked of the owner once; run daily-work upgrades for every active café.
D. **POS for any vendor:** let the owner connect an MCP server for their POS from Settings, as with other connections.
   This needs research into what Square, Clover and others offer before it is designed.

Then the measurement points:

1. **Receipt at save time.** When a measurement is saved, read this session's own successful read calls through the
   existing bound session and store them with the entry in the existing `evidence` column: server, tool, arguments, a
   digest of the output, item id, turn id. Nothing is parsed, so it works for any connector. No table, route or prompt text.
2. **Accept a measurement that has such calls**, and keep rejecting one that has none. The receipt lists the reads
   that came before the save; it does not prove which one supplied the figure, and must be labelled that way.
3. **Decisions and reviews: wait for evidence, then simplify.** The structured decision and review machinery has not yet
   produced an outcome in production. A native routine is scheduled to do the follow-up in live test 2, but has not run. Check the Dec 25
   routine's actual outcome first. If the routine covers the follow-up, the owner's rule applies: remove the unused
   decision-review path instead of building around it. If it does not, the receipt in item 1 is the baseline reference
   the review needs. No change before that outcome.
4. **Source checks only for operations that may have changed something.** Open question: how to tell a rejected save
   (nothing happened) from an interrupted action generically. Candidates: the provider's failure kind in the result
   envelope, or a successful read of the same record afterwards. Not decided.

## What this plan does not do

- It does not parse or store any provider's data. The receipt holds the call and a digest.
- It does not add a table, a migration, a cron, a route or instruction text for employees.
- It does not touch the POS tools, their credentials, the token lease or the rate budget.

## Verification once built

0. Repeat the five questions unchanged. Pass: Luna's search finds Alex's bundle entry; at least the roles whose
   reference covers the question use it; answers change because of it, against a control café with no knowledge. Then
   create a second café in a non-Pacific time zone, sign in as its owner, and take no developer step after that.

1. Repeat the same unchanged natural request, with a control account that has no knowledge of the baseline.
2. Each saved figure carries a receipt that names the real calls; the figures still match an independent recompute.
3. A rejected save raises no owner handoff; an interrupted action still does.
4. The Dec 25 routine run is read end to end: with the bundle never approved, what does it record, and does it report
   the plan as unimplemented rather than inventing a lift?

## Not verified

- Alex's final answer and tool list in live test 1 were not read, only what Alex saved: Vercel's bot check stopped the automated browser from signing in again.
- One question per role shows what happened, not how often. No second café was created or signed in to.
- The receipt design has not been prototyped. Whether scheduled runs carry the same bound session is not checked. Whether the calls before a save in one turn identify its source cleanly,
  for turns with many reads, is open; a size limit on arguments and digests is likely needed.
- Whether the "This conversation is unavailable" banner seen once during the live run came from Vercel's default bot
  challenge on my automated browser (static files returned 403 with `x-vercel-mitigated: challenge` at the time) is
  likely but unconfirmed. The same thread displayed normally once the challenge cleared.
- The Dec 25 routine has not run, and the owner has not answered the sign-in card, so approval, execution and
  outcome were not tested.
