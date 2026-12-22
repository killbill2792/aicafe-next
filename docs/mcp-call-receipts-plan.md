# Record where a figure came from: a receipt from the MCP calls the app already reads

Status: plan only. Nothing in this document is built or tested. It follows PR #166 (the app no longer pulls, copies or
parses POS data; employees read it live through MCP tools) and the owner's direction on Dec 22 that the
observe, act, learn loop must work for any POS or connector without per-vendor code, without a new table, and without
a second path next to an existing one.

## Goal

1. **Observe:** an employee reads a figure through an MCP tool. Whatever it later saves can be traced back to the exact
   calls that produced it, for any provider, with no knowledge of the provider's data shape.
2. **Act:** a recommendation the owner approves is recorded once, in the path that is actually used.
3. **Learn:** the follow-up compares the result with the baseline and records what was learned, without the owner
   having to ask for it.

## Live test (production, test account, Dec 22 06:06 to 06:25 UTC)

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
| 06:11:20 to :23 | Three plain facts saved instead: breakfast sales for Dec 15, 16, 17, status `confirmed`, no evidence | `cafe_knowledge` |
| after | Owner card: sign in to the café's Toast Web account on the café computer, with a concrete proposal (two items for a bundle price, Dec 22 to 24, 6 to 11 a.m.); and a one-time routine "Check three-day morning bundle outcome" for Dec 25, 5:00 PM, set up by Alex | Work screen |

Independent check of the three saved baselines, recomputed from the app's own copy of the orders without any employee:
$505.07 over 38 checks, $431.82 over 42, $664.62 over 56. All three match exactly. The numbers were right; nothing
recorded where they came from.

## Findings

| # | Finding | Evidence |
|---|---|---|
| 1 | **A figure read through MCP has no way to carry its source.** A measurement is accepted only with `basis`, "exact shared input revisions", meaning other knowledge entries. Before #166 it could instead cite signed Toast page receipts; that path was deleted with the Toast code. A figure just read from a provider is not a knowledge entry yet, so the structured save is rejected and the employee falls back to a plain fact. | `publication()` in `workforce.ts` (`if (!basis.length) throw ...`); the three rejections above |
| 2 | **The save cannot know which calls produced the figure.** The MCP route authenticates the employee bearer token and a presentation header only. It has no session or turn. | `app/api/employee-mcp/route.ts`: `tools(token, presentationScopeHeader)` |
| 3 | **The app already reads those calls afterwards.** The history read walks every native `mcp_call` item of a session (server, tool, arguments, output, turn id) in `McpCalls`, for any server, checking only the error envelope. | `src/application/mcp-calls.ts` |
| 4 | **Nothing in production carries structured evidence.** 162 decisions: 0 with an outcome; 128 were saved Dec 10 to 14, before the structured fields existed, and the 17 saved Dec 18 to 21 have none either. Across the 573 knowledge rows, the only rows with evidence are 4 owner handoffs created today. Only 9 of 379 facts link to anything. | production database |
| 5 | **The follow-up exists, but as a routine, not a record.** Alex scheduled the Dec 25 check through the native routine. No decision, review plan or baseline reference was saved. | Work screen; no new `decision` row |
| 6 | **Rejected calls raise "needs a source check" for the owner.** Any `isError` call counts as an interrupted operation, cleared only by a later identical call with identical arguments, and skipped when the same turn asked the owner something. A plain validation rejection did nothing, yet reads "Check for a receipt before repeating any action". Four are open: Luna `computer`, Maya `revise_cafe_knowledge`, Leo and Maya `remember_cafe_knowledge`. All were created 00:27 to 02:21 UTC, before #166 deployed, and sit unanswered after 4 to 6 hours. | Work screen; `cafe_knowledge` subject "Source check" |

## Proposal (not built; each point needs the owner's decision)

1. **Receipt from the existing history read.** When that read sees a successful `remember_cafe_knowledge` or
   `revise_cafe_knowledge` call, attach to the saved revision the successful read calls that came earlier in the same
   turn: server, tool, arguments, a digest of the output, native item id, turn id. Nothing is parsed, so it works for
   Toast, Square or any future connector. It lives in the existing `evidence` column: no table, no migration, no new
   route, no prompt text.
2. **Stop rejecting a measurement for lacking `basis` at save time**, since the route cannot know the calls. Accept it
   as `proposed` and let the receipt in item 1 supply the source. Open question: whether an unsourced `proposed`
   measurement, visible as such until its receipt arrives, is acceptable. The alternative is to keep the rejection and
   rely on the employee saving the figure as a fact first and then citing it, which the live run shows it does not do.
3. **Decisions and reviews: wait for evidence, then simplify.** The structured decision and review machinery has never
   produced an outcome in production. The native routine already closes the loop in the live run. Check the Dec 25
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

1. Repeat the same unchanged natural request, with a control account that has no knowledge of the baseline.
2. Each saved figure carries a receipt that names the real calls; the figures still match an independent recompute.
3. A rejected save raises no owner handoff; an interrupted action still does.
4. The Dec 25 routine run is read end to end: with the bundle never approved, what does it record, and does it report
   the plan as unimplemented rather than inventing a lift?

## Not verified

- The receipt design has not been prototyped. Whether the calls before a save in one turn identify its source cleanly,
  for turns with many reads, is open; a size limit on arguments and digests is likely needed.
- Whether the "This conversation is unavailable" banner seen once during the live run came from Vercel's default bot
  challenge on my automated browser (static files returned 403 with `x-vercel-mitigated: challenge` at the time) is
  likely but unconfirmed. The same thread displayed normally once the challenge cleared.
- The Dec 25 routine has not run, and the owner has not answered the sign-in card, so approval, execution and
  outcome were not tested.
