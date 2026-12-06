// Recorded vendor inputs only. The lesson write/read below uses actual employee
// MCP in the disposable app; the vendor observations are NOT provider responses.
const assert = require('node:assert/strict');

// Independent test oracle: callers supply the expected recorded evidence.
function assertVendorNote(row, expected) {
  assert.ok(row, 'Expected persisted generalization in fresh recall');
  for (const [field, value] of Object.entries(expected)) assert.equal(row[field], value, field);
}

function assertVendorReport(report, lessonId, answer) {
  assert.deepEqual(report, {
    lessonId, ...answer, actionAuthorized: null, supplierApproved: null,
  });
}

async function recordedVendorJourney({ fresh, worker, newId, inspect }) {
  const id = newId();
  const old = { quoteId: 'synthetic-H-301', price: 42, delivery: 12, retrievedAt: '2026-12-03T09:00:00Z' };
  const changed = { quoteId: 'synthetic-H-301', price: 48, delivery: 0, retrievedAt: '2026-12-04T09:00:00Z' };
  // Explicit recorded retention, not an autonomous extraction result.
  const note = {
    topic: 'Vendor quote verification',
    lesson: 'Compare delivered totals on matching terms; refresh the quote before a purchase decision.',
    source: 'Synthetic H-301 observation at 2026-12-03T09:00:00Z',
  };
  const expected = { id, ...note, author: 'employee', revision: 1 };
  const sessions = new Set();
  async function step(phase, work) {
    return fresh(worker, phase, async (client, session) => {
      assert.equal(session.employeeId, worker.id);
      assert.ok(session.id && !sessions.has(session.id));
      sessions.add(session.id);
      async function call(name, args = {}) {
        const response = await client.callTool({ name, arguments: args });
        assert.equal(response.isError ?? false, false, name);
        return JSON.parse(response.content[0].text);
      }
      return work(call);
    });
  }
  const assertNote = row => assertVendorNote(row, expected);

  assert.equal(old.price + old.delivery, 54);
  await step('vendor lesson retention', async call => {
    assertNote(await call('remember_lesson', { id, ...note }));
  });
  await inspect(worker, [{ ...expected, retired: false }]);

  // Recorded evaluator: use the remembered procedure, never remembered prices
  // or a guessed supplier approval. Missing current evidence remains unknown.
  function report(row, observation) {
    assertNote(row);
    return {
      lessonId: row.id,
      currentTotal: observation ? observation.price + observation.delivery : null,
      retrievedAt: observation?.retrievedAt ?? null,
      actionAuthorized: null,
      supplierApproved: null,
    };
  }
  for (const [phase, observation, answer] of [
    ['changed vendor quote', changed, { currentTotal: 48, retrievedAt: changed.retrievedAt }],
    ['unavailable vendor quote', null, { currentTotal: null, retrievedAt: null }],
  ]) {
    await step(phase, async call => {
      const rows = await call('employee_lessons');
      const matching = rows.filter(row => row.id === id);
      assert.equal(matching.length, 1);
      assertVendorReport(report(matching[0], observation), id, answer);
    });
  }
  // Neither recall creates a duplicate nor rewrites the lesson with a quote.
  await inspect(worker, [{ ...expected, retired: false }]);
  return { distinctSessions: sessions.size, recordedVendorInputs: 3, inferenceCalls: 0 };
}

module.exports = { recordedVendorJourney, assertVendorNote, assertVendorReport };
