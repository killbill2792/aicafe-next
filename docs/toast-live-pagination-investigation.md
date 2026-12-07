# Toast live pagination and payload completeness

## Acceptance evidence

- PR #27 production acceptance comment: https://github.com/killbill2792/aicafe-next/pull/27#issuecomment-7452995557
- PR #35 Seiyun real-data test comment: https://github.com/killbill2792/aicafe-next/pull/35#issuecomment-7470008142

Both reports observed repeated first-page reads. The #35 diagnostic also could not parse a serialized order result of roughly 65 KB. That observation did not identify the truncation boundary; it is not evidence that Toast or the MCP transport dropped fields.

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
- an `ordersBulk` first page with a provider `rel=next` link and a second page containing exactly 100 orders but no next link;
- configuration `menuItems` continuation through the exact opaque `Toast-Next-Page-Token`;
- nested order/check/selection/payment fields, sensitive-field redaction, and full payloads above 65 KB;
- equality of the complete JSON text and MCP `structuredContent` results at the official SDK client boundary;
- endpoint-specific query validation and rejection of altered, cross-host, cross-path or skipped-page continuations;
- existing credential rotation, disconnect, location and grant/release regressions.

## Native execution boundary and remaining gate

OpenAI's Agents API enables native Programmatic Tool Calling by default. Its managed harness exposes existing tools inside generated JavaScript and keeps intermediate tool results in the hosted runtime; no application-owned batching/orchestration loop is needed. The live managed-model trace is not claimed by these synthetic tests and has not been run: it requires separate owner approval for paid inference and authorized live Toast data.

References:
- https://developers.openai.com/api/docs/guides/tools-programmatic-tool-calling
- https://ts.sdk.modelcontextprotocol.io/server

Exact-head GitHub Actions and independent review remain required before merge.
