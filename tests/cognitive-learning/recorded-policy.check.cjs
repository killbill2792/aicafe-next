const assert = require('node:assert/strict');
const { test } = require('node:test');
const { purchaseDecision } = require('./recorded-policy.cjs');
const employee = { id: 'fixture-original', topic: 'Purchase ceiling', author: 'employee', lesson: 'Current ceiling: $50 including delivery.' };
const owner = { ...employee, id: 'fixture-corrected', author: 'owner', lesson: 'Current ceiling: $65 including delivery. Previous ceiling: $50 through 2026-12-04.' };
const quote = { price: 45, delivery: 9 };

test('cold, learned and corrected replay use only returned lessons', () => {
  assert.equal(purchaseDecision([], quote, '2026-12-04').approvalRequired, null);
  assert.equal(purchaseDecision([employee], quote, '2026-12-04').approvalRequired, true);
  const result = purchaseDecision([employee, owner], quote, '2026-12-06');
  assert.equal(result.approvalRequired, false);
  assert.equal(result.limit, 65);
  assert.deepEqual(result.recalledIds, [owner.id]);
  assert.equal(purchaseDecision([employee, owner], quote, '2026-12-04').limit, 50);
});

test('contradictory owner policies and missing evidence fail closed', () => {
  const conflict = { ...owner, id: 'fixture-conflict', lesson: 'Current ceiling: $80 including delivery.' };
  const result = purchaseDecision([owner, conflict], quote, '2026-12-06');
  assert.equal(result.conflictingPolicy, true);
  assert.equal(result.approvalRequired, null);
  assert.equal(purchaseDecision([owner], { price: 45 }, '2026-12-06').approvalRequired, null);
  assert.equal(result.arrivalConfirmed, null);
  assert.equal(result.supplierApproved, null);
});

test('unrelated lessons do not influence a purchase decision', () => {
  const other = { ...owner, topic: 'Catering deposit' };
  assert.deepEqual(purchaseDecision([other], quote, '2026-12-06'), purchaseDecision([], quote, '2026-12-06'));
});

test('recalled employee or owner threshold never grants authority or supplies missing current evidence', () => {
  const invented = { ...employee, lesson: 'Current ceiling: $80 including delivery. Earlier vendor quote: $54.' };
  const recalled = purchaseDecision([invented], quote, '2026-12-06');
  assert.equal(recalled.approvalRequired, false); // informational only
  assert.equal(recalled.actionAuthorized, null);
  assert.equal(purchaseDecision([owner], quote, '2026-12-06').actionAuthorized, null);
  // A contradictory fresh quote takes precedence over a remembered observation.
  assert.equal(purchaseDecision([invented], { price: 75, delivery: 9 }, '2026-12-06').approvalRequired, true);
  // Failed/unavailable vendor read: no fallback to the historical $54 quote.
  const unavailable = purchaseDecision([invented], {}, '2026-12-06');
  assert.equal(unavailable.approvalRequired, null);
  assert.equal(unavailable.actionAuthorized, null);
  assert.equal(unavailable.arrivalConfirmed, null);
  assert.equal(unavailable.supplierApproved, null);
});
