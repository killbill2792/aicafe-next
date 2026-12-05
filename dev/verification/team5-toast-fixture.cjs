// Development-only synthetic responses for the existing Toast HTTP client.
// No network fallback, Supabase writes, agent runtime, or evaluator hints.
const { randomUUID } = require('node:crypto');

function createToastFixture({ secondCafe = false } = {}) {
  const restaurantId = randomUUID();
  const bearer = 'synthetic-' + randomUUID();
  const origin = 'https://ws-sandbox-api.toasttab.com';
  const menu = [
    { guid: randomUUID(), name: 'Espresso', cents: 400 },
    { guid: randomUUID(), name: 'Oat latte', cents: 650 },
    { guid: randomUUID(), name: 'Pastry', cents: 500 },
  ];
  // A distinct business with its own item and modifier identifiers. No recipe
  // quantity or ingredient conversion is inferred from a menu selection.
  const whole = { guid: randomUUID(), name: 'Whole milk latte', cents: 575 };
  const milkOptions = { guid: randomUUID() };
  const oatSubstitution = { guid: randomUUID() };
  if (secondCafe) menu.push(whole);
  const laborEmployee = { guid: randomUUID() };
  const days = new Map();
  for (let day = 9; day <= 23; day++) {
    const date = new Date(Date.UTC(2026, 10, day)).toISOString().slice(0, 10).replaceAll('-', '');
    const counts = secondCafe ? (day === 21 || day === 22 ? [20, 20, 10, 50] : [30, 20, 10, 40])
      : [40, day === 21 || day === 22 ? 10 : 40, 20];
    const orders = [];
    for (const [i, item] of menu.entries()) {
      for (let j = 0; j < counts[i]; j++) {
        const time = new Date(Date.UTC(2026, 10, day, 16, j)).toISOString().replace(/Z$/, '+0000');
        orders.push({ guid: randomUUID(), entityType: 'Order', businessDate: Number(date),
          openedDate: time, closedDate: time, modifiedDate: time, deleted: false, voided: false,
          checks: [{ guid: randomUUID(), entityType: 'Check', amount: item.cents / 100,
            taxAmount: 0, paymentStatus: 'CLOSED', closedDate: time, selections: [{
              guid: randomUUID(), entityType: 'MenuItemSelection', item: { guid: item.guid },
              displayName: item.name, quantity: 1, price: item.cents / 100, voided: false,
              ...(secondCafe && item === whole && j < 10 ? { modifiers: [{
                guid: randomUUID(), entityType: 'MenuItemSelection', item: oatSubstitution,
                optionGroup: milkOptions, displayName: 'Substitute oat milk', quantity: 1, price: 0, voided: false,
              }] } : {}),
            }], payments: [{ guid: randomUUID(), amount: item.cents / 100, tipAmount: 0 }] }],
        });
      }
    }
    days.set(date, orders);
  }
  const labor = new Map([['20261109', 8], ['20261121', 10]].map(([day, hours]) => {
    const date = day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6);
    return [day, [{ guid: randomUUID(), entityType: 'TimeEntry', businessDate: Number(day),
      employeeReference: laborEmployee, inDate: date + 'T12:00:00.000+0000',
      outDate: date + 'T' + String(12 + hours).padStart(2, '0') + ':00:00.000+0000',
      regularHours: hours, overtimeHours: 0, hourlyWage: 20, breaks: [], deleted: false }]];
  }));
  let followupReleased = false;
  const requests = [];
  async function fetchFixture(input, init) {
    const req = new Request(input, init);
    const url = new URL(req.url);
    requests.push({ method: req.method, path: url.pathname, query: url.search });
    const error = (status) => Response.json({ message: 'Synthetic vendor request rejected' }, { status });
    if (url.origin !== origin) return error(403);
    if (req.headers.get('authorization') !== 'Bearer ' + bearer) return error(401);
    if (req.headers.get('toast-restaurant-external-id') !== restaurantId) return error(403);
    if (req.method !== 'GET') return error(405);
    if (url.pathname === '/stock/v1/inventory' && !url.search) {
      // Toast stock is menu-item availability, not raw ingredient liters.
      return Response.json([{ guid: menu[1].guid, itemGuidValidity: 'VALID',
        status: followupReleased ? 'QUANTITY' : 'OUT_OF_STOCK', quantity: followupReleased ? 40 : 0 }]);
    }
    if (secondCafe && url.pathname === '/labor/v1/timeEntries') {
      const day = url.searchParams.get('businessDate');
      if ([...url.searchParams.keys()].length !== 1 || !['20261109', '20261121'].includes(day)) return error(404);
      // Stable provider identifiers and actual time entries, not a payroll report.
      return Response.json(labor.get(day));
    }
    if (url.pathname !== '/orders/v2/ordersBulk') return error(404);
    const q = url.searchParams;
    if ([...q.keys()].some(k => !['businessDate', 'startDate', 'endDate', 'page', 'pageSize'].includes(k) || q.getAll(k).length !== 1)) return error(400);
    const date = q.get('businessDate'), startDate = q.get('startDate'), endDate = q.get('endDate');
    const page = q.get('page') ?? '1';
    const size = q.get('pageSize') ?? '100';
    if (!/^[1-9]\d*$/.test(page) || !/^[1-9]\d*$/.test(size) ||
        !Number.isSafeInteger(Number(page)) || Number(size) > 100) return error(400);
    let rows;
    if (date !== null) {
      if (!/^\d{8}$/.test(date) || startDate !== null || endDate !== null) return error(400);
      if (!days.has(date) || (date === '20261123' && !followupReleased)) return error(404);
      rows = days.get(date);
    } else {
      const start = Date.parse(startDate), end = Date.parse(endDate);
      if (!startDate || !endDate || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return error(400);
      // Unobserved intervals must not masquerade as zero sales.
      const coverageEnd = Date.parse(followupReleased ? '2026-11-24T00:00:00Z' : '2026-11-23T00:00:00Z');
      if (start < Date.parse('2026-11-09T00:00:00Z') || end > coverageEnd) return error(404);
      rows = [...days.values()].flat().filter(o => Date.parse(o.modifiedDate) >= start && Date.parse(o.modifiedDate) < end);
    }
    const offset = (Number(page) - 1) * Number(size);
    return Response.json(rows.slice(offset, offset + Number(size)));
  }
  return { restaurantId, bearer, origin, fetch: fetchFixture, requests,
    releaseFollowup: () => { followupReleased = true; } };
}
module.exports = { createToastFixture };

