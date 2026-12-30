// Dark/light switch (theme.js + theme.css) on the board, the admin page and the help manual.
// cd tests && node --test --test-concurrency=1 theme.e2e.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './harness.mjs';

let env;
before(async () => { env = await startEnv(); });
after(async () => { await env.close(); });

const bg = (page, sel = 'body') => page.$eval(sel, (e) => getComputedStyle(e).backgroundColor);
const lum = (rgb) => { const [r, g, b] = rgb.match(/\d+/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
async function boardRoom() {
  const { token } = await env.createRoom('Sarah');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  return token;
}

test('the board follows the computer: dark toolbar, the paper stays paper', async () => {
  const token = await boardRoom();
  const p = await env.open('/', 'r=' + token, { admin: true, dark: true });
  await p.waitForSelector('.page');
  assert.equal(await p.$eval('html', (e) => e.dataset.theme), 'dark');
  assert.ok(lum(await bg(p, '.bar')) < 0.2, 'toolbar is dark');
  assert.ok(lum(await bg(p)) < 0.2, 'around the pages is dark');
  assert.equal(await bg(p, '.page'), 'rgb(255, 255, 255)');
  await p.waitForSelector('.bar #theme-toggle');
  await p.close();
});

test('the switch flips the theme and every Papan page remembers it', async () => {
  const token = await boardRoom();
  const ctx = await env.otherBrowser();
  const p = await env.open('/', 'r=' + token, { ctx, admin: true, dark: false });
  await p.waitForSelector('.bar #theme-toggle');
  assert.ok(lum(await bg(p, '.bar')) > 0.8, 'light toolbar');
  await p.click('#theme-toggle');
  assert.equal(await p.$eval('html', (e) => e.dataset.theme), 'dark');
  const q = await env.open('/admin/', '', { ctx, admin: true, dark: false });
  assert.equal(await q.$eval('html', (e) => e.dataset.theme), 'dark', 'the admin page opens dark too');
  await q.waitForSelector('.topbar #theme-toggle');
  await q.click('#theme-toggle');
  assert.equal(await q.$eval('html', (e) => e.dataset.theme), 'light');
  await ctx.close();
});

test('the help manual follows the theme; print stays white', async () => {
  const p = await env.open('/help/', '', { dark: true });
  assert.ok(lum(await bg(p)) < 0.2, 'dark page');
  await p.waitForSelector('.top #theme-toggle');
  await p.emulateMediaType('print');
  assert.ok(lum(await bg(p)) > 0.95, 'prints on white');
  await p.close();
});
