# Toast live pagination and payload completeness

## Acceptance evidence

- PR #27 production acceptance comment: https://github.com/killbill2792/aicafe-next/pull/27#issuecomment-7452995557
- PR #35 Seiyun real-data test comment: https://github.com/killbill2792/aicafe-next/pull/35#issuecomment-7470008142

Both reports observed repeated first-page reads. The #35 diagnostic also could not parse a serialized order result of roughly 65 KB. The synthetic reproduction below establishes a saved OpenAI diagnostic boundary with the same symptom; it does not retrospectively prove every historical real-data call was complete.

## Authoritative provider behavior

- Toast Configuration API and Kitchen API paginated reads use `pageToken` and the `Toast-Next-Page-Token` response header. Absence of the header means the provider has no next page. The old configuration `page`/`pageSize` parameters are deprecated and removed. If configuration changes during pagination, Toast returns HTTP 409; restart from the first page without `pageToken` rather than combining pages from different snapshots.
- Toast Orders `/ordersBulk` uses fixed-size `page`/`pageSize` pagination and a `Link` response header. The continuation is the link with `rel=next`; this endpoint does not expose a `last` link or total-result-count header. Page length is not a completion signal.
- Toast's published historical modified-date range and rate limits remain authoritative. This change does not add a page-count cap or alter the existing credential, location, grant, or rate-limit fences.

References:
- https://doc.toasttab.com/doc/devguide/apiResponseDataPagination.html
- https://doc.toasttab.com/doc/relnotes/devPortalApiChangeLog.html
- https://doc.toasttab.com/openapi/orders/operation/ordersBulkGet/
- https://doc.toasttab.com/doc/devguide/apiRateLimiting.html
- https://doc.toasttab.com/openapi/configuration/operation/menuItemsGet/
- https://doc.toasttab.com/openapi/kitchen/operation/prepStationsGet/

## Implementation in the existing connector

- `client.ts` preserves the opaque token header and parses only `ordersBulk` `Link rel=next`. It validates the same trusted origin, exact endpoint path, unchanged filters, next page number and page size; only query fields are returned to the caller. It never follows a provider URL. A token-page HTTP 409 is surfaced as `pagination_invalidated`; the caller is told to restart from page one without the token, and the connector does not silently combine snapshots.
- `live-read.server.ts` advertises the actual endpoint pagination scheme, returns `nextPageToken` or `nextPageQuery`, and reports `hasMore`. It rejects the obsolete page parameters for token-paginated APIs and rejects page tokens for `ordersBulk`.
- `business-mcp.ts` returns native MCP `structuredContent` for `toast_read` while retaining the serialized JSON text result for backwards-compatible MCP clients.
- `retainProviderPayload` remains the existing recursive provider-payload preservation/redaction boundary. No truncation, arbitrary result-size cap, copied canonical schema, new storage layer, second runtime, or agent-side pagination loop is introduced.
- The existing provider-credential version/location checks and post-response employee release fence remain in the request path.

## Deterministic verification

The existing Toast + official MCP Streamable HTTP fixture now exercises:
- an `ordersBulk` first page with the provider multiple-Link first/self/next format and a second page containing exactly 100 orders with first/self/prev but no next link;
- configuration `menuItems` continuation through the exact opaque `Toast-Next-Page-Token`;
- nested order/check/selection/payment fields, sensitive-field redaction, and full payloads above 116 KB;
- equality of the complete JSON text and MCP `structuredContent` results at the official SDK client boundary;
- endpoint-specific query validation and rejection of altered, cross-host, cross-path or skipped-page continuations;
- existing credential rotation, disconnect, location and grant/release regressions.

## Native execution boundary and remaining gate

OpenAI's Agents API enables native Programmatic Tool Calling by default. Its managed harness exposes existing tools inside generated JavaScript and keeps intermediate tool results in the hosted runtime; no application-owned batching/orchestration loop is needed. The owner expressly authorized live managed-model acceptance on synthetic café data only. The native baseline and actual connector acceptance below completed within that boundary.

References:
- https://developers.openai.com/api/docs/guides/tools-programmatic-tool-calling
- https://ts.sdk.modelcontextprotocol.io/server

## Direct provider evidence before further changes (Dec 7, 2026)

Downloaded the official Toast Postman collection from https://doc.toasttab.com/doc/devguide/apiExampleRequests.html (archive SHA-256 `bf4dcf06ada1ee383d51cb77367880ffb2b914210b45b821e868a5e7934d9bc6`). Inspected its saved HTTP responses independently of application code. Orders bulk: 64,394 bytes, five orders, valid JSON, separate first/self Link fields; the date filters matched exactly. Menus V2: 144,360 bytes; Menus V3: 106,889 bytes; both valid JSON. Configuration menu items (30,395 bytes) and menus (5,120 bytes) are valid historical examples using older Link fields; the current provider documentation explicitly replaces that pagination with the opaque token header. The saved samples also expose the vendor rate-limit category, remaining count and reset headers. The current documented ordersBulk limit is five requests per client/location/second; historical start/end requests are limited to one-month intervals spaced at least 5–10 seconds apart. The menus endpoint is one request per client/location/second. These are documented limits, not measured sandbox enforcement.

