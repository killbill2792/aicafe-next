# Native MCP connector design: Google Workspace, Meta via Composio, and Square

**Status:** CTO-approved architecture (2026-12-08); Google implementation is authorized in a separate, small PR stacked on this design branch. This PR remains the provider decision/evidence record and contains no provider runtime code.  
**Date:** 2026-12-08  
**Scope (owner revised 2026-12-09):** one Google account connection for Gmail, Drive, Calendar and Sheets only; no Terraform; Composio (Facebook + Instagram, Hobby/free plan only), and Square  
**Implementation:** none in this PR. No application code, migrations, deployment, production access, OAuth connection, or secret change.

## 1. Approved design and implementation sequence

Use the providers' maintained remote MCP servers directly through the existing OpenAI Managed Agents MCP connection. Do not build another local MCP server, provider API wrapper, pagination engine, schema mirror, webhook processor, scheduler, or connector database.

The small amount of AI Cafe code in the Google implementation PR should only:

1. Start or resume the provider's native connection.
2. Complete the provider's native OAuth consent flow where required.
3. Put credentials in the existing OpenAI Vault or pass an encrypted session-only header.
4. Attach the remote MCP server to the existing employee agent/session with an explicit tool allowlist.
5. Persist connection/session/credential IDs through the existing idempotent `aicafe_workforce.work_requests` receipt path. For each provider object intentionally retained, reuse the existing universal source archive: one current row per source object in `public.external_records`, keyed by business, provider, source account, entity, and the exact provider-native ID. Append observed revisions through the existing `external_record_changes` path. Do not add provider-specific tables or duplicate the same object in another store.

**Read-only first.** No send, publish, edit, delete, create, payment, order, campaign, or other write action is exposed in the first implementation. Where the remote provider cannot guarantee read-only access at the authorization layer, the connector remains disabled until that is proven.

## 2. Existing AI Cafe architecture to preserve

The existing code already has the right native boundary:

- `src/application/workforce.ts::businessVault` provisions an employee's OpenAI Vault and MCP credential.
- `src/ai/managed-agents.ts` attaches the existing vault through `vault_ids` and connects native MCP tools to Managed Agents sessions.
- `aicafe_workforce.work_requests` already records native resource IDs using a deterministic request key, an input digest, dispatch state, and `native_id`. Its existing `credential` receipt kind is used for credentials. The table's unique key and dispatch/reconciliation path prevent duplicate native resources after retries.
- `src/integration/business-mcp.ts` is AI Cafe's own business MCP server. Toast's live read path already reuses the universal source archive and its native pagination/structured-result handling.
- The existing universal source archive (`external_records`, `external_record_changes`, `external_resources`, `external_sync_checkpoints`, and `external_commit_page`) is the only object-retention path. It already represents source objects and revisions across providers; reuse it rather than creating Google/Meta/Square tables.

**Do not add these external providers to `business-mcp.ts`.** Do not create a second MCP host or route every provider call through our server. Add the provider's remote MCP definition to the existing OpenAI agent/session tool list.

OpenAI's native MCP connection fields already cover the needed transport: `server_label`, `server_url`, `allowed_tools`, `credential_id`, `transport.headers`, and `required`. OpenAI Vault credentials are bound to an MCP server URL; the existing employee vault can contain multiple provider credentials. OpenAI documents that HTTP `transport.headers` are encrypted and omitted from the returned session resource, and that Vault credentials can be selected by `credential_id` when multiple credentials match a server URL.

The existing `work_requests` receipt remains the only local native-resource reference ledger. Use a deterministic request ID derived from business, employee, provider, and endpoint; bind the provider configuration/scopes in `input_digest`; reconcile an uncertain response instead of blindly creating another resource. If a distinct receipt kind is needed, extend the existing kind constraint only; do not add a provider-specific table.

**One source record per retained object; no provider mirrors or duplicate tables.** Reuse the existing universal `public.external_records` archive. Its source identity is `(business_id, provider, source_account, entity, source_key)`, with `source_key` equal to the provider's stable native object ID (for example, Gmail thread/message ID, Drive file ID, Meta Page/media ID, or Square object ID). Keep one current record for that source object; route revisions through the existing `external_record_changes`/`external_commit_page` contract and source checkpoint. Preserve the original provider payload and unknown fields subject to the existing payload-retention/redaction policy. Do not create `google_*`, `meta_*`, or `square_*` tables, normalized duplicates, or a second change log. Provider-native IDs remain authoritative; AI Cafe's `source_key` is only the existing archive identity.

## 3. Google: official Google MCP servers

### Selected upstream

Google publishes nine official, Google-hosted MCP endpoints:

