// The app's own lines (consent question, confirmation read-back) in the Indian voice: Sarvam Bulbul v3,
// cached so each line is paid for once; no key -> 503 with fallback 'browser'.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer } from './helpers/server.js';
import { sarvamSynthesize, sarvamHash } from '../server/providers/sarvam-tts.js';
import { cachedPath } from '../server/providers/openai-tts.js';

let base, stopServer;
const saved = process.env.SARVAM_API_KEY;
before(async () => { delete process.env.SARVAM_API_KEY; ({ base, stop: stopServer } = await startTestServer('sanvaad-sarvam')); });
after(() => { stopServer(); if (saved === undefined) delete process.env.SARVAM_API_KEY; else process.env.SARVAM_API_KEY = saved; });

test('no Sarvam key: /api/tts/app says use the browser voice; health reports it', async () => {
  const r = await fetch(`${base}/api/tts/app`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'चालेल ना?', lang: 'mr-IN' }) });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).fallback, 'browser');
  const h = await (await fetch(`${base}/api/health`)).json();
  assert.equal(h.providers.appVoice, 'browser');
  assert.equal(h.keys.SARVAM_API_KEY, 'not_set');
});

test('Sarvam: Bulbul v3 request in the right language, saved once, then served from the cache', async () => {
  process.env.SARVAM_API_KEY = 'test-key-1234567890';
  const calls = [];
  const fake = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body), key: opts.headers['api-subscription-key'] });
    return { ok: true, status: 200, json: async () => ({ audios: [Buffer.from('ID3fake-mp3').toString('base64')] }) };
  };
  const text = `डॉक्टर एक सहाय्यक वापरतात, जो ऐकून तुमची चिठ्ठी लिहितो. चालेल ना? ${Date.now()}`;
  const a = await sarvamSynthesize(text, 'mr-IN', { fetchImpl: fake });
  assert.equal(a.cached, false);
  assert.equal(calls[0].url, 'https://api.sarvam.ai/text-to-speech');
  assert.equal(calls[0].body.model, 'bulbul:v3');
  assert.equal(calls[0].body.language_code, 'mr-IN');
  assert.equal(calls[0].key, 'test-key-1234567890');
  assert.equal(a.hash, sarvamHash(text, 'mr-IN'));
  assert.equal(fs.readFileSync(cachedPath(a.hash), 'utf8'), 'ID3fake-mp3');
  const b = await sarvamSynthesize(text, 'mr-IN', { fetchImpl: fake });
  assert.equal(b.cached, true);
  assert.equal(calls.length, 1, 'paid for once');
  await assert.rejects(sarvamSynthesize(`${text} 2`, 'mr-IN', { fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'bad key' } }) }) }), /Sarvam 401/);
  delete process.env.SARVAM_API_KEY;
});
