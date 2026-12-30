// The dev harness + net.js mock adapter: RPC into PGlite, broadcast/presence relay, storage.
// cd tests && node --test harness.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, ADMIN } from './harness.mjs';

let env;
before(async () => { env = await startEnv(); });
after(async () => { await env.close(); });

test('rpc reaches PGlite', async () => {
  const page = await env.open('/', 'r=x', { admin: true });
  const name = await page.evaluate(async () => {
    const net = PapanNet.create();
    const { token } = await net.rpc('papan_board_create', { p_name: 'Sarah' });
    return (await net.rpc('papan_board_get', { p_token: token })).name;
  });
  assert.equal(name, 'Sarah');
  const err = await page.evaluate(async () => {
    localStorage.removeItem('papan-mock-admin');
    try { await PapanNet.create().rpc('papan_board_create', { p_name: 'X' }); } catch (e) { return e.message; }
  });
  assert.match(err, /not_admin/);
  await page.close();
});

test('isAdmin follows the mock sign-in', async () => {
  const page = await env.open('/', 'r=x');
  assert.equal(await page.evaluate(() => PapanNet.create().isAdmin()), false);
  assert.equal(await page.evaluate(async (e) => { const n = PapanNet.create(); await n.signIn(e, 'pw'); return n.isAdmin(); }, ADMIN), true);
  await page.close();
});

test('broadcast reaches the other context, not the sender', async () => {
  const ctxB = await env.otherBrowser();
  const a = await env.open('/', 'r=x');
  const b = await env.open('/', 'r=x', { ctx: ctxB });
  const listen = (p) => p.evaluate(() => new Promise((ready) => {
    window.got = [];
    window.ch = PapanNet.create().channel('room1', { onBroadcast: (ev, pl) => window.got.push([ev, pl]), onPresence: (l) => { window.pres = l; }, onStatus: (s) => { if (s === 'SUBSCRIBED') ready(); } });
  }));
  await listen(a); await listen(b);
  await a.evaluate(() => window.ch.send('mark', { id: 'm1' }));
  await b.waitForFunction(() => window.got.length === 1);
  assert.deepEqual(await b.evaluate(() => window.got), [['mark', { id: 'm1' }]]);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(await a.evaluate(() => window.got), []);
  await a.close(); await b.close(); await ctxB.close();
});

test('presence lists both clients and drops a closed one', async () => {
  const ctxB = await env.otherBrowser();
  const a = await env.open('/', 'r=x');
  const b = await env.open('/', 'r=x', { ctx: ctxB });
  for (const [p, name] of [[a, 'Tutor'], [b, 'Rina']]) {
    await p.evaluate((name) => new Promise((ready) => {
      window.ch = PapanNet.create().channel('room2', { onBroadcast() {}, onPresence: (l) => { window.pres = l; },
        onStatus: (s) => { if (s === 'SUBSCRIBED') { window.ch.track({ client: name, name, tutor: name === 'Tutor' }); ready(); } } });
    }), name);
  }
  await a.waitForFunction(() => window.pres && window.pres.length === 2);
  assert.deepEqual((await a.evaluate(() => window.pres)).map((m) => m.name).sort(), ['Rina', 'Tutor']);
  await b.close();
  await a.waitForFunction(() => window.pres.length === 1);
  await a.close(); await ctxB.close();
});

test('upload then storage() counts bytes; remove deletes', async () => {
  const page = await env.open('/', 'r=x', { admin: true });
  const out = await page.evaluate(async () => {
    const net = PapanNet.create();
    const path = crypto.randomUUID() + '.pdf';
    await net.upload(path, new Blob([new Uint8Array(1234)], { type: 'application/pdf' }));
    const fetched = (await (await fetch(net.fileUrl(path))).arrayBuffer()).byteLength;
    const s1 = await net.rpc('papan_board_storage', {});
    await net.remove([path]);
    const s2 = await net.rpc('papan_board_storage', {});
    const gone = (await fetch(net.fileUrl(path))).status;
    return { fetched, b1: s1.bytes, b2: s2.bytes, gone };
  });
  assert.equal(out.fetched, 1234); assert.equal(out.b1 - out.b2, 1234); assert.equal(out.gone, 404);
  await page.close();
});

test('failRpc makes the next calls fail', async () => {
  const page = await env.open('/', 'r=x');
  env.failRpc(1);
  const r = await page.evaluate(async () => {
    const net = PapanNet.create(); const out = [];
    for (let i = 0; i < 2; i++) { try { await net.rpc('papan_board_get', { p_token: 'none' }); out.push('ok'); } catch (e) { out.push('fail'); } }
    return out;
  });
  assert.deepEqual(r, ['fail', 'ok']);
  await page.close();
});

test('libraries load from local node_modules in mock mode', async () => {
  const page = await env.open('/', 'r=x');
  const n = await page.evaluate(async () => {
    const lib = await import(PapanNet.create().lib('pdfjs'));
    return typeof lib.getDocument;
  });
  assert.equal(n, 'function');
  assert.deepEqual(env.errors, []);
  await page.close();
});
