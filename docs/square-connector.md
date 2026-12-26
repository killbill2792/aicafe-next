# Square connector

Café owners who use Square connect it in **Connections → Square**: they sign in to Square and allow read-only access. Their employees then read the café's Square account live through **Square's own MCP server**, the same way they read Gmail through Google's MCP servers. AI Cafe copies no Square data, adds no tables and keeps no Square token: OpenAI's Vault keeps and renews the sign-in.

## How it works

| | Production (real Square sellers) | Sandbox (testing, fake shops) |
|---|---|---|
| MCP server | Square's hosted server, `https://mcp.squareup.com/mcp` | Square's open-source server (`square-mcp-server`, Apache-2.0), run unchanged by the app's `/api/square-sandbox-mcp` route with Square's own `SANDBOX=true` and `DISALLOW_WRITES=true` |
| Sign-in | MCP authorization published by the hosted server: discovery, client registration, PKCE (installed MCP SDK) | Square's OAuth code flow with your own Square Sandbox application |
| Tools | `get_service_info`, `get_type_info`, `make_api_request` | the same three tools |
| Read only because | the grant holds Square's `*_READ` permissions only, so Square refuses writes | the same, plus Square's `DISALLOW_WRITES` |

Square documents that its hosted server reaches production sellers only and allowlists the redirect host used in client registration ([Square MCP docs](https://developer.squareup.com/docs/mcp), checked 2026-12-26). That is why testing uses the Sandbox route. The Sandbox route answers only while `SQUARE_ENVIRONMENT=sandbox`, and only for a read-only Sandbox token issued to the deployment's own Sandbox application (checked with Square's RetrieveTokenStatus on every request).

Permissions requested: `MERCHANT_PROFILE_READ ITEMS_READ ORDERS_READ PAYMENTS_READ INVENTORY_READ CUSTOMERS_READ EMPLOYEES_READ TIMECARDS_READ`. A grant with any other permission is refused.

## Environment variables

| Variable | Where | Value |
|---|---|---|
| `SQUARE_OAUTH_REDIRECT_URI` | Vercel (Preview for testing, Production later) | `https://<your app domain>/api/workspace/square/callback` |
| `SQUARE_ENVIRONMENT` | Vercel | `sandbox` for testing, `production` (or unset) for real sellers |
| `SQUARE_SANDBOX_APPLICATION_ID` | Vercel, Sandbox only | Sandbox Application ID from the Square Developer Console |
| `SQUARE_SANDBOX_APPLICATION_SECRET` | Vercel, Sandbox only | Sandbox Application secret from the Square Developer Console |

`OPENAI_WEBHOOK_SECRET` and `TOKEN_ENCRYPTION_KEY` must already be set (both are used by the Google connection). On a protected Vercel preview, the Sandbox route is reached with the deployment's own `VERCEL_AUTOMATION_BYPASS_SECRET`, as the employee MCP already is. Disconnect Square before switching `SQUARE_ENVIRONMENT`.

## Test end to end on Square Sandbox (no real account needed)

1. Create a free Square developer account at https://developer.squareup.com and open the Developer Console.
2. Create an application (any name, for example "AI Cafe test").
3. In the application, switch the top toggle to **Sandbox**. Open **Credentials** and copy the **Sandbox Application ID** and **Sandbox Application secret**.
4. Open **OAuth** (still in Sandbox) and add the redirect URL `https://<your preview domain>/api/workspace/square/callback`.
5. In the Console's left menu open **Sandbox test accounts**. Use the default test account or create one with **New sandbox test account**. Press **Open in Square Dashboard** once: Square's Sandbox sign-in page works only while that test seller's dashboard is open in the same browser. In that dashboard, add a few items and, if you like, ring up test sales (Sandbox has no real money).
6. Set the four variables above on the Vercel deployment you test (Preview), with `SQUARE_ENVIRONMENT=sandbox`, and redeploy it.
7. Sign in to AI Cafe on that deployment, open **Connections**, press **Square**, and allow access on Square's page. The row shows **Connected · test mode**.
8. Ask an employee about Square, for example "What are my Square items and their prices?" or "How many Square orders came in today?". The answer should match the test seller's dashboard.
9. Ask an employee to change something in Square (for example "add an item called Test to Square"). Square refuses: the connection is read only.
10. Press **Disconnect Square**. Employees lose Square access; the test seller can also remove the app under the dashboard's apps settings.

## Go live for real Square sellers

1. Request Square's MCP allowlist for AI Cafe's sign-in address with the form linked in [Square's MCP docs](https://developer.squareup.com/docs/mcp#remote-mcp-server). Name the redirect host of `SQUARE_OAUTH_REDIRECT_URI` (your production domain). Until Square approves it, connecting shows "Square has not approved AI Cafe's sign-in address yet."
2. Set `SQUARE_ENVIRONMENT=production` (or remove it) and `SQUARE_OAUTH_REDIRECT_URI` for production; the Sandbox ID and secret are not used.

## Not yet verified

- The hosted server's exact authorization metadata, registration and token response (including whether it returns the granted `scope`, which the connector requires) could not be reached from the development environment. The first production connection after allowlisting is the check.
- Whether OpenAI's Vault refresh, which sends a standard form-encoded refresh request, is accepted by Square Sandbox's JSON token endpoint. Sandbox access tokens last 30 days, so testing is not affected; if renewal fails, reconnect.
- No write tool is exposed. Approval-gated Square writes are future work.