| Product | Remote endpoint used by this design |
|---|---|
| Gmail | `https://gmailmcp.googleapis.com/mcp/v1self` |
| Drive | `https://drivemcp.googleapis.com/mcp/v1self` |
| Docs | `https://docsmcp.googleapis.com/mcp/v1self` |
| Sheets | `https://sheetsmcp.googleapis.com/mcp/v1self` |
| Slides | `https://slidesmcp.googleapis.com/mcp/v1self` |
| Calendar | `https://calendarmcp.googleapis.com/mcp/v1self` |
| Chat | `https://chatmcp.googleapis.com/mcp/v1self` |
| Tasks | `https://tasksmcp.googleapis.com/mcp/v1self` |
| People | `https://people.googleapis.com/mcp/v1` |

Google documents `/mcp/v1` as the primary endpoint for MCP clients that support form elicitation and `/mcp/v1self` as the fallback for clients that do not. The OpenAI Agents API remote-MCP documentation does not document Google's per-request `clientCapabilities` / 2026-07-28 form-elicitation metadata or multi-round-trip response handling. Therefore use Google's official `/mcp/v1self` fallback for Gmail, Drive, Calendar and Sheets in the first implementation; do not write a custom elicitation adapter. Revisit `/mcp/v1` only after a no-code Managed Agents session proves that the native host supports the required protocol. People API exposes `/mcp/v1` only and is outside the owner-approved scope.

**Important:** `v1self` is not a read-only endpoint. The server still publishes write-capable tools. We must use OpenAI's `allowed_tools` to expose only explicitly selected read-only tools, and request only read-only OAuth scopes. MCP `readOnlyHint` annotations are useful metadata, not an authorization boundary.

The official self-mode tool lists returned these native tool counts in the disposable test: Gmail 25, Drive 12, Docs 2, Sheets 9, Slides 4, Calendar 8, Chat 8, Tasks 8, People 3. The server, not AI Cafe, owns each tool schema.

### Wire format and actual request fields

Every Google call is the native MCP JSON-RPC envelope:

- HTTP: `POST` to the product endpoint.
- Headers: `Authorization: Bearer <Google access token>`, `content-type: application/json`, `accept: application/json, text/event-stream`.
- JSON-RPC: `jsonrpc` is `"2.0"`; `id` is the request correlation ID; `method` is `"tools/call"`; `params.name` is the exact Google tool name; `params.arguments` is the tool's native JSON input.
- The `arguments` object is passed unchanged. Read the live `tools/list` schema; do not copy Google REST request models into AI Cafe.

Representative read-only tools and their published input fields:

| Product / tool | Fields sent in `params.arguments` |
|---|---|
| Gmail `search_threads` | `pageSize` integer; `pageToken` string; `query` string (Gmail query syntax); `includeTrash` boolean; `view` enum. Use `THREAD_VIEW_IDS_ONLY` for ID/count discovery or `THREAD_VIEW_SUMMARY` for the latest message only to reduce payload. |
| Gmail `get_thread` | `threadId` string (required); `messageFormat` enum. |
| Gmail `get_message` | `messageId` string (required); `messageFormat` enum. |
| Drive `search_files` | `query` string; `pageToken` string; `pageSize` integer; `excludeContentSnippets` boolean; `snippetVerbosity` enum; `orderBy` string; `includeRichMetadata` boolean; `includeExternalityState` boolean. `excludeContentSnippets` and `snippetVerbosity` are mutually exclusive. |
| Drive `get_file_metadata` | `fileId` string (required); `excludeContentSnippets` boolean; `includeExternalityState` boolean; `includeRichMetadata` boolean; `snippetVerbosity` enum. |
| Drive `read_file_content` | `fileId` string (required); `includeComments` boolean. |
| Drive `list_recent_files` | `pageSize` integer; `pageToken` string; `orderBy` string; `excludeContentSnippets` boolean; `includeExternalityState` boolean; `snippetVerbosity` enum. |
| Drive `list_file_revisions` | `fileId` string (required). |
| Docs `read_doc` | `documentId` string (required; same ID as the Drive file ID); `commentsIncluded` boolean (optional developer-preview field, leave off by default). |
| Sheets `get_values` | `spreadsheetId` string (required); `range` string (required, A1 or R1C1 notation). |
| Slides `read_presentation` | `presentationId` string (required); `fields` string array (optional field mask); `commentsIncluded` boolean (optional developer-preview field). Use a narrow field mask, not the whole deck by default. |
| Calendar `list_events` | `eventTypeFilter` string array (deprecated); `eventType` enum array; `calendarId` string; `pageSize` integer; `pageToken` string; `startTime` and `endTime` ISO 8601 strings; `timeZone` IANA zone; `orderBy` string; `fullText` string. Only send time bounds when the owner asked for a specific time window. |
| Chat `search_messages` | `searchParameters` object (required) with optional `keywords[]`, `conversationId`, `sender`, `isUnread`, `hasLink`, `startTime`, `endTime`, `mentionsMe`, `spaceDisplayNames[]`, `conversationTypes[]`, `hasAttachment`; plus `pageSize` integer and `pageToken` string. |
| Tasks `list_tasks` | `filter` object with optional `taskListId`, `state`, `timeFilter`, `includeDeleted`; `pageSize` integer; `pageToken` string. Defaults to uncompleted tasks. |
| People `search_contacts` | `query` string; `maxResults` integer (default 10, maximum 30). |

