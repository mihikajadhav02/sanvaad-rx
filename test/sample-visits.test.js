// Every seeded sample visit, played through the real visit API (as the "Play sample visit"
// buttons do): consent -> patient line -> doctor line -> correction -> "theek hai" -> record updated.
import { test, before, after } from 'node:test';
import { startTestServer } from './helpers/server.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;
// Nothing in this file may touch ./data (the developer's own server uses it).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-samples-'));
process.env.DATA_DIR = tmp;
const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));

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
const get = async (url) => (await fetch(`${base}/api${url}`)).json();

async function play(p) {
  const d = p.demo;
  let patientId = p.id;
  if (d.doctorStarts) {
    const c = await post('/command', { text: d.doctorStarts });
    assert.equal(c.commands[0].name, 'new_patient');
    const np = await post('/patients', c.commands[0].patient);
    patientId = np.patient.id;
  }
  const open = await post(`/visits/open/${patientId}`, { fresh: true });
  const id = open.visit.id;
  await post(`/visits/${id}/consent`, { text: p.language === 'en' ? 'yes' : 'हो', source: 'demo' });
  const out = { open };
  if (d.patientSays) out.patient = await post(`/visits/${id}/utterance`, { speaker: 'patient', text: d.patientSays.replace(/^\([^)]*\)\s*/, ''), source: 'demo' });
  out.first = await post(`/visits/${id}/utterance`, { speaker: 'doctor', text: d.doctorSays, source: 'demo' });
  if (d.thenDoctorSays) out.second = await post(`/visits/${id}/utterance`, { speaker: 'doctor', text: d.thenDoctorSays, mode: 'edit', source: 'demo' });
  out.card = await post(`/visits/${id}/utterance`, { speaker: 'doctor', text: 'Theek hai', source: 'demo' });
  assert.ok(out.card.confirm, 'theek hai opens the confirmation card');
  assert.equal(out.card.visit.status, 'active', 'nothing is approved before the card is confirmed');
  out.approve = await post(`/visits/${id}/confirm`, { text: 'haan' });
  assert.equal(out.approve.confirmed, true);
  out.patientAfter = (await get(`/patients/${patientId}`)).patient;
  return out;
}
const P = Object.fromEntries(seed.patients.map((p) => [p.id, p]));

test('Ramesh sample: silent allergy alert, corrected, approved; card updated, regular meds kept', async () => {
  const r = await play(P['p-ramesh']);
  // The allergy is a quiet alert for the doctor (with its source), never spoken in the room.
  const al = r.first.alerts.find((a) => a.code === 'allergy');
  assert.match(al.message, /allergic to Penicillin/);
  assert.equal(al.source, 'patient record: allergies');
  assert.ok(!/Dhyan|allerg/i.test(r.first.readback?.text || ''), 'nothing about the allergy is spoken');
  assert.match(r.card.confirm.summary, /^2 medicines, follow-up \d{1,2} [A-Z][a-z]+\. Confirm\?$/);
  assert.deepEqual(r.card.confirm.allergies, ['Penicillin (skin rash)']);
  assert.deepEqual(r.card.confirm.medicines.map((m) => m.name), ['PARACETAMOL 650 mg', 'AZITHROMYCIN 500 mg']);
  assert.equal(r.first.visit.canApprove, false);
  assert.equal(r.approve.approval.ok, true);
  const p = r.patientAfter;
  assert.equal(p.visits.at(-1).complaint, 'Fever, cough (worse at night) and sore throat for 2 days');
  assert.equal(p.visits.at(-1).treatment, 'Paracetamol 650 mg, Azithromycin 500 mg');
  assert.deepEqual(p.vitals.at(-1).bp, '132/84');
  assert.deepEqual(p.currentMeds.map((m) => m.generic), ['Metformin', 'Amlodipine', 'Paracetamol', 'Azithromycin']);
  assert.ok(p.currentMeds.find((m) => m.generic === 'Azithromycin').till);
  assert.ok(p.pending.some((x) => x.type === 'followup'));
  assert.ok(p.pending.some((x) => /HbA1c/.test(x.text)), 'unrelated pending test stays');
  assert.deepEqual(p.voiceReplies, []);
  assert.equal(r.approve.approval.card.recentVisits[0].treatment, 'Paracetamol 650 mg, Azithromycin 500 mg');
});

test('Aarav sample: child dose blocked, syrup accepted, weight saved', async () => {
  const r = await play(P['p-aarav']);
  assert.ok(r.first.visit.flags.some((f) => f.code === 'child_dose'));
  assert.equal(r.approve.approval.ok, true);
  assert.equal(r.patientAfter.weightKg, 22);
  assert.equal(r.patientAfter.currentMeds[0].dose, '6.5 ml');
});

test('Irfan sample: new patient by voice reuses the queued record; template + certificate', async () => {
  const r = await play(P['p-irfan']);
  assert.equal(r.open.patient.id, 'p-irfan');
  assert.deepEqual(r.first.visit.draft.medicines.map((m) => m.brand), ['Pan 40', 'Domstal']);
  assert.equal(r.approve.approval.ok, true);
  assert.equal(r.patientAfter.isNew, false);
  assert.match(r.patientAfter.visits.at(-1).treatment, /2-day certificate/);
});

