// Run the existing recorded acceptance driver against the disposable Next app.
// The Managed Agents provider is emulated; MCP HTTP and persistence are real.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client: PgClient } = require('pg');
const fs = require('node:fs');
const path = require('node:path');
const { recordedLifecycle } = require('./recorded-lifecycle.cjs');
const { recordedVendorJourney } = require('./recorded-vendor.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  assert.ok(!fs.readdirSync(root).some(name =>
    /^\.env(?:\.|$)/.test(name) && name !== '.env.example'),
  'Run only in a clean synthetic checkout');
  const allowed = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'TMP', 'TEMP',
    'LANG', 'LC_ALL', 'CI', 'SystemRoot', 'WINDIR', 'USERPROFILE']);
  for (const key of Object.keys(process.env)) {
    if (!allowed.has(key)) delete process.env[key];
  }
  // Match the owner-app workflow's version-independent PostgreSQL binary discovery.
  // Ubuntu images may ship a newer major than the shared fixture's 16/17 paths.
  const pgRoot = '/usr/lib/postgresql';
  if (fs.existsSync(pgRoot)) {
    const bin = fs.readdirSync(pgRoot).filter(name => /^\d+$/.test(name))
      .sort((a, b) => Number(b) - Number(a)).map(name => path.join(pgRoot, name, 'bin'))
      .find(dir => ['initdb', 'pg_ctl', 'psql'].every(name => fs.existsSync(path.join(dir, name))));
    if (bin) process.env.PATH = bin + path.delimiter + (process.env.PATH || '');
  }
  const { startApp, verifyEmployeeMcp, ownerEmail, ownerPassword, businessId } =
    require('../../dev/verification/app-fixture.cjs');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const app = await startApp();
  const persistent = new PgClient({ connectionString: app.pg.app });
  try {
    await persistent.connect();
    // The normal shared fixture must apply #43's registered migration.
    // No test-only DDL bootstrap: fail if the migrated schema is absent.
    const relation = await app.pg.db.query("select to_regclass('aicafe_workforce.cafe_knowledge') as name");
    assert.equal(relation.rows[0].name, 'aicafe_workforce.cafe_knowledge');
    const sharedStore = await persistent.query(
      "select c.relrowsecurity as rls, has_table_privilege(current_user,c.oid,'SELECT') as read, " +
      "has_table_privilege(current_user,c.oid,'INSERT') as write, " +
      "has_table_privilege(current_user,c.oid,'UPDATE') as update, " +
      "has_table_privilege(current_user,c.oid,'DELETE') as delete " +
      "from pg_class c where c.oid='aicafe_workforce.cafe_knowledge'::regclass");
    assert.deepEqual(sharedStore.rows, [{ rls: true, read: true, write: true, update: false, delete: false }]);
    // WorkforceStore uses node-postgres Pool against this same application-role URL.
    // Confirm that the backing relation is a real RLS-protected PostgreSQL table,
    // with only the intended app-role privileges, before exercising employee MCP.
    const { rows: [storeProof] } = await persistent.query(
      "select current_user as role, current_database() as database, c.relkind as relation_kind, c.relrowsecurity as rls_enabled, " +
      "has_table_privilege(current_user, 'aicafe_workforce.lessons', 'SELECT') as can_select, " +
      "has_table_privilege(current_user, 'aicafe_workforce.lessons', 'INSERT') as can_insert, " +
      "has_table_privilege(current_user, 'aicafe_workforce.lessons', 'UPDATE') as can_update, " +
      "has_table_privilege(current_user, 'aicafe_workforce.lessons', 'DELETE') as can_delete " +
      "from pg_class c where c.oid = 'aicafe_workforce.lessons'::regclass"
    );
    assert.deepEqual(storeProof, {
      role: 'aicafe_fixture_auth', database: 'aicafe_app_fixture', relation_kind: 'r', rls_enabled: true,
      can_select: true, can_insert: true, can_update: true, can_delete: false,
    }, 'The real WorkforceStore persistence role and RLS table must be active');
    for (const url of [app.url, app.supabase.url, app.agents.url]) {
      assert.equal(new URL(url).hostname, '127.0.0.1', 'Disposable services only');
    }
    const login = await fetch(app.supabase.url + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: ownerEmail, password: ownerPassword })
    });
    assert.ok(login.ok, 'Synthetic owner login');
    const { access_token } = await login.json();
    assert.ok(access_token);
    async function owner(url, method = 'GET', body, expectedError) {
      const response = await fetch(app.url + url, {
        method,
        headers: { Authorization: 'Bearer ' + access_token, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      if (expectedError !== undefined) {
        assert.equal(response.status, expectedError, method + ' ' + url);
        await response.text();
        return null;
      }
      assert.ok(response.ok, method + ' ' + url + ': ' + response.status);
      return response.status === 204 ? null : response.json();
    }
    await owner('/api/workforce/initialize', 'POST');
    const { employees } = await owner('/api/workforce');
    assert.equal(employees.length, 5);
    await verifyEmployeeMcp(app);
    const worker = employees.find(e => e.name === 'Luna');
    const peer = employees.find(e => e.name === 'Alex');
    assert.ok(worker && peer);
    let actualCalls = 0;
    const grants = new Map();
    const allSessions = new Set();
    async function fresh(employee, phase, work) {
      const { id } = await owner('/api/workforce/' + employee.id + '/conversations', 'POST', {
        requestId: randomUUID(), title: 'Recorded learning ' + phase,
        input: 'Synthetic learning acceptance: ' + phase
      });
      const session = app.agents.api.sessions.get(id);
      assert.ok(session);
      assert.ok(!allSessions.has(id), 'Distinct managed session across acceptance journeys');
      allSessions.add(id);
      assert.equal(session.metadata.employee_id, employee.id);
      assert.equal(session.metadata.business_id, businessId);
      assert.equal(session.agentId, app.agents.api.sessions.get(employee.conversationId).agentId);
      assert.equal(session.skillTemplateId, 'fixture-professional-skills-template');
      const mcp = session.tools.find(t => t.server_label === 'aicafe');
      const credential = app.agents.api.credentials.get(mcp?.credential_id);
      assert.equal(credential?.metadata.employee_id, employee.id);
      assert.ok(credential?.auth.token);
      grants.set(employee.id, credential.auth.token);
      const client = new Client({ name: 'team4-disposable-learning', version: '1.0.0' });
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL('/api/employee-mcp', app.url), {
          requestInit: { headers: { Authorization: 'Bearer ' + credential.auth.token } }
        }));
        return await work({
          async callTool(request) {
            const response = await client.callTool(request);
            actualCalls++;
            assert.ok(Array.isArray(response.content), 'Actual MCP response content');
            return response;
          }
        }, { id, employeeId: session.metadata.employee_id });
      } finally { await client.close(); }
    }
    let ownerConflictChecks = 0;
    async function correct(employee, id, revision, replacement) {
      const list = '/api/workforce/' + employee.id + '/lessons';
      const url = list + '/' + id;
      const result = await owner(url, 'PATCH', { revision, replacement });
      // The owner uses optimistic concurrency too: a stale retry must not
      // overwrite a correction or silently repeat a retirement.
      await owner(url, 'PATCH', { revision, replacement }, 409);
      ownerConflictChecks++;
      if (!replacement) {
        // Even with the current revision, a retired lesson cannot be revived.
        await owner(url, 'PATCH', { revision: result.revision, replacement: {
          topic: 'Retired lesson', lesson: 'Attempted resurrection', source: 'Synthetic negative control',
        } }, 409);
        ownerConflictChecks++;
      }
      const { lessons } = await owner(list);
      const visible = lessons.filter(row => row.id === id);
      assert.deepEqual(visible, replacement ? [result] : [],
        'Owner view must agree with the successful correction or retirement');
      return result;
    }
    // Independent oracle: read only the synthetic fixture's own lesson rows,
    // including retired rows. This admin fixture access is not an employee tool.
    async function inspect(employee, expected) {
      const { rows } = await persistent.query(
        `select id, business_id, employee_id, topic, lesson, source, revision, author,
                revoked_at is not null as retired
         from aicafe_workforce.lessons where id = any($1::uuid[]) order by id`,
        [expected.map(row => row.id)]
      );
      assert.equal(rows.length, expected.length, 'Exactly one stored row per lesson ID');
      for (const row of rows) {
        const value = expected.find(item => item.id === row.id);
        assert.ok(value);
        assert.deepEqual(row, { ...value, business_id: businessId, employee_id: employee.id });
      }
    }
    const result = await recordedLifecycle({ fresh, correct, worker, peer, newId: randomUUID, inspect });
    assert.equal(result.distinctSessions, 10);
    assert.equal(result.inferenceCalls, 0);
    assert.equal(actualCalls, 29, 'Expected real MCP reads, writes and denied calls');
    assert.equal(ownerConflictChecks, 3, 'Owner stale revision and retired lesson conflict checks');
    const vendor = await recordedVendorJourney({ fresh, worker, newId: randomUUID, inspect });
    assert.equal(vendor.distinctSessions, 3);
    assert.equal(vendor.inferenceCalls, 0);
    assert.equal(allSessions.size, 13);
    assert.equal(actualCalls, 32, 'Lifecycle plus vendor-learning MCP calls');
    // Exercise the actual #43 contract rather than using the constructed oracle
    // as proof. Recorded tool choices; the provider is not making these decisions.
    const shared = await sharedJourney({ fresh, owner, worker, peer, persistent, businessId,
      sessionCount: () => app.agents.api.sessions.size,
      denyRemoved: async employee => {
        const token = grants.get(employee.id);
        assert.ok(token, 'Retain previously issued synthetic grant for negative control');
        const response = await fetch(app.url + '/api/employee-mcp', {
          method: 'POST', headers: { Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
            params: { name: 'cafe_knowledge', arguments: { search: 'inventory reconciliation' } } })
        });
        assert.equal(response.status, 401, 'Removed employee cannot recall shared knowledge with old grant');
        assert.equal(await response.text(), '', 'Revoked response must not expose knowledge');
      } });
    console.log(JSON.stringify({ ...result, vendor, shared, totalDistinctSessions: allSessions.size,
      actualCalls, ownerConflictChecks, persistentStore: storeProof, provider: 'Agents API emulator', replicaDenialIdentities: 5 }));
  } finally { await persistent.end().catch(() => {}); await app.stop(); }
}

