// Run the scoped native-memory acceptance against the disposable Next app.
// The Managed Agents provider is emulated; MCP HTTP and persistence are real.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client: PgClient } = require('pg');
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  const root = path.resolve(__dirname, '../..');
  assert.ok(!fs.readdirSync(root).some(name =>
    /^\.env(?:\.|$)/.test(name) && name !== '.env.example'),
  'Run only in a clean synthetic checkout');
  const allowed = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'TMP', 'TEMP',
    'LANG', 'LC_ALL', 'CI', 'SystemRoot', 'WINDIR', 'USERPROFILE']);
  for (const key of Object.keys(process.env)) if (!allowed.has(key)) delete process.env[key];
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
  const OpenAI = require('openai').default;
  const sdk = new OpenAI({ apiKey: 'fixture-key', baseURL: app.agents.url, maxRetries: 0 });
  const api = sdk.beta.agents;
  const persistent = new PgClient({ connectionString: app.pg.app });
  try {
    await persistent.connect();
    for (const url of [app.url, app.supabase.url, app.agents.url])
      assert.equal(new URL(url).hostname, '127.0.0.1');
    const login = await fetch(app.supabase.url + '/auth/v1/token?grant_type=password', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: ownerEmail, password: ownerPassword }),
    });
    assert.ok(login.ok);
    const { access_token } = await login.json();
    async function owner(url, method = 'GET', body, status) {
      const response = await fetch(app.url + url, {
        method, headers: { Authorization: 'Bearer ' + access_token, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const raw = await response.text();
      if (status !== undefined) {
        assert.equal(response.status, status, method + ' ' + url);
        if (!response.ok) return null;
      } else assert.ok(response.ok, method + ' ' + url + ': ' + response.status + ' ' + raw.slice(0, 300));
      return raw ? JSON.parse(raw) : null;
    }

    await owner('/api/workforce/initialize', 'POST');
    await owner('/api/workforce/initialize', 'POST');
    const { employees } = await owner('/api/workforce');
    assert.equal(employees.length, 5);
    const standing = [...app.agents.api.automations.values()].filter(a => a.name === 'Standing responsibilities');
    assert.equal(standing.length, 5, 'One native standing automation per employee after retry');
    assert.equal(new Set(standing.map(a => a.target.session_id)).size, 5);
    assert.ok(standing.every(a => a.type === 'periodic' && a.status === 'active'));
    await verifyEmployeeMcp(app);

    const worker = employees.find(e => e.name === 'Luna');
    const peer = employees.find(e => e.name === 'Alex');
    assert.ok(worker && peer);
    const nativeSessions = [...app.agents.api.sessions.values()];
    const workByEmployee = new Map(nativeSessions.filter(s => s.metadata.kind === 'work').map(s => [s.metadata.employee_id, s]));
    assert.equal(workByEmployee.size, 5);
    const workWorker = await api.sessions.retrieve(workByEmployee.get(worker.id).id);
    const workPeer = await api.sessions.retrieve(workByEmployee.get(peer.id).id);
    const notesId = session => session.agent.tools.find(t => t.type === 'memory').store_id;
    const historyId = session => session.agent.tools.find(t => t.type === 'history').store_id;
    assert.equal(workWorker.metadata.aicafe_memory_scope, 'work');
    assert.equal(workWorker.metadata.aicafe_history_scope, 'work');
    assert.equal(workPeer.metadata.aicafe_memory_scope, 'work');
    assert.equal(workPeer.metadata.aicafe_history_scope, 'work');
    const workMemory = notesId(workWorker);
    const peerWorkMemory = notesId(workPeer);
    const workerWorkHistory = historyId(workWorker);
    const peerWorkHistory = historyId(workPeer);
    assert.notEqual(workMemory, peerWorkMemory, 'Employee work memories are individually scoped');
    assert.notEqual(workerWorkHistory, peerWorkHistory, 'Employee work histories are individually scoped');
    assert.equal((await api.memoryStores.retrieve(workMemory)).metadata.employee_id, worker.id);
    assert.equal((await api.memoryStores.retrieve(peerWorkMemory)).metadata.employee_id, peer.id);
    assert.equal((await api.historyStores.retrieve(workerWorkHistory)).metadata.scope, 'work');
    assert.equal((await api.historyStores.retrieve(workerWorkHistory)).metadata.employee_id, worker.id);
    assert.equal((await api.historyStores.retrieve(peerWorkHistory)).metadata.employee_id, peer.id);

    const freshSessions = new Set();
    async function fresh(employee, input) {
      const requestId = randomUUID();
      const args = { requestId, title: 'Recorded native learning', input };
      const a = await owner('/api/workforce/' + employee.id + '/conversations', 'POST', args);
      const b = await owner('/api/workforce/' + employee.id + '/conversations', 'POST', args);
      assert.equal(a.id, b.id, 'Retry reuses the native session');
      assert.ok(!freshSessions.has(a.id));
      freshSessions.add(a.id);
      const session = await api.sessions.retrieve(a.id);
      assert.equal(session.metadata.business_id, businessId);
      assert.equal(session.metadata.employee_id, employee.id);
      assert.equal(session.agent.model, 'gpt-6-luna');
      assert.equal(session.environment.type, 'openai_hosted');
      assert.equal(session.environment.skills.length, 6);
      assert.equal(session.agent.tools.filter(t => t.type === 'memory').length, 1);
      assert.equal(session.agent.tools.filter(t => t.type === 'history').length, 1);
      assert.equal(session.metadata.aicafe_memory_scope, 'private');
      assert.equal(session.metadata.aicafe_history_scope, 'private');
      return session;
    }

    const a = await fresh(worker, 'Synthetic owner-private instruction');
    const b = await fresh(peer, 'Synthetic colleague application');
    const privateMemory = notesId(a);
    const privateHistory = historyId(a);
    assert.notEqual(privateMemory, workMemory, 'Owner-private memory is not attached to standing work');
    assert.notEqual(privateMemory, peerWorkMemory);
    assert.notEqual(privateMemory, notesId(b), 'Different employees cannot share private memory');
    assert.notEqual(privateHistory, workerWorkHistory, 'Owner conversation history is separate from employee work history');
    assert.notEqual(privateHistory, historyId(b), 'Different employees retain separate owner histories');
    assert.equal((await api.memoryStores.retrieve(privateMemory)).metadata.scope, 'private');
    assert.equal((await api.memoryStores.retrieve(privateMemory)).metadata.employee_id, worker.id);
    assert.equal((await api.historyStores.retrieve(privateHistory)).metadata.scope, 'private');

    // Native default memory is the authoritative private-note path. A fresh
    // owner conversation reuses this exact store and sees the corrected revision.
    const privateNote = await api.memoryStores.notes.create(privateMemory, {
      path: 'owner-private.md',
      content: 'Synthetic owner instruction: prefer recommendation-first reporting. Marker CROCUS-441.',
    });
    const privateUrl = '/api/workforce/' + worker.id + '/lessons/' + encodeURIComponent(privateNote.id);
    const correction = 'Synthetic owner correction: use inventory-first reporting. Marker CROCUS-442.';
    const revised = await owner(privateUrl, 'PATCH', {
      scope: 'private', revision: privateNote.revision, replacement: { content: correction },
    });
    assert.equal(revised.revision, privateNote.revision + 1);
    await owner(privateUrl, 'PATCH', {
      scope: 'private', revision: privateNote.revision, replacement: { content: 'Stale revision must not win.' },
    }, 409);
    const c = await fresh(worker, 'Synthetic fresh conversation after correction');
    const d = await fresh(peer, 'Synthetic colleague must not retrieve private marker');
    assert.equal(notesId(c), privateMemory);
    assert.equal(historyId(c), privateHistory);
    assert.equal(notesId(d), notesId(b));
    assert.equal(historyId(d), historyId(b));
    const corrected = await api.memoryStores.notes.retrieve(privateNote.id, { store_id: privateMemory });
    assert.equal(corrected.content, correction);
    assert.equal(corrected.revision, revised.revision);

    // Work memory and history are native and employee-specific. Useful café
    // experience is shared only through the source-backed cafe_knowledge contract.
    const workNote = await api.memoryStores.notes.create(workMemory, {
      path: 'work-method.md',
      content: 'Synthetic employee work preference: verify the receiving count before invoice approval. Marker TULIP-735.',
    });
    const visible = async employee => (await owner('/api/workforce/' + employee.id + '/lessons')).lessons;
    const workerLessons = await visible(worker);
    assert.ok(workerLessons.some(n => n.id === privateNote.id && n.scope === 'private' && n.lesson === correction));
    assert.ok(workerLessons.some(n => n.id === workNote.id && n.scope === 'work'));
    const peerLessons = await visible(peer);
    assert.ok(!peerLessons.some(n => n.id === privateNote.id || n.id === workNote.id));
    assert.ok(!peerLessons.some(n => /CROCUS-44|TULIP-735/.test(n.lesson)));
    assert.ok(!workerLessons.some(n => n.scope === 'cafe' && /CROCUS-44|TULIP-735/.test(n.lesson)));

    const credential = session => {
      const tool = session.agent.tools.find(t => t.type === 'mcp' && t.server_label === 'aicafe');
      assert.ok(tool, 'Session has its managed café MCP');
      return { tool, credential: app.agents.api.credentials.get(tool.credential_id) };
    };
    async function connectMcp(session, name) {
      const { tool, credential: auth } = credential(session);
      const client = new Client({ name, version: '1.0.0' });
      await client.connect(new StreamableHTTPClientTransport(new URL('/api/employee-mcp', app.url), {
        requestInit: { headers: { ...tool.transport.headers, Authorization: 'Bearer ' + auth.auth.token } },
      }));
      return { client, auth };
    }
    const ownerMcp = await connectMcp(c, 'owner-private-memory-scope');
    const workMcp = await connectMcp(workWorker, 'standing-work-shared-knowledge');
    const peerMcp = await connectMcp(b, 'peer-owner-readonly-knowledge');
    try {
      const ownerNames = (await ownerMcp.client.listTools()).tools.map(t => t.name);
      assert.ok(ownerNames.includes('cafe_knowledge'));
      assert.ok(!ownerNames.includes('private_notes'));
      assert.ok(!ownerNames.includes('remember_cafe_knowledge'));
      assert.ok(!ownerNames.includes('revise_cafe_knowledge'));
      const workNames = (await workMcp.client.listTools()).tools.map(t => t.name);
      assert.ok(workNames.includes('cafe_knowledge'));
      assert.ok(workNames.includes('remember_cafe_knowledge'));
      assert.ok(workNames.includes('revise_cafe_knowledge'));
      assert.ok(!workNames.includes('private_notes'));
      const peerNames = (await peerMcp.client.listTools()).tools.map(t => t.name);
      assert.ok(peerNames.includes('cafe_knowledge'));
      assert.ok(!peerNames.includes('private_notes'));
      assert.ok(!peerNames.includes('remember_cafe_knowledge'));
      assert.ok(!peerNames.includes('revise_cafe_knowledge'));

      const ref = (kind, id) => ({ system: 'synthetic-fixture', scope: businessId, kind, id });
      const ingredient = ref('ingredient', 'whole-milk');
      const variant = ref('variant', 'latte-whole');
      const ownerFactId = randomUUID();
      const ownerFact = {
        id: ownerFactId, subject: 'synthetic:recipe', topic: 'Owner recipe',
        lesson: 'Whole milk latte uses 8 fl oz milk.', source: 'synthetic owner recipe',
        effectiveFrom: '2026-01-01T00:00:00Z', conceptIds: ['FOODON:03306581'],
        links: [{ from: variant, relation: 'uses_ingredient', to: ingredient }],
      };
      await owner('/api/workforce/cafe-knowledge', 'POST', ownerFact);
      const ownerRead = await peerMcp.client.callTool({ name: 'cafe_knowledge', arguments: { reference: ingredient } });
      assert.equal(ownerRead.isError ?? false, false);
      assert.ok(JSON.parse(ownerRead.content[0].text).some(value => value.id === ownerFactId));

      const sharedFactId = randomUUID();
      const sharedFact = {
        id: sharedFactId, subject: 'synthetic:work-experience', topic: 'Supplier receiving',
        lesson: 'Verify delivered quantities against the invoice before approval.',
        source: 'synthetic work acceptance evidence', effectiveFrom: '2026-12-08T00:00:00Z',
      };
      const contribution = await workMcp.client.callTool({ name: 'remember_cafe_knowledge', arguments: sharedFact });
      assert.equal(contribution.isError ?? false, false, contribution.content?.[0]?.text);
      const sharedRead = await peerMcp.client.callTool({ name: 'cafe_knowledge', arguments: { subject: 'synthetic:work-experience' } });
      assert.equal(sharedRead.isError ?? false, false);
      assert.ok(JSON.parse(sharedRead.content[0].text).some(value => value.id === sharedFactId));
    } finally {
      await ownerMcp.client.close();
      await workMcp.client.close();
      await peerMcp.client.close();
    }

    const oldToken = credential(workWorker).credential.auth.token;
    await owner('/api/workforce/' + worker.id, 'DELETE');
    const denied = await fetch(app.url + '/api/employee-mcp', {
      method: 'POST', headers: { Authorization: 'Bearer ' + oldToken, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'cafe_knowledge', arguments: {} } }),
    });
    assert.equal(denied.status, 401);
    assert.equal(await denied.text(), '');

    const replacement = await owner('/api/workforce', 'POST', {
      id: randomUUID(), name: 'Synthetic replacement', role: worker.role,
      objectives: 'Continue authorized café work.', autonomous: true,
    });
    const replacementWorkRaw = [...app.agents.api.sessions.values()].find(s =>
      s.metadata.kind === 'work' && s.metadata.employee_id === replacement.id);
    assert.ok(replacementWorkRaw);
    const replacementWork = await api.sessions.retrieve(replacementWorkRaw.id);
    assert.notEqual(notesId(replacementWork), workMemory);
    assert.notEqual(historyId(replacementWork), workerWorkHistory, 'Replacement receives its own native work history');
    assert.equal((await api.historyStores.retrieve(historyId(replacementWork))).metadata.employee_id, replacement.id);
    const e = await fresh(replacement, 'Synthetic replacement owner-private recall');
    assert.notEqual(notesId(e), privateMemory);
    assert.notEqual(historyId(e), privateHistory);
    const replacementLessons = await visible(replacement);
    assert.ok(!replacementLessons.some(n => n.id === privateNote.id || n.id === workNote.id));
    assert.ok(!replacementLessons.some(n => /CROCUS-44|TULIP-735/.test(n.lesson)));

    const deletedWork = await owner('/api/workforce/' + worker.id + '/lessons/' + encodeURIComponent(workNote.id),
      'PATCH', { scope: 'work', revision: workNote.revision });
    assert.equal(deletedWork.deleted, true);
    await assert.rejects(() => api.memoryStores.notes.retrieve(workNote.id, { store_id: workMemory }), error => error.status === 404);

    const { rows: [counts] } = await app.pg.db.query(
      'select (select count(*)::int from aicafe_workforce.lessons) as lessons, (select count(*)::int from aicafe_workforce.cafe_knowledge) as facts');
    assert.deepEqual(counts, { lessons: 0, facts: 2 }, 'Shared knowledge is business-owned; private and work memory remain native');
    assert.deepEqual((await persistent.query('select id from aicafe_workforce.cafe_knowledge')).rows, [],
      'Unscoped RLS denies shared café facts');
    const receipts = await app.pg.db.query(
      "select kind,count(*)::int as total from aicafe_workforce.work_requests where kind in ('memory','history') and business_id=$1 group by kind",
      [businessId]);
    const receiptCounts = Object.fromEntries(receipts.rows.map(row => [row.kind, row.total]));
    assert.equal(receiptCounts.memory, 12, 'Five work memories, five owner-private memories, and replacement memories');
    assert.equal(receiptCounts.history, 11, 'Five employee work histories plus six private owner histories');
    assert.equal([...app.agents.api.memoryStores.values()].filter(store => store.metadata.scope === 'cafe').length, 0,
      'New sessions no longer create or attach shared native memory');
    console.log(JSON.stringify({
      freshOwnerSessions: freshSessions.size,
      employeeWorkMemories: 6,
      ownerPrivateMemories: 6,
      employeeWorkHistoryStores: 6,
      sharedWorkHistoryStores: 0,
      ownerPrivateNoteCorrection: true,
      staleRevisionDenied: true,
      personalWorkMemoryIsolated: true,
      sharedKnowledgeContributionAndRecall: true,
      ownerConversationCannotPublishSharedFacts: true,
      replacementIsolation: true,
      revokedGrantDenied: true,
      legacyLessonRows: counts.lessons,
      businessFactRows: counts.facts,
      inferenceCalls: 0,
      provider: 'recorded native SDK transport; not live model behavior',
    }));
  } finally {
    await persistent.end().catch(() => {});
    await app.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
