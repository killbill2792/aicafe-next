# Native intelligence scope cutover — Dec 8

## Production defect

Issue #50 is a recall/attachment defect. Production created and corrected an individual private native note, but a fresh session did not use that store as its native memory tool. It used the session's attached shared café memory and native history, skipped the optional `private_notes` MCP tool, and allowed older history to dominate the answer.

The later #47 experiments establish two complementary facts:
- Native default individual memory can autonomously save, revise and recall the latest note in a fresh session even when old history conflicts.
- A shared native memory store can receive confidential owner content and expose it to other roles. Custom memory instructions are not an information-flow security boundary.

## Native capability

The official [Agents API memory/history guide](https://developers.openai.com/api/docs/guides/agents-api/sessions/memory-and-history) documents one native memory tool and one native history tool per session, with independent store selection. Native memory provides editable notes and default note-taking/recall guidance. Native history provides searchable conversation evidence. Custom memory instructions replace provider defaults; new personal stores therefore use the defaults.

## Session scope

| Session kind | Native memory | Native history | Shared knowledge writes |
|---|---|---|---|
| Owner conversation | Employee-specific `private` | Employee-specific `private` | No |
| Standing work | Employee-specific `work` | Employee-specific `work` | Yes |
| Peer handoff | Employee-specific `work` | Employee-specific `work` | No |

Owner conversations, standing work and peer handoffs each retain employee-specific native history. Legacy standing sessions that still attach business-shared history are reconciled to a new employee-specific history store; the old provider resource is left untouched and its transcript is never copied. Standing work receives no owner-private memory. Existing `cafe` shared-memory stores remain readable through the owner lessons surface and legacy session receipts, but new sessions do not attach them. Shared café facts flow through `cafe_knowledge`, not shared conversation transcripts.

## Shared and universal intelligence

- Universal café intelligence remains in the existing versioned native professional Skills.
- Shared café intelligence remains the existing #43 business-owned `cafe_knowledge` contract, with source identity, effective time, contributor attribution, revision history and owner-authoritative correction.
- `cafe_knowledge` read is available in employee contexts. `remember_cafe_knowledge` and `revise_cafe_knowledge` are available only in standing work sessions. Owner conversations and peer handoffs cannot publish shared facts.
- Employee-specific work memory and owner-private memory remain separate native stores. The app does not create a custom memory database, retrieval router, note classifier or second native memory binding.

## Retired path

The optional `private_notes` MCP tool, schema and lazy store-creation adapter are removed. Existing private note store receipts are reused by owner conversations as their native memory store. Owner lesson listing/revision remains a direct, authorized native note-management surface with revision checks.

## Verification boundary

The recorded app/PG acceptance checks:
1. One memory and one history tool per session, with the exact scopes above.
2. Same employee's fresh owner conversation reuses the corrected private memory and private history.
3. Another employee cannot retrieve that private note.
4. Every standing work session has distinct employee memory and history; no new shared history store is created or attached.
5. Peer/owner conversations cannot write shared café facts; standing work can contribute and another employee can read the #43 fact.
6. Replacement employees receive new personal memory and history; shareable café facts remain available through `cafe_knowledge`.
7. Old MCP grants are rejected after revocation; no legacy SQL lesson rows are written.

This fixture uses recorded provider transport and real local PostgreSQL/MCP boundaries; it does not prove live model reasoning. The #47 native-default live experiment is the model-behavior evidence. Production verification after merge must create/correct a synthetic owner-private note, open a fresh conversation with the same employee, inspect the answer and screenshots, and verify a different employee is denied. No real café data or secret changes are part of this test.
