// Patient voice quality (no key): text prepared for speech, instructions, per-language voice, cache keys.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { numWord, speechText } from '../server/lang.js';
import { INSTRUCTIONS, ttsKey, setTtsVoices, voiceFor, VOICES } from '../server/providers/openai-tts.js';
import { startTestServer } from './helpers/server.js';

process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-voice-'));
process.env.DATA_DIR = tmp;
let base, stopServer;
before(async () => {
  ({ base, stop: stopServer } = await startTestServer());
});
after(async () => {
  await stopServer?.();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('numbers as words in Marathi and Hindi (for the voice)', () => {
  assert.equal(numWord(650, 'mr'), 'सहाशे पन्नास');
  assert.equal(numWord(650, 'hi'), 'छह सौ पचास');
  assert.equal(numWord(56, 'mr'), 'छप्पन्न');
  assert.equal(numWord(60000, 'hi'), 'साठ हज़ार');
  assert.equal(numWord(6.5, 'mr'), 'साडेसहा');
  assert.equal(numWord(250, 'en'), 'two hundred and fifty');
});

test('speech text: Devanagari numbers as words, units spelled, short comma phrases; drug names untouched', () => {
  assert.equal(speechText('पॅरासिटामॉल, जी डोलो नावाने मिळते: सकाळी आणि रात्री एक-एक गोळी, जेवणानंतर, 5 दिवस.', 'mr'),
    'पॅरासिटामॉल, जी डोलो नावाने मिळते, सकाळी आणि रात्री एक-एक गोळी, जेवणानंतर, पाच दिवस.');
  assert.equal(speechText('Vitamin D3 60000 IU; BP 132/84.', 'hi'), 'Vitamin D3 साठ हज़ार यूनिट, BP एक सौ बत्तीस बाय चौरासी.');
  assert.equal(speechText('६.५ ml', 'mr'), 'साडेसहा मिली');
  assert.equal(speechText('Paracetamol 650 mg', 'en'), 'Paracetamol 650 mg'); // English left as written
});

test('instructions and voices: warm, slow, native pronunciation; a new voice means new audio', () => {
  for (const l of ['mr', 'hi', 'en', 'hg']) assert.match(INSTRUCTIONS[l], /^Warm, calm and unhurried, like a friendly clinic assistant in India\. Speak slowly and clearly for an elderly patient\./);
  assert.match(INSTRUCTIONS.mr, /natural Marathi pronunciation/);
  assert.match(INSTRUCTIONS.hi, /natural Hindi pronunciation/);
  assert.ok(VOICES.includes('marin') && VOICES.includes('cedar'));
  setTtsVoices({});
  assert.equal(voiceFor('mr'), 'marin');
  const a = ttsKey('नमस्कार', 'mr');
  setTtsVoices({ mr: 'cedar', hi: 'not-a-voice' });
  assert.equal(voiceFor('mr'), 'cedar');
  assert.equal(voiceFor('hi'), 'marin'); // invalid voices are ignored
  assert.equal(voiceFor('hg'), 'marin'); // Hinglish follows Hindi
  assert.notEqual(ttsKey('नमस्कार', 'mr'), a);
  assert.notEqual(ttsKey('same', 'mr', 'marin'), ttsKey('same', 'hi', 'marin')); // instructions differ
  setTtsVoices({});
});

test('voice settings without a key: shown as "key not set", choice validated and saved, preview refused', async () => {
  const v = await (await fetch(`${base}/api/settings/voices`)).json();
  assert.equal(v.keySet, false);
  assert.deepEqual(v.chosen, { mr: 'marin', hi: 'marin', en: 'marin' });
  const bad = await fetch(`${base}/api/settings/voices`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: 'mr', voice: 'robot' }) });
  assert.equal(bad.status, 400);
  const ok = await (await fetch(`${base}/api/settings/voices`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: 'mr', voice: 'cedar' }) })).json();
  assert.equal(ok.chosen.mr, 'cedar');
  assert.equal((await (await fetch(`${base}/api/settings/voices`)).json()).saved.mr, 'cedar');
  const pv = await fetch(`${base}/api/tts/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: 'mr', voice: 'cedar' }) });
  assert.equal(pv.status, 503);
  assert.match((await pv.json()).error, /key not set/);
  setTtsVoices({});
});