async function sharedJourney({ fresh, owner, worker, peer, persistent, businessId, sessionCount, denyRemoved }) {
  const ids = Object.fromEntries(['method','overlap','whole','contrary','campaign','preference','unrelated','oat']
    .map(name => [name, randomUUID()]));
  const t0 = '2026-09-01T00:00:00Z', t1 = '2026-10-01T00:00:00Z';
  const historical = '2026-09-15T00:00:00Z';
  const method = { subject: 'synthetic:ingredient-reconciliation', topic: 'Inventory reconciliation',
    lesson: 'Compare opening count plus receipts and net movements less closing count against complete variant and modifier sales and applicable recipe quantities. Purchases alone do not establish waste.',
    source: 'synthetic:completed-count-reconciliation:001', effectiveFrom: t0 };
  const overlap = { ...method, lesson: 'Reconcile ingredient quantities using opening and closing counts and receipts.',
    source: 'synthetic:completed-count-reconciliation:002' };
  const improved = { ...method, lesson: method.lesson + ' Investigate unexplained residuals and missing unit conversions before attributing waste.',
    source: method.source + '; ' + overlap.source, effectiveFrom: t1 };
  // Explicit synthetic app-fixture source identities; these are not real Toast IDs.
  // #27 separately verifies actual vendor identifiers against this same contract.
  const fixtureRef = (kind, id) => ({ system: 'synthetic-fixture', scope: businessId, kind, id });
  const wholeVariant = fixtureRef('variant', 'latte-whole-milk');
  const oatVariant = fixtureRef('variant', 'latte-oat-milk');
  const wholeIngredient = fixtureRef('ingredient', 'whole-milk');
  const oatIngredient = fixtureRef('ingredient', 'oat-milk');
  const whole = { subject: 'synthetic:recipe:latte:whole-milk', topic: 'Recipe amount',
    links: [{ from: wholeVariant, relation: 'uses_ingredient', to: wholeIngredient }],
    conceptIds: ['FOODON:03306581'],
    lesson: 'Whole-milk latte uses 8 fl oz whole milk.', source: 'synthetic:owner-recipe:001', effectiveFrom: t0 };
  const corrected = { ...whole, lesson: 'Whole-milk latte uses 7.5 fl oz whole milk.',
    source: 'synthetic:owner-recipe-correction:002', effectiveFrom: t1 };
  // The release's ingredient IDs are distinct; they are not recipe evidence.
  const oat = { subject: 'synthetic:recipe:latte:oat-milk', topic: 'Recipe amount',
    links: [{ from: oatVariant, relation: 'uses_ingredient', to: oatIngredient }],
    conceptIds: ['FOODON:00004515'],
    lesson: 'Oat substitution identified; applicable recipe quantity and unit conversion are unknown. Ask the owner.',
    source: 'synthetic:modifier-evidence:001', effectiveFrom: t0 };
  const campaign = { subject: 'synthetic:campaign-evaluation', topic: 'Campaign evaluation',
    lesson: 'Compare campaign results with a matched baseline and channel attribution; one observation does not establish incremental revenue.',
    source: 'synthetic:completed-campaign-review:001', effectiveFrom: t0 };
  const preference = { subject: 'synthetic:owner-discount-preference', topic: 'Owner preference',
    lesson: 'Owner prefers no routine discounting.', source: 'synthetic:owner-feedback:003', effectiveFrom: t0 };
  const unrelated = { subject: 'synthetic:equipment-maintenance', topic: 'Equipment maintenance',
    lesson: 'Schedule maintenance using the verified equipment service record.',
    source: 'synthetic:service-review:001', effectiveFrom: t0 };
  const metrics = [];
  let sessions = 0;
  async function phase(employee, name, work) {
    return fresh(employee, 'shared ' + name, async (client) => {
      sessions++;
      const before = sessionCount();
      async function call(name, args = {}, error = false) {
        const start = performance.now();
        const result = await client.callTool({ name, arguments: args });
        const ms = performance.now() - start;
        const payload = result.content.find(part => part.type === 'text');
        assert.ok(payload && typeof payload.text === 'string', name + ' text result');
        metrics.push({ tool: name, bytes: Buffer.byteLength(payload.text), ms });
        assert.equal(Boolean(result.isError), error, name + ': ' + payload.text);
        if (error) return payload.text;
        return JSON.parse(payload.text);
      }
      await work(call);
      assert.equal(sessionCount(), before, 'Direct shared memory must not delegate or start a coworker session');
    });
  }
  await phase(worker, 'acquisition', async call => {
    assert.deepEqual(await call('cafe_knowledge', { subject: method.subject }), []);
    const first = await call('remember_cafe_knowledge', { id: ids.method, ...method });
    assert.equal(first.contributor_id, worker.id);
    assert.equal(first.revision, 1);
    assert.deepEqual(await call('remember_cafe_knowledge', { id: ids.method, ...method }), first);
    await call('remember_cafe_knowledge', { id: ids.overlap, ...overlap });
    await call('remember_cafe_knowledge', { id: ids.campaign, ...campaign });
    await call('remember_cafe_knowledge', { id: ids.unrelated, ...unrelated });
    await call('remember_cafe_knowledge', { id: ids.oat, ...oat });
    await call('remember_lesson', { id: ids.oat, topic: 'Private rehearsal marker',
      lesson: 'Private employee working technique; never shared.', source: 'synthetic:personal-reflection' });
  });
  const endpoint = '/api/workforce/cafe-knowledge';
  await owner(endpoint, 'POST', { id: ids.whole, ...whole });
  await owner(endpoint, 'POST', { id: ids.preference, ...preference });
  await phase(peer, 'cross-role recall', async call => {
    const rows = await call('cafe_knowledge', { subject: method.subject, search: 'inventory reconciliation' });
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.contributor_id === worker.id && row.competing_evidence));
    assert.ok(rows.some(row => row.lesson === method.lesson));
    // A peer can contribute but cannot edit the originating employee's evidence.
    await call('revise_cafe_knowledge', { id: ids.method, revision: 1, replacement: improved }, true);
    await call('remember_cafe_knowledge', { id: ids.contrary, ...whole,
      lesson: 'Observed estimate: 9 fl oz whole milk; needs owner confirmation.',
      source: 'synthetic:uncertain-observation:001' });
  });
  const correction = await owner(endpoint + '/' + ids.whole, 'PATCH', { revision: 1, replacement: corrected });
  assert.equal(correction.revision, 2);
  await owner(endpoint + '/' + ids.whole, 'PATCH', { revision: 1, replacement: whole }, 409);
  await phase(worker, 'consolidation', async call => {
    const before = await call('cafe_knowledge', { subject: method.subject });
    assert.equal(before.length, 2);
    const revision = await call('revise_cafe_knowledge', { id: ids.method, revision: 1, replacement: improved });
    assert.equal(revision.revision, 2);
    await call('revise_cafe_knowledge', { id: ids.method, revision: 1, replacement: method }, true);
    const retired = await call('revise_cafe_knowledge', { id: ids.overlap, revision: 1 });
    assert.equal(retired.retired, true);
    await call('remember_cafe_knowledge', { id: ids.overlap, ...overlap }, true);
    await call('revise_cafe_knowledge', { id: ids.whole, revision: 2, replacement: whole }, true);
  });
  let retrieval;
  await phase(peer, 'later application and correction', async call => {
    const recalled = await call('cafe_knowledge', { subject: method.subject, search: 'inventory reconciliation' });
    assert.equal(recalled.length, 1);
    assert.equal(recalled[0].lesson, improved.lesson);
    assert.equal(recalled[0].source, improved.source);
    assert.equal(recalled[0].revision, 2);
    assert.equal(recalled[0].competing_evidence, false);
    const selectiveBytes = metrics.at(-1).bytes;
    const old = await call('cafe_knowledge', { subject: method.subject, asOf: historical });
    assert.equal(old.length, 2);
    assert.ok(old.some(row => row.id === ids.method && row.revision === 1));
    const current = await call('cafe_knowledge', { subject: whole.subject, search: 'whole milk' });
    assert.equal(current.length, 2);
    assert.equal(current[0].id, ids.whole);
    assert.equal(current[0].author, 'owner');
    assert.equal(current[0].lesson, corrected.lesson);
    assert.ok(current.every(row => row.competing_evidence && row.owner_evidence));
    const past = await call('cafe_knowledge', { subject: whole.subject, asOf: historical });
    assert.ok(past.some(row => row.id === ids.whole && row.lesson === whole.lesson));
    assert.deepEqual(current[0].concept_ids, whole.conceptIds);
    assert.deepEqual(current[0].links, whole.links);
    const byVariant = await call('cafe_knowledge', { reference: wholeVariant });
    assert.deepEqual(byVariant.map(row => row.id), current.map(row => row.id));
    const byIngredient = await call('cafe_knowledge', { reference: wholeIngredient, asOf: historical });
    assert.ok(byIngredient.some(row => row.id === ids.whole && row.lesson === whole.lesson));
    assert.deepEqual(await call('cafe_knowledge', {
      reference: { ...wholeVariant, scope: 'unrelated-fixture-location' }
    }), []);
    const oatRows = await call('cafe_knowledge', { subject: oat.subject });
    assert.equal(oatRows.length, 1);
    assert.equal(oatRows[0].id, ids.oat);
    assert.deepEqual(oatRows[0].concept_ids, oat.conceptIds);
    assert.equal(oatRows[0].lesson, oat.lesson);
    assert.deepEqual(oatRows[0].links, oat.links);
    assert.deepEqual((await call('cafe_knowledge', { reference: oatIngredient })).map(row => row.id), [ids.oat]);
    assert.ok(!oatRows[0].lesson.includes('7.5'));
    assert.deepEqual(await call('employee_lessons', { search: 'Private rehearsal marker' }), []);
    assert.deepEqual(await call('cafe_knowledge', { search: 'Private rehearsal marker' }), []);
    const marketing = await call('cafe_knowledge', { search: 'campaign evaluation' });
    assert.deepEqual(marketing.map(row => row.id), [ids.campaign]);
    assert.equal(marketing[0].lesson, campaign.lesson);
    const ownerPreference = await call('cafe_knowledge', { subject: preference.subject });
    assert.equal(ownerPreference[0].lesson, preference.lesson);
    // Measure a deliberately unfiltered control, not a production retrieval policy.
    const all = await call('cafe_knowledge');
    const unfilteredBytes = metrics.at(-1).bytes;
    assert.ok(all.some(row => row.id === ids.unrelated));
    assert.ok(!recalled.some(row => row.id === ids.unrelated));
    assert.ok(selectiveBytes < unfilteredBytes);
    retrieval = { selectiveBytes, unfilteredBytes, selectiveRows: recalled.length, unfilteredRows: all.length };
  });
  let accumulated;
  await phase(worker, 'accumulated selective recall', async call => {
    const privateRows = await call('employee_lessons', { search: 'Private rehearsal marker' });
    assert.deepEqual(privateRows.map(row => row.id), [ids.oat]);
    // Populate through the actual authorized MCP, rather than direct inserts.
    // Keep irrelevant subjects and competing same-topic observations separate.
    const extras = Array.from({ length: 32 }, (_, i) => ({
      id: randomUUID(), subject: 'synthetic:maintenance:asset-' + i,
      topic: 'Equipment service', lesson: 'Recorded service completion for asset ' + i,
      source: 'synthetic:service-receipt:' + i, effectiveFrom: t0
    }));
    for (const entry of extras) await call('remember_cafe_knowledge', entry);
    const rivalIds = [];
    for (let i = 0; i < 4; i++) {
      const id = randomUUID();
      rivalIds.push(id);
      await call('remember_cafe_knowledge', { ...whole, id,
        lesson: 'Unconfirmed milk measurement observation ' + i,
        source: 'synthetic:measurement:' + i });
    }
    const selected = await call('cafe_knowledge', { subject: method.subject, search: 'inventory reconciliation' });
    assert.deepEqual(selected.map(row => row.id), [ids.method]);
    const selectiveBytes = metrics.at(-1).bytes;
    const conflicting = await call('cafe_knowledge', { subject: whole.subject, search: 'whole milk' });
    assert.equal(conflicting.length, 6);
    assert.equal(conflicting[0].id, ids.whole);
    assert.equal(conflicting[0].lesson, corrected.lesson);
    assert.ok(conflicting.every(row => row.competing_evidence && row.owner_evidence));
    assert.ok(rivalIds.every(id => conflicting.some(row => row.id === id)));
    const conflictBytes = metrics.at(-1).bytes;
    const lexicallyDifferent = await call('cafe_knowledge', { subject: whole.subject, search: 'measurement observation' });
    assert.deepEqual(lexicallyDifferent.map(row => row.id), conflicting.map(row => row.id),
      'A lexical match on a competing row must retain the scoped owner correction');
    // Opt in to paging without losing the owner/competing flags or evidence.
    const pages = [];
    let offset = 0, firstPageBytes;
    do {
      const page = await call('cafe_knowledge', { reference: wholeVariant, pageSize: 2, offset });
      if (firstPageBytes === undefined) firstPageBytes = metrics.at(-1).bytes;
      assert.ok(page.knowledge.length <= 2);
      assert.ok(page.knowledge.every(row => row.competing_evidence && row.owner_evidence));
      pages.push(...page.knowledge);
      assert.ok(page.nextOffset === null || page.nextOffset > offset);
      offset = page.nextOffset;
      assert.ok(pages.length <= conflicting.length, 'No duplicate or unbounded page traversal');
    } while (offset !== null);
    assert.deepEqual(pages.map(row => row.id), conflicting.map(row => row.id));
    assert.ok(firstPageBytes < conflictBytes);
    const all = await call('cafe_knowledge');
    const allBytes = metrics.at(-1).bytes;
    assert.ok(extras.every(entry => all.some(row => row.id === entry.id)));
    assert.ok(!all.some(row => row.lesson.includes('Private employee working technique')));
    assert.ok(allBytes > conflictBytes && conflictBytes > selectiveBytes);
    accumulated = { unrelatedRecords: extras.length, competingRows: conflicting.length,
      selectiveRows: selected.length, selectiveBytes, conflictBytes, firstPageBytes, pagedRows: pages.length, unfilteredRows: all.length, unfilteredBytes: allBytes };
  });
  const beforeRemoval = await owner(endpoint + '?subject=' + encodeURIComponent(method.subject));
  assert.equal(beforeRemoval.knowledge[0].contributor_id, worker.id);
  await owner('/api/workforce/' + worker.id, 'DELETE');
  await denyRemoved(worker);
  const replacement = await owner('/api/workforce', 'POST', { id: randomUUID(), name: 'Synthetic replacement',
    role: worker.role, objectives: 'Continue authorized cafe work.', autonomous: true });
  assert.notEqual(replacement.id, worker.id);
  await phase(replacement, 'replacement recall', async call => {
    const rows = await call('cafe_knowledge', { subject: method.subject });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].contributor_id, worker.id);
    assert.equal(rows[0].lesson, improved.lesson);
    const correctedRows = await call('cafe_knowledge', { reference: wholeIngredient });
    assert.equal(correctedRows[0].id, ids.whole);
    assert.equal(correctedRows[0].lesson, corrected.lesson);
    assert.equal(correctedRows[0].author, 'owner');
    assert.deepEqual(correctedRows[0].links, whole.links);
    const privateRows = await call('employee_lessons');
    assert.deepEqual(privateRows, []);
  });
  assert.deepEqual((await persistent.query('select id from aicafe_workforce.cafe_knowledge')).rows, [],
    'App-role connection without a current tenant scope sees no shared knowledge');
  await persistent.query('begin');
  try {
    await persistent.query("select set_config('aicafe.knowledge_business',$1,true)", [businessId]);
    const { rows } = await persistent.query(
      'select id,revision,contributor_id,author,lesson,source,retired,links from aicafe_workforce.cafe_knowledge where business_id=$1 and id=any($2::uuid[]) order by id,revision',
      [businessId, Object.values(ids)]);
    assert.equal(rows.length, 11);
    const revisions = id => rows.filter(row => row.id === id);
    assert.deepEqual(revisions(ids.method).map(row => [row.revision,row.lesson,row.contributor_id]),
      [[1,method.lesson,worker.id],[2,improved.lesson,worker.id]]);
    assert.deepEqual(revisions(ids.overlap).map(row => [row.revision,row.retired]), [[1,false],[2,true]]);
    assert.deepEqual(revisions(ids.whole).map(row => [row.revision,row.author,row.lesson]),
      [[1,'owner',whole.lesson],[2,'owner',corrected.lesson]]);
    assert.equal(revisions(ids.campaign)[0].source, campaign.source);
    assert.deepEqual(revisions(ids.whole).map(row => row.links), [whole.links, corrected.links]);
    assert.deepEqual(revisions(ids.oat)[0].links, oat.links);
  } finally { await persistent.query('rollback'); }
  return { distinctSessions: sessions, actualMcpCalls: metrics.length, retrieval, accumulated, revokedGrantDenials: 1,
    responseBytes: metrics.reduce((sum,row) => sum + row.bytes,0),
    elapsedMs: Math.round(metrics.reduce((sum,row) => sum + row.ms,0)),
    provider: 'recorded decisions, no live inference' };
}

main().catch(error => { console.error(error); process.exitCode = 1; });
