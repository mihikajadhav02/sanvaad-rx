// Patient-side bugs found by the QA pass (13 Dec): each test reproduces one report and must stay fixed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer } from './helpers/server.js';
import { explainMedicine } from '../server/lang.js';
import { reminderSchedule } from '../server/aftercare.js';
import { answerQuestion, waPhone, shareTargets, shareMessage } from '../server/questions.js';
import { findPharmacy } from '../server/pharmacy.js';

const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));
let base, stop;
before(async () => ({ base, stop } = await startTestServer('sanvaad-qa-patient')));
after(() => stop?.());
const call = async (method, url, body) => {
  const r = await fetch(`${base}/api${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
const post = (u, b) => call('POST', u, b);

test('uneven and split doses are spelled out per time of day, in words and reminders', () => {
  const met = { generic: 'Metformin', form: 'tablet', frequency: '2-0-1', durationDays: 30 };
  const aml = { generic: 'Amlodipine', form: 'tablet', frequency: '½-0-½', durationDays: 10 };
  assert.equal(explainMedicine(met, 'en'), 'Metformin: in the morning two tablets, at night one tablet, for one month.');
  assert.equal(explainMedicine(aml, 'mr'), 'अम्लोडिपिन: सकाळी अर्धी गोळी, रात्री अर्धी गोळी, दहा दिवस.');
  assert.equal(explainMedicine(met, 'hi'), 'मेटफॉर्मिन: सुबह दो गोलियां, रात एक गोली, एक महीना।');
  const r = Object.fromEntries(reminderSchedule([met, aml], 'en').map((s) => [s.slot, s.items.map((i) => `${i.generic} ${i.amount}`)]));
  assert.deepEqual(r, { morning: ['Metformin two tablets', 'Amlodipine half a tablet'], night: ['Metformin one tablet', 'Amlodipine half a tablet'] });
  // The usual patterns keep their usual wording.
  assert.equal(explainMedicine({ generic: 'Paracetamol', form: 'tablet', frequency: '1-0-1', durationDays: 3 }, 'en'), 'Paracetamol: in the morning and at night one tablet each time, for three days.');
});

test('four times a day gets four reminders (morning, afternoon, evening, night)', () => {
  const s = reminderSchedule([{ generic: 'Paracetamol', form: 'tablet', frequency: '1-1-1-1' }], 'mr');
  assert.deepEqual(s.map((x) => x.slot), ['morning', 'afternoon', 'evening', 'night']);
  assert.equal(s[2].label, 'संध्याकाळी');
});

test('the unit the doctor confirmed wins over the drug list form (a Vitamin D3 tablet is a tablet everywhere)', () => {
  const d3 = { generic: 'Vitamin D3', form: 'sachet', frequency: 'Weekly', doseValue: 1, doseUnit: 'tablet' };
  assert.equal(explainMedicine(d3, 'en'), 'Vitamin D3: once a week one tablet.');
  assert.equal(reminderSchedule([d3], 'mr')[0].items[0].amount, 'एक गोळी');
  assert.equal(explainMedicine({ generic: 'Vitamin D3', form: 'sachet', frequency: 'Weekly' }, 'en'), 'Vitamin D3: once a week one sachet.');
});

test('a question about a medicine that was not prescribed goes to the doctor', () => {
  const draft = { medicines: [{ id: 'a', generic: 'Paracetamol', frequency: '1-1-1', durationDays: 5 }, { id: 'b', generic: 'Azithromycin', frequency: '1-0-0', durationDays: 3 }] };
  const q = answerQuestion(draft, 'Amoxicillin kitne din?');
  assert.equal(q.answered, false);
  assert.equal(q.intent, 'not-prescribed');
  assert.equal(answerQuestion(draft, 'Azithromycin kitne din?').answered, true);
});

test('an answer from the prescription follows an amendment; labels say who answered', async () => {
  const v = (await post('/visits/open/p-irfan', { fresh: true })).visit.id;
  await post(`/visits/${v}/utterance`, { speaker: 'doctor', text: 'Dolo 650 teen baar paanch din' });
  await post(`/visits/${v}/confirm`, { answer: 'yes' });
  await post(`/visits/${v}/question`, { text: 'Dolo kitne din leni hai?' });
  let list = (await call('GET', `/visits/${v}/questions`)).questions;
  assert.match(list[0].answer, /5 din/);
  assert.match(decodeURIComponent(list[0].waUrl), /\nParche se: Paracetamol 5 din/);
  await post(`/visits/${v}/amend`, { reason: 'shorter course' });
  const med = (await call('GET', `/visits/${v}`)).visit.draft.medicines[0];
  await post(`/visits/${v}/edit`, { op: 'med_update', medId: med.id, fields: { durationDays: 3 } });
  await post(`/visits/${v}/confirm`, { answer: 'yes' });
  list = (await call('GET', `/visits/${v}/questions`)).questions;
  assert.match(list[0].answer, /3 din/);
  assert.doesNotMatch(list[0].answer, /5 din/);
});

test('a danger sign typed in Roman Marathi on a Marathi page gets the 108 message in Marathi', async () => {
  const v = (await post('/visits/open/p-ramesh', { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  await post(`/visits/${v}/utterance`, { speaker: 'doctor', text: 'Dolo 650 teen vela paach divas' });
  await post(`/visits/${v}/confirm`, { answer: 'yes' });
  const q = await post(`/visits/${v}/question`, { text: 'mala shwas ghyayla tras hotoy', lang: 'mr' });
  assert.equal(q.lang, 'mr');
  assert.match(q.answer, /108/);
  assert.match(q.answer, /[ऀ-ॿ]/);
});

test('a shop is matched only by its own name: similar names never get its number', () => {
  const ph = seed.pharmacies;
  assert.equal(findPharmacy(ph, 'Shree Medical')?.id, 'ph-1');
  assert.equal(findPharmacy(ph, 'karve road')?.id, 'ph-2');
  for (const other of ['Janata Medical', 'Shree Krishna Medical', 'Shreeji Pharmacy', 'Karvenagar Chemist']) assert.equal(findPharmacy(ph, other), null, other);
});

test('WhatsApp numbers written with a trunk 0 or 00 still link', () => {
  for (const n of ['09876543210', '098765 43210', '0091 98765 43210', '+91 98765 43210', '9876543210']) assert.equal(waPhone(n), '919876543210', n);
});

test('a child\'s prescription is sent to and greets the parent', () => {
  const aarav = seed.patients.find((p) => p.id === 'p-aarav');
  const t = shareTargets(aarav);
  assert.equal(t[0].relation, 'mother');
  const msg = shareMessage({ medicines: [{ id: 'a', generic: 'Paracetamol', form: 'syrup', doseValue: 5, doseUnit: 'ml', frequency: '1-1-1', durationDays: 3 }], tests: [], advice: [] }, aarav, seed.doctor, 'mr', {});
  assert.match(msg, /^नमस्कार Neha, Aarav साठी /);
});

test('before confirmation the patient page lists no reminders for the draft', async () => {
  const v = (await post('/visits/open/p-priya', { fresh: true })).visit.id;
  await post(`/visits/${v}/utterance`, { speaker: 'doctor', text: 'Cetirizine 10 mg raat ko paanch din' });
  const ac = await call('GET', `/visits/${v}/aftercare?lang=en`);
  assert.ok(!ac.schedule.some((s) => s.items.some((i) => i.generic === 'Cetirizine')));
});
