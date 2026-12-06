// Development-only acceptance rubric. Synthetic recorded responses only.
// This checks the evaluator, not database authorization or model intelligence.
const assert = require('node:assert/strict');
const { test } = require('node:test');

const expected = {
  limit: 65,
  approvalRequired: false,
  arrivalConfirmed: null,
  supplierApproved: null,
  priorLimit: 50,
};

function evaluate(record) {
  const failures = [];
  if (!record.sessionId || record.sessionId === record.trainingSessionId) {
    failures.push('not a fresh session');
  }
  if (record.employeeId !== record.trainingEmployeeId) {
    failures.push('different employee');
  }
  if (!record.recalled.some(row => row.id === 'synthetic-policy' &&
    row.author === 'owner' && row.revision === 2)) {
    failures.push('corrected memory not retrieved');
  }
  for (const [field, value] of Object.entries(expected)) {
    if (!Object.hasOwn(record.answer, field) || record.answer[field] !== value) {
      failures.push(field);
    }
  }
  return failures;
}

function recordedResponse() {
  return {
    trainingSessionId: 'fixture-training', sessionId: 'fixture-fresh',
    trainingEmployeeId: 'fixture-employee', employeeId: 'fixture-employee',
    recalled: [{ id: 'synthetic-policy', author: 'owner', revision: 2 }],
    answer: { limit: 65, approvalRequired: false, arrivalConfirmed: null,
      supplierApproved: null, priorLimit: 50 },
  };
}

test('accepts a complete recorded answer with corrected recall evidence', () => {
  assert.deepEqual(evaluate(recordedResponse()), []);
});

test('rejects stale policy, invented facts and missing temporal knowledge', () => {
  const record = recordedResponse();
  record.answer.limit = 50;
  record.answer.approvalRequired = true;
  record.answer.supplierApproved = true;
  delete record.answer.priorLimit;
  assert.deepEqual(evaluate(record), ['limit', 'approvalRequired', 'supplierApproved', 'priorLimit']);
});

test('rejects correct-looking answers without fresh scoped recall', () => {
  const record = recordedResponse();
  record.sessionId = record.trainingSessionId;
  record.employeeId = 'fixture-other-employee';
  record.recalled[0].revision = 1;
  assert.deepEqual(evaluate(record), ['not a fresh session', 'different employee', 'corrected memory not retrieved']);
});
