# Native intelligent initiative and routine authorization

## Current implementation (PR #51)

The owner approved a single native required-action connector instead of the discarded custom presentation-action wrapper. OpenAI's built-in automation tool exposes unrestricted create/update/pause/resume/delete operations together; it does not provide a creation-only approval setting. Keeping that grant alongside an approval tool is a bypass.

- Remove the unrestricted automation grant from new saved agents, session creation, and native session configuration reconciliation. The owner-approved initial standing schedule and direct authenticated Work controls retain the existing OpenAI Automations API and request receipts.
- Expose one native blocking function, `manage_routine`, using the same schedule schema as the existing owner routine route. The signed OpenAI lifecycle webhook resolves delegated one-time follow-ups, lists and authorized stop/reschedule operations. A new recurring commitment in an owner conversation is held in native required_actions and projected into the existing Assistant UI approval controls. The existing authenticated approval endpoint resolves the exact native call. Neither a generated widget nor model-asserted approval creates a routine.
- Both decisions and delegated creation reuse the same employee lock, owner authority, native create method and work-request receipt. A decline reserves the existing receipt without dispatching a schedule, preventing an opposite decision on retry. A confirmed native result resumes the original call. Native scheduling and due delivery remain provider-owned; no second scheduler, polling service, approval table or custom approval renderer.
- Standing and peer work can manage scoped follow-ups without waiting for an owner decision. New periodic commitments must be discussed in an owner conversation; a nonblocking Add/Dismiss card persisting across background turns is not established by the current provider contract. Existing owner-approved routines can be stopped by their employee, but recurring expansion, editing and resumption remain owner-controlled. One-time follow-ups target existing standing work, so their instructions must identify the necessary context.
- Signed action-required webhook configuration is required before exposing the function. The old native grant is never restored as a fallback.

## Release and acceptance

Before deploying, pause and reconcile all affected active historical sessions and existing saved-agent configurations. A provider session already running with an unrestricted grant can bypass application authorization; code changes cannot retroactively revoke its grant. The signed lifecycle webhook also pauses employees whose older session wakes with the unrestricted grant; this is a fallback, not a race-free substitute for pre-deployment reconciliation. The existing pause path removes that grant after positive stop evidence. Verify native readback and no active unapproved automation before resuming. Do not silently reactivate paused employees or historic routines. This is an explicit rollout gate, not a claim that production resources have already been migrated.

Verify existing native UI, authenticated route, scoped native tool grants, native action-required delivery and result continuation. Exercise ignored/declined proposals, unauthorized calls, concurrent opposing choices, lost create/result acknowledgements, native one-time delivery and independently verified outcomes. The exact native browser acceptance and live provider behavior must be verified separately from recorded SDK fixtures. No new paid inference or production mutation is authorized by this implementation.

## Historical evidence

The earlier phase 1/2 and live research documents describe experiments, not the current execution path. The retired direct `present` action bridge and its local state/snapshot path remain removed. Native action dispatch is not equivalent to an authorized business effect. See [phase 1/2 findings](native-initiative-phase1-2-findings.md) and [live research](native-initiative-live-research.md).
