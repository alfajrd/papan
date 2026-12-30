// Dev/test backend for / and /admin/ (dev/ and tests/ need not be deployed).
// A static server over the repo folder plus a fake Supabase that dev/mock-net.js talks to:
//   POST /__mock/rpc {fn, args, email}  → runs the real migration's functions in PGlite → {data} | {error}
//   GET  /__mock/events?ch=&client=     → SSE: {type:'broadcast', event, payload} | {type:'presence', list}
//   POST /__mock/send {ch, event, payload, from}   POST /__mock/track {ch, client, meta}
//   PUT|GET|DELETE /__mock/storage/<bucket>/<path> (also mirrored into the stub storage.objects)
//   GET  /__lib/<package>/...           → tests/node_modules (pdf.js, pdf-lib)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import zlib from 'node:zlib';
import { loadDb, asUser, call, ADMIN } from './db.mjs';

export { ADMIN };
export const ROOT = fileURLToPath(new URL('../', import.meta.url));
const LIBS = fileURLToPath(new URL('./node_modules/', import.meta.url));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';   // set CHROME on Linux/Windows
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.png': 'image/png', '.css': 'text/css',
  '.pdf': 'application/pdf', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json' };

const body = (req) => new Promise((ok) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); });
const json = (res, code, v) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };

export async function startServer({ port = 0 } = {}) {
  const db = await loadDb();
  let queue = Promise.resolve(), failing = 0; const slow = {};
  const serial = (fn) => (queue = queue.then(fn, fn));
  const channels = new Map();          // ch → Map(client → {res, meta})
  const files = new Map();             // 'bucket/path' → {buf, type}

  const presence = (ch) => {
    const m = channels.get(ch); if (!m) return;
    const list = [...m.values()].filter((c) => c.meta).map((c) => c.meta);
    for (const c of m.values()) c.res.write(`data: ${JSON.stringify({ type: 'presence', list })}\n\n`);
  };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = decodeURIComponent(u.pathname);
    try {
      if (p === '/__mock/rpc' && req.method === 'POST') {
        const { fn, args, email } = JSON.parse(await body(req));
        if (failing > 0) { failing--; return json(res, 503, { error: 'offline (mock)' }); }
        const out = await serial(async () => {
          await asUser(db, email || null);
          try { return { data: await call(db, fn, args || {}) }; } catch (e) { return { error: e.message }; }
        });
        if (slow[fn]) await new Promise((r) => setTimeout(r, slow[fn]));   // answer late, with the state from before the wait
        return json(res, 200, out);
      }
      if (p === '/__mock/events') {
        const ch = u.searchParams.get('ch'), client = u.searchParams.get('client');
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': hi\n\n');
        if (!channels.has(ch)) channels.set(ch, new Map());
        channels.get(ch).set(client, { res, meta: null });
        res.write(`data: ${JSON.stringify({ type: 'status', status: 'SUBSCRIBED' })}\n\n`);
        presence(ch);
        req.on('close', () => { const m = channels.get(ch); if (m) { m.delete(client); presence(ch); } });
        return;
      }
      if (p === '/__mock/send' && req.method === 'POST') {
        const { ch, event, payload, from } = JSON.parse(await body(req));
        for (const [id, c] of channels.get(ch) || []) if (id !== from) c.res.write(`data: ${JSON.stringify({ type: 'broadcast', event, payload })}\n\n`);
        return json(res, 200, { ok: true });
      }
      if (p === '/__mock/track' && req.method === 'POST') {
        const { ch, client, meta } = JSON.parse(await body(req));
        const c = channels.get(ch) && channels.get(ch).get(client);
        if (c) { c.meta = meta; presence(ch); }
        return json(res, 200, { ok: true });
      }
      if (p.startsWith('/__mock/storage/')) {
        const key = p.slice('/__mock/storage/'.length), [bucket, ...rest] = key.split('/'), name = rest.join('/');
        if (req.method === 'PUT') {
          const buf = await body(req);
          files.set(key, { buf, type: req.headers['content-type'] || 'application/octet-stream' });
          await serial(() => db.query(`insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)`, [bucket, name, JSON.stringify({ size: buf.length })]));
          return json(res, 200, { ok: true });
        }
        if (req.method === 'DELETE') {
          files.delete(key);
          await serial(() => db.query(`delete from storage.objects where bucket_id = $1 and name = $2`, [bucket, name]));
          return json(res, 200, { ok: true });
        }
        const f = files.get(key);
        if (!f) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': f.type }); return res.end(f.buf);
      }
      const file = p.startsWith('/__lib/') ? path.join(LIBS, p.slice(7)) : path.join(ROOT, p.endsWith('/') ? p + 'index.html' : p);
      const b = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(b);
    } catch (e) {
      if (!res.headersSent) { res.writeHead(404); res.end(); }
    }
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const origin = `http://localhost:${server.address().port}`;

  return {
    origin, db, files,
    failRpc(n) { failing = n; },
    slowRpc(fn, ms) { if (ms) slow[fn] = ms; else delete slow[fn]; },
    // put a file straight into storage (as the admin page would) and describe it for papan_board_start / add_file
    async putFile(buf, { kind = 'pdf', name, pages = 1, ext } = {}) {
      const p = crypto.randomUUID() + '.' + (ext || (kind === 'pdf' ? 'pdf' : 'png'));
      files.set('papan-board/' + p, { buf: Buffer.from(buf), type: kind === 'pdf' ? 'application/pdf' : 'image/' + (ext === 'jpg' ? 'jpeg' : ext || 'png') });
      await serial(() => db.query(`insert into storage.objects (bucket_id, name, metadata) values ('papan-board', $1, $2)`, [p, JSON.stringify({ size: buf.length })]));
      return { path: p, name: name || (kind === 'pdf' ? 'Lesson.pdf' : 'screenshot.png'), kind, pages, bytes: buf.length };
    },
    // call a function as the admin (or anon with admin=false)
    rpc(fn, args = {}, admin = true) {
      return serial(async () => { await asUser(db, admin ? ADMIN : null); try { return await call(db, fn, args); } finally { await asUser(db, null); } });
    },
    // a room for tests that check other things: white paper and the normal margin (new rooms default to black + wide)
    async createRoom(name) {
      const r = await this.rpc('papan_board_create', { p_name: name });
      await this.rpc('papan_board_set_paper', { p_token: r.token, p_page: null, p_paper: 'plain' });
      await this.rpc('papan_board_set_wide', { p_token: r.token, p_wide: false });
      return r;
    },
    async close() { for (const m of channels.values()) for (const c of m.values()) c.res.end(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await db.close(); },
    server,
  };
}

