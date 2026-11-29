# AI Cafe — modular managed architecture

## Product
A Grok Bot-like persistent, proactive workforce for cafes and retail. Owners delegate outcomes; AI employees independently investigate, collaborate, learn, act within authority and verify outcomes. Luna is the default general manager, not a compulsory router. Employees are editable and extensible, with independent conversations. Preserve natural ChatGPT-like answers and adaptive interactive presentation.

## Five blocks and connection points
| Block | Responsibility | Connection |
| --- | --- | --- |
| Presentation | Assistant UI and its maintained generative UI/frame capabilities; employee and conversation experience | Authenticated application endpoints, streaming events and history |
| Application | Next.js on Vercel; identity, employee configuration, session mapping, authorized event delivery | Official managed Agents API SDK/API and verified webhooks |
| Agent infrastructure | OpenAI managed Agents API; native execution, sessions, recovery, compaction, automations, tools, skills and delegation where supported | Native MCP and provider tool contracts |
| Business capabilities | Authorized business services, Toast and Gmail connectivity, future connectors | Scoped service APIs and PostgreSQL access |
| Data infrastructure | Existing Supabase Auth, PostgreSQL, storage and original provider data | Native database and storage interfaces |

Keep dependencies directional and implementation details local to each block. Use official contracts first, minimal adapters only where needed. Do not build a universal provider abstraction, event bus or duplicate runtime merely for replaceability. Document each connection's inputs, outputs, identity, errors and replacement impact; test at boundaries. Replacing a block may require adapting its connection, not rewriting unrelated blocks.

## Implementation
Build cleanly in this repository; existing aicafe remains operational initially and is a reference for reusable business services, authentication, data and employee descriptions. No wholesale import of its AI subsystem. No JSON Render, compulsory AG-UI, Supervisor, custom execution loop, assignment worker, SQL analytical admission or response acceptance machinery. Use native managed features; verify actual availability and report gaps rather than silently recreating them. Preserve natural text even when a widget fails. Prefer no sandbox unless work needs one.

Use existing business infrastructure, not a duplicate database. Give agents discoverable authorized schema and native SQL. Enforce tenant isolation, least privilege, resource protection and transactional correctness at execution boundaries. Preserve business facts, history, owner corrections and verified external effects. Do not duplicate synchronization or scheduled business actions. Cross-session knowledge, named peer collaboration, files and native scheduling must be verified rather than assumed.

## Delivery
Implement working vertical slices across the five blocks: login, employee creation, real authorized business question, streamed rich answer, reopened conversation, scheduled work. Verify unfamiliar objectives, isolation, cancellation, recovery and actual outcomes. Report remaining integration responsibilities, capability gaps and incremental infrastructure costs excluding existing model usage. No production activation or destructive changes without owner approval.

Historical research in docs/approved-research.md is evidence only, not implementation authority. Earlier OpenClaw/Hermes, custom durability, Responses loop, AG-UI and JSON Render mandates are superseded. Use current official upstream documentation.
