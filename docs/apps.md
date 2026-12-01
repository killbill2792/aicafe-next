# Apps

An **app** is an official provider-hosted MCP server an owner signs in to once, from **Apps** in the workspace. After that, the owner's employees receive it as an ordinary MCP tool in new conversations. Nothing here is built per provider: adding an app is one entry in `src/integration/apps-catalog.ts`.

## How it works

1. The owner presses **Connect**. `POST /api/apps/{id}/connect` starts the sign-in with the MCP SDK's own OAuth client (`@modelcontextprotocol/sdk/client/auth`): discovery (RFC 9728, RFC 8414), dynamic client registration (RFC 7591) where the vendor offers it, PKCE (S256) and the resource indicator (RFC 8707). The response is the provider's sign-in address.
2. The owner signs in **at the provider**. AI Cafe never sees their password.
3. The provider returns to `GET /api/apps/callback`. That request carries no bearer token, so the single-use, ten-minute `state` identifies the owner who started it. Owner authorization is checked again before anything is created.
4. The OAuth tokens go **straight into a native OpenAI Vault credential** (`mcp_oauth`, with refresh details, so OpenAI refreshes the token). AI Cafe keeps only references: `aicafe_workforce.app_connections` holds the Vault and credential IDs, never a token.
5. New sessions for that owner's employees add one `mcp` tool per connected app with its `credential_id`, plus its Vault in `vault_ids` (`src/application/apps-session.ts`, used where sessions are created). `required` is false, so an expired connection can never stop a session from starting.
6. **Disconnect** deletes that app's Vault first, then the reference, so a failure can be retried.

Assistant UI only draws the result. It provides no connectors, sign-in or token storage.

## What is connected today

Each endpoint and registration mode below was probed on 2026-12-01 against the live server (unauthenticated request, protected-resource metadata, authorization-server metadata).

| App | Endpoint | Registration | Needs from the deployment |
| --- | --- | --- | --- |
| Square | `https://mcp.squareup.com/mcp` | Dynamic | Nothing |
| Instagram | `https://mcp.facebook.com/instagram` | Dynamic | Nothing |
| Meta Ads | `https://mcp.facebook.com/ads` | Dynamic | Nothing |
| Notion | `https://mcp.notion.com/mcp` | Dynamic (and client-ID metadata documents) | Nothing |
| Gmail | `https://gmailmcp.googleapis.com/mcp/v1` | **None offered** | A Google OAuth client |
| Google Drive | `https://drivemcp.googleapis.com/mcp/v1` | **None offered** | The same Google OAuth client |

**Google.** Google's authorization server offers neither dynamic registration nor client-ID metadata documents, so this deployment must own an OAuth client. Create one in Google Cloud, enable the Gmail and Drive APIs, add the redirect address `{AICAFE_PUBLIC_URL}/api/apps/callback`, and select **Use this client for an AI-powered agent** (Google's requirement for the Gmail MCP server). Provide `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`. Until then both apps show **Needs setup** with no button. Google may also require app verification before accounts outside your organization can connect; that has not been checked.

**Toast** is not an MCP app; it is the existing business-records feed. The Apps screen shows it as connected, as a fixed entry. It is not yet derived per café.

**Not included: TikTok.** TikTok's documented endpoint (`business-api.tiktok.com/open_mcp/`) answered 404 on every path tried on 2026-12-01, so its address and sign-in method could not be verified. Add it to the catalog after probing it.

## Configuration

| Variable | Purpose |
| --- | --- |
| `AICAFE_PUBLIC_URL` | Optional. The public address providers return the owner to. Defaults to the request's origin. Set it where a vendor only accepts redirect addresses registered in advance (Google). |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | The OAuth client for Gmail and Drive. |

The migration `supabase/migrations/20261201010000_app_connections.sql` adds `app_connections` and `app_connect_attempts`. It must be applied to the database; this change does not apply it.

## Limits to know

- **New conversations only.** A session's tools are fixed when it starts. An app connected afterwards is available in new conversations, not in one already open, and not in routines that continue an existing session.
- **A provider can still refuse.** A vendor may require an app review before accounts outside the vendor's own organization can connect. This has not been exercised against any real provider account.
- **Approvals.** Sends, posts and ad changes rely on the native MCP approval requests the application already handles.
- **Live calls are not analytics.** Use apps for actions and spot reads. Analysis over history still belongs in ingested business records.

## Verification

- `src/integration/app-oauth.test.ts` runs the MCP SDK's real discovery, registration, PKCE and token exchange against a loopback OAuth-protected MCP server (`src/integration/test/mock-mcp-oauth.ts`), including a client the deployment owns and a rejected verifier.
- `src/application/apps.test.ts` covers the lifecycle: no token is persisted, a revoked owner cannot connect, a failed credential leaves no Vault, a replaced connection removes the old Vault, and a state works once.
- `src/business/app-connections.test.ts` runs against real PostgreSQL **as the `aicafe_workforce_app` role**, so the grants and row-level-security policy are exercised.
- `dev/verification/owner-apps.spec.cjs` drives the real application in a browser, desktop and phone. It never contacts a provider.
