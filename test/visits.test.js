// Visit sessions and the server side of the voice loop. Runs with no API keys.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-visits-'));
const { createStore } = await import('../server/store.js');
const { createApp } = await import('../server/index.js');

let server, base;
before(async () => {
  const { app } = createApp({ store: createStore({ dataDir: tmp }) });
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
const post = async (url, body) => {
  const r = await fetch(`${base}/api${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, ...(await r.json()) };
};

test('Ramesh end to end: consent, complaint, allergy readback, self-correction, approve', async () => {
  const open = await post('/visits/open/p-ramesh');
  const id = open.visit.id;
  assert.equal(open.visit.consentPrompt.text, 'आपण बोलणं रेकॉर्ड करू का? फक्त तुमच्या उपचारासाठी.');
  assert.equal(open.visit.consentPrompt.speechLang, 'mr-IN');

  // Patient lines are refused until consent.
  assert.equal((await post(`/visits/${id}/utterance`, { speaker: 'patient', text: 'taap aahe' })).status, 403);
  const c = await post(`/visits/${id}/consent`, { text: 'हो, चालेल', source: 'voice' });
  assert.equal(c.visit.consent.answer, 'yes');
  assert.equal(c.say.text, 'धन्यवाद.');

  const pt = await post(`/visits/${id}/utterance`, { speaker: 'patient', text: 'Don divas zale taap aahe, ratri khup khokla yeto, ghasa dukhto.' });
  assert.deepEqual(pt.complaint.symptoms, ['Fever', 'Cough (worse at night)', 'Sore throat']);

  const d1 = await post(`/visits/${id}/utterance`, { speaker: 'doctor', text: 'Paracetamol 650 teen vela paach divas. Amoxicillin 500 teen vela paach divas.' });
  assert.match(d1.readback.text, /^Dhyan dein: Ramesh ko penicillin se allergy hai\./);
  assert.equal(d1.visit.canApprove, false);
  const blocked = await post(`/visits/${id}/approve`);
  assert.equal(blocked.status, 409);

  const d2 = await post(`/visits/${id}/utterance`, { speaker: 'doctor', text: 'Amoxicillin... nahi, Azithromycin 500 roz ek vela, teen divas', mode: 'edit' });
  assert.deepEqual(d2.visit.draft.medicines.map((m) => m.generic), ['Paracetamol', 'Azithromycin']);
  assert.match(d2.readback.text, /Amoxicillin ki jagah Azithromycin 500, roz ek baar, subah, teen din/);

  const seq = await post(`/visits/${id}/utterance`, { speaker: 'doctor', text: 'Prescription banao' });
  assert.deepEqual(seq.sequence.items.map((i) => i.text), ['Paracetamol 650, din mein teen baar, paanch din.', 'Azithromycin 500, roz ek baar, subah, teen din.']);
  assert.equal(seq.sequence.closing, 'Theek hai?');

  // "Nahi, do baar" applies to the medicine just read back (client sends focusMedId).
  const para = d2.visit.draft.medicines[0].id;
  const fix = await post(`/visits/${id}/utterance`, { speaker: 'doctor', text: 'Nahi, do baar', mode: 'edit', focusMedId: para });
  assert.equal(fix.visit.draft.medicines[0].frequency, '1-0-1');
  assert.equal(fix.readback.text, 'Paracetamol 650, din mein do baar, paanch din.');

  // "Theek hai" opens the final confirmation card; nothing is approved yet.
  const card = await post(`/visits/${id}/utterance`, { speaker: 'doctor', text: 'Theek hai' });
  assert.equal(card.visit.status, 'active');
  assert.equal(card.confirm.summary, '2 medicines. Confirm?');
  // Printing before confirmation is refused.
  assert.equal((await fetch(`${base}/print/visit/${id}/rx`)).status, 403);
  assert.equal((await fetch(`${base}/print/visit/${id}/rx.pdf`)).status, 403);
  // "Nahi" goes back to the draft; "haan" confirms (and approves).
  assert.equal((await post(`/visits/${id}/confirm`, { text: 'nahi' })).cancelled, true);
  const ok = await post(`/visits/${id}/confirm`, { text: 'haan' });
  assert.equal(ok.confirmed, true);
  assert.equal(ok.approval.ok, true);
  assert.equal(ok.visit.status, 'approved');
  assert.ok(ok.visit.approvedAt && ok.visit.confirmedAt);
  assert.match(ok.pdf.filename, /^Ramesh-Patil-\d{4}-\d{2}-\d{2}\.pdf$/);
  const pdf = await fetch(`${base}${ok.pdf.url}`);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(pdf.headers.get('content-disposition'), /attachment; filename="Ramesh-Patil-/);
  const bytes = Buffer.from(await pdf.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  // After confirmation, voice commands still work: "print karo" -> action, "bhejo" -> action.
  const pr = await post(`/visits/${id}/utterance`, { text: 'Print karo' });
  assert.equal(pr.action, 'print');
  assert.equal((await post(`/visits/${id}/utterance`, { text: 'WhatsApp bhejo' })).action, 'send');
  const st = await (await fetch(`${base}/api/state`)).json();
  assert.equal(st.queue.items.find((q) => q.id === 'p-ramesh').status, 'done');
  assert.equal((await post(`/visits/${id}/utterance`, { text: 'Cetirizine 10 raat ko' })).status, 409);

  // Reopening the patient after approval starts no duplicate active visit until a new one is needed.
  const again = await post('/visits/open/p-ramesh');
  assert.notEqual(again.visit.id, id);
});

test('visit survives a refresh: reopening resumes the same draft', async () => {
  const a = await post('/visits/open/p-sunita');
  await post(`/visits/${a.visit.id}/utterance`, { text: 'Pichli dawai continue karo, teen mahine' });
  const b = await post('/visits/open/p-sunita');
  assert.equal(b.visit.id, a.visit.id);
  assert.deepEqual(b.visit.draft.medicines.map((m) => m.generic), ['Levothyroxine', 'Vitamin D3']);
});

test('consent "no" means doctor-only dictation; child consent asks the mother', async () => {
  const a = await post('/visits/open/p-aarav');
  assert.deepEqual(a.visit.consentPrompt.giver, { name: 'Neha Kulkarni', relation: 'mother' });
  const no = await post(`/visits/${a.visit.id}/consent`, { text: 'नाही' });
  assert.equal(no.visit.doctorOnly, true);
  assert.equal((await post(`/visits/${a.visit.id}/utterance`, { speaker: 'patient', text: 'taap aahe' })).status, 403);
  assert.equal((await post(`/visits/${a.visit.id}/utterance`, { speaker: 'doctor', text: 'wazan 22 kilo' })).status, 200);
  assert.equal((await post(`/visits/${a.visit.id}/consent`, { text: 'kya?' })).status, 422);
});

test('"ye patient ne kaha tha" moves the last doctor line to the patient and undoes it', async () => {
  const a = await post('/visits/open/p-priya');
  await post(`/visits/${a.visit.id}/consent`, { answer: 'yes' });
  await post(`/visits/${a.visit.id}/utterance`, { text: 'Nitrofurantoin 100 do baar paanch din' });
  const wrong = await post(`/visits/${a.visit.id}/utterance`, { text: 'pet dard teen din se, BP 120/80' });
  assert.equal(wrong.visit.draft.vitals.bp, '120/80');
  const mv = await post(`/visits/${a.visit.id}/utterance`, { text: 'Ye patient ne kaha tha' });
  assert.equal(mv.moved.ok, true);
  assert.equal(mv.visit.draft.vitals.bp, undefined);
  assert.equal(mv.visit.draft.medicines.length, 1);
  assert.equal(mv.visit.draft.complaints.at(-1).en, 'Stomach pain for 3 days');
  assert.equal(mv.visit.transcript.find((l) => l.text.startsWith('pet dard')).speaker, 'patient');
});

test('override with reason unblocks approval', async () => {
  const a = await post('/visits/open/p-kamala');
  const d = await post(`/visits/${a.visit.id}/utterance`, { text: 'Ibuprofen 400 don vela paach divas' });
  const red = d.visit.flags.find((f) => f.code === 'bleeding_risk');
  assert.equal((await post(`/visits/${a.visit.id}/override`, { flagId: red.id })).status, 400);
  const o = await post(`/visits/${a.visit.id}/override`, { flagId: red.id, reason: 'Short course, cardiologist agreed' });
  assert.equal(o.visit.canApprove, true);
});

test('patient summary, new patient, STT without key, latency metrics', async () => {
  const a = await post('/visits/open/p-irfan');
  const s = await post(`/visits/${a.visit.id}/utterance`, { text: 'Ramesh ka summary' });
  assert.match(s.summary.text, /^Ramesh Patil, 58 saal\. Allergy: Penicillin\./);
  assert.match(s.summary.text, /HbA1c/);

  const np = await post('/patients', { name: 'Anita Joshi', age: 45, sex: 'F' });
  assert.equal(np.status, 201);
  const st = await (await fetch(`${base}/api/state`)).json();
  assert.equal(st.queue.items.at(-1).name, 'Anita Joshi');
  assert.equal(st.queue.items.at(-1).token, 17);
  assert.equal((await post('/patients', { name: 'mohammed irfan shaikh' })).created, false);

  const stt = await fetch(`${base}/api/stt?speaker=doctor`, { method: 'POST', headers: { 'Content-Type': 'audio/webm' }, body: Buffer.alloc(2000) });
  assert.equal(stt.status, 503);

  assert.equal((await post('/metrics/latency', { totalMs: 1180, sttMs: 640, parseMs: 9, ttsStartMs: 80, endpointMs: 450, engine: 'openai', kind: 'readback' })).ok, true);
  await post('/metrics/latency', { totalMs: 2400, engine: 'browser' });
  const m = await (await fetch(`${base}/api/metrics`)).json();
  assert.equal(m.count, 2);
  assert.equal(m.under2s, 50);
});

test('patient explanation, teach-back (retry once), TTS without key, patient view page', async () => {
  const a = await post('/visits/open/p-ramesh', { fresh: true });
  const id = a.visit.id;
  await post(`/visits/${id}/utterance`, { text: 'Dolo 650 teen vela paach divas jevnanantar. Azithromycin 500 roz ek vela teen divas. Paach divsanni follow-up.' });
  const ex = await (await fetch(`${base}/api/visits/${id}/explain`)).json();
  assert.equal(ex.lang, 'mr');
  assert.equal(ex.items[0].text, 'पॅरासिटामॉल, जी डोलो नावाने मिळते: सकाळी, दुपारी आणि रात्री एक-एक गोळी, जेवणानंतर, पाच दिवस.');
  assert.match(ex.fullText, /^तुमची औषधं: /);
  assert.match(ex.fullText, /तुमची नेहमीची औषधं पण चालू ठेवा\./);
  assert.match(ex.fullText, /डिसेंबरला पुन्हा दाखवायला या\./);
  assert.equal(ex.teachback.question, 'अझिथ्रोमायसिन: ही गोळी दिवसातून किती वेळा घ्यायची?');
  assert.equal(ex.teachback.sampleAnswer, 'दिवसातून एक वेळा.');
  assert.equal(ex.tts, 'browser');
  const hi = await (await fetch(`${base}/api/visits/${id}/explain?lang=hi`)).json();
  assert.match(hi.items[1].text, /^अज़िथ्रोमाइसिन: सुबह एक गोली/);

  const wrong = await post(`/visits/${id}/teachback`, { text: 'तीन वेळा', source: 'voice' });
  assert.equal(wrong.passed, false);
  assert.equal(wrong.retry, true);
  assert.match(wrong.say, /^थोडं परत ऐका\. अझिथ्रोमायसिन/);
  const right = await post(`/visits/${id}/teachback`, { text: 'दिवसातून एकदा', source: 'voice' });
  assert.equal(right.passed, true);
  assert.equal(right.say, 'बरोबर! दिवसातून एक वेळा.');
  const v = await (await fetch(`${base}/api/visits/${id}`)).json();
  assert.equal(v.visit.teachback.attempts.length, 2);
  assert.equal(v.visit.teachback.passed, true);

  const tts = await post('/tts', { text: 'नमस्कार', lang: 'mr' });
  assert.equal(tts.status, 503);
  assert.equal(tts.error, 'OpenAI key not set');
  const page = await fetch(`${base}/p/${id}`);
  assert.match(await page.text(), /\/js\/patient\.js/);
});

test('question endpoint: answered after approval, otherwise sent to the doctor; share links', async () => {
  const a = await post('/visits/open/p-priya', { fresh: true });
  const id = a.visit.id;
  await post(`/visits/${id}/utterance`, { text: 'UTI template lagao. Paanch din baad follow-up.' });
  const early = await post(`/visits/${id}/question`, { text: 'Ye goli khaane se pehle leni hai ya baad mein?' });
  assert.equal(early.answered, false); // not approved yet: the doctor answers
  await post(`/visits/${id}/confirm`, { answer: 'yes' });
  const q = await post(`/visits/${id}/question`, { text: 'Ye goli khaane se pehle leni hai ya baad mein?', source: 'voice' });
  assert.equal(q.answer, 'Nitrofurantoin khaane ke baad leni hai.');
  assert.equal(q.ttsLang, 'hg');
  const out = await post(`/visits/${id}/question`, { text: 'Daaru pi sakti hoon?' });
  assert.equal(out.answer, 'Yeh sawaal main doctor ko bhej deti hoon.');
  const p = await (await fetch(`${base}/api/patients/p-priya`)).json();
  assert.ok(p.card.pending.some((x) => x.kind === 'question' && /Daaru/.test(x.text)));
  const share = await (await fetch(`${base}/api/visits/${id}/share`)).json();
  assert.equal(share.lang, 'en');
  assert.match(share.message, /^Hello Priya, your prescription from Dr\. Anjali Deshpande \(\d+ [A-Z][a-z]+\):/);
  assert.match(share.message, /💊 Nitrofurantoin, known as Niftran: in the morning and at night one capsule each time, after food, for five days\./);
  assert.match(share.message, new RegExp(`See your prescription, play the voice note and download the PDF: http://127\\.0\\.0\\.1:\\d+/p/${id}$`));
  assert.match(share.links[0].url, /^https:\/\/wa\.me\/919000000061\?text=Hello%20Priya/);
  assert.match(share.pdf.filename, /^Priya-Sharma-/);
  assert.equal(share.voiceNote, null); // no key
});
