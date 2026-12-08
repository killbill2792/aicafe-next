// Pure evidence-shape assertions for recorded vendor freshness cases.
// This is not a memory store, MCP tool, session adapter, or recall implementation.
const assert = require('node:assert/strict');

function assertVendorNote(row, expected) {
  assert.ok(row, 'Expected a retained generalization in the supplied evidence');
  for (const [field, value] of Object.entries(expected)) assert.equal(row[field], value, field);
}

function assertVendorReport(report, lessonId, answer) {
  assert.deepEqual(report, {
    lessonId, ...answer, actionAuthorized: null, supplierApproved: null,
  });
}

module.exports = { assertVendorNote, assertVendorReport };