export async function startEnv(opts = {}) {
  const srv = await startServer(opts);
  const { default: puppeteer } = await import('puppeteer-core');
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const errors = [], closeServer = srv.close;
  return Object.assign(srv, {
    browser, errors,
    // open a page; ctx = a browser context (separate localStorage = another person's browser); admin = mock-signed-in admin
    async open(p, query = '', { ctx = null, admin = false, viewport = null, dark = null } = {}) {
      const page = await (ctx || browser).newPage();
      if (viewport) await page.setViewport(viewport);
      if (dark !== null) await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]);
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('dialog', (d) => d.accept());
      if (process.env.DEBUG) page.on('console', (m) => console.log('C:', m.text()));
      if (admin) await page.evaluateOnNewDocument((e) => localStorage.setItem('papan-mock-admin', e), ADMIN);
      await page.goto(`${srv.origin}${p}?mock=1${query ? '&' + query : ''}`, { waitUntil: 'networkidle2' });
      return page;
    },
    async otherBrowser() { return browser.createBrowserContext(); },
    async close() { await browser.close(); await closeServer(); },
  });
}

// ── fixtures ────────────────────────────────────────────────────────
export async function makePdf(pages = 3, size = [612, 792]) {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) doc.addPage(size).drawText('Page ' + i, { x: 72, y: size[1] - 100, size: 36, font });
  return doc.save();
}

// a solid-colour PNG (w×h) without any image library
export function makePng(w = 400, h = 300, rgb = [230, 240, 255]) {
  const crc = (b) => zlib.crc32(b);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td) >>> 0);
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3); for (let x = 0; x < w; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