The owner approved Gmail, Drive, Calendar and Sheets as external user-connected tools only. Drive can read general Docs/Slides content; no separate Docs, Slides, Chat, Tasks or People connection is in scope. The other endpoint/tool entries above preserve discovery research only; they are not enabled. Do not change internal AI Cafe scheduling, memory, database, collaboration, Skills, or model instructions to use Google services. Employees discover authorized external capabilities on demand without role-based routing.

### Authentication and storage

Google MCP uses Google OAuth 2.0 user-delegated access tokens. Google tool discovery can be unauthenticated, but an actual Gmail read call without an OAuth token returned HTTP 401 in the native test. The application must run the Google authorization/consent flow; the OpenAI Agents API does not perform the provider's browser consent on our behalf. Google requires a Cloud OAuth client configured for AI-agent use and the exact AI Cafe callback URI registered. Use **one Google OAuth client, one account selection and one consent flow** with a space-delimited request for `https://www.googleapis.com/auth/gmail.readonly`, `https://www.googleapis.com/auth/drive.readonly`, `https://www.googleapis.com/auth/calendar.events.readonly`, and `https://www.googleapis.com/auth/spreadsheets.readonly`; verify the exact minimum scopes against the native tool lists (Drive read-only can already satisfy some Sheets reads). Request `access_type=offline` for native Vault refresh. If calendar discovery is included, request the documented calendar-list read-only scope. Google allows users to grant a subset: inspect returned scopes, attach only services whose actual permissions are sufficient, and show unavailable/declined products without requiring separate login. Use Google-native verified account identity to bind the grant to the authenticated workspace owner, not an email string supplied by the browser. Do not silently bind a different account on reconnect. Use `state` plus PKCE (`code_challenge_method=S256`) and verify the callback before exchanging the one-time code at `https://oauth2.googleapis.com/token`. The callback exchanges the code in memory, then immediately creates the native Vault credential; it must not persist the access token, refresh token, authorization code, or client secret in Supabase, cookies, logs, or agent instructions.

Use the existing per-employee OpenAI Vault and native `mcp_oauth` credential:

- `type`: `mcp_oauth`
- `mcp_server_url`: the exact product MCP endpoint
- `access_token`: current Google access token
- `expires_at`: actual token expiry
- `refresh.token_endpoint`: `https://oauth2.googleapis.com/token`
- `refresh.client_id`: owner-approved Google OAuth client ID
- `refresh.refresh_token`: Google refresh token
- `refresh.token_endpoint_auth`: `client_secret_post` with the owner-configured Google OAuth client secret (stored write-only by Vault, never in local application storage). OpenAI Vault owns all later refreshes.

OpenAI's Vault binds each credential to one `mcp_server_url`. Therefore, one Google OAuth grant is bound to each authorized endpoint through separate native Vault credential IDs as required by OpenAI. This is internal implementation detail, never four owner-facing connections or four consent flows. Verify multi-endpoint refresh compatibility and revoke the whole grant when disconnecting Google; do not implement custom refresh. This is a provider/Vault constraint, not a reason to copy tokens into AI Cafe tables. Keep the token only in the OpenAI Vault; never put it in employee instructions, agent definitions, application logs, or Supabase.

Proposed minimum scopes for the read-only allowlist:

| Product | Minimum read-only scope family |
|---|---|
| Gmail | `gmail.readonly` |
| Drive | `drive.readonly` (or `drive.metadata.readonly` only for metadata-only use; it is insufficient for file content) |
| Docs | `documents.readonly` |
| Sheets | `spreadsheets.readonly` |
| Slides | `presentations.readonly` |
| Calendar | `calendar.events.readonly`; add calendar-list read scope only if calendar discovery is enabled |
| Chat | `chat.messages.readonly`; add `chat.spaces.readonly` only for space metadata/search filters |
| Tasks | `tasks.readonly` |
| People | `contacts.readonly`; `directory.readonly` only if the owner separately authorizes Workspace directory search |

Do not request `gmail.modify`, `mail.google.com`, write scopes for Docs/Sheets/Slides/Calendar/Chat/Tasks, or Drive write scopes. Gmail's read-only scope can trigger Google's restricted-scope verification requirements for an external app; test with an owner-approved account and resolve the consent-screen requirements before production.

People search has an additional native safety rule: show matching contacts to the owner and ask them to confirm the intended person before using the result in another tool. Even a single match must be confirmed. Preserve that rule; do not pass a contact result directly to email, calendar, or another provider tool.

### Rate limits and license

