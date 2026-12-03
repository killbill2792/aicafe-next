# Team 2 handoff

The owner requires employees to get POS and other external business-system data through the vendor API, MCP, or browser. Supabase employee data access is limited to café profiles, approved memory, employee identity, and instructions. Use synthetic data for development and acceptance.

## Changes

- The employee MCP registry omits arbitrary SQL. A direct call using the retired tool name fails even when a valid employee already knows the name. Profile, lessons, and live Toast remain available through the existing MCP transport.
- Toast discovery uses the same active-connection and scope metadata as invocation. It omits disconnected locations and recorded scope denials and leaves unrecorded entitlements to Toast. Reads recheck the existing connection and employee authorization before delivery.
- The separate shared migration removes grants from the legacy database-reader role, disables its generated logins, and revokes the app's access to the credential issuer. Original source evidence remains available to its separately authorized owner.

## Rerun

```sh
npx --no-install vitest run src/integration/business-mcp.test.ts src/integration/pos/toast/client.test.ts src/integration/pos/toast/live-read.test.ts
npm run typecheck
```

The synthetic Alder and Birch test uses the real MCP transport and Supabase SDK with a synthetic Toast endpoint. It checks scope and tenant denials, bearer renewal after a provider rejection, redacted live results, and disconnection during a read. The denial test probes the retired tool with a synthetic table name and verifies the SQL callback stays uncalled. The shared migration has its own PostgreSQL privilege proof.

## Release dependencies

Coordinate removal of old SQL wiring, saved-agent guidance, and employee acceptance fixtures with the owning teams. Existing hosted sessions need the retired tool denied at the server even if they retained its name. Use Team 5's synthetic café facts behind the vendor fixture for employee scenarios. Keep the database proof focused on effective privileges.

An isolated Supabase Auth and PostgREST lifecycle verified sign-up, resource creation under RLS, café isolation, refresh, membership revocation and restoration, and logout. Vercel rejected the zero-priced Nemotron request before inference with a payment-card requirement. OpenAI-hosted sessions still need a synthetic vendor-browser run under a permitted inference account.

References

- [Toast API authentication](https://doc.toasttab.com/doc/devguide/authentication.html)
- [Toast API scopes](https://doc.toasttab.com/doc/devguide/apiScopes.html)
- [Supabase Auth sessions](https://supabase.com/docs/guides/auth/sessions)
- [OpenAI managed browser](https://developers.openai.com/api/docs/guides/agents-api/tools/computer-use)
- [OpenAI managed MCP connections](https://developers.openai.com/api/docs/guides/agents-api/tools/mcp)
- [Team 5 synthetic café](https://github.com/killbill2792/aicafe-next/tree/team5/common-cafe-acceptance)
