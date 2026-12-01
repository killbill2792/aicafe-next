# PR #9 merge readiness report

Written 2026-11-30 from the PR itself (description, files, review threads, CI, comments) at head `8eb980e`, plus a read of
its contract and lifecycle code. I did not re-run PR #9's tests or deploy it; CI results below are GitHub's.

## Where it stands

- PR #9 is a **draft** into `main`, and GitHub shows it as cleanly mergeable.
- CI on `8eb980e` passed (deterministic, integrated toolkits, tool compatibility on Windows, Ubuntu and macOS).
- It has had **no clean independent review** on its latest heads: Codex hit its usage limit three times, and the
  last review was a manual one posted as a comment on `6e019ba`. Its five findings were fixed in later commits.
- PR #11 and PR #12 are stacked on it, so neither can merge first.

## Does it use the native apps?

Mostly yes, and deliberately. What is native:

- **OpenAI Agents API** (official SDK): saved employees, persistent sessions, scheduled routines (native
  automations), in-session colleagues (multi-agent), hosted web search, cancellation, signed webhooks
  (`verifyWebhook`), and native approval answers.
- **Official MCP SDK** for the employee tools, over Streamable HTTP, with native request cancellation on Vercel.
- **Supabase**: Auth for owner identity, existing business tables and their row-level security, Database Webhooks for
  membership changes.
- **Assistant UI** `useExternalStoreRuntime` for the conversation, the pattern its docs describe for hosted sessions.

What we write ourselves, and whether it is justified:

| Hand-written piece | Verdict |
| --- | --- |
| Request receipts that stop a lost response from creating a second session, agent or routine | Justified. OpenAI documents idempotency for input to an existing session, not for creating things. The PR says so and reconciles against native records. |
| Employee grants, locks and revocation across Supabase and OpenAI | Justified. Neither product knows about our owners and businesses. This is the product's core safety rule. |
| Lessons table (what an employee learned) | Justified. OpenAI's own cookbook describes cross-session memory as the application's job. |
| SQL access layer: scoped reader roles, security-barrier views, wrapper functions (379-line migration) | Justified as a boundary, but it is the largest custom surface and the hardest to review. It needs independent review and production verification. |
| Our own bearer token for the employee MCP route | Needed. OpenAI sends a bearer; we must mint and verify one that maps to a revocable grant. |
| **The conversation projection** (`conversation-contract.ts`, `conversations.ts`): our own `ConversationItem` shape, a server-side event feed, and a client that rebuilds messages from it | **Partly a gap.** Some projection is needed to enforce authorization, but today it only passes messages and `present` UI. Tool calls, their arguments and results, reasoning, and colleague conversations never reach the client, so Assistant UI's native tool cards, tool groups and nested conversation views have nothing to draw. |
| Snapshot-plus-delta text reconciliation | Needed while native text deltas carry no cursor. It is complex and should be removed if OpenAI adds one. |
| Own 30-second owner recheck on open streams | Reasonable, but it is polling a thing Supabase could push; worth a note, not a blocker. |

So the answer is: authorization and recovery are hand-written because they have to be. The one place we are
rebuilding something a native app already provides is the conversation projection, which hides data that Assistant
UI can show natively.

## What PR #9 must finish before it merges

### 1. Review and open threads
1. Get an independent review of the **final head**. Codex is at its limit, so this means either waiting for the
   limit to reset or a human review. The PR itself says this is required before merge.
2. Eight review threads are still unresolved. Four are marked outdated. Four are current and need an answer or a
   fix, each checked against the final head:
   - `workforce.ts:485`: include receipt-backed owner conversations in the catalog
   - `package.json:9`: add the Next.js runtime for the route handlers (the description says this was added)
   - `business-mcp.ts:33`: keep MCP authorization through response materialization (the description says fixed)
   - `workforce-store.ts:129`: stop native routines when membership is revoked (PR #12 adds the delivery for this)
3. Decide the lock question Codex raised on PR #11: `submitOwnerInput()` and session creation hold the owner
   authorization lock and a pool connection while waiting on OpenAI. If that is intended, add a bounded provider
   timeout or pool limit so a slow provider cannot block revocation or fill the pool.

### 2. Native data the owner screens need (so PR #11 can drop its workarounds)
These are the endpoints and fields PR #9 does not yet send:
- **Tool calls with real arguments and results**, shaped as Assistant UI tool-call parts, filtered for what the
  owner may see. This is what makes the approval and tool cards show real content.
- **Nested colleague conversations**: when an employee asks a coworker, send that session as a nested part instead
  of a single label.
- **Remote thread list**: create an empty conversation, rename, archive, delete, fetch one, and a paginated list.
  Until then the sidebar uses the external-store list.
- **Feedback**: an endpoint that saves a rating on a reply and returns it later, ideally into the employee's
  lessons.
- **Approval details**: the arguments an employee is asking approval for, so the card can show them.
- **Plain tool names**: keep internal names out of anything sent to the browser. PR #11 now maps them to plain
  words, but PR #9 should not send more than the browser needs.

### 3. Production acceptance (from the PR's own list)
These need production access and the owner's authorization, so I cannot do them:
1. Apply the workforce migrations and scoped roles to the production Supabase project and verify them.
2. Set the workforce server settings on the existing Vercel project, and confirm an authenticated, reachable HTTPS
   MCP route.
3. Review the replacement grant behaviour of the membership helper that `PUBLIC` can call, so current consumers
   keep working.
4. Activate the membership webhook (PR #12 moves delivery onto Vault and `pg_net`; the Vault entry is inactive
   today) and the OpenAI session webhook.
5. Run the live checks: an employee pursuing an objective while the browser is closed, a sourced lesson reused in a
   fresh session, distinct colleague work, schedule delivery, cancellation and recovery.
6. Take the PR out of draft once the above is done.

### 4. Things outside the code
- **GitHub Actions billing**: new commits on the stacked PRs currently get no CI because the account's payments
  failed or its spending limit is reached. PR #9 needs CI to run on its final head too.

## Suggested order
1. Fix GitHub billing so CI runs.
2. Resolve or answer the four current threads and settle the lock question.
3. Add the native data in section 2 (tool calls with results, nested colleagues, thread list, feedback).
4. Get the independent review of the final head.
5. Production acceptance, then mark ready and merge.
6. Merge PR #11, then rebase and merge PR #12.

Items 3 can be split into a follow-up PR if you prefer to merge the authorization and recovery work first, since PR
#11 already runs without them.
