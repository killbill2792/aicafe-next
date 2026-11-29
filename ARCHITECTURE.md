# AI Cafe — target architecture

## Product
A persistent, proactive AI management workforce for cafes and retail. Luna is the default general manager. Employees have editable identities and responsibilities, independent conversations, authorized tools, learning, collaboration and proactive routines. They investigate unfamiliar business questions, act within delegated authority, coordinate staff and verify outcomes. Provide natural conversation, adaptive rich presentation and accessible business artifacts.

## Five independent blocks
| Block | Selected technology and responsibility | Connection |
| --- | --- | --- |
| Presentation | Assistant UI and maintained generative UI capabilities | Authenticated application endpoints, streamed events and history |
| Application | Next.js on Vercel; customer experience, identity and employee/session mappings | Official managed Agents API and verified webhooks |
| AI infrastructure | OpenAI managed Agents API; native sessions, execution, recovery, scheduling, tools, skills, delegation and artifacts where supported | Native remote MCP |
| Integration | Official provider MCPs, maintained open-source MCPs, thin MCP servers over business services where needed | Official provider APIs and scoped business services |
| Business infrastructure | Existing Supabase Auth, PostgreSQL, storage, historical data and synchronization | Native database and storage interfaces |

Use official contracts and minimal adapters. Keep implementation details inside their blocks, with no imports of another block's internals. Compose at application boundaries. Document inputs, outputs, identity, errors and replacement impact. Do not build a universal provider abstraction or duplicate native functionality. A future provider replacement may require adapting its interface and migrating provider-owned state.

## Integration and data
Remote MCP is the agent-facing standard. Prefer official provider-hosted MCP, then maintained commercially suitable open-source MCP, then a thin server using the official MCP SDK. Connect directly through OpenAI; no mandatory paid connector intermediary. Build a reusable account-linking experience and use native credential facilities where supported. Verify tool coverage, licensing, authorization and costs.

Reuse existing Toast synchronization and independently useful business services. If no suitable Toast MCP exists, expose those services through MCP. Use suitable official Square MCP for live reads and actions. Verify commercial access for DoorDash and other providers. MCP does not replace historical ingestion: retain incremental synchronization, original source evidence, coverage and authorized native SQL for complex investigations. Do not fetch entire histories for each question.

Keep Supabase as the business system of record, separate from OpenAI-owned agent state. Investigate actual storage allocation, duplication, indexes and dead tuples before optimizing. Consider compressed original archives in existing object storage only if complete evidence remains retrievable and SQL investigations retain required detail. No duplicate database or new storage provider by default.

## Native-first implementation
OpenAI managed Agents API is the sole target agent execution system. Assistant UI supplies conversation and generative presentation. Use native sessions, scheduling, recovery, tool execution, skills, artifacts and memory wherever verified. Do not recreate those systems. Prefer no sandbox unless needed. Preserve readable text when rich rendering fails. Give agents discoverable authorized schema and native PostgreSQL capabilities without question-specific analytical restrictions.

Keep the existing application operational while building the new one. Reuse business services, authentication, data and assets independently; do not transfer its AI subsystem. Enforce tenant isolation, least privilege, revocation, resource containment, privacy and transactional correctness at real service boundaries. Verify external effects and prevent duplicate business actions. Learned instructions cannot grant permissions.

## Delivery and acceptance
Build working vertical slices: login, employee creation, real authorized business question, streamed rich answer, reopened conversation and scheduled work. Verify native account access, cross-session learning, named peer collaboration, files, recovery and scheduling rather than assuming support. Demonstrate proactive investigation through verified outcomes. Test isolation, revocation, cancellation and correctness. Prove connector and presentation replacement without changes to unrelated block internals. Report capability gaps and incremental infrastructure costs separately from existing model usage. No production activation, duplicate synchronization or destructive changes without owner approval.
