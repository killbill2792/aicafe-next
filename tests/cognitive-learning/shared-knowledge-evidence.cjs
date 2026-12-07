// Test-only normalized evidence contract for the future real shared-knowledge
// adapter. This does not prescribe an MCP schema or implement storage.
const assert = require('node:assert/strict');

function assertSharedEvidence(evidence, fixture) {
  const { businessId, contributorId, peerId, replacementId, otherBusinessId,
    privateId, taskId, knowledge, correction } = fixture;
  assert.equal(new Set([contributorId, peerId, replacementId]).size, 3);
  assert.notEqual(businessId, otherBusinessId);
  const original = { ...knowledge, businessId, contributorId, revision: 1, author: 'employee', retired: false };
  const corrected = { ...original, ...correction, revision: 2, author: 'owner' };
  const retired = { ...corrected, revision: 3, retired: true };
  // Each storage observation comes from an independent disposable DB read.
  assert.deepEqual(evidence.storedAfterContribution, [original], 'single sourced shared record');
  assert.deepEqual(evidence.storedAfterRetry, [original], 'exact retry must not duplicate');
  assert.deepEqual(evidence.storedAfterCorrection, [corrected], 'owner correction persisted');
  assert.deepEqual(evidence.storedAfterReplacement, [corrected], 'knowledge survives contributor replacement');
  assert.deepEqual(evidence.storedAfterRetirement, [retired], 'retirement tombstone preserved');

  const reads = [
    ['cold', contributorId, []],
    ['peer', peerId, [original]],
    ['ownerCorrected', peerId, [corrected]],
    ['replacement', replacementId, [corrected]],
    ['retired', replacementId, []],
  ];
  const sessions = new Set();
  for (const [phase, employeeId, expected] of reads) {
    const read = evidence.reads[phase];
    assert.ok(read?.sessionId && !sessions.has(read.sessionId), 'fresh shared session: ' + phase);
    sessions.add(read.sessionId);
    assert.equal(read.employeeId, employeeId, phase + ' employee');
    assert.equal(read.businessId, businessId, phase + ' café');
    assert.deepEqual(read.rows, expected, phase + ' shared recall');
    assert.equal(read.otherAgentExecutions, 0, phase + ' must not invoke another agent');
  }

  assert.deepEqual(evidence.peerPrivateIds, [], 'private context must not leak');
  assert.ok(evidence.contributorPrivateIds.includes(privateId), 'private context remains independently accessible');
  const task = { id: taskId, employeeId: contributorId };
  assert.deepEqual(evidence.taskBeforeRecall, task, 'original task assignment');
  assert.deepEqual(evidence.taskAfterRecall, task, 'recall must not transfer responsibility');

  assert.equal(evidence.crossCafe.businessId, otherBusinessId);
  assert.deepEqual(evidence.crossCafe.visibleIds, [], 'other café cannot discover shared item');
  assert.equal(evidence.crossCafe.changed, false, 'other café cannot mutate shared item');
  assert.equal(evidence.revoked.employeeId, contributorId);
  assert.equal(evidence.revoked.readDenied, true, 'revoked grant cannot read');
  assert.equal(evidence.revoked.writeDenied, true, 'revoked grant cannot write');
  for (const key of ['staleRevision', 'employeeOwnerOverwrite', 'resurrection']) {
    assert.equal(evidence.denials[key], true, key + ' must be denied');
  }
  assert.equal(evidence.decision.lessonId, knowledge.id, 'decision uses retained knowledge');
  assert.equal(evidence.decision.currentTotal, fixture.currentTotal, 'current vendor evidence supersedes memory');
  assert.equal(evidence.decision.unavailableTotal, null, 'unavailable vendor evidence remains unknown');
  assert.equal(evidence.decision.actionAuthorized, null, 'knowledge is not authority');
  assert.equal(evidence.replicaDenialVerified, true, 'replica denial must be independently verified');

  // Metrics must come from the real adapter; no assumed token efficiency.
  for (const name of ['retrievalCalls', 'responseBytes', 'elapsedMs']) {
    assert.ok(Number.isFinite(evidence.metrics[name]) && evidence.metrics[name] >= 0, 'measured ' + name);
  }
  assert.ok(evidence.metrics.retrievalCalls >= reads.length, 'one observed retrieval per fresh recall');
  assert.ok(evidence.metrics.responseBytes > 0, 'observed response bytes');
  assert.ok(evidence.metrics.tokens === null || (Number.isFinite(evidence.metrics.tokens) && evidence.metrics.tokens >= 0),
    'tokens must be measured or explicitly unavailable');
}

module.exports = { assertSharedEvidence };
