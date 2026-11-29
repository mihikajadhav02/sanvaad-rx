// Deployment settings (Railway / Docker): port, public link base, caps. Runs in its own process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const read = (env) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
  "const { config } = await import('./server/config.js'); const { limits } = await import('./server/usage.js'); console.log(JSON.stringify({ port: config.port, publicUrl: config.publicUrl, trustProxy: config.trustProxy, limits: limits() }));"],
{ env: { PATH: process.env.PATH, SANVAAD_SKIP_DOTENV: '1', ...env }, encoding: 'utf8' }));

test('PORT comes from the platform; default 3000', () => {
  assert.equal(read({}).port, 3000);
  assert.equal(read({ PORT: '8080' }).port, 8080);
});

test('patient links use PUBLIC_URL, else https://RAILWAY_PUBLIC_DOMAIN, else the request host', () => {
  assert.equal(read({}).publicUrl, null);
  assert.equal(read({ RAILWAY_PUBLIC_DOMAIN: 'sanvaad-rx.up.railway.app' }).publicUrl, 'https://sanvaad-rx.up.railway.app');
  assert.equal(read({ RAILWAY_PUBLIC_DOMAIN: 'x.up.railway.app', PUBLIC_URL: 'https://rx.example.in/' }).publicUrl, 'https://rx.example.in');
  assert.equal(read({ TRUST_PROXY: '1' }).trustProxy, true);
});

test('daily caps are on by default everywhere; set a number to change, 0 = no cap', () => {
  assert.deepEqual(read({}).limits, { stt: 500, tts: 300, llm: 1000 }); // npm start with no settings
  assert.deepEqual(read({ DAILY_STT_LIMIT: '50', DAILY_TTS_LIMIT: '20', DAILY_LLM_LIMIT: '100' }).limits, { stt: 50, tts: 20, llm: 100 });
  assert.deepEqual(read({ DAILY_STT_LIMIT: '0' }).limits, { stt: 0, tts: 300, llm: 1000 });
});

test('just after midnight in India, today\'s orders and the prescription date use the clinic\'s date, not UTC', () => {
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    const { computeDaySummary } = await import('./server/day.js');
    const { todayISO } = await import('./server/store.js');
    const { pdfFilename } = await import('./server/pdf.js');
    const at = '2026-11-29T19:30:00.000Z'; // 01:00 IST on 30 Nov
    const db = { patients: {}, visits: [], sessions: {}, documents: [], orders: [{ at }] };
    console.log(JSON.stringify({ local: todayISO(new Date(at)), orders: computeDaySummary(db, '2026-11-30').orders, pdf: pdfFilename({ name: 'Ramesh Patil' }, todayISO(new Date(at))) }));`],
  { env: { PATH: process.env.PATH, SANVAAD_SKIP_DOTENV: '1', TZ: 'Asia/Kolkata' }, encoding: 'utf8' }));
  assert.deepEqual(out, { local: '2026-11-30', orders: 1, pdf: 'Ramesh-Patil-2026-11-30.pdf' });
});
