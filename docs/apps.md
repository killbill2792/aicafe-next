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

## What is in the catalog today

Each endpoint below was probed on 2026-12-01 against the live server (unauthenticated request, protected-resource metadata, authorization-server metadata). Probing shows what a server **advertises**. It does not show that the server will accept AI Cafe as a client; that is confirmed only by a real Connect.

| App | Endpoint | Sign-in registration | Refresh | Status |
| --- | --- | --- | --- | --- |
| Square | `https://mcp.squareup.com/mcp` | Advertises dynamic registration | Yes | Unconfirmed until a real Connect |
| Notion | `https://mcp.notion.com/mcp` | Advertises dynamic registration | Yes | Unconfirmed until a real Connect |
| Meta Ads | `https://mcp.facebook.com/ads` | **Needs our own Meta app ID** (`META_APP_ID`), per Meta's documentation | **No** | Needs setup |
| Instagram | `https://mcp.facebook.com/instagram` | Advertises dynamic registration | **No** | **Experimental: not in Meta's documentation** |
| Gmail | `https://gmailmcp.googleapis.com/mcp/v1` | None offered: needs a Google OAuth client | Yes | Needs setup |
| Google Drive | `https://drivemcp.googleapis.com/mcp/v1` | None offered: needs the same Google OAuth client | Yes | Needs setup |

**Meta.** Meta's own documentation (`developers.facebook.com/documentation/mcp`, updated 2026-11-12) lists three official servers: Meta Ads, Meta Social Technologies (developer tools) and WhatsApp Business Tools. It lists **no Instagram server**. Meta also states that each server recognizes only a specific set of clients (it names Claude, ChatGPT, Codex and Cursor), and that a client a server does not recognize must use a developer-provided Meta app ID instead of automatic registration. AI Cafe is not on that list.
- **Meta Ads** therefore needs a Meta developer app with the **Create & manage ads with ads MCP server** use case, a redirect URL of `{AICAFE_PUBLIC_URL}/api/apps/callback` set in Facebook Login for Business, and its App ID in `META_APP_ID`. Meta's servers are public clients with PKCE, so no App Secret is used or stored. Instagram ad access comes through this server.
- **Instagram** is an address that answers with an OAuth challenge and offers the `instagram_basic` and `instagram_content_publish` scopes, but Meta documents no such server. It may be restricted, may change, and may decline AI Cafe. Treat it as experimental. Organic Instagram content and insights have no documented MCP route; the Instagram Graph API with a Meta app is the documented alternative and would be a connector like Toast.
- **Meta cannot refresh.** Both Meta servers advertise only the authorization-code grant, so OpenAI cannot refresh their tokens. The connection works until the access token expires, then the owner must press Connect again. How long a Meta token lasts is unknown until a real sign-in.

**Google.** Google's authorization server offers neither dynamic registration nor client-ID metadata documents, so this deployment must own an OAuth client. Create one in Google Cloud, enable the Gmail and Drive APIs, add the redirect address `{AICAFE_PUBLIC_URL}/api/apps/callback`, and select **Use this client for an AI-powered agent** (Google's requirement for the Gmail MCP server). Provide `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`. Until then both apps show **Needs setup**. Google may also require app verification before accounts outside your organization can connect; that has not been checked.

**Toast** is not an MCP app; it is the existing business-records feed. The Apps screen shows it as connected, as a fixed entry. It is not yet derived per café.

**Not included: TikTok.** TikTok's documented endpoint (`business-api.tiktok.com/open_mcp/`) answered 404 on every path tried on 2026-12-01, so its address and sign-in method could not be verified.

## What is hard-coded, and what is discovered

Discovered at run time, never written down here: OAuth endpoints, registration method, supported grants, scopes (except Google's, which are chosen), each server's tool list (native OpenAI discovery), and every token (the Vault holds them).

Fixed in `src/integration/apps-catalog.ts`: which servers exist, their addresses, display names and summaries, and Google's two scope sets. This is deliberate. Whatever address is listed receives the owner's credentials, so each one is a reviewed trust decision, not something to accept from a registry or from free text. A custom "add by address" flow could be added later behind an allowlist. The Toast row and the screen's group labels are also fixed.

## Configuration

| Variable | Purpose |
| --- | --- |
| `AICAFE_PUBLIC_URL` | Optional. The public address providers return the owner to. Defaults to the request's origin. Set it where a vendor only accepts redirect addresses registered in advance (Google). |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | The OAuth client for Gmail and Drive. |
| `META_APP_ID` | The App ID of the Meta developer app for Meta Ads. A public client: there is no secret. |

The migration `supabase/migrations/20261201010000_app_connections.sql` adds `app_connections` and `app_connect_attempts`. It must be applied to the database; this change does not apply it.

## Limits to know

- **Every employee gets every connected app.** There is no per-employee grant yet, so each owner's employees all receive every app the owner connected. Each connected server's tool list is sent with every request, so more apps, or an app with many tools, means more input tokens per turn, and tool results add more. Not measured: no live run has been made. The levers that exist are `allowed_tools` on each tool, per-employee grants, and the native `tool_search` tool type; none is used yet.
- **The "Connected" label is not a live check.** It means a credential reference is stored. It does not know whether the token has expired, been revoked, or whether the server is reachable.
- **Testers must be able to reach the app.** The sign-in returns to `{AICAFE_PUBLIC_URL}/api/apps/callback`. A deployment behind Vercel's deployment protection answers people without a Vercel login with a sign-in wall, including that return. Meta apps in development mode also admit only people given a role on the Meta app.
- **MCP Apps are not wired.** Assistant UI can render interactive screens that an MCP server supplies (`McpAppRenderer`). This change does not use it; tool results render with the existing tool cards.
- **New conversations only.** A session's tools are fixed when it starts. An app connected afterwards is available in new conversations, not in one already open, and not in routines that continue an existing session.
- **A provider can still refuse.** A vendor may require an app review before accounts outside the vendor's own organization can connect. This has not been exercised against any real provider account.
- **Approvals.** Sends, posts and ad changes rely on the native MCP approval requests the application already handles.
- **Live calls are not analytics.** Use apps for actions and spot reads. Analysis over history still belongs in ingested business records.

## Verification

- `src/integration/app-oauth.test.ts` runs the MCP SDK's real discovery, registration, PKCE and token exchange against a loopback OAuth-protected MCP server (`src/integration/test/mock-mcp-oauth.ts`), including a client the deployment owns and a rejected verifier.
- `src/application/apps.test.ts` covers the lifecycle: no token is persisted, a revoked owner cannot connect, a failed credential leaves no Vault, a replaced connection removes the old Vault, and a state works once.
- `src/business/app-connections.test.ts` runs against real PostgreSQL **as the `aicafe_workforce_app` role**, so the grants and row-level-security policy are exercised.
- `dev/verification/owner-apps.spec.cjs` drives the real application in a browser, desktop and phone. It never contacts a provider.
