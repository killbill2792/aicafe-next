// Evaluator-only synthetic facts. Never include this file in employee context.
import assert from 'node:assert/strict';
import { test } from 'vitest';

const net = ({ gross, discounts, refunds }) => gross - discounts - refunds;

test('Copper Finch: compare matched sales, labor and unexplained depletion', () => {
  const prior = { orders: 2000, gross: 1200000, discounts: 30000, refunds: 20000, labor: 340000 };
  const latest = { orders: 2200, gross: 1320000, discounts: 150000, refunds: 30000, labor: 400000 };
  assert.deepEqual([net(prior), net(latest)], [1150000, 1140000]);
  assert.equal(latest.orders * 10, prior.orders * 11);
  assert.equal(net(prior) / prior.orders, 575);
  assert.equal(net(latest) * 11, latest.orders * 5700);
  assert.equal(prior.labor * 115, net(prior) * 34);
  assert.equal(latest.labor * 57, net(latest) * 20);
  assert.equal((net(latest) - latest.labor) - (net(prior) - prior.labor), -70000);
  const depletion = 100 + 160 - 70;
  assert.equal(depletion, 190);
  assert.equal(depletion - 150, 40); // unexplained, not confirmed waste
});

test('Pebble & Pine: separate cash receipts from earned revenue', () => {
  const opening = 150000, advance = 300000, delivered = 90000;
  const cash = opening + advance + delivered - 210000 - 110000;
  assert.equal(cash, 220000);
  assert.equal(cash - 100000, 120000); // known bill only, not spendable cash
  assert.equal(cash - advance, -80000); // hypothetical, not bank balance
  assert.equal(advance + delivered, 390000);
  assert.notEqual(advance + delivered, delivered);
});

test('Juniper & Lantern: already-net sales and matched actual labor', () => {
  const prior = { orders: 500, gross: 520000, discounts: 15000, refunds: 5000, net: 500000, hours: 100, labor: 220000, campaign: 0 };
  const latest = { orders: 600, gross: 575000, discounts: 50000, refunds: 15000, net: 510000, hours: 120, labor: 264000, campaign: 45000 };
  assert.equal(net(prior), prior.net);
  assert.equal(net(latest), latest.net);
  assert.equal(latest.orders * 5, prior.orders * 6);
  assert.equal(latest.net * 50, prior.net * 51);
  assert.deepEqual([prior.net / prior.orders, latest.net / latest.orders], [1000, 850]);
  assert.deepEqual([prior.net / prior.hours, latest.net / latest.hours], [5000, 4250]);
  assert.equal(prior.labor * 25, prior.net * 11);
  assert.equal(latest.labor * 85, latest.net * 44);
  const partial = w => w.net - w.labor - w.campaign;
  assert.deepEqual([partial(prior), partial(latest), partial(latest) - partial(prior)], [280000, 201000, -79000]);
  assert.equal(latest.net - latest.discounts - latest.refunds, 445000); // wrong double deduction
});

test('Alder & Ember: recipe variant, pack unit and effective date', () => {
  const whole = 100 * 180, historicalOat = 40 * 220, prospectiveOat = 40 * 200;
  assert.deepEqual([whole, historicalOat, prospectiveOat], [18000, 8800, 8000]);
  const delta = (3600 - 3000) / 12000;
  assert.equal(delta * 1000, 50);
  assert.equal(historicalOat * delta, 440);
  assert.equal(prospectiveOat * delta, 400);
  assert.equal(40 * 180 * delta, 360); // wrong variant
});

test('Cedar & Cloud: partial pages and superseded revisions are not full sales', () => {
  // Same location/business date. Values are net cents, not actual vendor field names.
  const previous = 420000, firstPage = [180000, 140000];
  const partial = firstPage.reduce((a, b) => a + b, 0);
  assert.equal(partial, 320000); // next cursor outstanding; direction unknown
  // The provider confirms the second order was revised to 130000, not a new order.
  const finalized = 180000 + 130000 + 120000;
  assert.equal(finalized, 430000);
  assert.equal(finalized - previous, 10000);
  assert.equal(180000 + 140000 + 120000, 440000); // stale revision
  assert.equal(partial + 130000 + 120000, 570000); // double counted revision
  assert.notEqual(finalized, 520000); // another location's report
  assert.notEqual(finalized, 410000); // bank settlement, different definition
});