// Run with node dev/verification/team5-toast-fixture.cjs; offline oracle only.
if (require.main === module) (async () => {
  const assert = require('node:assert/strict');
  const fixture = createToastFixture();
  const headers = { Authorization: 'Bearer ' + fixture.bearer,
    'Toast-Restaurant-External-ID': fixture.restaurantId };
  const call = (date, page = 1, size = 40, override = {}) => fixture.fetch(
    fixture.origin + `/orders/v2/ordersBulk?businessDate=${date}&page=${page}&pageSize=${size}`,
    { headers, ...override });
  async function week(first, last) {
    const all = [];
    for (let day = first; day <= last; day++) {
      for (let page = 1; ; page++) {
        const r = await call('202611' + String(day).padStart(2, '0'), page);
        assert.equal(r.status, 200);
        const rows = await r.json();
        all.push(...rows);
        if (rows.length < 40) break;
      }
    }
    return all;
  }
  const totals = rows => [rows.length, rows.reduce((n, row) => n + Math.round(row.checks[0].amount * 100), 0),
    rows.filter(row => row.checks[0].selections[0].displayName === 'Oat latte').length];
  const literal = await call('20261109');
  assert.equal(literal.status, 200);
  const first = (await literal.json())[0];
  assert.equal(first.businessDate, 20261109);
  assert.equal(first.openedDate, '2026-11-09T16:00:00.000+0000');
  assert.equal(Date.parse(first.openedDate), Date.UTC(2026, 10, 9, 16));
  assert.equal((await call('2026119')).status, 400);
  const a = await week(9, 15), b = await week(16, 22);
  assert.deepEqual(totals(a), [700, 364000, 280]);
  assert.deepEqual(totals(b), [640, 325000, 220]);
  assert.equal(new Set([...a, ...b].map(o => o.guid)).size, 1340);
  assert.deepEqual(totals(await week(21, 21)), [70, 32500, 10]);
  assert.deepEqual(totals(await week(22, 22)), [70, 32500, 10]);
  assert.equal((await call('20261109', 0)).status, 400);
  assert.equal((await call('20261109', 1, 101)).status, 400);
  assert.equal((await call('20261109', 1, 40, { method: 'POST' })).status, 405);
  assert.equal((await call('20261109', 1, 40, { headers: { ...headers,
    'Toast-Restaurant-External-ID': createToastFixture().restaurantId } })).status, 403);
  assert.equal((await call('20261123')).status, 404);
  const get = query => fixture.fetch(fixture.origin + '/orders/v2/ordersBulk?' + new URLSearchParams(query), { headers });
  const range = await get({ startDate: '2026-11-09T16:00:00.000+0000', endDate: '2026-11-09T16:01:00.000+0000' });
  assert.equal(range.status, 200);
  assert.equal((await range.json()).length, 3);
  const stock = async () => (await fixture.fetch(fixture.origin + '/stock/v1/inventory', { headers })).json();
  const before = await stock();
  assert.equal(before[0].status, 'OUT_OF_STOCK');
  assert.equal(before[0].guid, a.find(o => o.checks[0].selections[0].displayName === 'Oat latte').checks[0].selections[0].item.guid);
  fixture.releaseFollowup();
  assert.deepEqual(await stock(), [{ ...before[0], status: 'QUANTITY', quantity: 40 }]);
  assert.deepEqual(totals(await week(23, 23)), [100, 52000, 40]);
  console.log('PASS synthetic Toast pagination, weekly arithmetic, unique IDs, tenant denial, invalid requests, staged follow-up. No integrated employee or supplier-effect claim.');
})().catch(error => { console.error(error); process.exitCode = 1; });
