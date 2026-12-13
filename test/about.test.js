// Product page: /about and /about/ both serve public/about/index.html (no redirect), with its images.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer } from './helpers/server.js';

let base, stopServer;
before(async () => {
  ({ base, stop: stopServer } = await startTestServer('sanvaad-about'));
});
after(() => stopServer());

test('/about and /about/ serve the product page', async () => {
  const file = fs.readFileSync(new URL('../public/about/index.html', import.meta.url), 'utf8');
  for (const p of ['/about', '/about/']) {
    const r = await fetch(`${base}${p}`, { redirect: 'manual' });
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.equal(await r.text(), file, p);
    // No Content-Security-Policy is set, so the page's Google Fonts are not blocked.
    assert.equal(r.headers.get('content-security-policy'), null);
  }
  for (const img of file.match(/src="\/about\/[\w.-]+"/g)) {
    const r = await fetch(`${base}${img.slice(5, -1)}`);
    assert.equal(r.status, 200, img);
    assert.match(r.headers.get('content-type'), /image\/png/);
  }
});

test('the app and the product page link to each other', () => {
  const app = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(app, /<a class="app-brand" href="\/about"/);
  const about = fs.readFileSync(new URL('../public/about/index.html', import.meta.url), 'utf8');
  assert.match(about, /href="\/"/); // "Try it live" opens this server's app, not a hard-coded host
  assert.doesNotMatch(about, /href="https:\/\/sanvaad-rx\.onrender\.com"/);
});
