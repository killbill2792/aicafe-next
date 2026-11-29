# Managed workforce and business MCP

This PR owns the OpenAI managed execution and remote business MCP blocks, the minimal Supabase workforce records they require, and the server-side composition that supplies PR #6's conversation contract. Acceptance covers independent employee identities and conversations, native execution while signed out, scheduling and cancellation, retained learning and corrections, named peer collaboration, and isolated, revocable access to existing business data.

| Responsibility | Source of truth |
| --- | --- |
| Employee display identity and authorization | AI Cafe's workforce records in the existing Supabase project, scoped to the authorized business |
| Employee configuration, sessions, turns, messages, schedules and tool execution | OpenAI managed Agents API |
| Conversation identity | App-owned conversational ID bound to one employee and a managed session. Transcripts are read from OpenAI. |
| Cross-session learning | Employee-scoped Supabase records with author, source and revision, exposed through the business MCP |
| Named peer handoff | Use each colleague's saved agent and managed execution. Native subagents cover delegation inside a session. |
| Business data access | Scope existing business records at the PostgreSQL boundary and expose native SQL through remote MCP on the existing Next.js deployment |

The application reuses Supabase Auth and checks current workspace authorization. The OpenAI vault holds a revocable employee MCP credential. The MCP adapter resolves its business and employee from the grant rather than from model input. Database privileges define the readable business surface. The conversation adapter translates managed history and events into PR #6's AG-UI contract. The managed session keeps running if the browser disconnects.

OpenAI documents [saved agents](https://developers.openai.com/api/docs/guides/agents-api/configuration), [sessions](https://developers.openai.com/api/docs/guides/agents-api/sessions), [automations](https://developers.openai.com/api/docs/guides/agents-api/sessions/automations), [subagent delegation](https://developers.openai.com/api/docs/guides/agents-api/multi-agent), [remote MCP](https://developers.openai.com/api/docs/guides/agents-api/tools/mcp) and [vault credentials](https://developers.openai.com/api/docs/guides/agents-api/tools/vaults). Its [data analyst example](https://developers.openai.com/cookbook/examples/agents_api/apps/data_analyst/readme) shows application-owned cross-session memory. The Supabase developer MCP is for development, so product queries use a scoped PostgreSQL role.

## Acceptance

- Create and edit an independently addressable employee, then open and reopen its managed conversation through the PR #6 interface.
- Run a native schedule with no browser connection. Reopen the conversation and see the result. Stop the schedule and verify that it no longer starts work.
- Save a sourced lesson, read it in a fresh session, and verify that correction or revocation takes effect. Verify that another employee cannot retrieve it.
- Ask a named colleague to do work, verify its distinct agent executes, and retrieve the outcome within the originating workspace.
- Query existing authorized records through OpenAI's remote MCP and reconcile the result with the source. Verify cross-tenant and revoked access are denied and protected records stay inaccessible.
- Verify deterministic block boundaries, PR #6's actual browser and wire integration, and exact-head independent Codex review.
