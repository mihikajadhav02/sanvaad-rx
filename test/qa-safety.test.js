// Safety bugs found by the QA pass (13 Dec): each test reproduces one report and must stay fixed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/server.js';
import { findDangerSigns } from '../server/emergency.js';
import { dosesPerDay } from '../server/drugs.js';

let base, stop;
before(async () => ({ base, stop } = await startTestServer('sanvaad-qa-safety')));
after(() => stop?.());
const call = async (method, url, body) => {
  const r = await fetch(`${base}/api${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
const post = (u, b) => call('POST', u, b);
let n = 0;
async function visitFor({ allergies = [], age = 40, pid = null } = {}) {
  const id = pid || (await post('/patients', { name: `Safety Test ${++n}`, age, sex: 'M', allergies })).patient.id;
  const v = (await post(`/visits/open/${id}`, { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  return v;
}
const say = (v, text) => post(`/visits/${v}/utterance`, { speaker: 'doctor', text });

test('an override covers the dose it was given for: a higher dose blocks again', async () => {
  const v = await visitFor({ pid: 'p-aarav' });
  await say(v, 'wazan 22 kilo');
  let r = await say(v, 'Syrup Paracetamol 250 mg/5 ml 7.5 ml four times a day for 3 days');
  const f = r.visit.flags.find((x) => x.code === 'child_dose');
  assert.ok(f, 'child dose flag');
  r = await post(`/visits/${v}/override`, { flagId: f.id, reason: 'high fever, short course' });
  assert.equal(r.visit.canApprove, true);
  const med = r.visit.draft.medicines[0];
  r = await post(`/visits/${v}/edit`, { op: 'med_update', medId: med.id, fields: { doseValue: 20, doseUnit: 'ml' } });
  const again = r.visit.flags.find((x) => x.code === 'child_dose');
  assert.ok(again && !again.overridden && again.blocking, JSON.stringify(again));
  assert.equal(r.visit.canApprove, false);
});

test('"6 times a day" counts toward the daily maximum (6 g paracetamol is red)', async () => {
  assert.equal(dosesPerDay('6x/day'), 6);
  const v = await visitFor({});
  const r = await say(v, 'Tab Paracetamol 1000 mg 6 times a day for 5 days');
  const codes = r.visit.flags.map((x) => x.code);
  assert.ok(codes.includes('max_daily'), codes.join());
});

test('an unknown medicine after "Tab" / "Syrup" is added as unclear, never edits the previous medicine', async () => {
  const v = await visitFor({});
  await say(v, 'Tab Amlodipine 5 mg once daily for 30 days');
  let r = await say(v, 'Tab Methotrexate 7.5 mg weekly for 4 weeks');
  const aml = r.visit.draft.medicines.find((m) => m.generic === 'Amlodipine');
  assert.deepEqual([aml.strength, aml.frequency, aml.durationDays], ['5 mg', '1-0-0', 30]);
  const mtx = r.visit.draft.medicines.find((m) => m.generic === 'Methotrexate');
  assert.ok(mtx, 'Methotrexate added');
  assert.ok(r.visit.flags.some((f) => f.medId === mtx.id && f.blocking), 'must be confirmed');
  const v2 = await visitFor({});
  await say(v2, 'Tab Cetirizine 10 mg raat ko 5 din');
  r = await say(v2, 'Syrup Benadryl 10 ml thrice daily');
  const cz = r.visit.draft.medicines.find((m) => m.generic === 'Cetirizine');
  assert.deepEqual([cz.frequency, cz.dose ?? null], ['0-0-1', cz.dose ?? null]);
  assert.notEqual(cz.doseUnit, 'ml');
  assert.ok(r.visit.draft.medicines.some((m) => m.generic === 'Benadryl'));
});

test('allergies written as a brand, with notes in brackets, or several at once are caught', async () => {
  for (const [allergy, line, generic] of [
    ['Brufen', 'Ibuprofen 400 mg din mein do baar 3 din', 'Ibuprofen'],
    ['Dolo', 'Paracetamol 650 mg teen baar 3 din', 'Paracetamol'],
    ['Paracetamol (rash)', 'Dolo 650 teen baar 3 din', 'Paracetamol'],
    ['Sulpha, Ibuprofen', 'Brufen 400 din mein do baar 3 din', 'Ibuprofen'],
  ]) {
    const v = await visitFor({ allergies: [{ name: allergy }] });
    const r = await say(v, line);
    assert.ok(r.visit.flags.some((f) => f.code === 'allergy' && f.blocking), `${allergy} vs ${generic}: ${r.visit.flags.map((f) => f.code).join()}`);
  }
  // A safe medicine is not flagged.
  const v = await visitFor({ allergies: [{ name: 'Brufen' }] });
  assert.ok(!(await say(v, 'Dolo 650 teen baar 3 din')).visit.flags.some((f) => f.code === 'allergy'));
});

test('an allergy name with brackets or symbols never crashes the visit', async () => {
  const v = await visitFor({ allergies: [{ name: 'Latex [gloves' }, { name: 'egg+milk(' }] });
  const r = await say(v, 'Dolo 650 teen baar 3 din');
  assert.equal(r.status, 200);
  assert.equal((await call('GET', `/visits/${v}`)).status, 200);
});

test('a danger sign followed by another clause with "no" / "not" is still a danger sign', () => {
  for (const t of ['Chest pain, not able to sleep since last night', 'I have chest pain, no relief with medicine', 'Chest pain and sweating, not getting better']) {
    assert.ok(findDangerSigns(t).some((d) => d.code === 'chest_pain'), t);
  }
  for (const t of ['No chest pain', 'seene mein dard nahi hai', 'not having any chest pain']) {
    assert.ok(!findDangerSigns(t).some((d) => d.code === 'chest_pain'), t);
  }
});
