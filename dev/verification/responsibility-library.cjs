// End-to-end check of the Responsibilities library on the local test café (Harbor Quay Café): real Next.js app, real
// PostgreSQL with every migration, the Supabase stand-in and the Agents API emulator. No OpenAI or café tokens are used.
// Run: AICAFE_TEST_PGMQ_SQL=<pinned pgmq.sql> node dev/verification/responsibility-library.cjs [--no-build]
// For every card it proves: the card shows, starts off, never shows the owner the employee's instructions, reaches only
// its own employee's new sessions once on, and leaves that employee exactly as before once off.
const { startApp, seed, ownerEmail, ownerPassword } = require("./app-fixture.cjs");

const assert = (ok, message) => { if (!ok) throw new Error(message); };
assert.ok = assert;
assert.equal = (actual, expected, message) => assert(actual === expected, `${message ?? "expected equal"}: ${String(actual)} !== ${String(expected)}`);
assert.deepEqual = (actual, expected, message) => assert(JSON.stringify(actual) === JSON.stringify(expected), message ?? "expected the same");

(async () => {
  const app = await startApp({ port: 3110, build: !process.argv.includes("--no-build") });
  try {
    await seed(app);
    const login = await fetch(app.supabase.url + "/auth/v1/token?grant_type=password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: ownerEmail, password: ownerPassword }) });
    const { access_token: bearer } = await login.json();
    const raw = (p, init = {}) => fetch(app.url + p, { ...init, headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" } });
    const call = async (p, init = {}) => {
      const r = await raw(p, init);
      if (!r.ok) throw new Error(`${init.method ?? "GET"} ${p} -> ${r.status} ${await r.text()}`);
      return r.status === 204 ? null : r.json();
    };
    const { employees } = await call("/api/workforce");
    const byName = Object.fromEntries(employees.map(e => [e.name, e]));
    const library = id => call(`/api/workforce/${id}/responsibilities`);
    const flip = (id, card, active) => call(`/api/workforce/${id}/responsibilities/${encodeURIComponent(card)}`, { method: "PATCH", body: JSON.stringify({ active }) });
    let turn = 0;
    // A new conversation is a new native session; its instructions are exactly what the employee is sent.
    const sent = async id => {
      turn += 1;
      const { id: session } = await call(`/api/workforce/${id}/conversations`, { method: "POST", body: JSON.stringify({ requestId: crypto.randomUUID(), title: "Check " + turn, input: [{ type: "input_text", text: "What's on today?" }] }) });
      const native = app.agents.api.sessions.get(session);
      assert.ok(native?.instructions, "session instructions recorded");
      // A note's load time is the only part that changes from one session to the next.
      return native.instructions.replace(/Loaded \d{4}-\d\d-\d\dT[\d:.]+Z/g, "Loaded <time>");
    };
    const same = (actual, expected, message) => {
      if (actual === expected) return;
      let i = 0; while (actual[i] === expected[i]) i++;
      throw new Error(`${message}: differs at ${i}\n- ${JSON.stringify(expected.slice(i - 80, i + 300))}\n+ ${JSON.stringify(actual.slice(i - 80, i + 300))}`);
    };
    const libraryIds = new Map();
    const baseline = new Map();
    let cards = 0;
    for (const name of ["Alex", "Leo", "Maya", "Olivia", "Luna"]) {
      const { id } = byName[name];
      const view = await library(id);
      libraryIds.set(name, view.cards.map(c => c.id));
      assert.ok(view.cards.length >= 6, `${name} has cards`);
      assert.ok(view.cards.every(c => c.active === false), `${name}'s cards all start off`);
      assert.ok(view.cards.every(c => !("instructions" in c)), `${name}'s instructions are never sent to the owner`);
      assert.deepEqual(view.own, []);
      baseline.set(name, await sent(id));
      assert.ok(!baseline.get(name).includes("Responsibilities the owner switched on"), "nothing extra while nothing is on");
      console.log(`${name}: ${view.cards.length} cards shown, all off; groups: ${[...new Set(view.cards.map(c => c.group))].join(", ")}`);
    }
    // One card at a time: on reaches its own employee, off returns that employee to the exact instructions it had.
    for (const name of libraryIds.keys()) {
      const { id } = byName[name];
      for (const card of libraryIds.get(name)) {
        assert.equal((await flip(id, card, true)).active, true);
        const on = await sent(id);
        assert.ok(on.includes(card + " "), `${card} reaches ${name}`);
        assert.ok(on.startsWith(baseline.get(name).split("\n\n")[0]), `${name}'s own prompt is unchanged`);
        for (const other of [...libraryIds.values()].flat()) if (other !== card) assert.ok(!on.includes(other + " "), `${other} is not on`);
        assert.equal((await flip(id, card, false)).active, false);
        same(await sent(id), baseline.get(name), `${name} goes quiet once ${card} is off`);
        cards += 1;
      }
    }
    console.log(`Each of ${cards} cards: on reached only its own employee; off restored the exact instructions`);
    // Everything on at once: each employee carries only its own cards.
    for (const [name, ids] of libraryIds) for (const card of ids) await flip(byName[name].id, card, true);
    for (const [name, ids] of libraryIds) {
      const on = await sent(byName[name].id);
      for (const card of ids) assert.ok(on.includes(card + " "), `${card} on for ${name}`);
      for (const [other, otherIds] of libraryIds) if (other !== name) for (const card of otherIds) assert.ok(!on.includes(card + " "), `${card} stays with ${other}`);
    }
    for (const [name, ids] of libraryIds) for (const card of ids) await flip(byName[name].id, card, false);
    for (const name of libraryIds.keys()) same(await sent(byName[name].id), baseline.get(name), `${name} back to exactly as before`);
    console.log("All cards on at once: each employee carried only its own; all off: every prompt byte-identical to before");
    // Standing work that already ran today moves to a successor that carries the change, both ways.
    const standing = async name => (await call("/api/workforce")).employees.find(e => e.name === name).conversationId;
    const normalized = text => text.replace(/Loaded \d{4}-\d\d-\d\dT[\d:.]+Z/g, "Loaded <time>");
    const before = await standing("Olivia");
    assert.ok(app.agents.api.sessions.get(before).turns.some(t => t.status === "completed"), "Olivia's standing work has already run today");
    const card = libraryIds.get("Olivia")[0];
    await flip(byName.Olivia.id, card, true);
    const onSession = await standing("Olivia");
    assert.ok(onSession !== before, "switching on renews today's standing work");
    assert.ok(app.agents.api.sessions.get(onSession).instructions.includes(card + " "), "renewed standing work carries the card");
    await flip(byName.Olivia.id, card, false);
    const offSession = await standing("Olivia");
    assert.ok(offSession !== onSession, "switching off renews it again");
    same(normalized(app.agents.api.sessions.get(offSession).instructions), normalized(app.agents.api.sessions.get(before).instructions), "renewed standing work is back to exactly what it had");
    console.log("Standing work that ran today: switching on and off each moved it to a successor with the new instructions");
    // A card can't be switched on for another employee, or one that doesn't exist.
    assert.equal((await raw(`/api/workforce/${byName.Leo.id}/responsibilities/${encodeURIComponent(libraryIds.get("Alex")[0])}`, { method: "PATCH", body: JSON.stringify({ active: true }) })).status, 404);
    assert.equal((await raw(`/api/workforce/${byName.Leo.id}/responsibilities/AICAFE:not-a-card`, { method: "PATCH", body: JSON.stringify({ active: true }) })).status, 404);
    // The owner's own responsibility starts off, reaches only its employee once on, and goes quiet when off.
    const own = await call(`/api/workforce/${byName.Maya.id}/responsibilities`, { method: "POST", body: JSON.stringify({ title: "Pastry case at 2 PM", instructions: "Every weekday at 2 PM ask the person on shift what's left and tell me if anything ran out." }) });
    assert.equal(own.active, false);
    assert.equal(await sent(byName.Maya.id), baseline.get("Maya"));
    await flip(byName.Maya.id, own.card_id, true);
    assert.ok((await sent(byName.Maya.id)).includes(own.card_id + " Pastry case at 2 PM:"));
    assert.ok(!(await sent(byName.Leo.id)).includes(own.card_id));
    await flip(byName.Maya.id, own.card_id, false);
    assert.equal(await sent(byName.Maya.id), baseline.get("Maya"));
    console.log("Your own: added off, reached only Maya once on, quiet once off; other employees' cards refused");
    console.log(`Responsibilities library verified end to end in ${turn} native sessions on the test café.`);
  } finally {
    await app.stop();
  }
})().catch(error => { console.error(error); process.exit(1); });
