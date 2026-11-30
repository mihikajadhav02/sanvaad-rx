// Seamless consultation: no Doctor/Patient toggle. Lines are labelled by content, the draft is rebuilt
// from the whole conversation, hand edits always win, a flip re-runs extraction, a patient never adds
// a medicine, "theek hai" never acts, red flags are spoken once. All with no key.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/server.js';
import { classifySpeaker, patientComplaint } from '../server/conversation.js';
import { parseDoctor } from '../server/parser.js';

delete process.env.OPENAI_API_KEY;
let base, stopServer;
before(async () => {
  ({ base, stop: stopServer } = await startTestServer('sanvaad-seamless'));
});
after(async () => stopServer?.());
const post = async (url, body) => {
  const r = await fetch(`${base}/api${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, ...(await r.json()) };
};
const meds = (r) => r.visit.draft.medicines.map((m) => `${m.generic} ${m.strength || ''} ${m.frequency || ''}`.trim());
const say = (v, text) => post(`/visits/${v}/utterance`, { speaker: 'auto', text, source: 'openai' });
async function open(id) {
  const v = (await post(`/visits/open/${id}`, { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  return v;
}

test('labels by content: patient complaints, doctor orders, history questions, current medicines', () => {
  const cases = [
    ['Don divas zale taap aahe, ratri khup khokla yeto, ghasa dukhto.', 'patient'],
    ['Kaal ratri pasun taap aahe, 101 hota, jevan kami kela.', 'patient'],
    ['Doctor, two days se urine mein burning ho rahi hai.', 'patient'],
    ['Ye goli khaane se pehle leni hai ya baad mein?', 'patient'],
    ['Main Metformin 500 le raha hoon roz.', 'patient'],
    ['Temperature 100.4, BP 132/84, gala laal aahe. Paracetamol 650 teen vela paach divas.', 'doctor'],
    ['Kab se taap aahe?', 'doctor'],
    ['UTI template lagao. Paani zyada piyo.', 'doctor'],
  ];
  for (const [t, want] of cases) assert.equal(classifySpeaker(t, { rulesActions: parseDoctor(t, {}) }).speaker, want, t);
  assert.equal(classifySpeaker('Haan', { previous: 'doctor' }).confident, false);
  // The doctor's history questions; the patient's answers.
  for (const t of ['Ulti zali ka?', 'Fever bhi hai kya?', 'Smoking karte ho?', 'Kasa aahe tabbet?', 'Kiti divas pasun dukhtay?']) assert.equal(classifySpeaker(t, { rulesActions: parseDoctor(t, {}) }).speaker, 'doctor', t);
  for (const t of ['Haan, din mein paanch chhe cigarette.', 'Nahi, ulti nahi zali.', 'Ho, theek aahe.']) assert.equal(classifySpeaker(t, { rulesActions: parseDoctor(t, {}), previous: 'doctor' }).speaker, 'patient', t);
  assert.equal(classifySpeaker('Sagla theek aahe, fakt thakva yeto kadhi kadhi.', { rulesActions: parseDoctor('Sagla theek aahe, fakt thakva yeto kadhi kadhi.', {}) }).speaker, 'patient');
});

test('real transcripts (OpenAI speech -> text) of the demo conversations: Devanagari quirks', () => {
  const cases = [
    ['उल्टी जाली का।', 'doctor'], // a question particle instead of "?"
    ['घोडखें खूप दुखतात, जिनात चढता येत नाही.', 'patient'], // garbled body part, pain verb
    ['डॉक्टर, दो days से यूरिन में बर्निंग हो रही है, बार-बार जाना पड़ता है।', 'patient'], // addresses the doctor
  ];
  for (const [t, want] of cases) assert.equal(classifySpeaker(t, { rulesActions: parseDoctor(t, {}), previous: 'doctor' }).speaker, want, t);
});

test('what the patient denies never becomes a complaint; an inability does', () => {
  assert.deepEqual(patientComplaint('Nahi, ulti nahi zali.').symptoms, []);
  assert.deepEqual(patientComplaint('Taap nahi, khokla aahe.').symptoms, ['Cough']);
  assert.deepEqual(patientComplaint('Gudghe khup dukhtat, jina chadhta yet nahi.').symptoms, ['Knee pain', 'Difficulty climbing stairs']);
});

test('Ramesh, no toggle: complaint from the patient, medicines from the doctor, silent allergy alert once, correction', async () => {
  const v = await open('p-ramesh');
  const a = await say(v, 'Don divas zale taap aahe, ratri khup khokla yeto, ghasa dukhto.');
  assert.equal(a.line.speaker, 'patient');
  assert.equal(a.visit.auto, true);
  assert.ok(a.visit.draft.complaints.some((c) => /fever/i.test(c.en || '')));
  assert.equal(a.readback, null, 'a conversation is not read back line by line');

  const b = await say(v, 'Temperature 100.4, BP 132/84, gala laal aahe. Paracetamol 650 teen vela paach divas. Amoxicillin 500 teen vela paach divas. Paach divsanni follow-up.');
  assert.equal(b.line.speaker, 'doctor');
  assert.deepEqual(meds(b), ['Paracetamol 650 mg 1-1-1', 'Amoxicillin 500 mg 1-1-1']);
  assert.equal(b.readback, null, 'safety alerts are never spoken in front of the patient');
  assert.deepEqual(b.alerts.map((x) => x.code), ['allergy'], 'a quiet on-screen alert for the doctor');
  assert.ok(b.visit.changed.length, 'what changed is reported for the highlight');

  // Another line: the allergy is not alerted again.
  const c = await say(v, 'Kab se khokla aahe?');
  assert.equal(c.line.speaker, 'doctor');
  assert.equal(c.readback, null);
  assert.deepEqual(c.alerts, []);
  assert.deepEqual(c.visit.draft.notes, [], 'a question is not a "not understood" note');

  const d = await say(v, 'Amoxicillin hatao. Azithromycin 500 roz ek vela, teen divas.');
  assert.deepEqual(meds(d), ['Paracetamol 650 mg 1-1-1', 'Azithromycin 500 mg 1-0-0']);

  // "Theek hai" is never a command with automatic speakers.
  const ok = await say(v, 'Theek hai');
  assert.equal(ok.confirm, undefined);
  assert.equal(ok.line.effects, false);
  // The explicit form opens the confirmation card (nothing is approved until the doctor confirms).
  const card = await say(v, 'Prescription theek hai');
  assert.equal(card.line.speaker, 'doctor');
  assert.ok(card.confirm, 'confirm card opened');
  assert.equal(card.visit.status, 'active');
  // A patient asking permission is the patient.
  const q = await say(v, 'Daaru pi sakta hoon?');
  assert.equal(q.line.speaker, 'patient');
});

test('hand edits always win over later automatic updates, and are marked', async () => {
  const v = await open('p-ramesh');
  const a = await say(v, 'Paracetamol 650 teen vela paach divas.');
  const m = a.visit.draft.medicines[0];
  const e = await post(`/visits/${v}/edit`, { op: 'med_update', medId: m.id, fields: { frequency: '1-0-1' } });
  assert.equal(e.status, 200);
  assert.deepEqual(e.visit.draft.medicines[0].editedFields, ['frequency']);
  const b = await say(v, 'Paracetamol 650 din mein chaar baar, saat din.');
  const p = b.visit.draft.medicines.find((x) => x.generic === 'Paracetamol');
  assert.equal(p.frequency, '1-0-1', 'the hand edit stays');
  assert.equal(p.durationDays, 7, 'fields the doctor did not touch still update');
  const dx = await post(`/visits/${v}/edit`, { op: 'set', field: 'diagnosis', value: 'Viral fever' });
  assert.ok(dx.visit.draft.editedFields.includes('diagnosis'));
  const c = await say(v, 'Diagnosis URTI.');
  assert.equal(c.visit.draft.diagnosis, 'Viral fever');
});

test('flipping a label re-runs extraction; flipping back restores it', async () => {
  const v = await open('p-ramesh');
  await say(v, 'Paracetamol 650 teen vela paach divas.');
  const b = await say(v, 'Cetirizine 10 raat ko paanch din.');
  assert.equal(meds(b).length, 2);
  const f = await post(`/visits/${v}/lines/${b.line.id}/speaker`, { speaker: 'patient' });
  assert.equal(f.status, 200);
  assert.deepEqual(meds(f), ['Paracetamol 650 mg 1-1-1'], 'a patient line never adds a medicine');
  const line = f.visit.transcript.find((l) => l.id === b.line.id);
  assert.equal(line.speaker, 'patient');
  assert.equal(line.speakerFlipped, true);
  const g = await post(`/visits/${v}/lines/${b.line.id}/speaker`, { speaker: 'doctor' });
  assert.deepEqual(meds(g), ['Paracetamol 650 mg 1-1-1', 'Cetirizine 10 mg 0-0-1']);
  // No AI pass without a key: the content labels stand.
  const r = await post(`/visits/${v}/refresh`);
  assert.equal(r.pass, 'rules');
});

test('a medicine the patient mentions: ask the doctor (add, or note as current medicine)', async () => {
  const v = await open('p-ramesh');
  const a = await say(v, 'Main Pantoprazole 40 le raha hoon roz subah.');
  assert.equal(a.line.speaker, 'patient');
  assert.equal(a.visit.draft.medicines.length, 0);
  assert.deepEqual(a.visit.drugMentions.map((d) => d.generic), ['Pantoprazole']);
  const n = await post(`/visits/${v}/drug-mentions/${a.visit.drugMentions[0].id}`, { action: 'current' });
  assert.equal(n.visit.draft.medicines.length, 0);
  assert.ok(n.visit.draft.findings.some((f) => /already takes Pantoprazole/.test(f)));
  assert.equal(n.visit.drugMentions.length, 0);

  const b = await say(v, 'Mujhe Cetirizine se aaram milta hai, main Cetirizine leti hoon.');
  const add = await post(`/visits/${v}/drug-mentions/${b.visit.drugMentions[0].id}`, { action: 'add' });
  assert.deepEqual(add.visit.draft.medicines.map((m) => m.generic), ['Cetirizine']);
  assert.ok(add.visit.missing[add.visit.draft.medicines[0].id].length, 'the doctor still fills strength / when / days');
});

test('"Nahi, do baar" after a patient line is still the doctor’s correction; a prescribed mention needs no question', async () => {
  const v = await open('p-ramesh');
  await say(v, 'Paracetamol 650 teen vela paach divas.');
  await say(v, 'Mala khokla pan aahe.');
  const c = await say(v, 'Nahi, do baar');
  assert.equal(c.line.speaker, 'doctor');
  assert.equal(c.visit.draft.medicines[0].frequency, '1-0-1');
  const m = await say(v, 'Main Pantoprazole 40 le raha hoon.');
  assert.equal(m.visit.drugMentions.length, 1);
  const d = await say(v, 'Pantoprazole 40 roz subah khaali pet, paanch din.');
  assert.equal(d.visit.drugMentions.length, 0, 'the doctor prescribed it: the question goes away');
});

test('undo karo with automatic speakers: the last change is switched off, the rest rebuilt', async () => {
  const v = await open('p-ramesh');
  await say(v, 'Paracetamol 650 teen vela paach divas.');
  await say(v, 'Cetirizine 10 raat ko paanch din.');
  const u = await say(v, 'Undo karo');
  assert.equal(u.undone, true);
  assert.equal(u.readback.text, 'Undo: Cetirizine hataya.');
  assert.deepEqual(meds(u), ['Paracetamol 650 mg 1-1-1']);
});

test('no consent: every line is the doctor’s (doctor-only dictation)', async () => {
  const v = (await post('/visits/open/p-kamala', { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'no' });
  const a = await say(v, 'Gudghe khup dukhtat. Paracetamol 650 don vela paach divas.');
  assert.equal(a.line.speaker, 'doctor');
  assert.equal(a.visit.draft.medicines.length, 1);
});
