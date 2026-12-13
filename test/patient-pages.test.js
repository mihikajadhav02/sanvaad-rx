// Patient page, pre-filled cart and the chemist's page on real phone widths (360, 390) and a tablet
// (768), in Marathi, Hindi and English, with normal and large text, in a real browser (Playwright).
// For each: no sideways scroll, nothing sticking out, no button text cut off, every button named,
// thumb-sized buttons on phones, no console errors, no failed or third-party requests; a screenshot of each.
//
// Playwright is not a dependency of the app: if it (or a Chromium/Chrome) cannot be found, these
// tests are skipped with the reason. They use a local or global `playwright` install, or the
// module named by PLAYWRIGHT_MODULE; Chrome via CHROME_PATH or Playwright's own Chromium.
// Screenshots go to SCREENSHOT_DIR (default: <OS temp>/sanvaad-patient-pages, files overwritten each run).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startTestServer } from './helpers/server.js';

process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;

async function loadPlaywright() {
  const tries = [() => import('playwright')];
  if (process.env.PLAYWRIGHT_MODULE) tries.push(() => createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE));
  tries.push(() => {
    const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
    return createRequire(path.join(root, 'noop.js'))('playwright');
  });
  for (const t of tries) {
    try {
      const m = await t();
      if (m?.chromium) return m;
      if (m?.default?.chromium) return m.default;
    } catch {}
  }
  return null;
}

async function launch(pw) {
  const options = [
    process.env.CHROME_PATH && { executablePath: process.env.CHROME_PATH },
    {},
    { channel: 'chrome' },
    ...['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter((p) => fs.existsSync(p)).map((p) => ({ executablePath: p })),
  ].filter(Boolean);
  for (const o of options) {
    try {
      return await pw.chromium.launch({ ...o, args: ['--no-sandbox'] });
    } catch {}
  }
  return null;
}

const pw = await loadPlaywright();
let browser = pw && (await launch(pw));
const skip = !pw ? 'Playwright not installed (npm i -g playwright, or set PLAYWRIGHT_MODULE)' : !browser ? 'no Chromium or Chrome found (set CHROME_PATH)' : false;

const WIDTHS = [360, 390, 768];
const LANGS = ['mr', 'hi', 'en'];
const shotDir = process.env.SCREENSHOT_DIR || path.join(os.tmpdir(), 'sanvaad-patient-pages'); // overwritten each run
fs.mkdirSync(shotDir, { recursive: true });

let base, stop, visitId;
const post = async (url, body) => {
  const r = await fetch(`${base}/api${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, ...(await r.json()) };
};

before(async () => {
  if (skip) return;
  ({ base, stop } = await startTestServer('sanvaad-pages'));
  // A visit approved through the API, the way the clinic does it: three medicines, then "yes".
  const open = await post('/visits/open/p-irfan', { fresh: true });
  visitId = open.visit.id;
  if (open.visit.consentPrompt) await post(`/visits/${visitId}/consent`, { text: 'haan', source: 'voice' });
  const d = await post(`/visits/${visitId}/utterance`, { speaker: 'doctor', text: 'Paracetamol 650 teen vela paach divas. Azithromycin 500 roz ek vela teen divas. Pantoprazole 40 roz ek baar khaane se pehle paanch din.' });
  assert.deepEqual(d.visit.draft.medicines.map((m) => m.generic), ['Paracetamol', 'Azithromycin', 'Pantoprazole']);
  const ok = await post(`/visits/${visitId}/confirm`, { answer: 'yes' });
  assert.equal(ok.visit.status, 'approved');
  // Orders so the cost card shows a status and the chemist's page has something to show.
  assert.equal((await post(`/visits/${visitId}/pharmacy/order`, { pharmacyId: 'online', choice: 'generic' })).status, 200);
  assert.equal((await post(`/visits/${visitId}/pharmacy/order`, { pharmacyId: 'ph-1' })).status, 200);
  console.log(`# screenshots: ${shotDir}`);
});
after(async () => {
  await browser?.close();
  await stop?.();
});

const PAGES = {
  patient: { url: (lang) => `/p/${visitId}?lang=${lang}`, ready: '#pv-meds .med' },
  cart: { url: (lang) => `/cart/${visitId}?lang=${lang}`, ready: '#items .row' },
  pharmacy: { url: (lang) => `/pharmacy/ph-1?lang=${lang}`, ready: '.order' },
};

/** A phone-like context that records console errors, page errors, failed and third-party requests. */
async function openPage(width, { big = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, isMobile: width < 768, hasTouch: width < 768, locale: 'en-IN' });
  await ctx.addInitScript((on) => {
    try {
      localStorage.setItem('sanvaad.bigText', on ? '1' : '0');
    } catch {}
  }, big);
  const problems = [];
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== base) {
      problems.push(`third-party request: ${u.href}`);
      return route.abort();
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('requestfailed', (r) => !/^https?:/.test(r.url()) || problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && problems.push(`HTTP ${r.status()}: ${r.url()}`));
  return { ctx, page, problems };
}

