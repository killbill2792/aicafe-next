# Team 2 handoff

The owner requires employees to get POS and other external business-system data through the vendor API, MCP, or browser. Supabase employee data access is limited to café profiles, approved memory, employee identity, and instructions. Use synthetic data for development and acceptance.

## Changes

- The employee MCP registry and application wiring omit arbitrary SQL. The workforce app no longer issues internal reader credentials for employee requests. A direct call using the retired tool name fails, while profile, lessons, and live Toast remain available through the existing MCP transport.
- Toast discovery uses the same active-connection and scope metadata as invocation. It omits disconnected locations and recorded scope denials and leaves unrecorded entitlements to Toast. Reads recheck the existing connection and employee authorization before delivery.
- The separate shared migration removes grants from the legacy database-reader role, disables its generated logins, and revokes the app's access to the credential issuer. Original source evidence remains available to its separately authorized owner.
- The existing Vercel Cron schedule, cron route, and Toast source writer remain in place. Sync and archival tests still use the original ingestion paths.
- Live Toast reads pin the selected credential configuration through bearer acquisition and a vendor authentication retry. Stale 429 responses cannot write a cooldown onto the replacement configuration. Both changes leave the existing sync caller on its established path. [Bearer rotation draft #37](https://github.com/killbill2792/aicafe-next/pull/37) · [Cooldown draft #38](https://github.com/killbill2792/aicafe-next/pull/38)

## Rerun

```sh
npx --no-install vitest run src/integration/business-mcp.test.ts src/integration/pos/toast/client.test.ts src/integration/pos/toast/live-read.test.ts
npm run typecheck
node dev/verification/kit.cjs playwright test --config dev/verification/owner-app.config.cjs
```

The employee integration tests cover tenant and permission denials, bearer renewal, response redaction, disconnection, and credential rotation during an in-flight live read. The Playwright setup checks all five employee credentials through the real Next.js route and the existing fake Agents API. It verifies profile and memory access and denies attempted reads of two existing synthetic replica views. The shared migration has its own PostgreSQL privilege proof.

## Browser evidence

The browser proof runs the Playwright MCP that ships with the pinned verification package. It uses two disposable Chromium sessions and a loopback inventory portal. It drives accessible browser controls through sign-in, creation, reading, tenant isolation, sign-out, recovery, and server-side revocation of an active grant. It uses no model call and no business credentials. The existing owner acceptance test covers the application's approval and sign-in handoff using recorded Agents API responses. A hosted-provider run remains outside the current credential-free test scope.

```sh
npm ci
npm ci --prefix dev/verification
npm exec --prefix dev/verification -- playwright install chromium
node src/integration/browser-lifecycle.proof.cjs
```

The local reproduction used Playwright 1.65.0 and Chromium 158.0.8127.0. Set `AICAFE_FIXTURE_CHROMIUM` to a local Chromium executable to repeat that setup.

## Release dependencies

The application reuses the published employee SQL removal from [PR #31](https://github.com/killbill2792/aicafe-next/pull/31). The database grants are revoked separately in [PR #30](https://github.com/killbill2792/aicafe-next/pull/30). Existing sessions receive a server-side denial even if they retained the retired tool name.

An isolated Supabase Auth and PostgREST lifecycle verified sign-up, resource creation under RLS, café isolation, refresh, membership revocation and restoration, and logout. CI uses the fake Agents API and requires no external inference key.

References

- [Toast API authentication](https://doc.toasttab.com/doc/devguide/authentication.html)
- [Toast API scopes](https://doc.toasttab.com/doc/devguide/apiScopes.html)
- [Supabase Auth sessions](https://supabase.com/docs/guides/auth/sessions)
- [OpenAI managed browser](https://developers.openai.com/api/docs/guides/agents-api/tools/computer-use)
- [Playwright MCP server](https://github.com/microsoft/playwright-mcp)
- [Playwright BrowserType launchServer](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-server)
- [OpenAI managed MCP connections](https://developers.openai.com/api/docs/guides/agents-api/tools/mcp)
- [Team 5 synthetic café](https://github.com/killbill2792/aicafe-next/tree/team5/common-cafe-acceptance)
