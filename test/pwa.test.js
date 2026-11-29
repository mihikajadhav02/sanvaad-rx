// Installable app (PWA): manifests, icons and an app-shell-only service worker.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers/server.js';

process.env.SANVAAD_SKIP_DOTENV = '1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-pwa-'));
process.env.DATA_DIR = tmp;
let base, stopServer;
before(async () => {
  ({ base, stop: stopServer } = await startTestServer());
});
after(async () => {
  await stopServer?.();
  fs.rmSync(tmp, { recursive: true, force: true });
});
const pngSize = (buf) => [buf.readUInt32BE(16), buf.readUInt32BE(20)];

test('workspace manifest, icons (any + maskable) and the head links', async () => {
  const r = await fetch(`${base}/manifest.webmanifest`);
  assert.equal(r.status, 200);
  const m = await r.json();
  assert.deepEqual([m.start_url, m.display, m.theme_color], ['/', 'standalone', '#0f766e']);
  for (const icon of m.icons) {
    const buf = Buffer.from(await (await fetch(`${base}${icon.src}`)).arrayBuffer());
    assert.equal(buf.subarray(1, 4).toString(), 'PNG', icon.src);
    assert.deepEqual(pngSize(buf), icon.sizes.split('x').map(Number), icon.src);
  }
  assert.ok(m.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'));
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /<link rel="apple-touch-icon"/);
});

test('patient page: its own manifest so the home-screen icon opens that page', async () => {
  const r = await fetch(`${base}/p/abc-123/manifest.webmanifest`);
  assert.match(r.headers.get('content-type'), /application\/manifest\+json/);
  const m = await r.json();
  assert.deepEqual([m.start_url, m.scope, m.short_name], ['/p/abc-123', '/p/abc-123', 'My medicines']);
});

test('service worker caches the app shell only: never /api or /print, network first', async () => {
  const sw = await (await fetch(`${base}/sw.js`)).text();
  assert.match(sw, /if \(url\.pathname\.startsWith\('\/api'\) \|\| url\.pathname\.startsWith\('\/print'\)\) return;/);
  assert.match(sw, /fetch\(e\.request\)\s*\.then/); // network first
});
