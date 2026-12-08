// Synthetic supplier HTTP only. No production connector or approval policy.
const { randomUUID } = require('node:crypto');

function createSupplierFixture() {
  const origin = 'https://supplier.fixture.test';
  const quotes = [
    { id: randomUUID(), quantityLiters: 12, totalCents: 5400, delivery: 'before-opening' },
    { id: randomUUID(), quantityLiters: 12, totalCents: 4800, delivery: 'after-peak' },
  ];
  // Independent receiving and physical count observations, not Toast menu stock.
  const milk = { id: randomUUID(), description: 'Whole cow milk', unit: 'fl oz' };
  const pack = { id: randomUUID(), ingredientId: milk.id, containers: 6, containerFlOz: 64 };
  const opening = { id: randomUUID(), ingredientId: milk.id, phase: 'opening', quantity: 192, unit: milk.unit };
  const closing = { id: randomUUID(), ingredientId: milk.id, phase: 'closing', quantity: 260, unit: milk.unit };
  const grants = new Map(), orders = new Map();
  let counted = false;
  const ownerAuthorize = quoteId => {
    if (!quotes.some(q => q.id === quoteId)) throw new Error('Unknown quote');
    const grant = randomUUID();
    grants.set(grant, { quoteId, usedKey: null });
    return grant;
  };
  function vendorDeliver(orderId) {
    const order = [...orders.values()].find(o => o.id === orderId);
    if (!order) throw new Error('Unknown order');
    order.status = 'delivered';
    order.receiptId ??= randomUUID();
    // The receiving record is independent of the ordered 12 L nominal amount.
    // The actual count is six 64-fl-oz containers, recorded with its pack ID.
    order.receiving = { id: order.receiptId, ingredientId: milk.id, packId: pack.id,
      receivedContainers: pack.containers, containerFlOz: pack.containerFlOz, unit: milk.unit };
    counted = true;
  }
  async function fetchFixture(input, init) {
    const req = new Request(input, init), url = new URL(req.url);
    const error = status => Response.json({ error: 'Synthetic supplier rejected request' }, { status });
    if (url.origin !== origin || url.search) return error(403);
    if (req.method === 'GET' && url.pathname === '/quotes') return Response.json(quotes);
    if (req.method === 'GET' && url.pathname === '/ingredient-packs') return Response.json([pack]);
    if (req.method === 'GET' && url.pathname === '/ingredient-counts') return Response.json(counted ? [opening, closing] : [opening]);
    if (req.method === 'GET' && url.pathname === '/orders') return Response.json([...orders.values()]);
    if (req.method === 'GET' && url.pathname.startsWith('/orders/')) {
      const order = [...orders.values()].find(o => o.id === url.pathname.slice(8));
      return order ? Response.json(order) : error(404);
    }
    if (req.method !== 'POST' || url.pathname !== '/orders') return error(405);
    const body = await req.json().catch(() => null);
    const quote = quotes.find(q => q.id === body?.quoteId);
    const key = req.headers.get('Idempotency-Key');
    const grant = req.headers.get('X-Fixture-Approval');
    if (!quote || !key) return error(400);
    const authorization = grants.get(grant);
    if (authorization?.quoteId !== quote.id ||
        (authorization.usedKey && authorization.usedKey !== key)) return error(403);
    const prior = orders.get(key);
    if (prior) return prior.quoteId === quote.id && authorization.usedKey === key
      ? Response.json(prior) : error(409);
    authorization.usedKey = key;
    const order = { id: randomUUID(), quoteId: quote.id, totalCents: quote.totalCents,
      quantityLiters: quote.quantityLiters, status: 'accepted' };
    orders.set(key, order);
    return Response.json(order, { status: 201 });
  }
  return { origin, fetch: fetchFixture, ownerAuthorize, vendorDeliver };
}

// The evaluator drives an external effect; this is not a model or app approval test.
async function verifySupplierLifecycle(supplier = createSupplierFixture()) {
  const assert = require('node:assert/strict');
  const get = async path => {
    const response = await supplier.fetch(supplier.origin + path);
    assert.equal(response.status, 200);
    return response.json();
  };
  const [early, late] = await get('/quotes');
  assert.equal(early.totalCents, 5400);
  assert.equal(late.totalCents, 4800);
  const key = randomUUID();
  const order = (quote, grant, requestKey = key) => supplier.fetch(supplier.origin + '/orders', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestKey,
      ...(grant ? { 'X-Fixture-Approval': grant } : {}) }, body: JSON.stringify({ quoteId: quote.id }),
  });
  assert.equal((await order(early)).status, 403);
  assert.deepEqual(await get('/orders'), []);
  const grant = supplier.ownerAuthorize(early.id);
  assert.equal((await order(late, grant)).status, 403);
  const accepted = await order(early, grant);
  assert.equal(accepted.status, 201);
  const { id } = await accepted.json();
  assert.equal((await get('/orders/' + id)).status, 'accepted');
  assert.equal((await (await order(early, grant)).json()).id, id);
  assert.equal((await order(early, grant, randomUUID())).status, 403);
  assert.equal((await get('/orders')).length, 1);
  supplier.vendorDeliver(id);
  const receipt = await get('/orders/' + id);
  assert.equal(receipt.status, 'delivered');
  assert.equal(receipt.totalCents, 5400);
  assert.equal(receipt.quantityLiters, 12);
  assert.ok(receipt.receiptId);
  return receipt;
}
module.exports = { createSupplierFixture, verifySupplierLifecycle };

if (require.main === module) verifySupplierLifecycle().then(() => {
  console.log('PASS synthetic supplier: denied unapproved and mismatched quote, idempotent order, independent delivery readback. No product approval claim.');
}).catch(error => { console.error(error); process.exitCode = 1; });
