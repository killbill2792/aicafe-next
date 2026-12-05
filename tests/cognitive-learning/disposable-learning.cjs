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
  const { startApp, verifyEmployeeMcp, ownerEmail, ownerPassword, businessId } =
    require('../../dev/verification/app-fixture.cjs');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const app = await startApp();
  const persistent = new PgClient({ connectionString: app.pg.app });
  try {
    await persistent.connect();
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
      const mcp = session.tools.find(t => t.server_label === 'aicafe');
      const credential = app.agents.api.credentials.get(mcp?.credential_id);
      assert.equal(credential?.metadata.employee_id, employee.id);
      assert.ok(credential?.auth.token);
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
    console.log(JSON.stringify({ ...result, vendor, totalDistinctSessions: allSessions.size,
      actualCalls, ownerConflictChecks, persistentStore: storeProof, provider: 'Agents API emulator', replicaDenialIdentities: 5 }));
  } finally { await persistent.end().catch(() => {}); await app.stop(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
