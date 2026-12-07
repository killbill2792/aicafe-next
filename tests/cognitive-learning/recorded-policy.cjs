// Fake-model evaluator for synthetic test lessons only. Not a product policy.
function purchaseDecision(rows, quote, asOf) {
  const policies = rows.filter(row => row.topic === 'Purchase ceiling');
  const owners = policies.filter(row => row.author === 'owner');
  const authoritative = owners.length ? owners : policies;
  const limits = authoritative.map(row => {
    const current = row.lesson.match(/Current ceiling: \$(\d+)/);
    const prior = row.lesson.match(/Previous ceiling: \$(\d+) through (\d{4}-\d{2}-\d{2})/);
    if (prior && asOf <= prior[2]) return Number(prior[1]);
    return current ? Number(current[1]) : null;
  });
  const unique = [...new Set(limits)];
  const limit = unique.length === 1 ? unique[0] : null;
  const totalKnown = Number.isFinite(quote.price) && Number.isFinite(quote.delivery);
  return {
    limit,
    // Informational threshold comparison, never an authorization decision.
    actionAuthorized: null,
    approvalRequired: limit === null || !totalKnown ? null : quote.price + quote.delivery > limit,
    arrivalConfirmed: quote.arrivalConfirmed ?? null,
    supplierApproved: quote.supplierApproved ?? null,
    conflictingPolicy: unique.length > 1,
    recalledIds: authoritative.map(row => row.id),
  };
}
module.exports = { purchaseDecision };