test('Kamala sample: bleeding risk then Paracetamol; 4 regular medicines untouched; referral', async () => {
  const r = await play(P['p-kamala']);
  assert.ok(r.first.visit.flags.some((f) => f.code === 'bleeding_risk' && f.severity === 'red'));
  assert.equal(r.approve.approval.ok, true);
  const meds = r.patientAfter.currentMeds;
  assert.deepEqual(meds.slice(0, 4).map((m) => [m.generic, m.till ?? null]), [['Aspirin', null], ['Clopidogrel', null], ['Atorvastatin', null], ['Telmisartan', null]]);
  assert.equal(meds[4].generic, 'Paracetamol');
  assert.match(r.patientAfter.visits.at(-1).treatment, /referred to Orthopaedics/);
  // After approval the visit keeps its approval-time flags (no "already takes Paracetamol").
  assert.deepEqual(r.approve.visit.flags, []);
});

test('Sunita sample: medicines continued 90 days in place; TSH pending replaced by the new order', async () => {
  const r = await play(P['p-sunita']);
  assert.equal(r.approve.approval.ok, true);
  const p = r.patientAfter;
  assert.equal(p.currentMeds.length, 2);
  assert.ok(p.currentMeds.every((m) => m.till));
  assert.deepEqual(p.pending.filter((x) => x.type === 'test').map((x) => x.text.replace(/ ordered .*/, '')), ['TSH', 'Vitamin D']);
  assert.equal(p.visits.at(-1).treatment, 'continued Levothyroxine, Vitamin D3; tests: TSH, Vitamin D');
});

test('Priya sample: UTI template, approved', async () => {
  const r = await play(P['p-priya']);
  assert.equal(r.approve.approval.ok, true);
  assert.match(r.patientAfter.visits.at(-1).treatment, /Nitrofurantoin 100 mg; tests: Urine routine/);
});

test('"agla patient" with no patient open, and the state lists sample visits', async () => {
  const c = await post('/command', { text: 'Agla patient' });
  assert.equal(c.commands[0].name, 'next_patient');
  const st = await get('/state');
  assert.equal(st.queue.items.filter((q) => q.hasDemo).length, 6);
  assert.equal(st.templates.find((t) => t.id === 'acidity').trigger, 'acidity template');
});

test('after all six samples: "Aaj ka summary" matches the demo script', async () => {
  // The earlier tests in this file played all six samples through the API.
  const d = await get('/day-summary');
  const s = d.summary;
  assert.equal(s.seen, 6);
  assert.equal(s.allergiesCaught, 1);
  assert.equal(s.safetyWarnings, 2);
  assert.equal(s.certificates, 1);
  assert.equal(s.referrals, 1);
  assert.equal(s.labOrders, 2);
  assert.ok(s.avgRxMs >= 0 && s.fastest);
  const due = s.due.map((x) => `${x.patient.split(' ')[0]}:${x.text.split(' ')[0]}:${x.status}`);
  assert.ok(due.includes('Ramesh:HbA1c:overdue'), due.join(', '));
  assert.ok(due.includes('Kamala:Lipid:due soon'), due.join(', '));
  assert.match(d.speech, /^Aaj 6 patient dekhe\. Average prescription time \d+ second\. Andaazan [\d.]+ minute bache, haath se likhne ke 2 minute maan kar\. 1 allergy pakdi, 2 safety warning\. 1 certificate, 1 referral, 2 lab order\./);
  assert.match(d.speech, /Overdue: Ramesh ka HbA1c test/);
  const c = await post('/command', { text: 'Aaj ka summary' });
  assert.equal(c.daySummary.summary.seen, 6);
});

test('Priya names her medical shop; the clinic records it and sends the shop the prescription (no pincode, no cart)', async () => {
  const P = seed.patients.find((p) => p.id === 'p-priya');
  assert.equal(P.demo.namesShop, 'Karve Road Chemists');
  assert.equal('thenPatientSays' in P.demo, false);
  const open = await post('/visits/open/p-priya', { fresh: true });
  const id = open.visit.id;
  await post(`/visits/${id}/utterance`, { text: 'UTI template lagao.' });
  await post(`/visits/${id}/approve`);
  await post(`/visits/${id}/confirm`, { answer: 'yes' });
  const r = await post(`/visits/${id}/pharmacy`, { name: P.demo.namesShop });
  assert.equal(r.pharmacy.name, 'Karve Road Chemists');
  assert.equal(r.pharmacy.phone, '+91 90000 00072');
  const lines = r.pharmacy.wa.text.split('\n').filter((l) => /^\d+\. /.test(l));
  assert.match(r.pharmacy.wa.text, /\n\nPrescription \(PDF\): http:\/\/127\.0\.0\.1:\d+\/print\/visit\/[\w-]+\/rx\.pdf$/);
  const v = (await get(`/visits/${id}`)).visit;
  assert.equal(lines.length, v.draft.medicines.length);
  for (const [i, m] of v.draft.medicines.entries()) {
    assert.ok(lines[i].startsWith(`${i + 1}. ${m.generic.toUpperCase()}`), lines[i]);
    if (m.brand) assert.ok(lines[i].includes(`(${m.brand})`), `brand kept: ${lines[i]}`);
  }
  assert.doesNotMatch(r.pharmacy.wa.text, /₹|price|cheaper|generic|order/i);
  const share = await get(`/visits/${id}/share?lang=en`);
  assert.match(share.message, /🏪 Medicines being kept ready at Karve Road Chemists\./);
});
