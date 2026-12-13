// The six ▶ samples as natural consultations (demo.dialogue), played as the sample player does with
// automatic speakers and no key: every line gets the right label, questions / chatter / denials never
// land in the draft, patient lines never add medicines, safety problems are quiet alerts (never in the
// readback), and each sample still ends with the same prescription.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer } from './helpers/server.js';

const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));
const P = Object.fromEntries(seed.patients.map((p) => [p.id, p]));
let base, stopServer;
before(async () => {
  delete process.env.OPENAI_API_KEY;
  ({ base, stop: stopServer } = await startTestServer('sanvaad-dialogues'));
});
after(() => stopServer());
const post = async (url, body) => {
  const r = await fetch(`${base}/api${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, ...(await r.json()) };
};
const get = async (url) => (await fetch(`${base}/api${url}`)).json();
const meds = (v) => v.draft.medicines.map((m) => `${m.generic} ${m.strength}`);

async function talk(p) {
  const lines = p.demo.dialogue;
  let pid = p.id;
  const opener = lines.find((l) => l.newPatient);
  if (opener) {
    const c = await post('/command', { text: opener.text });
    assert.equal(c.commands[0].name, 'new_patient');
    pid = (await post('/patients', c.commands[0].patient)).patient.id;
    assert.equal(pid, p.id, 'the queued record is reused');
  }
  const open = await post(`/visits/open/${pid}`, { fresh: true });
  const id = open.visit.id;
  await post(`/visits/${id}/consent`, { text: p.language === 'en' ? 'yes' : 'हो', source: 'demo' });
  const out = { id, lines: [], alerts: [] };
  for (const l of lines.filter((x) => !x.newPatient)) {
    const r = await post(`/visits/${id}/utterance`, { speaker: 'auto', text: l.text, source: 'demo' });
    assert.equal(r.status, 200, l.text);
    const want = l.who === 'D' ? 'doctor' : 'patient';
    assert.equal(r.line.speaker, want, `label for “${l.text}”`);
    assert.equal(r.line.speakerUncertain, false, `confident label for “${l.text}”`);
    assert.equal(r.readback, null, `nothing is spoken back for “${l.text}”`);
    assert.equal(r.question, undefined, `not a patient question: “${l.text}”`);
    if (want === 'patient') assert.ok(!(r.changes || []).some((c) => c.kind === 'added'), 'a patient line never adds a medicine');
    out.alerts.push(...(r.alerts || []).map((a) => ({ ...a, after: l.text })));
    out.lines.push(r);
  }
  out.visit = out.lines.at(-1).visit;
  assert.deepEqual(out.visit.draft.notes, [], 'questions and chatter never land in the draft');
  const card = await get(`/visits/${id}/confirm-card`);
  assert.equal(card.card.canConfirm, true);
  assert.doesNotMatch(card.card.summary, /warning|Dhyan|allerg/i);
  out.approve = await post(`/visits/${id}/confirm`, { text: 'haan' });
  assert.equal(out.approve.confirmed, true);
  out.patientAfter = (await get(`/patients/${pid}`)).patient;
  return out;
}
const complaints = (r) => r.visit.draft.complaints.filter((c) => c.source === 'consultation').map((c) => c.en || c.original);

test('Ramesh: greeting and questions stay out; silent penicillin alert; correction; follow-up', async () => {
  const r = await talk(P['p-ramesh']);
  assert.deepEqual(r.alerts.map((a) => [a.code, a.source]), [['allergy', 'patient record: allergies']]);
  assert.match(r.alerts[0].after, /Amoxicillin 500/);
  assert.deepEqual(meds(r.visit), ['Paracetamol 650 mg', 'Azithromycin 500 mg']);
  assert.ok(r.visit.draft.followUp?.date);
  assert.deepEqual(complaints(r), ['Fever, cough (worse at night) and sore throat for 2 days'], '"Nahi, kaph nahi" is not a complaint');
});

test('Aarav: his mother speaks; silent child-dose alert from the recorded 22 kg; syrup accepted', async () => {
  const r = await talk(P['p-aarav']);
  const a = r.alerts.find((x) => x.code === 'child_dose');
  assert.match(a.source, /^22 kg \(from record, \d{1,2} [A-Z][a-z]{2}\) → max 15 mg\/kg per dose; age 7/);
  assert.deepEqual(meds(r.visit), ['Paracetamol 250 mg/5 ml']);
  assert.ok(!complaints(r).some((c) => /vomit|diarrh/i.test(c)), '"Ulti kiva julab?" / "Nahi" add nothing');
});

test('Irfan: new patient by voice; smoking answer is not a complaint; acidity template + certificate', async () => {
  const r = await talk(P['p-irfan']);
  assert.deepEqual(r.visit.draft.medicines.map((m) => m.brand), ['Pan 40', 'Domstal']);
  assert.deepEqual(r.visit.draft.documents.map((d) => d.kind), ['medical_certificate']);
  assert.deepEqual(complaints(r), ['Burning in stomach and sour belching for 1 week']);
  assert.match(r.patientAfter.visits.at(-1).treatment, /2-day certificate/);
});

test('Kamala: elderly + painkiller is a quiet amber check (no pop-up); Paracetamol instead; referral', async () => {
  const r = await talk(P['p-kamala']);
  assert.ok(!r.alerts.some((a) => a.code === 'elderly_nsaid'), 'amber checks never pop up');
  assert.deepEqual(meds(r.visit), ['Paracetamol 650 mg']);
  assert.deepEqual(r.visit.draft.documents.map((d) => d.kind), ['referral']);
  assert.ok(complaints(r).includes('Pain, worse in the cold for 2 months'));
});

test('Sunita: the doctor’s question about her tablets is the doctor’s; medicines continued; tests', async () => {
  const r = await talk(P['p-sunita']);
  assert.deepEqual(meds(r.visit), ['Levothyroxine 50 mcg', 'Vitamin D3 60000 IU']);
  assert.deepEqual(r.visit.draft.tests, ['TSH', 'Vitamin D']);
  assert.deepEqual(complaints(r), ['Fatigue'], '"thakva yeto kadhi kadhi" (sometimes) is a complaint, not a question');
});

test('Priya: "Any chance you’re pregnant?" records nothing; her "Not pregnant" does; UTI template', async () => {
  const r = await talk(P['p-priya']);
  const preg = r.lines.find((x) => x.changes?.some((c) => c.kind === 'pregnancy'));
  assert.equal(preg.line.speaker, 'patient');
  assert.equal(preg.changes[0].status, 'not pregnant');
  assert.equal(r.patientAfter.pregnancy.status, 'not pregnant');
  assert.deepEqual(meds(r.visit), ['Nitrofurantoin 100 mg']);
  assert.deepEqual(complaints(r), ['Burning urination and frequent urination for 2 days'], '"No fever" is not a complaint');
});