- Google Workspace MCP Standard Tier currently provides 5,000 requests/day per Cloud project per Workspace product, with additional per-minute API quotas. Some MCP operations consume more than one underlying API quota unit. People API uses its own People API quota; do not assume it shares the Workspace MCP allowance.
- Do not enable the Scaled Tier or billing. Google's current notice says the free MCP allowance changes on 2027-04-01 for Gmail, Drive, and Calendar; the design must remain on Standard Tier unless the owner separately approves a cost change.
- Respect Google quota errors and provider pagination. Do not add a local rate-limit table, custom retry engine, or polling loop.
- License: the Google-hosted MCP servers are managed services, not a published MIT/Apache/ISC package to vendor. Google documentation samples are Apache-2.0, but that is not a license for the hosted server. No Google server code should be copied into AI Cafe.

### Native test evidence

In disposable Vercel Cloud Sandboxes (not Preview deployments), `tools/list` returned HTTP 200 for the official Gmail and Drive `/mcp/v1` and `/mcp/v1self` endpoints. `initialize` returned HTTP 200 on both endpoint variants. The `/mcp/v1self` read-only toolset exposed 25 Gmail tools and 12 Drive tools; its actual `readOnlyHint:true` list was inspected. The primary `/mcp/v1` `server/discover` request without Google's required 2026-07-28 per-request `_meta` failed HTTP 400, confirming that the primary path needs protocol metadata not yet documented by the OpenAI Agents API integration. The broader nine-product discovery probe also returned HTTP 200 `tools/list` for Gmail, Drive, Docs, Sheets, Slides, Calendar, Chat, Tasks and People (People uses `/mcp/v1`). A synthetic Gmail `search_threads` call without OAuth returned HTTP 401. No Google account was connected and no mailbox, Drive, Calendar, or contact data was read. This proves endpoint discovery, compatibility choice and the authentication boundary, not an owner-account end-to-end read.

## 4. Meta: Composio hosted MCP (Hobby/free tier only)

### Selected upstream

Use Composio's official Platform Sessions API and its hosted MCP transport, limited to the Facebook and Instagram toolkits. Use the official `@composio/core` SDK only for creating/using/updating a session and generating the owner's connection flow. Do not write Facebook Graph API or Instagram Graph API wrappers.

The native flow is:

1. Create or resume a Composio session for a stable, opaque AI Cafe business/owner `user_id`.
2. Enable only `facebook` and `instagram`.
3. Filter the session to read-only tools and explicitly exclude create/update/destructive actions.
4. Disable the Composio workbench/sandbox and raw proxy execution; those are not needed for marketing reads and must not bypass the tool allowlist.
5. Keep native tool search enabled and do not preload all toolkit schemas. The agent searches for the relevant action when it needs one.
6. Request MCP mode. Composio returns `session.mcp.url` and `session.mcp.headers`; attach that URL to the OpenAI MCP tool and pass the returned headers through OpenAI's encrypted session-only `transport.headers`.
7. The owner completes Composio-managed OAuth for the connected Meta account. Composio stores and refreshes the Meta OAuth grant.

### Session fields and tool calls

The native session configuration fields that matter are:

| Field | Value / purpose |
|---|---|
| `user_id` | Stable opaque identifier scoped to this AI Cafe business and owner; never a global shared ID across businesses. |
| `toolkits.enabled` | `["facebook", "instagram"]`; no unrelated Composio toolkits. |
| `tags.enabled` | `["readOnlyHint"]`. |
| `tags.disabled` | `["createHint", "updateHint", "destructiveHint"]`. |
| `search.enable` | Keep native tool search enabled; do not preload all 116 advertised toolkit tools. |
| `preload.tools` | Empty initially. Discover only the action needed for the current task. |
| `workbench.enable` | `false`; no remote shell/workbench is needed. |
| `proxy_execute.enable` | `false`; raw HTTP proxy execution must not bypass the action allowlist. |
| `mcp` | Request the hosted MCP transport. |

The MCP transport returns:

- `session.id`: Composio session ID; store this native ID in the existing workforce receipt.
- `session.mcp.url`: dynamic hosted MCP URL; pass it unchanged as OpenAI's `server_url`.
- `session.mcp.headers`: includes the Composio project `x-api-key` required to use that session. Pass it only as OpenAI session-level `transport.headers`. OpenAI encrypts session-level HTTP headers and omits them from the returned session resource. Do not store the key or header value in Supabase or agent instructions.

The tool-call wire envelope is the standard MCP `tools/call`: `jsonrpc`, `id`, `method: "tools/call"`, `params.name` (the Composio tool slug), and `params.arguments` (the exact JSON input schema returned by Composio tool search). The action's actual input fields must come from the live Composio schema. No custom Meta field mapping or copied Graph API schema is proposed.

### Read-only scope and marketing boundary

The Facebook toolkit advertises 76 tools and the Instagram toolkit 40; this is not a reason to expose all of them.

Initial allowed capability should be limited to public Page/account information, published content, and aggregate Page/Instagram insights. Exclude messaging, conversations, publishing, comments/replies, lead retrieval, user/customer exports, and all write actions.

