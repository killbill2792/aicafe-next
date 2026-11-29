# Managed workforce and business MCP

The OpenAI managed Agents API owns employee execution, durable sessions, scheduling, recovery, and in-session delegation. The application verifies current Supabase owner membership and binds each employee to a saved agent and a vault credential. The integration block exposes authorized business operations through the official MCP SDK on the existing Next.js deployment.

## Contracts

| Route | Contract |
| --- | --- |
| `GET /api/managed-conversations` | Catalog of conversation IDs, titles, and employee identities |
| `GET /api/managed-conversations/{id}` | Saved items, artifact metadata, and execution status |
| `GET /api/managed-conversations/{id}/events` | Subscribe first, load the saved snapshot, then send visible native events. Recheck the Supabase session, owner membership, and employee availability before new root turns and every 30 seconds while open. Reconnect with a fresh snapshot. |
| `POST /api/managed-conversations/{id}` | Submit the latest input parts with their client-generated idempotency key. A 202 means OpenAI accepted the input. |
| `POST /api/managed-conversations/{id}/cancel` | Request native cancellation of the current turn. The event feed reports its outcome. |
| `GET /api/managed-conversations/{id}/artifacts/{artifactId}` | Download a published artifact from its authorized session |
| `/api/workforce` | Owner-only employee creation, edits, pause, removal, starter templates, conversation creation, native routine controls, and lesson corrections |
| `POST /api/workforce/{employeeId}/conversations` | Send `requestId` (a client-generated UUID), `input`, `title`, and optional `hosted`. Keep the same request ID and fields when retrying a failed or interrupted creation. A 409 awaiting provider confirmation means the same request can be retried to reconcile the native session. |
| `POST /api/employee-mcp` | Official Streamable HTTP MCP for native employee sessions. The vault bearer resolves to an active, revocable employee grant. |

PR #6 owns the shell and its existing visual work. A transport-only integration replaces its existing catalog and history URLs and gives its provider the result of `useManagedConversation(entry.id, authorizedFetch, history)`. The adapter receives the shell's approved request function and exposes authenticated artifact download and owner interactions. Reconcile the root manifests and regenerate one lockfile after bringing the branches together.

### Assistant UI adapter evaluation