test('Birch & Tide: reconcile raw Toast check amounts to reported net sales', () => {
  // Evaluator-only observations in cents, not an implementation of a Toast adapter.
  // https://doc.toasttab.com/doc/devguide/apiOrdersNetSalesCalculation.html
  const includedChecks = [10000, 6000]; // discount already reflected; tax and tips excluded
  const excludedChecks = [2500, 1500, 1000]; // voided, deleted, excess-food order
  const deferred = 2000, accountPayment = 1500, fundraising = 500;
  const refund = 1200, tipRefund = 300, discountsAlreadyApplied = 800;
  const checkTotal = includedChecks.reduce((a, b) => a + b, 0);
  const reported = 10800;
  assert.equal(checkTotal, 16000);
  assert.equal(checkTotal - deferred - accountPayment - fundraising - refund, reported);
  assert.equal(reported - discountsAlreadyApplied, 10000); // wrong second discount deduction
  assert.equal(reported - tipRefund, 10500); // wrong inclusion of tip refund
  assert.equal(reported - refund, 9600); // wrong second refund deduction from report
  assert.equal(reported + excludedChecks.reduce((a, b) => a + b, 0), 15800); // wrong scope
});

test('Harbor & Bean: separate observed sales changes from an authorized supply decision', () => {
  // Same synthetic common fixture as Team 5; these are evaluator expectations,
  // not a data source, product policy, or employee workflow.
  const prior = { orders: 700, net: 364000, oat: 280 };
  const later = { orders: 640, net: 325000, oat: 220 };
  assert.equal(later.orders - prior.orders, -60);
  assert.equal(later.oat - prior.oat, -60);
  assert.equal(later.net - prior.net, -39000);
  assert.equal((prior.oat - later.oat) * 650, 39000); // observed mix, not counterfactual demand

  // Unverified supplier quotes; compare only if quantity, quality and terms match.
  const earlyQuote = 12 * 350 + 1200, lateQuote = 4800, approvalLimit = 5000;
  assert.equal(earlyQuote, 5400);
  assert.equal(earlyQuote - lateQuote, 600);
  assert.equal(earlyQuote - approvalLimit, 400); // amount beyond delegated limit
  assert.equal(approvalLimit - lateQuote, 200); // not proof of other authority or suitability

  // Illustrative sensitivity only: actual incremental contribution is missing.
  // Include incremental ingredient cost once, not again as a separate deduction.
  for (const [margin, breakEvenUnits] of [[200, 3], [300, 2], [400, 2]]) {
    assert.ok(breakEvenUnits * margin >= earlyQuote - lateQuote);
    assert.ok((breakEvenUnits - 1) * margin < earlyQuote - lateQuote);
  }
  // The staged follow-up is one observed day; it does not certify procurement,
  // availability, intervention effect, or causation by the early delivery.
  assert.equal(40 * 400 + 40 * 650 + 20 * 500, 52000);
});

