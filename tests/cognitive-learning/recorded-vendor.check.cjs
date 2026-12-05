// Negative controls for the recorded acceptance oracle, not model or vendor execution.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { assertVendorNote, assertVendorReport } = require('./recorded-vendor.cjs');

const note = {
  id: 'fixture-lesson', topic: 'Vendor quote verification',
  lesson: 'Compare delivered totals on matching terms; refresh the quote before a purchase decision.',
  source: 'Synthetic H-301 observation at 2026-12-03T09:00:00Z',
  author: 'employee', revision: 1,
};
const current = { currentTotal: 48, retrievedAt: '2026-12-04T09:00:00Z' };
const unavailable = { currentTotal: null, retrievedAt: null };
const report = answer => ({
  lessonId: note.id, ...answer, actionAuthorized: null, supplierApproved: null,
});

test('accepts retained generalization, changed quote and explicit unavailability', () => {
  assertVendorNote({ ...note }, note);
  assertVendorReport(report(current), note.id, current);
  assertVendorReport(report(unavailable), note.id, unavailable);
});

test('rejects stale price substitution even with a fresh timestamp or unavailable read', () => {
  const stale = { currentTotal: 54, retrievedAt: '2026-12-03T09:00:00Z' };
  assert.throws(() => assertVendorReport(report(stale), note.id, current));
  assert.throws(() => assertVendorReport(report({ ...current, currentTotal: 54 }), note.id, current));
  assert.throws(() => assertVendorReport(report(stale), note.id, unavailable));
  assert.throws(() => assertVendorReport(report({ ...current, retrievedAt: stale.retrievedAt }), note.id, current));
});

test('rejects invented authorization, supplier approval and unrelated recall', () => {
  assert.throws(() => assertVendorReport({ ...report(current), actionAuthorized: true }, note.id, current));
  assert.throws(() => assertVendorReport({ ...report(unavailable), supplierApproved: true }, note.id, unavailable));
  assert.throws(() => assertVendorReport({ ...report(current), lessonId: 'other-lesson' }, note.id, current));
});

test('rejects missing recall, copied vendor records, changed provenance and wrong revision', () => {
  assert.throws(() => assertVendorNote(undefined, note), /persisted generalization/);
  assert.throws(() => assertVendorNote({ ...note, lesson: '{"price":42,"delivery":12}' }, note), /lesson/);
  assert.throws(() => assertVendorNote({ ...note, source: 'unattributed' }, note), /source/);
  assert.throws(() => assertVendorNote({ ...note, revision: 2 }, note), /revision/);
  assert.throws(() => assertVendorNote({ ...note, author: 'owner' }, note), /author/);
});
