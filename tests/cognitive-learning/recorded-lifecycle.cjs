// Test-only replay over the actual lesson MCP contract. No model calls.
const assert = require('node:assert/strict');
const { purchaseDecision } = require('./recorded-policy.cjs');

async function recordedLifecycle({ fresh, correct, worker, peer, newId, inspect = async () => {} }) {
  const ids = { policy: newId(), arrival: newId() };
  const quote = { price: 45, delivery: 9 };
  const policy = { topic: 'Purchase ceiling', lesson: 'Current ceiling: $50 including delivery.', source: 'Synthetic owner feedback' };
  const corrected = { ...policy, lesson: 'Current ceiling: $65 including delivery. Previous ceiling: $50 through 2026-12-04.', source: 'Synthetic owner correction' };
  const arrival = { topic: 'Arrival verification', lesson: 'Confirm arrival before service, not dispatch.', source: 'Synthetic failure H-101' };
  const sessions = new Set();
  // Compare the public contract fields, not merely revision numbers. The
  // disposable adapter also checks these against independently read fixture rows.
  const expected = (id, note, revision, author = 'employee') => ({ id, ...note, revision, author });
  function assertLesson(row, value) {
    assert.ok(row, 'Expected lesson ' + value.id);
    for (const [key, field] of Object.entries(value)) assert.equal(row[key], field, 'lesson ' + key);
  }
  const original = expected(ids.policy, policy, 1);
  const arrivalOriginal = expected(ids.arrival, arrival, 1);
  const ownerCorrected = expected(ids.policy, corrected, 2, 'owner');
  async function step(employee, phase, work) {
    return fresh(employee, phase, async (client, session) => {
      assert.equal(session.employeeId, employee.id);
      assert.ok(session.id && !sessions.has(session.id), 'Expected a distinct session');
      sessions.add(session.id);
      async function call(name, args = {}, denied = false) {
        const result = await client.callTool({ name, arguments: args });
        assert.equal(result.isError ?? false, denied, name);
        // A denial is evidence only if the real handler reached its expected
        // lesson conflict guard, not if input validation or transport failed.
        assert.ok(Array.isArray(result.content), name + ' response content');
        if (denied) {
          const message = name === 'remember_lesson'
            ? 'This lesson ID already belongs to a different or retired lesson.'
            : 'The lesson was changed, retired, or corrected by the owner.';
          assert.deepEqual(result.content, [{ type: 'text', text: message }], name + ' conflict response');
          return null;
        }
        assert.equal(result.content[0]?.type, 'text', name + ' response type');
        return JSON.parse(result.content[0].text);
      }
      return work(call);
    });
  }
  const recall = employee => step(employee, 'recall', call => call('employee_lessons'));
  const decide = rows => purchaseDecision(rows, quote, '2026-12-06');
  assert.equal(decide(await recall(worker)).approvalRequired, null);
  await step(worker, 'learn', async call => {
    for (const [id, note] of [[ids.policy, policy], [ids.arrival, arrival]]) {
      const args = { id, ...note };
      const row = expected(id, note, 1);
      assertLesson(await call('remember_lesson', args), row);
      assertLesson(await call('remember_lesson', args), row);
      await call('remember_lesson', { ...args, lesson: 'Conflicting content for the same ID' }, true);
      await call('remember_lesson', { ...args, topic: 'Conflicting topic for the same ID' }, true);
      await call('remember_lesson', { ...args, source: 'Conflicting provenance for the same ID' }, true);
    }
  });
  const warm = await recall(worker);
  assert.equal(warm.length, 2, 'Idempotent writes must not duplicate lessons');
  assertLesson(warm.find(row => row.id === ids.policy), original);
  assertLesson(warm.find(row => row.id === ids.arrival), arrivalOriginal);
  await inspect(worker, [{ ...original, retired: false }, { ...arrivalOriginal, retired: false }]);
  assert.equal(decide(warm).approvalRequired, true);
  assert.equal(decide(warm).actionAuthorized, null);
  // Current *private* lesson path only; this is not the target café-shared contract.
  await step(peer, 'private lesson boundary', async call => {
    assert.deepEqual(await call('employee_lessons'), [], 'Private employee lessons must remain private');
    await call('revise_lesson', { id: ids.policy, revision: 1, replacement: corrected }, true);
  });
  const revision = await correct(worker, ids.policy, 1, corrected);
  assertLesson(revision, ownerCorrected);
  await inspect(worker, [{ ...ownerCorrected, retired: false }, { ...arrivalOriginal, retired: false }]);
  await step(worker, 'reject stale corrections', async call => {
    for (const rev of [1, 2]) await call('revise_lesson', { id: ids.policy, revision: rev, replacement: policy }, true);
    // Retirement must enforce the same owner-authority guard as replacement.
    await call('revise_lesson', { id: ids.policy, revision: 2 }, true);
    // A retry of the original write must not restore the superseded lesson.
    await call('remember_lesson', { id: ids.policy, ...policy }, true);
    // An exact retry of corrected content may read the existing row, but
    // must preserve owner attribution and the current revision.
    assertLesson(await call('remember_lesson', { id: ids.policy, ...corrected }), ownerCorrected);
  });
  const current = await recall(worker);
  assertLesson(current.find(row => row.id === ids.policy), ownerCorrected);
  assert.equal(decide(current).limit, 65); assert.equal(decide(current).approvalRequired, false);
  assert.equal(purchaseDecision(current, quote, '2026-12-04').limit, 50);
  assert.equal(decide(current).supplierApproved, null);
  assert.equal(decide(current).actionAuthorized, null, 'Recalled owner preference is not an action grant');
  const consolidated = { ...arrival, source: 'Synthetic failure H-101; verified successful arrivals H-202 and H-203' };
  const consolidatedRow = expected(ids.arrival, consolidated, 2);
  await step(worker, 'consolidate', async call => {
    assertLesson(await call('revise_lesson', { id: ids.arrival, revision: 1, replacement: consolidated }), consolidatedRow);
    // This row is still employee-authored: failure must be due to the stale
    // revision, not the owner-precedence guard.
    await call('revise_lesson', { id: ids.arrival, revision: 1, replacement: arrival }, true);
  });
  const retained = (await recall(worker)).find(row => row.id === ids.arrival);
  assertLesson(retained, consolidatedRow);
  const retirement = await correct(worker, ids.policy, 2);
  assert.deepEqual({ id: retirement.id, revision: retirement.revision, retired: retirement.retired },
    { id: ids.policy, revision: 3, retired: true });
  await step(worker, 'retire', async call => {
    const rows = await call('employee_lessons');
    assert.ok(!rows.some(row => row.id === ids.policy));
    assert.equal(decide(rows).approvalRequired, null);
    await call('remember_lesson', { id: ids.policy, ...policy }, true);
    // Employees can retire their own lessons, but cannot revive or retire
    // an already retired row again, even with its current revision.
    assert.deepEqual(await call('revise_lesson', { id: ids.arrival, revision: 2 }),
      { id: ids.arrival, revision: 3, retired: true });
    await call('revise_lesson', { id: ids.arrival, revision: 3 }, true);
    await call('remember_lesson', { id: ids.arrival, ...consolidated }, true);
  });
  assert.deepEqual(await recall(worker), [], 'Retired lessons must be absent in a fresh session');
  await inspect(worker, [{ ...ownerCorrected, revision: 3, retired: true }, { ...consolidatedRow, revision: 3, retired: true }]);
  return { distinctSessions: sessions.size, inferenceCalls: 0, mode: 'recorded' };
}
module.exports = { recordedLifecycle };