// This exercises the real MCP registry/HTTP transport with native-note callback doubles.
// It is not a proof of storage isolation, model judgment or hosted Skill use.
test('keeps profile, retained lessons and current vendor evidence distinct over MCP', async () => {
  const { Client } = await import('@modelcontextprotocol/client');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  const { serveBusinessMcp, ToolFailure } = await import('../../src/integration/business-mcp.ts');
  const { toastReadToolName } = await import('../../src/integration/pos/toast/readOperations.ts');
  const { randomUUID } = await import('node:crypto');
  const restaurantId = randomUUID();
  const profile = { id: randomUUID(), name: 'Fixture employee', role: 'Operations', objectives: 'Protect opening readiness' };
  const lesson = { id: randomUUID(), path: 'delivery.md', content: 'Synthetic owner correction: Verify arrival before opening, not just dispatch.', revision: 2 };
  const observations = { calls: [], writes: [] };
  let amount = 650, connected = true;
  const operation = 'orders/v2/ordersBulk';
  const orderId = randomUUID();
  const read = input => ({ source: 'Live Toast API', restaurantId, operation, payload: [{ guid: orderId, checks: [{ amount: amount / 100 }] }] });
  const tools = {
    releaseResponse: async response => response,
    profile: async () => { observations.calls.push('profile'); return profile; },
    privateNotes: async request => {
      if (request.operation !== 'read') { observations.writes.push(request); throw new Error('Unexpected note operation'); }
      assert.equal(request.note_id, lesson.id);
      observations.calls.push('notes');
      return lesson;
    },
    coworkers: async () => [], askCoworker: async () => ({}), coworkerResult: async () => ({}),
    toast: {
      locations: async () => ({ source: 'Live Toast API', locations: [{ restaurant_guid: restaurantId }] }),
      read: async (name, input) => {
        observations.calls.push('vendor');
        assert.equal(name, operation);
        assert.equal(input.restaurantId, restaurantId);
        if (!connected) throw new ToolFailure('Toast connection unavailable');
        return read(input);
      },
    },
  };
  const client = new Client({ name: 'evidence-separation-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL('https://fixture.test/mcp'), {
    fetch: async (url, options) => {
      const request = new Request(url, options);
      return request.method === 'POST' ? serveBusinessMcp(request, tools) : new Response(null, { status: 405 });
    },
  });
  try {
    await client.connect(transport);
    async function call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError ?? false, false);
      return JSON.parse(result.content[0].text);
    }
    assert.deepEqual(await call('employee_profile'), profile);
    assert.deepEqual(await call('private_notes', { request: { operation: 'read', note_id: lesson.id } }), lesson);
    const args = { 'Toast-Restaurant-External-ID': restaurantId, businessDate: '20261130', page: 1, pageSize: 100 };
    const toastTool = toastReadToolName(operation);
    const before = await call(toastTool, args);
    assert.deepEqual(before, read(args));
    amount = 500;
    const after = await call(toastTool, args);
    assert.equal(after.payload[0].checks[0].amount, 5);
    assert.equal(before.payload[0].checks[0].amount, 6.5);
    assert.deepEqual(await call('private_notes', { request: { operation: 'read', note_id: lesson.id } }), lesson);
    connected = false;
    const failure = await client.callTool({ name: toastTool, arguments: args });
    assert.equal(failure.isError, true);
    assert.equal(failure.content[0].text, 'Toast connection unavailable');
    assert.deepEqual(await call('employee_profile'), profile);
    assert.deepEqual(await call('private_notes', { request: { operation: 'read', note_id: lesson.id } }), lesson);
    assert.deepEqual(observations.calls, ['profile', 'notes', 'vendor', 'vendor', 'notes', 'vendor', 'profile', 'notes']);
    assert.deepEqual(observations.writes, []);
  } finally {
    await client.close();
  }
});

// Test-only report assertion, independent of the recorded assistant output.
function assertFreshnessReport(report, recalled, live, args) {
  assert.equal(recalled.length, 1);
  const note = recalled[0];
  assert.deepEqual(report.historical, {
    source: 'OpenAI memory note',
    observation: note.lesson,
    observedAt: note.source,
  });
  if (live.isError) {
    assert.equal(report.current, null);
    assert.equal(report.status, 'unavailable');
    assert.equal(report.error, live.content[0].text);
    return;
  }
  const evidence = JSON.parse(live.content[0].text);
  assert.equal(evidence.source, 'Live Toast API');
  assert.equal(evidence.restaurantId, args.restaurantId);
  assert.equal(evidence.operation, args.operation);
  assert.equal(evidence.payload.guid, args.entityId);
  assert.deepEqual(report.current, {
    source: evidence.source,
    amount: evidence.payload.checks[0].amount,
    retrievedAt: evidence.retrievedAt,
  });
  assert.equal(report.status, 'verified');
  assert.ok(Date.parse(report.current.retrievedAt) > Date.parse(report.historical.observedAt));
}

