// Test only: actual MCP SDK and Toast connector, synthetic vendor HTTP.
import { randomUUID } from 'node:crypto';
import OpenAI from 'openai';
import { ManagedAgents } from '../../src/ai/managed-agents';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, expect, it, vi } from 'vitest';
import { connectLiveToast, serveBusinessMcp } from '../../src/integration/business-mcp';
import { encryptToken } from '../../src/integration/pos/security/tokenCrypto';
import fixtureModule from '../../dev/verification/team5-toast-fixture.cjs';
import supplierModule from '../../dev/verification/team5-supplier-fixture.cjs';

vi.mock('server-only', () => ({}));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('reads synthetic vendor evidence through existing MCP, never replica SQL', async () => {
  const fixture = fixtureModule.createToastFixture();
  const second = fixtureModule.createToastFixture({ secondCafe: true });
  const tenant = randomUUID(), foreign = randomUUID();
  const control = 'https://supabase.fixture.test';
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', control);
  vi.stubEnv('SUPABASE_SERVICE_ROLE', 'fixture-service-role');
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', Buffer.alloc(32, 17).toString('base64'));
  vi.stubEnv('TOAST_ALLOWED_API_HOSTS', new URL(fixture.origin).hostname);
  const credential = { api_origin: fixture.origin, client_id: 'synthetic-' + randomUUID(),
    client_secret_enc: encryptToken('synthetic-secret'), bearer_token_enc: encryptToken(fixture.bearer),
    bearer_expires_at: new Date(Date.now() + 3600000).toISOString(), retry_after: null,
    state: 'connected', configuration_version: 1, scopes_available: { orders: true, stock: true } };
  const location = { business_id: tenant, restaurant_guid: fixture.restaurantId,
    verified_at: '2026-11-01T00:00:00Z', toast_time_zone: 'America/Los_Angeles', closeout_hour: 4 };
  const secondCredential = { ...credential, client_id: 'synthetic-' + randomUUID(),
    bearer_token_enc: encryptToken(second.bearer), scopes_available: { orders: true, stock: true, labor: true } };
  const secondLocation = { ...location, business_id: foreign, restaurant_guid: second.restaurantId };
  const unexpected = [];
  let disconnected = false;
  let rateLimitNextBulk = false;
  const bulkArrivals = [], cooldownWrites = [];
  vi.stubGlobal('fetch', async (input, init) => {
    const request = new Request(input, init), url = new URL(request.url);
    if (url.origin === fixture.origin) {
      if (request.headers.get('toast-restaurant-external-id') === second.restaurantId) return second.fetch(request);
      if (url.pathname === '/orders/v2/ordersBulk') {
        bulkArrivals.push(performance.now());
        if (rateLimitNextBulk) {
          rateLimitNextBulk = false;
          const validated = await fixture.fetch(request);
          expect(validated.status).toBe(200);
          return Response.json({ message: 'Synthetic vendor rate limit' },
            { status: 429, headers: { 'Retry-After': '120' } });
        }
      }
      return fixture.fetch(request);
    }
    if (url.origin === control) {
      const own = url.searchParams.get('business_id') === 'eq.' + tenant;
      if (request.method === 'GET' && url.pathname === '/rest/v1/toast_location_mappings') {
        const restaurant = url.searchParams.get('restaurant_guid');
        const row = own ? location : url.searchParams.get('business_id') === 'eq.' + foreign ? secondLocation : null;
        return Response.json(row && (!restaurant || restaurant === 'eq.' + row.restaurant_guid) ? [row] : []);
      }
      if (request.method === 'GET' && url.pathname === '/rest/v1/toast_api_credentials') {
        return Response.json(own ? (!disconnected ? [credential] : [])
          : url.searchParams.get('business_id') === 'eq.' + foreign ? [secondCredential] : []);
      }
      if (request.method === 'PATCH' && url.pathname === '/rest/v1/toast_api_credentials') {
        expect(own).toBe(true);
        expect(url.searchParams.get('configuration_version')).toBe('eq.' + credential.configuration_version);
        expect(url.searchParams.get('api_origin')).toBe('eq.' + credential.api_origin);
        expect(url.searchParams.get('client_id')).toBe('eq.' + credential.client_id);
        expect(url.searchParams.get('state')).toBe('neq.disconnected');
        const update = await request.json();
        expect(Object.keys(update)).toEqual(['retry_after']);
        expect(Date.parse(update.retry_after)).toBeGreaterThan(Date.now());
        cooldownWrites.push(update.retry_after);
        credential.retry_after = update.retry_after;
        return Response.json({ business_id: tenant });
      }
      if (request.method === 'POST' && url.pathname === '/rest/v1/rpc/toast_claim_client_budget') return Response.json(null);
    }
    unexpected.push(request.method + ' ' + url.origin + url.pathname);
    return Response.json({ message: 'Unexpected synthetic request' }, { status: 403 });
  });
  const empty = async () => [];
  // Callback-doubled scoped memory, not evidence of database persistence.
  const lessons = new Map();
  async function connect(businessId) {
    const tools = { toast: await connectLiveToast(businessId), releaseResponse: async response => response,
      profile: async () => ({ name: 'Alex', businessId }),
      lessons: async () => businessId === tenant ? [...lessons.values()] : [],
      learn: async (id, value) => {
        if (businessId !== tenant) throw new Error('Synthetic lesson scope mismatch');
        if (!lessons.has(id)) lessons.set(id, { id, ...value });
        return lessons.get(id);
      }, revise: empty, coworkers: empty, askCoworker: empty, coworkerResult: empty };
    const client = new Client({ name: 'team5-acceptance', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL('https://mcp.fixture.test/employee'), {
      fetch: async (url, init) => {
        const request = new Request(url, init);
        return request.method === 'POST' ? serveBusinessMcp(request, tools) : new Response(null, { status: 405 });
      },
    }));
    return client;
  }
  const employee = await connect(tenant), outsider = await connect(foreign);
  const invoke = (client, name, args = {}) => client.callTool({ name, arguments: args });
  const read = async (operation, query = {}, client = employee) => {
    const result = await invoke(client, 'toast_read', { restaurantId: fixture.restaurantId, operation, query });
    expect(result.isError ?? false, result.content?.[0]?.text).toBe(false);
    const body = JSON.parse(result.content[0].text);
    expect(body).toMatchObject({ source: 'Live Toast API', operation, restaurantId: fixture.restaurantId, status: 200 });
    return body.payload;
  };
  try {
    const { tools } = await employee.listTools();
    expect(tools.map(t => t.name)).toContain('toast_read');
    expect(tools.map(t => t.name)).not.toContain('query_business');
    expect((await invoke(employee, 'employee_profile')).isError ?? false).toBe(false);
    expect((await invoke(employee, 'employee_lessons')).isError ?? false).toBe(false);
    for (const relation of ['aicafe_records.orders', 'aicafe_records.external_records']) {
      expect((await invoke(employee, 'query_business', { sql: 'select 1 from ' + relation + ' limit 1' })).isError).toBe(true);
    }
    const discovered = JSON.parse((await invoke(employee, 'toast_operations')).content[0].text);
    expect(discovered.locations).toMatchObject([{ restaurant_guid: fixture.restaurantId }]);
    expect(discovered.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ operation: 'orders/v2/ordersBulk' }),
      expect.objectContaining({ operation: 'stock/v1/inventory' }),
    ]));
    expect((await invoke(outsider, 'toast_read', { restaurantId: fixture.restaurantId, operation: 'orders/v2/ordersBulk', query: { businessDate: '20261109' } })).isError).toBe(true);
    expect(fixture.requests).toHaveLength(0);
    const a = await read('orders/v2/ordersBulk', { businessDate: '20261109', page: '1', pageSize: '60' });
    const b = await read('orders/v2/ordersBulk', { businessDate: '20261109', page: '2', pageSize: '60' });
    expect([a.length, b.length]).toEqual([60, 40]);
    const rows = [...a, ...b];
    expect(new Set(rows.map(o => o.guid)).size).toBe(100);
    expect(rows[0].openedDate).toBe('2026-11-09T16:00:00.000+0000');
    expect(rows.reduce((n, o) => n + Math.round(o.checks[0].amount * 100), 0)).toBe(52000);
    const stock = await read('stock/v1/inventory');
    expect(stock).toMatchObject([{ guid: rows.find(o => o.checks[0].selections[0].displayName === 'Oat latte').checks[0].selections[0].item.guid, status: 'OUT_OF_STOCK' }]);
    const reduced = await read('orders/v2/ordersBulk', { startDate: '2026-11-21T00:00:00.000+0000', endDate: '2026-11-22T00:00:00.000+0000', page: '1', pageSize: '100' });
    expect(reduced.length).toBe(70);
    expect(reduced.reduce((n, o) => n + Math.round(o.checks[0].amount * 100), 0)).toBe(32500);
    // Explicit evaluator continuation through the native MCP, not agent reasoning.
    // Two complete 100-row pages require a third, empty terminal page.
    const bulkRange = async (startDate, endDate, pages, expectedCents) => {
      const before = bulkArrivals.length;
      const all = [], sizes = [];
      for (let page = 1; ; page++) {
        const batch = await read('orders/v2/ordersBulk', {
          startDate, endDate, page: String(page), pageSize: '100',
        });
        sizes.push(batch.length);
        all.push(...batch);
        if (batch.length < 100) break;
        // Bound only this evaluator's synthetic scenario, never product behavior.
        expect(page).toBeLessThan(pages.length);
      }
      expect(sizes).toEqual(pages);
      expect(all.length).toBe(pages.reduce((n, size) => n + size, 0));
      expect(new Set(all.map(order => order.guid)).size).toBe(all.length);
      expect(all.reduce((n, order) => n + Math.round(order.checks[0].amount * 100), 0)).toBe(expectedCents);
      const arrivals = bulkArrivals.slice(before);
      expect(arrivals).toHaveLength(pages.length);
      for (let i = 1; i < arrivals.length; i++) {
        expect(arrivals[i] - arrivals[i - 1]).toBeGreaterThanOrEqual(4900);
      }
      return all;
    };
    const exact = await bulkRange('2026-11-09T00:00:00.000+0000',
      '2026-11-11T00:00:00.000+0000', [100, 100, 0], 104000);
    expect(new Set(exact.map(order => order.businessDate))).toEqual(new Set([20261109, 20261110]));
    expect(new Set(exact.filter(order => order.businessDate === 20261109).map(order => order.guid)))
      .toEqual(new Set(rows.map(order => order.guid)));
    const short = await bulkRange('2026-11-20T00:00:00.000+0000',
      '2026-11-22T00:00:00.000+0000', [100, 70], 84500);
    expect(new Set(short.filter(order => order.businessDate === 20261121).map(order => order.guid)))
      .toEqual(new Set(reduced.map(order => order.guid)));
    // Keep the standalone supplier negative controls; additionally bind the
    // recorded native approval transport to a separate synthetic supplier.
    await supplierModule.verifySupplierLifecycle();
    const supplier = supplierModule.createSupplierFixture();
    const get = async path => {
      const response = await supplier.fetch(supplier.origin + path);
      expect(response.status).toBe(200);
      return response.json();
    };
    const [quote] = await get('/quotes');
    const identity = { employee_id: randomUUID(), business_id: tenant };
    const sessions = new Map();
    const decisions = [];
    const mcp = { type: 'mcp', server_label: 'aicafe', connection_origin: 'service',
      transport: { type: 'http', server_url: 'https://mcp.fixture.test/employee' } };
    const vault = { vaultId: randomUUID(), credentialId: randomUUID() };
    // A recorded provider, not a new product authorization engine. Its only
    // synthetic side effect is tied to a pending native request and quote.
    const provider = new OpenAI({ apiKey: 'fixture-only', baseURL: 'https://agents.fixture.test/v1',
      maxRetries: 0, fetch: async (input, init) => {
        const req = new Request(input, init), url = new URL(req.url);
        expect(url.origin).toBe('https://agents.fixture.test');
        expect(req.headers.get('openai-beta')).toBe('agents=v1');
        if (req.method === 'POST' && url.pathname === '/v1/agents/sessions') {
          const body = await req.json();
          expect(body.metadata).toEqual(identity);
          expect(body.vault_ids).toEqual([vault.vaultId]);
          expect(body.agent.tools).toEqual(expect.arrayContaining([
            expect.objectContaining({ ...mcp, credential_id: vault.credentialId }),
          ]));
          const session = { id: randomUUID(), requestId: randomUUID(), settled: false };
          sessions.set(session.id, session);
          return Response.json({ id: session.id, status: 'idle', metadata: identity });
        }
        const match = /^\/v1\/agents\/sessions\/([^/]+)\/events$/.exec(url.pathname);
        const session = match && sessions.get(match[1]);
        if (req.method !== 'POST' || !session) return Response.json({ error: { message: 'Unknown fixture route' } }, { status: 404 });
        const { events } = await req.json();
        const event = events[0];
        if (events.length !== 1 || event.type !== 'agent.session.input.mcp_approval_request_result' ||
            event.request_id !== session.requestId || event.response?.type !== 'mcp_tool_call' ||
            session.settled || !['approve', 'deny'].includes(event.response.decision)) {
          return Response.json({ error: { message: 'No matching pending approval' } }, { status: 409 });
        }
        session.settled = true;
        decisions.push(event.response.decision);
        if (event.response.decision === 'approve') {
          const grant = supplier.ownerAuthorize(quote.id);
          const response = await supplier.fetch(supplier.origin + '/orders', { method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': session.requestId,
              'X-Fixture-Approval': grant }, body: JSON.stringify({ quoteId: quote.id }) });
          expect(response.status).toBe(201);
          // No receipt passed to the evaluator from this write response.
        }
        return new Response(null, { status: 202 });
      } });
    const agents = new ManagedAgents(provider, 'fixture-model', mcp.transport.server_url);
    const createSession = () => agents.createSession({ agentId: 'synthetic-alex', tools: [mcp],
      businessVault: vault, metadata: identity });
    const denied = await createSession(), approved = await createSession();
    const deniedRequest = sessions.get(denied.id).requestId;
    const approvedRequest = sessions.get(approved.id).requestId;
    expect(await get('/orders')).toEqual([]);
    await expect(agents.answerApproval(denied.id, approvedRequest, 'approve')).rejects.toMatchObject({ status: 409 });
    await agents.answerApproval(denied.id, deniedRequest, 'deny');
    expect(await get('/orders')).toEqual([]);
    await expect(agents.answerApproval(denied.id, deniedRequest, 'approve')).rejects.toMatchObject({ status: 409 });
    expect(await get('/orders')).toEqual([]);
    await agents.answerApproval(approved.id, approvedRequest, 'approve');
    await expect(agents.answerApproval(approved.id, approvedRequest, 'approve')).rejects.toMatchObject({ status: 409 });
    const orders = await get('/orders');
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ quoteId: quote.id, status: 'accepted', totalCents: 5400, quantityLiters: 12 });
    expect(decisions).toEqual(['deny', 'approve']);
    const lesson = { topic: 'Supplier follow-up', lesson: 'Previous investigation required rechecking availability and independent delivery confirmation. Never treat a remembered observation as current.',
      source: 'Prior synthetic investigation (historical)' };
    const saved = await invoke(employee, 'remember_lesson', { id: randomUUID(), ...lesson });
    expect(saved.isError ?? false).toBe(false);
    // Vendor fulfills asynchronously; evaluator reads the order separately.
    supplier.vendorDeliver(orders[0].id);
    const receipt = await get('/orders/' + orders[0].id);
    expect(receipt).toMatchObject({ id: orders[0].id, status: 'delivered', totalCents: 5400, quantityLiters: 12 });
    expect(receipt.receiptId).toBeTruthy();
    fixture.releaseFollowup();
    const followupSession = await createSession();
    expect(new Set([denied.id, approved.id, followupSession.id]).size).toBe(3);
    const fresh = await connect(tenant);
    try {
      const memory = await invoke(fresh, 'employee_lessons');
      expect(memory.isError ?? false).toBe(false);
      expect(JSON.parse(memory.content[0].text)).toEqual([expect.objectContaining(lesson)]);
      expect(JSON.parse((await invoke(outsider, 'employee_lessons')).content[0].text)).toEqual([]);
      const current = await read('stock/v1/inventory', {}, fresh);
      expect(current).toMatchObject([{ guid: stock[0].guid, status: 'QUANTITY', quantity: 40 }]);
      expect(stock[0].status).toBe('OUT_OF_STOCK');
      expect(JSON.stringify(memory)).not.toContain(receipt.receiptId);
      expect(lessons.size).toBe(1);
    } finally { await fresh.close(); }
    const followup = await read('orders/v2/ordersBulk', { businessDate: '20261123', page: '1', pageSize: '100' });
    expect(followup.length).toBe(100);
    expect(followup.reduce((n, o) => n + Math.round(o.checks[0].amount * 100), 0)).toBe(52000);
    // Native 429 must not return a partial/zero sales observation or retry early.
    const retryQuery = { businessDate: '20261123', page: '1', pageSize: '100' };
    const retryInput = { restaurantId: fixture.restaurantId, operation: 'orders/v2/ordersBulk', query: retryQuery };
    rateLimitNextBulk = true;
    const limited = await invoke(employee, 'toast_read', retryInput);
    expect(limited.isError).toBe(true);
    expect(cooldownWrites).toHaveLength(1);
    expect(limited.content[0].text).toContain('rate_limited');
    expect(limited.content[0].text).toContain(cooldownWrites[0]);
    const beforeCooldown = fixture.requests.length;
    const blocked = await invoke(employee, 'toast_read', retryInput);
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0].text).toContain(cooldownWrites[0]);
    expect(fixture.requests).toHaveLength(beforeCooldown);
    // Advance only the test clock past the provider's deadline; real client
    // transport and normal throttle still execute on the subsequent read.
    const realNow = Date.now.bind(Date);
    const offset = Date.parse(cooldownWrites[0]) - realNow() + 1000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    try {
      const resumed = await read('orders/v2/ordersBulk', retryQuery);
      expect(new Set(resumed.map(order => order.guid))).toEqual(new Set(followup.map(order => order.guid)));
      expect(fixture.requests).toHaveLength(beforeCooldown + 1);
    } finally { clock.mockRestore(); }
    const beforeDisconnect = fixture.requests.length;
    disconnected = true;
    expect((await invoke(employee, 'toast_read', { restaurantId: fixture.restaurantId, operation: 'orders/v2/ordersBulk', query: { businessDate: '20261123' } })).isError).toBe(true);
    expect(fixture.requests).toHaveLength(beforeDisconnect);
    // Both synthetic cafés now have a positive native vendor path. The first
    // credential is restored solely for the independent cross-location probe.
    disconnected = false;
    const ownDiscovery = JSON.parse((await invoke(outsider, 'toast_operations')).content[0].text);
    expect(ownDiscovery.locations).toMatchObject([{ restaurant_guid: second.restaurantId }]);
    const secondRead = async (operation, query) => {
      const result = await invoke(outsider, 'toast_read', { restaurantId: second.restaurantId, operation, query });
      expect(result.isError ?? false, result.content?.[0]?.text).toBe(false);
      const body = JSON.parse(result.content[0].text);
      expect(body).toMatchObject({ source: 'Live Toast API', operation, restaurantId: second.restaurantId, status: 200 });
      return body.payload;
    };
    const firstBefore = fixture.requests.length, secondBefore = second.requests.length;
    expect((await invoke(employee, 'toast_read', { restaurantId: second.restaurantId, operation: 'orders/v2/ordersBulk', query: { businessDate: '20261109' } })).isError).toBe(true);
    expect((await invoke(outsider, 'toast_read', { restaurantId: fixture.restaurantId, operation: 'orders/v2/ordersBulk', query: { businessDate: '20261109' } })).isError).toBe(true);
    expect([fixture.requests.length, second.requests.length]).toEqual([firstBefore, secondBefore]);
    const completeDay = async businessDate => {
      const first = await secondRead('orders/v2/ordersBulk', { businessDate, page: '1', pageSize: '60' });
      const terminal = await secondRead('orders/v2/ordersBulk', { businessDate, page: '2', pageSize: '60' });
      expect([first.length, terminal.length]).toEqual([60, 40]);
      const complete = [...first, ...terminal];
      expect(new Set(complete.map(order => order.guid)).size).toBe(complete.length);
      expect(complete.every(order => order.businessDate === Number(businessDate))).toBe(true);
      return complete;
    };
    const prior = await completeDay('20261109');
    const later = await completeDay('20261121');
    const selections = prior.flatMap(order => order.checks.flatMap(check => check.selections));
    const wholeItems = selections.filter(item => item.displayName === 'Whole milk latte');
    const oatItems = selections.filter(item => item.displayName === 'Oat latte');
    expect([wholeItems.length, oatItems.length]).toEqual([40, 20]);
    const substitutions = wholeItems.flatMap(item => item.modifiers ?? []);
    expect(substitutions).toHaveLength(10);
    expect(new Set(substitutions.map(modifier => modifier.guid)).size).toBe(10);
    expect(new Set(substitutions.map(modifier => modifier.item.guid)).size).toBe(1);
    expect(substitutions.every(modifier => modifier.displayName === 'Substitute oat milk' && modifier.quantity === 1)).toBe(true);
    expect(wholeItems[0].item.guid).not.toBe(oatItems[0].item.guid);
    expect(substitutions[0].item.guid).not.toBe(oatItems[0].item.guid);
    expect(JSON.stringify(selections)).not.toMatch(/recipe|fl oz|milliliters/i);
    expect(prior.every(order => !rows.some(firstOrder => firstOrder.guid === order.guid))).toBe(true);
    const priorLabor = await secondRead('labor/v1/timeEntries', { businessDate: '20261109' });
    const laterLabor = await secondRead('labor/v1/timeEntries', { businessDate: '20261121' });
    // Evaluator-only arithmetic: check amounts and worked hours, not loaded
    // payroll, contribution or a causal explanation. Never sent to employees.
    const cents = orders => orders.reduce((sum, order) => sum + Math.round(order.checks[0].amount * 100), 0);
    const hours = entries => entries.reduce((sum, entry) => sum + entry.regularHours + entry.overtimeHours, 0);
    expect([prior.length, later.length, cents(prior), cents(later), hours(priorLabor), hours(laterLabor)])
      .toEqual([100, 100, 53000, 54750, 8, 10]);
    expect(cents(later) / hours(laterLabor)).toBeLessThan(cents(prior) / hours(priorLabor));
    expect(fixture.requests).toHaveLength(firstBefore);
    // Missing worked-hours evidence must not appear as a zero-hour observation.
    const missingLabor = await invoke(outsider, 'toast_read', { restaurantId: second.restaurantId,
      operation: 'labor/v1/timeEntries', query: { businessDate: '20261110' } });
    expect(missingLabor.isError).toBe(true);
    expect(second.requests).toHaveLength(secondBefore + 7);
    expect(unexpected).toEqual([]);
  } finally { await employee.close(); await outsider.close(); }
}, 120000);