/** Layout and naming checks run inside the page. */
function audit(phone) {
  const vw = document.documentElement.clientWidth;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const out = { scroll: document.documentElement.scrollWidth - window.innerWidth, outside: [], clipped: [], unnamed: [], small: [] };
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 || r.left < -1) out.outside.push(`${el.tagName.toLowerCase()}#${el.id}.${el.className} [${Math.round(r.left)}, ${Math.round(r.right)}]`);
  }
  const label = (el) => {
    const by = el.getAttribute('aria-labelledby');
    return (el.getAttribute('aria-label') || (by && by.split(/\s+/).map((i) => document.getElementById(i)?.textContent || '').join(' ')) || el.innerText || el.textContent || el.title || '').trim();
  };
  for (const el of document.querySelectorAll('button, [role="button"], a[href], input:not([type="hidden"])')) {
    const name = el.tagName === 'INPUT' ? (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.placeholder || '').trim() : label(el);
    // A name must say something: letters or digits (an arrow or emoji alone is not a name).
    if (!/[\p{L}\p{N}]/u.test(name)) out.unnamed.push(el.outerHTML.slice(0, 120));
    if (!visible(el) || el.tagName === 'INPUT') continue;
    if (el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflow !== 'visible') out.clipped.push(`${el.tagName.toLowerCase()} "${name}" ${el.scrollWidth}>${el.clientWidth}`);
    const r = el.getBoundingClientRect();
    if (phone && el.tagName === 'BUTTON' && (r.height < 44 || r.width < 44)) out.small.push(`"${name}" ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  return out;
}

/** Open each page in one language and text size, screenshot it, and run the audit. */
async function checkLanguage(width, lang, big) {
  const { ctx, page, problems } = await openPage(width, { big });
  try {
    for (const [name, p] of Object.entries(PAGES)) {
      const where = `${name} @${width}px ${lang}${big ? ' large text' : ''}`;
      await page.goto(`${base}${p.url(lang)}`, { waitUntil: 'load' });
      await page.waitForSelector(p.ready, { timeout: 10000 });
      if (name === 'patient') await page.waitForSelector('#pv-cost-status:not(:empty)', { timeout: 10000 });
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.evaluate(() => document.documentElement.lang), lang, `${where}: page language`);
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('big-text')), big, `${where}: large text`);
      const a = await page.evaluate(audit, width < 768);
      await page.screenshot({ path: path.join(shotDir, `${name}-${width}-${lang}${big ? '-big' : ''}.png`), fullPage: true, type: 'png' });
      assert.ok(a.scroll <= 0, `${where}: scrolls sideways by ${a.scroll}px`);
      assert.deepEqual(a.outside, [], `${where}: elements outside the screen`);
      assert.deepEqual(a.clipped, [], `${where}: button text cut off`);
      assert.deepEqual(a.unnamed, [], `${where}: controls without a name`);
      assert.deepEqual(a.small, [], `${where}: buttons smaller than 44px`);
      assert.deepEqual(problems.splice(0), [], `${where}: console errors or failed requests`);
    }
  } finally {
    await ctx.close();
  }
}

// One test per width; the three languages (normal and large text) run side by side to keep the
// file inside the suite's per-file time limit.
for (const width of WIDTHS) {
  test(`${width}px: patient, cart and pharmacy pages fit, are named and error-free in mr, hi, en (normal and large text)`, { skip }, async () => {
    const runs = LANGS.flatMap((lang) => [false, true].map((big) => checkLanguage(width, lang, big)));
    const results = await Promise.allSettled(runs);
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length) throw failed[0].reason;
  });
}

test('patient page on a phone: header keeps A+ beside the name, languages below; switching language works', { skip }, async () => {
  const { ctx, page, problems } = await openPage(360);
  try {
    await page.goto(`${base}/p/${visitId}?lang=mr`);
    await page.waitForSelector('#pv-meds .med');
    const box = async (s) => page.locator(s).boundingBox();
    const [name, big, langs] = [await box('#pv-name'), await box('#pv-big'), await box('.pv-langs')];
    assert.ok(big.y < name.y + name.height && big.x > name.x, 'A+ sits on the name row');
    assert.ok(langs.y >= name.y + name.height - 1 && langs.width > 300, 'languages get their own full-width row');
    await page.click('[data-lang="hi"]');
    await page.waitForFunction(() => document.documentElement.lang === 'hi');
    assert.match(await page.textContent('#pv-play-label'), /सुनिए/);
    await page.click('#pv-big');
    assert.equal(await page.getAttribute('#pv-big', 'aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'large text still fits');
    assert.deepEqual(problems, []);
  } finally {
    await ctx.close();
  }
});

test('cart: opens in the patient’s language, generic/brand switch, order placed in that language, link back', { skip }, async () => {
  const { ctx, page, problems } = await openPage(390);
  try {
    await page.goto(`${base}/cart/${visitId}`); // no ?lang: Irfan's language is Hindi
    await page.waitForSelector('#items .row');
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'hi');
    assert.match(await page.textContent('#items'), /15 गोलियां/);
    const generic = await page.textContent('#total');
    await page.click('[data-choice="brand"]');
    assert.equal(await page.getAttribute('[data-choice="brand"]', 'aria-pressed'), 'true');
    assert.notEqual(await page.textContent('#total'), generic);
    await page.click('[data-lang="mr"]');
    assert.match(page.url(), /\?lang=mr$/);
    assert.equal(await page.getAttribute('#back', 'href'), `/p/${visitId}?lang=mr`);
    await page.click('#order');
    await page.waitForSelector('#ok:not([hidden])');
    assert.match(await page.textContent('#ok'), /^✓ ऑर्डर दिली \(डेमो\)/);
    assert.equal(await page.isDisabled('#order'), true);
    assert.deepEqual(problems, []);
  } finally {
    await ctx.close();
  }
});

test('pharmacy page: status buttons move the order along, language remembered, focus kept across refresh', { skip }, async () => {
  const { ctx, page, problems } = await openPage(360);
  try {
    await page.clock.install();
    await page.goto(`${base}/pharmacy/ph-1`);
    await page.waitForSelector('.order');
    await page.click('[data-lang="mr"]');
    assert.equal(await page.textContent('.order [data-status="received"]'), 'नवीन');
    assert.equal(await page.getAttribute('.order [data-status="received"]', 'aria-pressed'), 'true', 'a new order starts at "New"');
    await page.click('.order [data-status="ready"]');
    await page.waitForFunction(() => document.querySelector('.order [data-status="ready"]')?.getAttribute('aria-pressed') === 'true');
    const orders = await (await fetch(`${base}/api/pharmacy/ph-1/orders`)).json();
    assert.equal(orders.orders[0].status, 'ready');
    await page.focus('.order [data-status="collected"]');
    const focusedOrder = await page.getAttribute('.order', 'data-id');
    // A new order arrives while the chemist is on a button: the list changes, the focus stays.
    const before = await page.locator('.order').count();
    assert.equal((await post(`/visits/${visitId}/pharmacy/order`, { pharmacyId: 'ph-1' })).status, 200);
    await page.clock.runFor(5100); // one refresh cycle
    await page.waitForFunction((n) => document.querySelectorAll('.order').length === n + 1, before);
    assert.deepEqual(await page.evaluate(() => [document.activeElement?.dataset.status, document.activeElement?.closest('.order')?.dataset.id]), ['collected', focusedOrder], 'polling does not steal focus');
    await page.goto(`${base}/pharmacy/ph-1`);
    await page.waitForSelector('.order');
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'mr', 'language remembered on this phone');
    assert.deepEqual(problems, []);
  } finally {
    await ctx.close();
  }
});
