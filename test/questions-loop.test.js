// The patient-questions loop, end to end over HTTP (no key): language of the answer, questions during
// the visit, the doctor's answer filling a prescription field, "Jawab: ...", the inbox, the patient page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers/server.js';

process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-questions-'));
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
const get = async (url) => (await fetch(`${base}/api${url}`)).json();

test('answers come in the language the question was asked in (Roman Marathi is never answered in Hindi)', async () => {
  const { answerLang } = await import('../server/questions.js');
  assert.equal(answerLang('he goli kadhi ghyaychi?'), 'mr');
  assert.equal(answerLang('kiti divas ghyaychi?', 'hi'), 'mr');
  assert.equal(answerLang('यह गोली कब लेनी है?', 'mr'), 'hi');
  assert.equal(answerLang('ही गोळी कधी घ्यायची?', 'hi'), 'mr');
  assert.equal(answerLang('गोली?', 'mr'), 'mr'); // a true tie: the patient's own language
  assert.equal(answerLang('ye goli kab leni hai?'), 'hg');

  const v = (await post('/visits/open/p-ramesh', { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  await post(`/visits/${v}/utterance`, { text: 'Paracetamol 650 teen vela paach divas jevnanantar' });
  await post(`/visits/${v}/confirm`, { answer: 'yes' });
  const q = await post(`/visits/${v}/question`, { text: 'he goli kadhi ghyaychi?', lang: 'mr' });
  assert.equal(q.answered, true);
  assert.equal(q.lang, 'mr');
  assert.match(q.answer, /पॅरासिटामॉल/);
});

test('during the visit: a patient question reaches the doctor with English; the answer fills the food field and is said in Marathi', async () => {
  const v = (await post('/visits/open/p-kamala', { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  await post(`/visits/${v}/utterance`, { text: 'Paracetamol 650 don vela paach divas' }); // no food said
  const asked = await post(`/visits/${v}/utterance`, { speaker: 'patient', text: 'Goli jevnachya aadhi ki nantar ghyaychi?' });
  assert.ok(asked.question, 'routed as a question');
  assert.equal(asked.question.status, 'pending');
  assert.equal(asked.question.en, 'Before or after food?');
  assert.equal(asked.question.lang, 'mr');
  const inbox = await get('/questions/inbox');
  const item = inbox.questions.find((x) => x.id === asked.question.id);
  assert.ok(item && item.duringVisit && item.patientName === 'Kamala Jadhav');
  // Pending on the health card too.
  const card = await get('/patients/p-kamala');
  assert.ok(card.card.pending.some((x) => x.kind === 'question'));

  const ans = await post(`/visits/${v}/questions/${asked.question.id}/answer`, { text: 'khaane ke baad', source: 'voice' });
  assert.equal(ans.status, 200);
  assert.ok(ans.changes.length, 'prescription field updated');
  assert.equal(ans.visit.draft.medicines[0].food, 'After');
  assert.equal(ans.say.lang, 'mr');
  assert.equal(ans.say.kind, 'prescription');
  assert.match(ans.say.text, /जेवणानंतर/);
  assert.equal((await get('/questions/inbox')).questions.some((x) => x.id === asked.question.id), false);
  assert.equal((await get('/patients/p-kamala')).card.pending.some((x) => x.kind === 'question'), false);
});

test('"Jawab: nahi" answers the open question by voice; an answer never adds a medicine', async () => {
  const v = (await post('/visits/open/p-irfan', { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  await post(`/visits/${v}/utterance`, { text: 'Pantoprazole 40 subah khaali pet chaudah din' });
  const asked = await post(`/visits/${v}/utterance`, { speaker: 'patient', text: 'Daaru pi sakta hoon?' });
  assert.equal(asked.question.en, 'Can I drink alcohol while taking this?');
  const j = await post(`/visits/${v}/utterance`, { text: 'Jawab: nahi', source: 'voice' });
  assert.equal(j.answeredQuestion.id, asked.question.id);
  assert.deepEqual([j.patientSay.kind, j.patientSay.text], ['no', 'Nahi, mat lijiye.']);
  const words = await post(`/visits/${v}/utterance`, { speaker: 'patient', text: 'Kya main Paracetamol bhi le sakta hoon?' });
  const a2 = await post(`/visits/${v}/questions/${words.question.id}/answer`, { text: 'Haan, Paracetamol 500 le sakte ho bukhar mein' });
  assert.equal(a2.say.kind, 'doctor-words');
  assert.equal(a2.say.text, 'Doctor kehte hain: Haan, Paracetamol 500 le sakte ho bukhar mein');
  assert.deepEqual(a2.visit.draft.medicines.map((m) => m.generic), ['Pantoprazole']); // never added from an answer
});

test('after the visit: inbox -> doctor answers -> the patient page shows it with WhatsApp; unanswered ones are in Aaj ka summary', async () => {
  const v = (await post('/visits/open/p-priya', { fresh: true })).visit.id;
  await post(`/visits/${v}/utterance`, { text: 'UTI template lagao. Paanch din baad follow-up.' });
  await post(`/visits/${v}/confirm`, { answer: 'yes' });
  const q = await post(`/visits/${v}/question`, { text: 'Can I go to the gym this week?', lang: 'en' });
  assert.equal(q.answered, false);
  assert.equal(q.status, 'pending');
  let list = await get(`/visits/${v}/questions`);
  assert.deepEqual(list.questions.map((x) => [x.text, x.answer]), [['Can I go to the gym this week?', null]]);
  const day = await get('/day-summary');
  assert.ok(day.summary.questions.unanswered.some((x) => x.id === q.id && x.patient === 'Priya Sharma'));
  assert.match(day.speech, /jawab baaki hai: .*Priya/);

  const ans = await post(`/visits/${v}/questions/${q.id}/answer`, { text: 'Light walking only for 5 days', source: 'typed' });
  assert.equal(ans.say.text, 'The doctor says: Light walking only for 5 days');
  assert.equal(ans.changes.length, 0); // approved prescription is never edited from an answer
  list = await get(`/visits/${v}/questions`);
  const item = list.questions[0];
  assert.equal(item.by, 'doctor');
  assert.equal(item.answer, 'The doctor says: Light walking only for 5 days');
  assert.match(item.waUrl, /^https:\/\/wa\.me\/919653478124\?text=/);
  // Named once: "The doctor says: …" (never "The doctor’s answer: The doctor says: …").
  assert.match(decodeURIComponent(item.waUrl), /\?text=❓ Can I go to the gym this week\?\nThe doctor says: Light walking/);
  assert.equal((await get('/day-summary')).summary.questions.unanswered.some((x) => x.id === q.id), false);
});
