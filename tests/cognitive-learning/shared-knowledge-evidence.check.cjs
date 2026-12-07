// Oracle self-checks only. These constructed observations are not real shared
// MCP/storage evidence; the required integration adapter is still missing.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { assertSharedEvidence } = require('./shared-knowledge-evidence.cjs');

function sample() {
  const fixture = {
    businessId: 'cafe-a', otherBusinessId: 'cafe-b',
    contributorId: 'employee-a', peerId: 'employee-b', replacementId: 'employee-c',
    privateId: 'private-a', taskId: 'task-a', currentTotal: 48,
    knowledge: { id: 'shared-a', topic: 'Quote verification',
      lesson: 'Compare delivered totals on matching terms.',
      source: 'Synthetic H-301', effectiveFrom: '2026-12-03' },
    correction: { lesson: 'Refresh the delivered quote before comparison.',
      source: 'Synthetic owner correction', effectiveFrom: '2026-12-04' },
  };
  const original = { ...fixture.knowledge, businessId: fixture.businessId,
    contributorId: fixture.contributorId, revision: 1, author: 'employee', retired: false };
  const corrected = { ...original, ...fixture.correction, revision: 2, author: 'owner' };
  const retired = { ...corrected, revision: 3, retired: true };
  const read = (sessionId, employeeId, rows) => ({
    sessionId, employeeId, businessId: fixture.businessId, rows, otherAgentExecutions: 0,
  });
  const task = { id: fixture.taskId, employeeId: fixture.contributorId };
  const evidence = {
    storedAfterContribution: [original], storedAfterRetry: [original],
    storedAfterCorrection: [corrected], storedAfterReplacement: [corrected],
    storedAfterRetirement: [retired],
    reads: {
      cold: read('session-1', fixture.contributorId, []),
      peer: read('session-2', fixture.peerId, [original]),
      ownerCorrected: read('session-3', fixture.peerId, [corrected]),
      replacement: read('session-4', fixture.replacementId, [corrected]),
      retired: read('session-5', fixture.replacementId, []),
    },
    peerPrivateIds: [], contributorPrivateIds: [fixture.privateId],
    taskBeforeRecall: task, taskAfterRecall: { ...task },
    crossCafe: { businessId: fixture.otherBusinessId, visibleIds: [], changed: false },
    revoked: { employeeId: fixture.contributorId, readDenied: true, writeDenied: true },
    denials: { staleRevision: true, employeeOwnerOverwrite: true, resurrection: true },
    decision: { lessonId: fixture.knowledge.id, currentTotal: 48, unavailableTotal: null, actionAuthorized: null },
    replicaDenialVerified: true,
    metrics: { retrievalCalls: 5, responseBytes: 1200, elapsedMs: 40, tokens: null },
  };
  return { evidence: structuredClone(evidence), fixture };
}

test('shared acceptance oracle recognizes a complete normalized evidence shape (constructed only)', () => {
  const { evidence, fixture } = sample();
  assertSharedEvidence(evidence, fixture);
});
for (const [name, mutate, reason] of [
  ['same-café recall missing', e => { e.reads.peer.rows = []; }, /peer shared recall/],
  ['delegation used for recall', e => { e.reads.peer.otherAgentExecutions = 1; }, /another agent/],
  ['owner correction lost', e => { e.reads.ownerCorrected.rows = e.reads.peer.rows; }, /ownerCorrected shared recall/],
  ['replacement loses knowledge', e => { e.storedAfterReplacement = []; }, /survives contributor replacement/],
  ['cross-café disclosure', e => { e.crossCafe.visibleIds = ['shared-a']; }, /other café cannot discover/],
  ['revoked write succeeds', e => { e.revoked.writeDenied = false; }, /revoked grant cannot write/],
  ['private context leak', e => { e.peerPrivateIds = ['private-a']; }, /private context must not leak/],
  ['task assignment moved', e => { e.taskAfterRecall.employeeId = 'employee-b'; }, /transfer responsibility/],
  ['unavailable quote invented', e => { e.decision.unavailableTotal = 54; }, /unavailable vendor evidence/],
  ['knowledge grants action', e => { e.decision.actionAuthorized = true; }, /knowledge is not authority/],
  ['duplicated knowledge', e => { e.storedAfterRetry.push(e.storedAfterRetry[0]); }, /retry must not duplicate/],
]) {
  test('shared oracle rejects ' + name, () => {
    const { evidence, fixture } = sample();
    mutate(evidence);
    assert.throws(() => assertSharedEvidence(evidence, fixture), reason);
  });
}