The direct authenticated Toast sandbox test is still blocked: no separately authorized synthetic Toast sandbox connection was established; Toast standard API access is production-only. No merchant credentials, real data, production requests, or secret extraction were used. A Postman collection cannot confer account access. See https://doc.toasttab.com/doc/devguide/apiEnvironmentsCustomIntegrations.html and https://doc.toasttab.com/doc/devguide/apiRateLimiting.html.

## Live native evidence, without application code

[Native SDK diagnostic build](https://vercel.com/stylits-projects/aicafe-next/81WRG2y3XeTnk14RDYSTtwidieLv), session `sess_0f7ab34e7489a990806b16c84a58b8819b8a537ab35bcbf227`. Official OpenAI SDK 7.71.0, MCP SDK 1.32.2, native hosted stdio and Programmatic Tool Calling; freshly generated synthetic records and an independent oracle not included in model input. The model retrieved all three order pages (116,701 / 116,709 / 116,706 provider payload bytes) and all three menu-item pages. Exact result: 300 orders/checks/selections/payments, 401,579 payment cents, 30 menu items, all six page-tail GUIDs and terminal confirmation. The first-page calls were repeated once before successful continuation, not stuck. The initial build was red solely because its evaluator attempted to parse a trailing native artifact link as part of JSON. Re-extracting the JSON code block from the original build logs gave an exact object match against the independent oracle (no additional inference or result editing).

[Read-only native trace audit](https://vercel.com/stylits-projects/aicafe-next/ButNtFo6kyPPWdFEwLCbry8vmjdq) inspected only that tagged synthetic session. Saved order MCP items were 65,572–65,574 serialized bytes, with an unparseable text block of 62,447–62,471 bytes and structuredContent serialized as four bytes (null). The published OTLP tool-result attributes had the same 65,572–65,574 string-byte sizes. The live model's exact random record identifiers and totals demonstrate it could process the full page data despite shortened saved diagnostic representations. Do not use saved trace truncation as a signal to shrink provider pages, add a batching runtime, or discard payload fields.

## Live existing-connector acceptance

[Integrated synthetic live build](https://vercel.com/stylits-projects/aicafe-next/6zbmfTZLH9pyj8Qx2truXooCSySi), session `sess_07bd2eeadf229aca806b16c9fa4474819abfba67e949350bb1`, turn `turn_07bd2eeadf229aca806b16c9fb7ce8819a8babfd1399f44ac6`. The actual product source at `81b3f7afbf7667d9aa5b2e0e49e4e074dee967e5` was checked out in an isolated Linux container. The existing business-MCP test fixture supplied only generated synthetic provider and authorization responses, served over the actual existing connector/official Streamable HTTP MCP implementation via a temporary test-only HTTP listener. All non-fixture outbound requests were denied by the existing fetch stub; no production app, merchant data, secret access, write tools or archived POS reads. The native service-origin MCP connection exposed only toast_operations and toast_read to the model. The listener was removed and its route closed after the test.

| Order page | Raw synthetic provider payload bytes | MCP HTTP response bytes | Saved OpenAI item bytes |
| --- | ---: | ---: | ---: |
| 1 | 146203 | 280082 | 65558 |
| 2 | 146214 | 280174 | 65558 |
| 3 | 146187 | 279974 | 65558 |

The native model matched the independent oracle exactly: 300 orders/checks/selections/payments, 391,130 payment cents, 26 configuration menu items, all six random page-tail GUIDs, and terminal confirmation. Provider requests show pages 1, 2, 3 and both opaque token continuations with correct URL encoding. A first-page read was repeated during native discovery; the existing credential refresh also repeated the initial vendor request. No duplicated orders in totals. The integration evaluator passed, the isolated container test passed, and 21 targeted existing tests passed after aligning the regression fixture with documented multi-Link headers and >116 KB payloads. No additional product code, dependencies, connector, or application pagination loop was justified by these results. The separate Team 5 fixture is not present on this PR branch and was not copied or changed.

Exact-head GitHub Actions, independently recorded review, and the still-unavailable direct authenticated Toast sandbox verification remain required before claiming the full agreed scope complete.

## Dec 12 production clarification: direct reads versus code reads

The oracle match above was through Programmatic Tool Calling, where generated code receives each full result. A direct tool call is different: OpenAI shows the model the first and last ~32,000 characters of an oversized result and drops the middle. In production, asked for orders 41–50 of a 100-order page without code, Leo answered that the output was truncated before them. Asked naturally for a day's totals, he read the pages from generated code and matched a second independent run exactly (244 orders, $2,696.42). Do not shrink provider pages: complete pages are read through code; details are in [the token findings](issue-21-token-usage-findings-dec8.md).

## Dec 13: the notice moves from tool descriptions into large results

A sentence in each paged tool's description (#111) did not stop direct reads: Leo still read Dec 10's first order page directly five times and its second three times (session `sess_0ade67b5ce5c7d2d806b1d8bf9805c819891f492de4cd7c518`, 615k input tokens). Measured in production from code (session `sess_0290243234b33d8f806b1db20d840c819aa76afe0a22fcb15f`): a 50-order page is 527,877–570,480 characters, single orders 6,033–24,524. No page size makes an order page fit a direct read, and a 50-order cap tried live still returned cut pages, so page size stays the provider's. Instead, a Toast result over 60,000 characters now starts with a `directRead` field stating its size and that a direct call shows only its first and last ~32,000 characters. It is first, so a direct read always sees it, and it appears only on results it applies to. The description sentence is removed, leaving this one statement.