The [Local Runtime model adapter](https://www.assistant-ui.com/docs/runtimes/custom/local-runtime) is a good fit for streaming a turn initiated by the composer. This integration also receives work initiated while the owner is away and updates multiple native message IDs in a single turn. [External Store Runtime](https://www.assistant-ui.com/docs/runtimes/custom/external-store) accepts those messages and running state directly. Its native cancel callback sends the explicit cancel request, and unmounting merely closes the subscription. [Assistant Transport](https://www.assistant-ui.com/docs/runtimes/custom/assistant-transport) would require a second wire serialization for full runtime state.

The application exposes authorization-safe messages, artifact metadata, and the visible parts of OpenAI's native events. The presentation adapter maps those to Assistant UI text, image, and generative parts. Optional structured content includes readable fallback. The feature uses the existing Assistant UI release and adds no AG-UI dependency. The [OpenAI stream recovery contract](https://developers.openai.com/api/docs/guides/agents-api/sessions/events) makes saved items authoritative after an interruption. Native streams do not replay missed deltas.

## State and authority

| Responsibility | Source of truth |
| --- | --- |
| Workforce identity and grant | Private Supabase `aicafe_workforce.employees` keyed by employee UUID with the business and authorizing owner. Stored values include the profile, grant hash, and saved OpenAI IDs. |
| Sessions, turns, history, artifacts and schedules | OpenAI. Conversation IDs are managed session IDs. Provider metadata binds the business, employee, and purpose. An ongoing-work reference enables catalog recovery during metadata indexing delay. Owner conversations and handoffs share a private request receipt with a scoped request ID, input digest, and native session ID. OpenAI documents native idempotency for session input events. Session creation uses the receipt and native metadata to reconcile an uncertain response without starting another run. |
| Cross-session learning | Private Supabase lessons keyed by business, employee and stable lesson ID. Records include evidence, author, revision and revocation. Owners can correct or retire a lesson. An employee cannot overwrite an owner correction. |
| Named peer collaboration | A separate managed session using the colleague's saved identity and grant. Starting a handoff checks current grants while holding both employee locks. Receipt replay and reconciliation use the original requester scope even after the colleague pauses. Only the requester can use its MCP result tool. |
| Business history | Existing Supabase PostgreSQL business records. No ingestion or copy is introduced. |

[Saved agents](https://developers.openai.com/api/docs/guides/agents-api/configuration) and [native automations](https://developers.openai.com/api/docs/guides/agents-api/sessions/automations) supply identity and off-turn execution. The initial authorized employee assignment lets the employee choose continuing routines through OpenAI. Pausing or removing an employee revokes tool access in Supabase before disabling the schedule tool, pausing native routines, and requesting native cancellation for active sessions. If a session start is still awaiting provider confirmation, the state change returns a 409 and the owner can retry the same operation to finish cleanup. Resume restores the employee and lets the owner explicitly resume an individual paused routine. Saved-agent configuration edits apply to new sessions. Existing sessions look up the current responsibilities from the employee profile tool.

OpenAI's [multi-agent feature](https://developers.openai.com/api/docs/guides/agents-api/multi-agent) provides in-session delegation. The named handoff uses the selected colleague's own saved agent. OpenAI's [data analyst example](https://developers.openai.com/cookbook/examples/agents_api/apps/data_analyst/readme) documents application-owned cross-session memory. Retained material and UI interactions do not grant authority. Native histories retain previously read context according to the provider's session retention semantics.

### Database access

- An employee uses [OpenAI vault-backed MCP authentication](https://developers.openai.com/api/docs/guides/agents-api/tools/vaults). Every tool request resolves the current employee grant through Supabase. Business reads, lesson access and peer-result retrieval keep shared PostgreSQL locks on the grant and authorizing membership until the effect finishes. Concurrent authorized calls can proceed together. Revocation waits for effects already authorized and blocks later ones.
- The separate reader connection has native PostgreSQL access to tenant-bound security-barrier views. It uses a read-only transaction and the extended protocol's one-statement boundary. Native SQL can discover and join the exposed relations, calculate windows, use CTEs and inspect query plans.
- The migration projects business settings and locations, order and item facts, existing daily sales, daily labor hours, inventory, expenses and recurring costs. Raw payloads, customer references, staff identifiers, and administrative records are outside the reader grants. Source and coverage status accompany existing rollup facts. No existing records or jobs are changed.
- Tenant binding derives from PostgreSQL `session_user`. The reader fails closed if configured with the wrong business, a privileged or additional role, or effective access to relations outside its reader schema or callable elevated application routines. The connected database currently gives `PUBLIC` schema usage and execute access to eight security-definer routines in `public`. Have the database owner audit those effective grants and preserve existing application consumers when narrowing them to authorized roles. The PR does not change existing grants.
- The Supabase developer MCP is excluded from application runtime. Business reads use the dedicated PostgreSQL login, and workflow metadata and sourced lessons use a separate private application role.

## Development setup

Install the locked dependencies with `npm ci`. Set `NEXT_PUBLIC_SUPABASE_URL`, the existing publishable or anon key, and `CAFE_BUSINESS_ID` for the approved development target. Server-side configuration also uses `OPENAI_API_KEY`, `OPENAI_AGENT_MODEL`, the reachable HTTPS `AICAFE_MCP_URL`, and a stable secret for `AICAFE_EMPLOYEE_GRANT_SECRET`.

Apply the migration first to a disposable database with the relevant business schema. Provision distinct login roles for the application and the scoped reader, with membership in `aicafe_workforce_app` and `aicafe_business_reader` respectively. Bind the reader login to the approved business in `aicafe_workforce.reader_businesses`. Supply the connection URLs in `AICAFE_WORKFORCE_DATABASE_URL` and `AICAFE_BUSINESS_READER_DATABASE_URL` using verified TLS and a direct or session-mode connection. Workforce mutations use a connection-scoped PostgreSQL lock, which requires session semantics. The reader has no other role grants. Production configuration, database migration, schedule activation and paid acceptance require the corresponding authorization.

## Acceptance

- Create and edit an unfamiliar employee role, then open and reopen its native conversation. Present readable text, Markdown, structured parts, and published artifacts through Assistant UI.
- Run a native schedule with no browser connection. Reopen the conversation and see the unsolicited result. Disconnect and reconnect during active execution without submitting the task again. Explicitly cancel or pause future work and verify the native outcome.
- Save a sourced lesson and verify it in a fresh session. Verify employee boundaries, owner correction and revocation.
- Ask a named colleague to do work, verify which saved agent executed it, and retrieve only the authorized handoff outcome.
- Query scoped business records from an actual managed session and reconcile the result against the source. Verify wrong-tenant and revoked access fail.
- Run deterministic checks, the combined PR #6 integration and independent Codex review at the final head.

The PostgreSQL integration test uses a fresh disposable loopback database named `aicafe_workforce_test` and the `AICAFE_TEST_POSTGRES_URL` environment variable. It installs the synthetic business fixture and migration and tests native read privileges, learning isolation and revocation. SDK request tests use synthetic native responses. Live OpenAI execution and account entitlement require a configured authorized environment with access to `api.openai.com`.
