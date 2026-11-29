// Emergency danger signs: fixed word list, checked before any AI; doctor alert, 108 for the patient.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findDangerSigns, EMERGENCY_TEXT } from '../server/emergency.js';
import { startTestServer } from './helpers/server.js';

process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-emergency-'));
process.env.DATA_DIR = tmp;
let base, stopServer;
before(async () => {
  ({ base, stop: stopServer } = await startTestServer());
});
after(async () => {
  await stopServer?.();
  fs.rmSync(tmp, { recursive: true, force: true });
});
const post = async (url, body) => {
  const r = await fetch(`${base}/api${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, ...(await r.json()) };
};
const codes = (t) => findDangerSigns(t).map((x) => x.code);

test('danger signs in Marathi, Hindi and English', () => {
  for (const [t, c] of [
    ['Seene mein dard ho raha hai', 'chest_pain'], ['छातीत दुखतंय', 'chest_pain'], ['I have chest pain since morning', 'chest_pain'],
    ['Saans lene mein takleef hai', 'breathless'], ['धाप लागते', 'breathless'], ['saans nahi aa rahi', 'breathless'],
    ['Kal behosh ho gaye the', 'faint'], ['भोवळ आली', 'faint'], ['She fainted at home', 'faint'],
    ['Khoon ki ulti hui', 'bleeding'], ['रक्त थांबत नाही', 'bleeding'], ['heavy bleeding since night', 'bleeding'],
    ['Muh tedha ho gaya, ek taraf kamzori', 'stroke'], ['तोंड वाकडे झाले', 'stroke'], ['slurred speech since an hour', 'stroke'],
    ['Bachche ko daura pada', 'seizure'], ['आकडी आली', 'seizure'], ['had a seizure', 'seizure'],
  ]) assert.ok(codes(t).includes(c), `${t} -> ${codes(t)}`);
});

test('no false alarms: negation and everyday complaints', () => {
  for (const t of ['Seene mein dard nahi hai', 'no chest pain', 'सीने में दर्द नहीं', 'Don divas zale taap aahe, ratri khokla yeto, ghasa dukhto',
    'pet mein jalan hai, khatti dakaar', 'Gudghe khup dukhtat', 'burning urination for two days', 'sir dard hai', 'Paracetamol 650 teen baar']) assert.deepEqual(codes(t), [], t);
});

test('during the visit: red alert for the doctor (once per sign); the patient page says call 108 in their language', async () => {
  const v = (await post('/visits/open/p-ramesh', { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  const r = await post(`/visits/${v}/utterance`, { speaker: 'patient', text: 'Kal raatri chhatit dukhte, ani dhaap lagte' });
  assert.deepEqual(r.emergency.fresh.map((e) => e.code).sort(), ['breathless', 'chest_pain']);
  assert.deepEqual(r.visit.emergency.map((e) => e.en).sort(), ['Breathlessness', 'Chest pain']);
  const again = await post(`/visits/${v}/utterance`, { speaker: 'patient', text: 'Chhatit dukhte khup' });
  assert.equal(again.emergency.fresh.length, 0); // already raised: not spoken again
  const ex = await (await fetch(`${base}/api/visits/${v}/explain?lang=mr`)).json();
  assert.equal(ex.emergency.text, EMERGENCY_TEXT.mr);
  assert.match(ex.emergency.text, /108/);
});

test('a danger sign in a question is never answered from the prescription: 108 now, and urgent for the doctor', async () => {
  const v = (await post('/visits/open/p-priya', { fresh: true })).visit.id;
  await post(`/visits/${v}/utterance`, { text: 'UTI template lagao' });
  await post(`/visits/${v}/confirm`, { answer: 'yes' });
  const q = await post(`/visits/${v}/question`, { text: 'Saans phool rahi hai, kya goli khaane ke baad leni hai?', lang: 'hi' });
  assert.equal(q.answered, false);
  assert.equal(q.answer, EMERGENCY_TEXT.hg);
  assert.deepEqual(q.emergency.map((e) => e.code), ['breathless']);
  const inbox = await (await fetch(`${base}/api/questions/inbox`)).json();
  assert.ok(inbox.questions.find((x) => x.id === q.id).urgent);
});