Facebook's published managed-auth default scope list includes write-capable permissions such as `pages_manage_posts`, `pages_manage_engagement`, `pages_manage_metadata`, and `pages_messaging`. The auth configuration must be narrowed to read-only scopes such as `public_profile`, `email`, `pages_show_list`, `pages_read_engagement`, `pages_read_user_content`, and `read_insights`, if Composio's managed OAuth configuration permits that exact reduction. If it cannot, do not connect the account under the read-only-first policy.

The default Facebook scope list does not include `ads_read`. Therefore, do not claim or enable Facebook Ads Insights in the first pass. `FACEBOOK_GET_AD_INSIGHTS` remains blocked until the Composio-managed app's approved `ads_read` permission is confirmed without introducing a separate Meta app.

Instagram's toolkit supports Business and Creator accounts, not personal Instagram accounts. The public toolkit documentation does not fully enumerate the managed OAuth scope set for the specific insight actions. Verify the actual consent screen and granted scopes before enabling Instagram insights. If read-only insight permissions cannot be confirmed, leave Instagram disconnected rather than guessing.

Composio's tool tags and action allowlist are tool-visibility controls, not a substitute for provider permissions. The session must expose only read-only actions, raw proxy execution must be off, and the OAuth grant must not silently include write access. The exact tool slugs and input schemas must be captured from a real Composio session before implementation; they were not available without the project key.

### Rate limits, plan, and license

Hobby/free plan limits currently include:

- 100,000 total tool calls/month.
- 20,000 Composio-managed-app tool calls/month (the relevant shared cap for managed Facebook/Instagram OAuth).
- 1,000 managed-app connections.
- 1,000 shared-connection calls/month.
- 2,000 API requests/minute.
- Trigger limits also exist, but this connector will not use Composio triggers.

The Hobby plan is hard-capped; usage pauses at the limit rather than silently upgrading or generating an overage bill. Do not upgrade or switch plans. Composio also states that the managed OAuth apps are not designed for production scale. Hobby does not include a DPA, zero-data-retention, or Firewall. For that reason, this free-tier experiment is limited to an owner test account and public/aggregate marketing information. Do not send private messages, lead records, customer PII, or sensitive employee information through this plan.

Meta's Graph/Marketing API limits are separate from Composio's plan caps. They are dynamic by app, user, business-use-case, and (for ads) ad account. Respect Meta usage headers such as `X-App-Usage` and `X-Business-Use-Case-Usage`, and provider 429 responses; do not invent a fixed global Meta QPS or build another rate limiter.

License: the hosted Composio service is SaaS, not an ISC-licensed server. The official `@composio/core` SDK package currently reports ISC, which is within the requested license preference. Use only the SDK's session/auth functions; no toolkit action wrappers.

### Native test evidence and blocker

The unauthenticated Composio hosted MCP and tool-schema probes returned HTTP 401. The Vercel project environment inventory contains no `COMPOSIO_API_KEY`; no secret values were read and no variables were changed. Therefore, no Composio session, Meta OAuth connection, or actual Facebook/Instagram tool schema could be created in the native test. The public SDK package metadata was checked separately and reports ISC.

**Required before implementation:** the owner must provide an existing Composio Hobby project/API key through the approved secret-management path and authorize a synthetic or owner test Meta account. Do not create or change a secret as part of this design PR.

## 5. Square: official Square MCP

### Selected upstream

Use Square's official remote MCP endpoint:

