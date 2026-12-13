// Allergies added during a visit, by voice (doctor or patient) or by tap, are saved to the record and
// the safety check uses them at once. Questions and negatives record nothing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/server.js';
import { parseAllergy } from '../server/parser.js';

let base, store, stopServer;
before(async () => { ({ base, store, stop: stopServer } = await startTestServer('sanvaad-allergies')); });
after(() => stopServer());
const call = async (method, p, body) => {
  const r = await fetch(`${base}/api${p}`, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};

test('parseAllergy: says the patient has it, in Hinglish, Marathi, Hindi or English', () => {
  assert.deepEqual(parseAllergy('Isko sulfa se allergy hai'), { name: 'Sulfa drugs', reaction: null });
  assert.deepEqual(parseAllergy('Amoxicillin se allergy hai, rash aata hai'), { name: 'Amoxicillin', reaction: 'Rash' });
  assert.equal(parseAllergy('पेनिसिलिनची ऍलर्जी आहे').name, 'Penicillin');
  assert.equal(parseAllergy('इसको पेनिसिलिन से एलर्जी है').name, 'Penicillin');
  assert.equal(parseAllergy('allergic to aspirin').name, 'Aspirin');
  assert.equal(parseAllergy('mujhe dust se allergy hai').name, 'Dust');
  for (const t of ['koi allergy hai?', 'Any allergy?', 'Penicillin se allergy nahi hai', 'Allergic rhinitis', 'Cetirizine 10 mg raat ko, allergy ke liye', 'allergy hai']) {
    assert.equal(parseAllergy(t), null, t);
  }
});

test('a voice allergy is saved and the draft is re-checked: Ibuprofen turns red', async () => {
  const { body: { visit } } = await call('POST', '/visits/open/p-priya');
  await call('POST', `/visits/${visit.id}/consent`, { answer: 'yes' });
  await call('POST', `/visits/${visit.id}/utterance`, { speaker: 'doctor', text: 'Ibuprofen 400 mg din mein do baar teen din' });
  const r = await call('POST', `/visits/${visit.id}/utterance`, { speaker: 'patient', text: 'Mujhe ibuprofen se allergy hai, sujan aati hai' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.changes[0], { kind: 'allergy', name: 'Ibuprofen', reaction: 'Swelling', added: true });
  assert.ok(r.body.visit.draft.medicines.length === 1, 'the allergy line adds no medicine');
  assert.ok(r.body.visit.flags.some((f) => f.code === 'allergy' && f.severity === 'red'));
  assert.ok(store.db.patients['p-priya'].allergies.some((a) => a.name === 'Ibuprofen'));
  const again = await call('POST', `/visits/${visit.id}/utterance`, { speaker: 'doctor', text: 'ibuprofen se allergy hai' });
  assert.equal(again.body.changes[0].added, false, 'no duplicate');
});

test('tap: add and remove an allergy; the open visit is re-checked both ways', async () => {
  const { body: { visit } } = await call('POST', '/visits/open/p-sunita');
  await call('POST', `/visits/${visit.id}/consent`, { answer: 'yes' });
  await call('POST', `/visits/${visit.id}/utterance`, { speaker: 'doctor', text: 'Azithromycin 500 mg ek baar teen din' });
  const add = await call('POST', '/patients/p-sunita/allergies', { name: 'Azithromycin', reaction: 'Rash', visitId: visit.id });
  assert.equal(add.status, 200);
  assert.ok(add.body.card.alerts.allergies.some((a) => a.name === 'Azithromycin'));
  assert.ok(add.body.visit.flags.some((f) => f.code === 'allergy'));
  assert.equal((await call('POST', '/patients/p-sunita/allergies', { name: ' ' })).status, 400);
  const del = await call('DELETE', `/patients/p-sunita/allergies/azithromycin?visitId=${visit.id}`);
  assert.equal(del.status, 200);
  assert.ok(!del.body.visit.flags.some((f) => f.code === 'allergy'));
  assert.equal((await call('DELETE', '/patients/p-sunita/allergies/nothing')).status, 404);
});