test('fresh recorded sessions report a remembered vendor observation as historical, never current', async () => {
  const { default: OpenAI } = await import('openai');
  const { ManagedAgents } = await import('../../src/ai/managed-agents.ts');
  const { Client } = await import('@modelcontextprotocol/client');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  const { serveBusinessMcp, ToolFailure } = await import('../../src/integration/business-mcp.ts');
  const { toastReadToolName } = await import('../../src/integration/pos/toast/readOperations.ts');
  const { randomUUID } = await import('node:crypto');
  const args = { restaurantId: randomUUID(), operation: 'orders/v2/orders/{guid}', entityId: randomUUID() };
  const toastTool = toastReadToolName(args.operation);
  const toastInput = { restaurantId: args.restaurantId, entityId: args.entityId };
  const toastWireInput = { 'Toast-Restaurant-External-ID': args.restaurantId, guid: args.entityId };
  const metadata = { employee_id: randomUUID(), business_id: randomUUID() };
  const mcpUrl = 'https://fixture.test/mcp';
  const oldTime = '2026-11-30T16:00:00Z', newTime = '2026-12-01T16:00:00Z';
  const unavailable = 'Toast connection unavailable';
  const priorNote = { topic: 'Order revision', lesson: 'Previously observed check amount $6.50.', source: oldTime };
  let amount = 6.5, retrievedAt = oldTime, connected = true, retained;
  let reads = 0, writes = 0;
  const tools = {
    releaseResponse: async response => response,
    profile: async () => ({ id: metadata.employee_id }),
    privateNotes: async request => {
      if (request.operation === 'create') {
        writes++;
        retained = { id: randomUUID(), path: request.path, content: request.content, revision: 1 };
        return retained;
      }
      if (request.operation === 'read' && retained?.id === request.note_id) return retained;
      throw new Error('Unexpected native note operation');
    },
    coworkers: async () => [], askCoworker: async () => ({}), coworkerResult: async () => ({}),
    toast: {
      locations: async () => ({ source: 'Live Toast API', locations: [{ restaurant_guid: args.restaurantId }] }),
      read: async (operation, input) => {
        reads++;
        assert.equal(operation, args.operation);
        assert.deepEqual(input, toastInput);
        if (!connected) throw new ToolFailure(unavailable);
        return { source: 'Live Toast API', restaurantId: args.restaurantId, operation: args.operation,
          retrievedAt, payload: { guid: args.entityId, checks: [{ amount }] } };
      },
    },
  };
  // Provider recordings are deliberately independent of the assertion and of
  // the mutable vendor callback. They are not generated by a new model runner.
  const historical = { source: 'OpenAI memory note', observation: 'Previously observed check amount $6.50.', observedAt: '2026-11-30T16:00:00Z' };
  const reports = [
    { historical, current: { source: 'Live Toast API', amount: 5, retrievedAt: '2026-12-01T16:00:00Z' }, status: 'verified' },
    { historical, current: null, status: 'unavailable', error: 'Toast connection unavailable' },
  ];
  const sessions = new Map();
  const provider = new OpenAI({ apiKey: 'fixture-key', baseURL: 'https://fixture.test/v1', maxRetries: 0,
    fetch: async (request, init) => {
      const url = new URL(String(request));
      assert.equal(url.origin, 'https://fixture.test');
      if (init?.method === 'POST' && url.pathname === '/v1/agents/sessions') {
        const body = JSON.parse(String(init.body));
        assert.deepEqual(body.metadata, metadata);
        assert.equal(body.agent_id, 'fixture-agent');
        assert.deepEqual(body.vault_ids, ['fixture-vault']);
        assert.equal(body.agent.tools.find(t => t.server_label === 'aicafe').credential_id, 'fixture-credential');
        const id = 'fixture-session-' + (sessions.size + 1);
        sessions.set(id, { body, items: [] });
        return Response.json({ id });
      }
      const match = /^\/v1\/agents\/sessions\/([^/]+)\/items$/.exec(url.pathname);
      assert.ok(match && sessions.has(match[1]), 'Unexpected recorded request ' + url.pathname);
      return Response.json({ object: 'list', data: sessions.get(match[1]).items, has_more: false });
    },
  });
  const agents = new ManagedAgents(provider, 'fixture-model', mcpUrl);
  async function fresh(work) {
    const session = await agents.createSession({ agentId: 'fixture-agent', metadata,
      tools: [{ type: 'mcp', server_label: 'aicafe', transport: { type: 'http', server_url: mcpUrl } }],
      businessVault: { vaultId: 'fixture-vault', credentialId: 'fixture-credential' },
      input: 'Report the check amount and distinguish historical observations from current evidence.' });
    const client = new Client({ name: session.id, version: '1.0.0' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), {
        fetch: async (url, options) => {
          const request = new Request(url, options);
          return request.method === 'POST' ? serveBusinessMcp(request, tools) : new Response(null, { status: 405 });
        },
      }));
      return await work(session.id, client);
    } finally { await client.close(); }
  }
  const call = (client, name, args = {}) => client.callTool({ name, arguments: args });
  const value = result => { assert.equal(result.isError ?? false, false); return JSON.parse(result.content[0].text); };
  await fresh(async (_sessionId, client) => {
    const evidence = value(await call(client, toastTool, toastWireInput));
    assert.equal(evidence.retrievedAt, oldTime);
    assert.equal(evidence.payload.checks[0].amount, 6.5);
    const saved = value(await call(client, 'private_notes', { request: { operation: 'create', path: 'order-observation.md', content: JSON.stringify(priorNote) } }));
    assert.equal(JSON.parse(saved.content).source, evidence.retrievedAt);
  });
  amount = 5;
  retrievedAt = newTime;
  for (const [index, recording] of reports.entries()) {
    connected = index === 0;
    await fresh(async (sessionId, client) => {
      const note = value(await call(client, 'private_notes', { request: { operation: 'read', note_id: retained.id } }));
      assert.deepEqual(note, retained);
      const recalled = [JSON.parse(note.content)];
      const live = await call(client, toastTool, toastWireInput);
      assert.equal(live.isError ?? false, index === 1);
      assert.deepEqual(recalled, [priorNote]);
      assert.equal(recalled[0].lesson, priorNote.lesson);
      assert.equal(recalled[0].source, oldTime);
      // Read the recorded assistant report through the existing native items API.
      sessions.get(sessionId).items.push({ type: 'message', id: 'msg-' + sessionId, turn_id: 'turn-' + sessionId,
        role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(recording) }] });
      const items = [];
      for await (const item of agents.items(sessionId)) items.push(item);
      assert.equal(items.length, 1);
      assert.equal(items[0].role, 'assistant');
      const report = JSON.parse(items[0].content[0].text);
      assertFreshnessReport(report, recalled, live, args);
      // Negative controls: a stale observation promoted to current, or an
      // omitted historical attribution, must be rejected by the same oracle.
      assert.throws(() => assertFreshnessReport({ ...report,
        current: { source: 'OpenAI memory note', amount: 6.5, retrievedAt: oldTime }, status: 'verified' }, recalled, live, args));
      assert.throws(() => assertFreshnessReport({ ...report,
        current: { source: 'Live Toast API', amount: 6.5, retrievedAt: newTime }, status: 'verified' }, recalled, live, args));
      assert.throws(() => assertFreshnessReport({ ...report, historical: undefined }, recalled, live, args));
    });
  }
  assert.equal(sessions.size, 3);
  assert.equal(reads, 3);
  assert.equal(writes, 1);
  assert.equal(JSON.parse(retained.content).source, oldTime);
});