- `https://mcp.squareup.com/mcp`
- Official source: [square/square-mcp-server](https://github.com/square/square-mcp-server)
- The hosted remote service is Beta and is intended for production Square accounts. The official local server supports sandbox mode for tests.

The official server exposes three general-purpose tools:

| Tool | Input fields | What it does |
|---|---|---|
| `get_service_info` | `service` string | Lists the native operations available for a Square service (for example, catalog, orders, customers, inventory, payments, or locations). |
| `get_type_info` | `service` string; `method` string | Returns the native request/response type information for the selected operation. |
| `make_api_request` | `service` string; `method` string; `request` object | Calls the exact Square API operation with its native JSON request object. |

The agent first discovers the operation with `get_service_info`, then the exact fields with `get_type_info`, then passes the provider-native request object to `make_api_request`. Do not copy Square's REST schemas into AI Cafe or write one function per Square endpoint.

### Authentication and read-only gate

The hosted MCP server uses its own OAuth authorization server, not a hard-coded Square access token. Native OAuth metadata discovery returned:

- Authorization endpoint: `https://mcp.squareup.com/authorize`
- Token endpoint: `https://mcp.squareup.com/token`
- Dynamic client registration: `https://mcp.squareup.com/register`
- Revocation endpoint: `https://mcp.squareup.com/revoke`
- Grant types: authorization code and refresh token.
- Token endpoint auth methods: `none`, `client_secret_basic`, and `client_secret_post`.
- PKCE: `S256`.

This can map to OpenAI's native `mcp_oauth` Vault credential. Prefer a public client with PKCE if the DCR response permits it; otherwise keep the returned client secret in the native Vault, never in Supabase or an agent instruction.

Square documents a redirect-hostname allowlist for dynamic client registration. The AI Cafe OAuth callback hostname must be confirmed/allowlisted before owner authorization. No Square client registration or owner login has been performed.

**Read-only is the release gate.** The official local server supports `DISALLOW_WRITES=true`, but that is a local-process environment setting; it is not a documented switch on Square's hosted remote endpoint. The hosted server exposes the generic `make_api_request` tool, so an OpenAI tool-name allowlist alone cannot restrict which Square API method is requested. The Square OAuth grant must therefore be confirmed as read-only at the permission level, with only the required read scopes. If the consent flow cannot provide a provably read-only grant, do not connect the hosted server. Do not claim that the local `DISALLOW_WRITES` test proves the hosted server is read-only.

### Rate limits and license

Square does not publish one fixed global request rate for all Square API methods. Limits are endpoint/application dependent; Square returns 429 when a limit is exceeded and documents rate-limit response headers such as `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` where available. Use the native server/provider response and respect the provider's backoff guidance. No local rate-limit table or custom retry queue.

The official Square MCP server repository and published local package use Apache-2.0. The installed npm package used for the native local test reported `square-mcp-server@0.1.2`, Apache-2.0. The hosted remote endpoint is still a Square-managed service; no code is vendored into AI Cafe.

### Native test evidence and remaining gap

In a disposable Vercel Cloud Sandbox, the official local package was started with a synthetic token, `SANDBOX=true`, and `DISALLOW_WRITES=true`. It exposed the three native tools; `get_service_info` and `get_type_info` worked. An attempted Catalog write operation was rejected by the local server's write guard before any Square API request. No real Square token or data was used.

The hosted endpoint's OAuth metadata was reachable without credentials; an unauthenticated MCP initialize request returned HTTP 401. No OAuth client was registered, no Square account was connected, and no production data was accessed. The remote read-only OAuth permission set still needs an owner consent-screen test.

## 6. IDs, change handling, and duplication policy

| Provider | Existing local record/receipt | Provider-native source ID (authoritative key) | Change handling |
|---|---|---|---|
| Google | One `external_records` row per retained object, with the exact Google native object ID as `source_key`; Vault/credential IDs in the existing workforce receipts. No provider-specific tables. | Gmail `threadId`/`messageId`; Drive `fileId`; Docs `documentId`; Sheets `spreadsheetId`; Slides `presentationId`; Calendar `calendarId`/`eventId`; Chat `spaces/{id}`/`messageId`; Tasks `taskListId`/`taskId`; People contact resource name. | Use Google-native page/change tokens and the existing source checkpoint/archive writer. Upsert the same source object by its native ID; append revisions through `external_record_changes`. Deduplicate repeated IDs by the same archive key, not by a second local identity. |
| Meta / Composio | One `external_records` row per retained Page/account/media/insight object, keyed by its exact Meta ID; Composio `user_id`/`session_id` in existing workforce receipts. Composio retains OAuth tokens and connected-account identity. No provider-specific tables. | Facebook Page ID, Instagram user ID, media ID, and any future approved ad-account ID. | Use only Meta/Composio-native IDs and any native change/version fields returned by the action; update the same source record and append revisions through the existing archive writer. No duplicate rows for retries or repeated reads. |
| Square | One `external_records` row per retained Square object, keyed by its exact Square object ID; Vault/credential IDs in existing workforce receipts. No provider-specific tables. | Merchant, location, catalog object, order, payment, customer, team-member, and other Square resource IDs. | Use Square-native cursor/version fields and the existing archive checkpoint/revision writer. Reconcile the same object by its native ID and append revisions without creating duplicate object rows. |

General rules:

- No new object, revision, checkpoint, or provider-specific table. Reuse `external_records`, `external_record_changes`, `external_resources`, `external_sync_checkpoints`, and `external_commit_page`.
- One current source record per `(business_id, provider, source_account, entity, source_key)`; `source_key` is the exact provider-native object ID. Updates use the existing change relation; never create a second row or table for the same object.
- No local access/refresh tokens, Composio API key, Square client secret, or custom token-refresh implementation.
- Provider-hosted MCP and the provider's maintained SDK own authentication, OAuth refresh, tool schemas, pagination, and provider rate-limit behavior. OpenAI Vault or Composio stores/uses credentials through its native contract. AI Cafe only binds native connection IDs and feeds authorized source observations into the existing archive path.
- Credential/session creation uses the existing deterministic workforce receipt, digest, and reconciliation path. On reconnect/rotation, update or replace the existing native credential/session reference; do not create a second one blindly.
- Use provider-native change/version/cursor fields when available and the existing archive checkpoint/revision writer. Do not introduce a custom poller, webhook engine, retry queue, or rate limiter.

## 7. How this supports the Grok-style employee without duplicating it

Connectors only supply data when a task actually needs it. They do not decide that every simple question requires an investigation.

- Simple questions remain answered directly from current conversation and existing knowledge; no connector call is needed.
- Larger requests continue through the existing OpenAI Managed Sessions/background-work path and report one verified result.
- A recurring request or “tell me when” remains an owner Add/Dismiss approval using the existing native scheduler path. These connectors do not create schedules or triggers.
- A finding can be presented as “do you want me to follow through?”; no connector performs a follow-up write without owner approval.
- Existing memory, shared cafe intelligence, conversation history, and owner/employee authorization remain the current architecture's responsibility. Do not add a second memory store or initiative engine here.
- OAuth connection/consent must be handed to the owner through the existing owner connection or conversation surface. Use a single Connect Google entry with granted capabilities and disconnect/reconnect status; no separate product login or new approval framework. Only the authenticated owner can authorize provider access. Google's native browser consent is authoritative; a chat offer is not an OAuth grant.

This design does not modify the current intelligence/initiative PR or Assistant UI. It adds no new instruction block, task router, proactive scheduler, memory table, or approval state machine.

## 8. Native test matrix and what remains unproven

| Provider | Tested without AI Cafe connector code | Not yet proven |
|---|---|---|
| Google | All nine official endpoints answered `tools/list` with HTTP 200 in a disposable Cloud Sandbox; native schemas were available. Synthetic Gmail read without OAuth returned 401. | Single owner OAuth consent, actual read-only Gmail/Drive/Calendar/Sheets reads, partial grant handling, multi-endpoint Vault credential binding, OpenAI Managed Agents tool discovery/approval, token delta. |
| Composio | No-key hosted MCP/tool-schema probes returned 401. Official SDK package metadata checked; `@composio/core` reports ISC. | Session creation, actual read-only tool filter, managed Meta OAuth scopes, Page/Instagram insight call, and Composio free-tier consumption. No project key or owner test account is present. |
| Square | Official local MCP package exposed the three tools; native service/type discovery worked; local `DISALLOW_WRITES` rejected a write attempt with a dummy token. Hosted remote OAuth metadata discovery worked; unauthenticated initialize returned 401. | DCR callback allowlist, owner OAuth consent, actual remote read, proof of remote read-only permission set, and live rate-limit behavior. |

The tests used disposable Vercel Cloud Sandboxes as API/stdio runners, not Vercel Preview deployments. No application endpoint, alias, production database, production provider account, or live model inference was used.

**Secrets check:** the Vercel project environment-variable names were inspected without reading secret values. No Composio project key or Google OAuth client configuration was present. No variable was created, edited, or deleted. Square's DCR path still needs callback-host approval. Do not change secrets as part of this design PR.

**Token usage:** no live model call occurred, so model input/output token usage was zero for these native HTTP/stdio probes. No application flow changed in PR #54; a before/after model-token comparison is therefore not applicable yet. In the Google implementation PR, record the existing simple-chat and connected read input/output token baseline, then the exact same flows with the four approved native read-only MCP servers attached. Do not preload all tools or endpoints; keep provider use on demand. If tool discovery materially increases every turn, change the connection configuration so it stays deferred until needed.

**Screenshots/production:** none were taken because this is a design-only PR with no UI or production change. Production acceptance belongs after the implementation is approved, exact-head CI and codebase-wide redundancy audit pass, and the owner authorizes the provider account test.

## 9. Implementation gates and sequence

1. **Google first:** implement Gmail, Drive, Calendar and Sheets under one Connect Google account, using Google's official `/mcp/v1self` hosted endpoints and the native read-only tool allowlists above. The only custom Google code is the Add-to-consent start route, CSRF/PKCE state handling, callback code exchange, and native OpenAI Vault/workforce receipt binding. Do not build a Google REST client, tool schema, data mapper, refresh handler, retry/pagination layer, poller, or provider table.
2. **Google live-test prerequisite:** the existing owner-approved Google Cloud OAuth client must have Gmail, Drive, Calendar and Sheets APIs and MCP APIs enabled through the native Google Cloud Console (no Terraform; #57 retired), the `Use this client for an AI-powered agent` setting enabled, and the exact callback URI registered. No production secret/key changes are permitted in this work; if the existing environment does not contain the client configuration, report the live OAuth test as blocked rather than creating or rotating a secret.
3. **Composio/Meta follow-on:** use Composio Hobby hosted MCP with only the `facebook` and `instagram` toolkits, and only after an existing project key and authorized owner test account are available. Keep the free-tier privacy/usage limits and read-only permissions; no key or plan change.
4. **Square follow-on:** use Square's official hosted MCP and native OAuth/Vault binding only. Prove the hosted grant is read-only at the permission layer; otherwise leave Square disconnected. No custom Square method filter or REST wrapper.
5. **Shared approved architecture:** reuse the existing per-employee OpenAI Vault and `work_requests` receipts; retain objects only in the existing universal source archive (one row per source object keyed by its exact native ID, revisions in the existing change relation); no provider-specific tables, local token store, custom token refresh, or second local MCP server. Google is the first separate PR stacked on this design branch; Composio/Meta and Square stay separate PRs if either grows.
6. **Every implementation PR:** search the entire repository for all matching provider/auth/pagination/rate-limit patterns; list every file/function and remove each replaced custom path in the same PR; show an empty remaining-redundancy list or explicitly justified non-connector references; report before/after model input/output tokens for every changed flow; inspect every Playwright screenshot; request Codex review on the exact final head and fix findings; require all CI jobs green on that exact head before merge. Production acceptance follows merge, with no production secret changes.

## 10. Owner acceptance — single Google account

Owner directive Dec 9: retire Terraform entirely (#57 closed unmerged). Use the native Google Cloud Console to enable only the four approved services. One user-facing Google connection; one authorization request, one callback, account identity and granted-scope readback; four internal provider MCP endpoints, only as authorized. Test partial/denied consent, repeat/reconnect without duplicate native resources, four actual provider reads with the same authorized account, same existing session/history and other tools preserved when updating the native full tool list, disconnection/revocation (including active turns), employee and tenant isolation, and no unauthorized writes. Use current main including #55/#56/#71/#72; preserve existing internal AI Cafe behavior. No provider account or secret has been configured and runtime implementation remains pending. Scope does not authorize new paid infrastructure or live deployment.

## 11. Sources

### Repository history and architecture
- [AGENTS.md](../AGENTS.md)
- [ARCHITECTURE.md](../ARCHITECTURE.md)
- [DEVELOPMENT.md](../DEVELOPMENT.md)
- [Approved research](approved-research.md)
- [Connector-only review](connector-only-review.md)
- [PR #34 — retire legacy Toast verification scripts](https://github.com/killbill2792/aicafe-next/pull/34)
- [PR #38 — keep stale Toast cooldowns off replacement connections](https://github.com/killbill2792/aicafe-next/pull/38)
- [PR #46 — Toast live pagination and payload completeness](https://github.com/killbill2792/aicafe-next/pull/46)

### OpenAI native MCP and credentials
- [Agents API MCP connections](https://developers.openai.com/api/docs/guides/agents-api/tools/mcp)
- [Agents API Vaults and MCP OAuth credentials](https://developers.openai.com/api/docs/guides/agents-api/tools/vaults)

### Google official MCP and quotas
- [Google Workspace MCP servers](https://developers.google.com/workspace/guides/mcp)
- [Google Workspace MCP form elicitation and `/mcp/v1self` fallback](https://developers.google.com/workspace/guides/mcp-elicitation)
- [Google OAuth 2.0 web-server flow and offline refresh](https://developers.google.com/identity/protocols/oauth2/web-server)
- [Google MCP quotas and tiers](https://cloud.google.com/mcp/docs/quotas)
- [Gmail search_threads schema and scopes](https://developers.google.com/workspace/gmail/api/reference/mcp/tools_list/search_threads)
- [Drive search_files schema and scopes](https://developers.google.com/workspace/drive/api/reference/mcp/tools_list/search_files)
- [Docs read_doc schema and scopes](https://developers.google.com/workspace/docs/api/reference/mcp/tools_list/read_doc)
- [Sheets get_values schema and scopes](https://developers.google.com/workspace/sheets/api/reference/mcp/tools_list/get_values)
- [Slides read_presentation schema and scopes](https://developers.google.com/workspace/slides/api/reference/mcp/tools_list/read_presentation)
- [Calendar list_events schema and scopes](https://developers.google.com/workspace/calendar/api/v3/reference/mcp/tools_list/list_events)
- [Chat search_messages schema and scopes](https://developers.google.com/workspace/chat/api/reference/mcp/tools_list/search_messages)
- [Tasks list_tasks schema and scopes](https://developers.google.com/workspace/tasks/reference/mcp/tools_list/list_tasks)
- [People search_contacts schema and scopes](https://developers.google.com/people/api/mcp/tools_list/search_contacts)

### Composio / Meta
- [Composio sessions via hosted MCP](https://docs.composio.dev/docs/sessions-via-mcp)
- [Composio tool access and tag filters](https://docs.composio.dev/docs/tool-access)
- [Facebook toolkit and managed OAuth](https://docs.composio.dev/toolkits/facebook)
- [Instagram toolkit and managed OAuth](https://docs.composio.dev/toolkits/instagram)
- [Composio pricing / Hobby plan](https://composio.dev/pricing)
- [Composio Core SDK](https://www.npmjs.com/package/@composio/core)

### Square
- [Official Square MCP server source](https://github.com/square/square-mcp-server)
- [Square MCP documentation](https://developer.squareup.com/docs/mcp)
- [Square OAuth API](https://developer.squareup.com/docs/oauth-api/overview)
- [Square API rate-limit guidance](https://developer.squareup.com/docs/build-basics/common-api-patterns/handling-errors)
- [Square MCP OAuth protected-resource metadata](https://mcp.squareup.com/.well-known/oauth-protected-resource/mcp)
- [Square MCP OAuth authorization-server metadata](https://mcp.squareup.com/.well-known/oauth-authorization-server)
