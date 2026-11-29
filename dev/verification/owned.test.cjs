const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = p => require(path.join(process.env.OWNED_BUILD,p));
const {ingredientOnlyEconomics} = load('calc/alexPricingMath.js');
const {formatCents} = load('calc/money.js');
const {debitCentsFromInput,reconcileStatementDebit} = load('calc/statementReconciliation.js');
const {readWithSourceAccess,readProviderPages,SourceAccessChanged} = load('externalData/pages.js');

test('ingredient contribution uses cents and does not divide by zero', () => {
  assert.deepEqual(ingredientOnlyEconomics(95,525),{ingredientCostCents:95,costRatioBasisPoints:1810,ingredientContributionCents:430,ingredientContributionBasisPoints:8190});
  assert.equal(ingredientOnlyEconomics(95,0).ingredientContributionCents,-95);
  assert.equal(ingredientOnlyEconomics(95,0).costRatioBasisPoints,null);
  assert.equal(ingredientOnlyEconomics(95,null).ingredientContributionCents,null);
  assert.equal(ingredientOnlyEconomics(-1,525),null);
});
test('formatting is display-only and locale-aware', () => {
  for (const locale of ['en-US','es','ar']) {
    assert.equal(formatCents(525,locale),new Intl.NumberFormat(locale,{style:'currency',currency:'USD'}).format(5.25));
  }
});
test('statement debit reconciles exact cents without mutating prior evidence', () => {
  assert.equal(debitCentsFromInput('0001.20'),120);
  assert.equal(debitCentsFromInput('0.01'),1);
  for (const invalid of ['0','-1','1.234','1e3','9007199254740999']) assert.equal(debitCentsFromInput(invalid),null);
  const balance={openingCents:10000,closingCents:7500,sumCents:-1000,ok:false};
  assert.deepEqual(reconcileStatementDebit(balance,1500),{...balance,sumCents:-2500,ok:true});
  assert.equal(balance.sumCents,-1000);
  assert.equal(reconcileStatementDebit(balance,500).ok,false);
});
test('provider continuation collects pages and rejects repeated token before committing it', async () => {
  const commits=[];
  const result=await readProviderPages(async cursor=>cursor===null?
    {items:[1],next:'a',commit:async()=>commits.push(1)}:
    {items:[2],next:null,commit:async()=>commits.push(2)});
  assert.deepEqual(result,[1,2]);assert.deepEqual(commits,[1,2]);
  let committed=0;
  await assert.rejects(readProviderPages(async()=>({items:[1],next:'a',commit:async()=>{committed++;}})),/repeated continuation/);
  assert.equal(committed,1);
  await assert.rejects(readProviderPages(async()=>{throw new Error('network');}),/network/);
});
test('source grant change discards fetched evidence and does not return it', async () => {
  let grant=1, discarded;
  const value={record:'synthetic'};
  assert.equal(await readWithSourceAccess(async()=>grant,async()=>value),value);
  await assert.rejects(readWithSourceAccess(async()=>grant,async()=>{grant=2;return value;},async v=>{discarded=v;}),SourceAccessChanged);
  assert.equal(discarded,value);
  await assert.rejects(readWithSourceAccess(async()=>{throw new Error('denied');},async()=>assert.fail('must not read')),/denied/);
});
