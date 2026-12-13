// Visit sessions and the server side of the voice loop. Runs with no API keys.
import { test, before, after } from 'node:test';
import { startTestServer } from './helpers/server.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;
// Nothing in this file may touch ./data (the developer's own server uses it).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-visits-'));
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

test('Ramesh end to end: consent, complaint, allergy readback, self-correction, approve', async () => {
  const open = await post('/visits/open/p-ramesh');
  const id = open.visit.id;
  assert.equal(open.visit.consentPrompt.text, 'डॉक्टर एक सहाय्यक वापरतात, जो ऐकून तुमची चिठ्ठी लिहितो. चालेल ना?');
  assert.equal(open.visit.consentPrompt.speechLang, 'mr-IN');

  // Patient lines are refused until consent.
  assert.equal((await post(`/visits/${id}/utterance`, { speaker: 'patient', text: 'taap aahe' })).status, 403);
  const c = await post(`/visits/${id}/consent`, { text: 'हो, चालेल', source: 'voice' });
  assert.equal(c.visit.consent.answer, 'yes');
  assert.equal(c.say.text, 'धन्यवाद.');

  const pt = await post(`/visits/${id}/utterance`, { speaker: 'patient', text: 'Don divas zale taap aahe, ratri khup khokla yeto, ghasa dukhto.' });
  assert.deepEqual(pt.complaint.symptoms, ['Fever', 'Cough (worse at night)', 'Sore throat']);

  const d1 = await post(`/visits/${id}/utterance`, { speaker: 'doctor', text: 'Paracetamol 650 teen vela paach divas. Amoxicillin 500 teen vela paach divas.' });
  assert.ok(!/Dhyan|allerg/i.test(d1.readback?.text || ''), 'the readback never names a safety warning');
  assert.deepEqual(d1.alerts.map((a) => a.code), ['allergy']);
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
  // Printing before confirmation is refused, and so is the QR code.
  assert.equal((await fetch(`${base}/print/visit/${id}/rx`)).status, 403);
  assert.equal((await fetch(`${base}/api/visits/${id}/qr.svg`)).status, 403);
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
  // QR code to the patient's own page: an SVG for the screen, and on the A4 print with a caption in the patient's language.
  const qr = await fetch(`${base}/api/visits/${id}/qr.svg`);
  assert.equal(qr.status, 200);
  assert.equal(qr.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.equal(qr.headers.get('x-patient-link'), `${base}/p/${id}`);
  assert.match(await qr.text(), /^<svg [^>]*viewBox="0 0 \d+ \d+"[\s\S]*<path d="M/);
  const a4 = await (await fetch(`${base}/print/visit/${id}/rx`)).text();
  assert.match(a4, /<div class="qr"><svg /);
  assert.ok(a4.includes(`${base}/p/${id}`));
  assert.ok(a4.includes('मोबाईलने स्कॅन करा')); // Ramesh: Marathi
  // Bilingual, picture-based lines: generic in capitals, Marathi line and dose chart under each medicine.
  assert.match(a4, /<span class="med">PARACETAMOL 650 mg<\/span>/);
  assert.match(a4, /<span class="pl-text" lang="mr">सकाळी आणि रात्री एक गोळी, पाच|<span class="pl-text" lang="mr">सकाळी आणि रात्री एक गोळी, ५ दिवस/);
  assert.equal((a4.match(/<span class="dose-icons">/g) || []).length, ok.visit.draft.medicines.length);
  assert.match(a4, /Generic medicines with the same salt and strength may be used\./);
  // After confirmation, voice commands still work: "print karo" -> action, "bhejo" -> action.
  const pr = await post(`/visits/${id}/utterance`, { text: 'Print karo' });
  assert.equal(pr.action, 'print');
  assert.equal((await post(`/visits/${id}/utterance`, { text: 'WhatsApp bhejo' })).action, 'send');
  const st = await (await fetch(`${base}/api/state`)).json();
  assert.equal(st.queue.items.find((q) => q.id === 'p-ramesh').status, 'done');
  assert.equal((await post(`/visits/${id}/utterance`, { text: 'Cetirizine 10 raat ko' })).status, 409);

  // Tapping the patient again (Done) opens today's confirmed prescription: reprint, resend or amend.
  const again = await post('/visits/open/p-ramesh');
  assert.equal(again.visit.id, id);
  assert.equal(again.visit.status, 'approved');
  // A second visit the same day is asked for explicitly.
  const second = await post('/visits/open/p-ramesh', { newVisit: true });
  assert.notEqual(second.visit.id, id);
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
  // Kamala is 67: elderly + painkiller is an amber check (folded, never blocks), with its why.
  const old = o.visit.flags.find((f) => f.code === 'elderly_nsaid');
  assert.ok(old.severity === 'amber' && !old.blocking && !old.alert && /age 67/.test(old.source) && old.rule === 'Age 65+ and NSAIDs');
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

test('patient explanation (no teach-back), TTS without key, patient view page', async () => {
  const a = await post('/visits/open/p-ramesh', { fresh: true });
  const id = a.visit.id;
  await post(`/visits/${id}/utterance`, { text: 'Dolo 650 teen vela paach divas jevnanantar. Azithromycin 500 roz ek vela teen divas. Paach divsanni follow-up.' });
  const ex = await (await fetch(`${base}/api/visits/${id}/explain`)).json();
  assert.equal(ex.lang, 'mr');
  assert.equal(ex.items[0].text, 'पॅरासिटामॉल, जी डोलो नावाने मिळते: सकाळी, दुपारी आणि रात्री एक-एक गोळी, जेवणानंतर, पाच दिवस.');
  assert.match(ex.fullText, /^तुमची औषधं: /);
  assert.match(ex.fullText, /तुमची नेहमीची औषधं पण चालू ठेवा\./);
  assert.match(ex.fullText, /डिसेंबरला पुन्हा दाखवायला या\./);
  assert.equal('teachback' in ex, false);
  assert.equal('teachbackResult' in ex, false);
  assert.equal(ex.tts, 'browser');
  const hi = await (await fetch(`${base}/api/visits/${id}/explain?lang=hi`)).json();
  assert.match(hi.items[1].text, /^अज़िथ्रोमाइसिन: सुबह एक गोली/);

  // The teach-back endpoint is gone.
  assert.equal((await post(`/visits/${id}/teachback`, { text: 'दिवसातून एकदा' })).status, 404);
  const v = await (await fetch(`${base}/api/visits/${id}`)).json();
  assert.equal('teachback' in v.visit, false);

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
  assert.match(share.message, new RegExp(`See your prescription, play the voice note and download the PDF: http://127\\.0\\.0\\.1:\\d+/p/${id}$`, 'm'));
  assert.doesNotMatch(share.message, /₹|\/cart\/|Order online|kept ready/);
  assert.equal(share.pharmacy, null);
  // No cart, no prices, no chemist pages: the old routes are gone.
  for (const url of [`/api/visits/${id}/cart`, `/api/visits/${id}/orders`, '/api/pharmacy/ph-1/orders', `/cart/${id}`, '/pharmacy/ph-1', '/cart.html', '/pharmacy.html']) assert.equal((await fetch(`${base}${url}`)).status, 404, url);
  for (const [url, body] of [[`/visits/${id}/pharmacy/order`, { pharmacyId: 'ph-1' }], ['/pharmacy/pincode', { text: '411038' }]]) assert.equal((await post(url, body)).status, 404, url);
  // "Dawai mangwa do" is a question like any other now: no pincode flow.
  const dawai = await post(`/visits/${id}/question`, { text: 'Dawai mangwa do' });
  assert.notEqual(dawai.intent, 'pharmacy');

  // "Medicines from which shop?": the patient names it, the clinic records it; the shop gets a wa.me link.
  const names = await (await fetch(`${base}/api/pharmacies`)).json();
  assert.deepEqual(names.pharmacies.map((x) => x.name), ['Jan Aushadhi Kendra, Kothrud (demo)', 'Karve Road Chemists (demo)', 'Shree Medical (demo)'], 'A to Z, names only');
  assert.ok(names.pharmacies.every((x) => Object.keys(x).join() === 'id,name'));
  assert.equal((await post(`/visits/${id}/pharmacy`, {})).status, 400);
  assert.equal((await post(`/visits/${id}/pharmacy`, { name: '   ' })).status, 400);
  assert.equal((await post(`/visits/${id}/pharmacy`, { name: 'Apollo', phone: '12' })).status, 400);
  const shop = await post(`/visits/${id}/pharmacy`, { name: 'Karve Road Chemists' });
  assert.equal(shop.status, 200);
  assert.equal(shop.pharmacy.name, 'Karve Road Chemists');
  assert.equal(shop.pharmacy.phone, '+91 90000 00072', 'a known shop fills in its number');
  assert.match(shop.pharmacy.wa.url, /^https:\/\/wa\.me\/919000000072\?text=Prescription%20for%20Priya%20S\./);
  assert.match(shop.pharmacy.wa.text, new RegExp(`^Prescription for Priya S\\. from Dr\\. Anjali Deshpande \\(\\d+ [A-Z][a-z]+ \\d{4}\\)\\. Please keep these ready:\\n1\\. NITROFURANTOIN 100 mg \\(Niftran\\) · 1 capsule · 1-0-1 \\(morning, night\\) · 5 days · After food\\n\\nPrescription \\(PDF\\): http://127\\.0\\.0\\.1:\\d+/print/visit/${id}/rx\\.pdf$`));
  // The shop's message with the PDF link can be fetched again; the visit view's copy has no link.
  assert.equal((await (await fetch(`${base}/api/visits/${id}/pharmacy`)).json()).pharmacy.wa.text, shop.pharmacy.wa.text);
  assert.doesNotMatch(shop.pharmacy.wa.text, /₹|Sharma|\+91 96534 78124|generic|capsules\b/i);
  // The visit carries it (the clinic screen shows "Send to <shop>"); the patient's message gets one line.
  assert.equal((await (await fetch(`${base}/api/visits/${id}`)).json()).visit.pharmacy.name, 'Karve Road Chemists');
  const share2 = await (await fetch(`${base}/api/visits/${id}/share`)).json();
  // Search links on 1mg, PharmEasy and Apollo 24/7 ride in the same message: one tap sends everything.
  for (const site of ['www.1mg.com/search/all?name=', 'www.apollopharmacy.in/search-medicines/']) assert.ok(share2.message.includes(`💊 Niftran 100 mg: https://${site}Niftran%20100%20mg`), site);
  // PharmEasy: the product page from the saved table (demo-data/pharmacy-links.json), not a search.
  assert.match(share2.message, /💊 Niftran 100 mg: https:\/\/pharmeasy\.in\/online-medicine-order\/niftran-100[a-z0-9-]+\n/);
  assert.ok(share2.message.indexOf('Tata 1mg') < share2.message.indexOf('PharmEasy') && share2.message.indexOf('PharmEasy') < share2.message.indexOf('Apollo 24/7'));
  assert.equal('online' in share2, false);
  assert.equal(share2.pharmacy.name, 'Karve Road Chemists');
  assert.equal(share2.message.split('\n').filter((l) => /Karve/.test(l)).join(), '🏪 Medicines being kept ready at Karve Road Chemists.');
  const shareMr = await (await fetch(`${base}/api/visits/${id}/share?lang=mr`)).json();
  assert.ok(shareMr.message.includes('🏪 औषधं Karve Road Chemists येथे तयार ठेवली जात आहेत.'));
  // A shop the clinic does not know: its number as given, or none (WhatsApp then asks which chat).
  const other = await post(`/visits/${id}/pharmacy`, { name: 'Apollo Pharmacy, Paud Road', phone: '98220 12345' });
  assert.match(other.pharmacy.wa.url, /^https:\/\/wa\.me\/919822012345\?text=/);
  const none = await post(`/visits/${id}/pharmacy`, { name: 'Apollo Pharmacy, Paud Road' });
  assert.equal(none.pharmacy.phone, null);
  assert.match(none.pharmacy.wa.url, /^https:\/\/wa\.me\/\?text=/);
  const day = await (await fetch(`${base}/api/day-summary`)).json();
  assert.ok(day.summary.toPharmacy >= 1);
  assert.ok(day.summary.visits.some((x) => x.pharmacy === 'Apollo Pharmacy, Paud Road'));
  // Before confirmation the shop cannot be recorded.
  const b2 = await post('/visits/open/p-ramesh', { fresh: true });
  await post(`/visits/${b2.visit.id}/utterance`, { text: 'Dolo 650 teen vela paach divas' });
  assert.equal((await post(`/visits/${b2.visit.id}/pharmacy`, { name: 'Shree Medical' })).status, 409);
  assert.match(share.links[0].url, /^https:\/\/wa\.me\/919653478124\?text=Hello%20Priya/);
  assert.match(share.pdf.filename, /^Priya-Sharma-/);
  assert.equal(share.voiceNote, null); // no key
});

test('manual edits: every field by tap, safety re-runs at once, same draft as voice', async () => {
  const a = await post('/visits/open/p-kamala', { fresh: true });
  const id = a.visit.id;
  const edit = (body) => post(`/visits/${id}/edit`, body);
  // Add a medicine by tap: Ibuprofen -> bleeding risk + elderly NSAID flags immediately.
  let r = await edit({ op: 'med_add', fields: { name: 'Brufen', strengthValue: 400, frequency: '1-0-1', durationDays: 5, food: 'After' } });
  const ibu = r.visit.draft.medicines[0];
  assert.deepEqual([ibu.generic, ibu.brand, ibu.strength, ibu.frequency, ibu.durationDays, ibu.food], ['Ibuprofen', 'Brufen', '400 mg', '1-0-1', 5, 'After']);
  assert.ok(r.visit.flags.some((f) => f.code === 'bleeding_risk'));
  assert.equal(r.readback, 'Ibuprofen 400, din mein do baar, paanch din, khaane ke baad.');
  // Change the medicine name by tap -> flags recomputed (Paracetamol is safe here).
  r = await edit({ op: 'med_update', medId: ibu.id, fields: { name: 'Paracetamol', brand: '', strengthValue: 650 } });
  assert.deepEqual([r.visit.draft.medicines[0].generic, r.visit.draft.medicines[0].strength], ['Paracetamol', '650 mg']);
  assert.equal(r.visit.flags.filter((f) => f.severity === 'red').length, 0);
  // Dropdown values: frequency, duration, food.
  r = await edit({ op: 'med_update', medId: ibu.id, fields: { frequency: '1-1-1', durationDays: 3, food: 'Before' } });
  assert.match(r.readback, /din mein teen baar, teen din, khaane se pehle/);
  // Invalid values are refused.
  assert.equal((await edit({ op: 'med_update', medId: ibu.id, fields: { frequency: 'often' } })).status, 422);
  assert.equal((await edit({ op: 'med_update', medId: ibu.id, fields: { durationDays: 2.5 } })).status, 422);
  // Unknown names are kept but must be confirmed (red, blocking).
  r = await edit({ op: 'med_add', fields: { name: 'Zorbacillin', strengthValue: 500 } });
  assert.ok(r.visit.flags.some((f) => f.code === 'ambiguous' && f.blocking));
  r = await edit({ op: 'med_remove', medId: r.visit.draft.medicines[1].id });
  assert.equal(r.visit.draft.medicines.length, 1);
  // Voice works on the same draft: "Nahi, do baar" applies to the medicine just edited.
  r = await post(`/visits/${id}/utterance`, { text: 'Nahi, do baar', mode: 'edit', focusMedId: ibu.id });
  assert.equal(r.visit.draft.medicines[0].frequency, '1-0-1');
  // Other fields: diagnosis, findings, vitals (weight changes child dosing elsewhere), tests, advice, follow-up date.
  r = await edit({ op: 'set', field: 'diagnosis', value: 'Knee osteoarthritis' });
  assert.equal(r.visit.draft.diagnosis, 'Knee osteoarthritis');
  r = await edit({ op: 'set', field: 'findings', value: 'Crepitus, knee swelling' });
  assert.deepEqual(r.visit.draft.findings, ['Crepitus', 'knee swelling']);
  r = await edit({ op: 'set', field: 'vitals', value: { bp: '142/86', weightKg: '63' } });
  assert.deepEqual(r.visit.draft.vitals, { bp: '142/86', weightKg: 63 });
  assert.equal((await edit({ op: 'set', field: 'vitals', value: { bp: 'high' } })).status, 422);
  r = await edit({ op: 'set', field: 'tests', value: 'Lipid profile, X-ray knee' });
  assert.deepEqual(r.visit.draft.tests, ['Lipid profile', 'X-ray knee']);
  r = await edit({ op: 'set', field: 'advice', value: 'Knee exercises\nAvoid stairs' });
  assert.deepEqual(r.visit.draft.advice.map((x) => x.text), ['Knee exercises', 'Avoid stairs']);
  r = await edit({ op: 'set', field: 'followUp', value: '2026-12-15' });
  assert.equal(r.visit.draft.followUp.date, '2026-12-15');
  // Manual edits show in the transcript (audit) and the drug list feeds the autocomplete.
  assert.ok(r.visit.transcript.some((l) => l.source === 'manual' && /added Ibuprofen/.test(l.text)));
  const drugs = await (await fetch(`${base}/api/drugs`)).json();
  assert.ok(drugs.drugs.find((d) => d.generic === 'Paracetamol').strengths.includes(650));
  assert.deepEqual(drugs.frequencies, ['1-0-0', '0-1-0', '0-0-1', '1-0-1', '1-1-1', '1-1-1-1', 'SOS', 'Weekly']);
});

test('child dose re-checks when the weight is edited by tap', async () => {
  const a = await post('/visits/open/p-aarav', { fresh: true });
  const id = a.visit.id;
  let r = await post(`/visits/${id}/edit`, { op: 'med_add', fields: { name: 'Paracetamol', strengthValue: 250, frequency: '1-1-1', durationDays: 3 } });
  assert.equal(r.visit.flags.some((f) => f.code === 'child_dose'), false); // 250 mg ok for 22 kg
  r = await post(`/visits/${id}/edit`, { op: 'set', field: 'vitals', value: { weightKg: 12 } });
  assert.ok(r.visit.flags.some((f) => f.code === 'child_dose')); // 250 mg too high for 12 kg
});

test('Group A: language detection and override, low-confidence lines, food answer, doctor vocabulary', async () => {
  // Priya's record says English; she answers consent in Hindi -> detected.
  const a = await post('/visits/open/p-priya', { fresh: true });
  const id = a.visit.id;
  const c = await post(`/visits/${id}/consent`, { text: 'हाँ', source: 'voice' });
  assert.deepEqual(c.languageChanged, { from: 'en', to: 'hi' });
  assert.equal(c.visit.patientLanguage, 'hi');
  // "Marathi mein bolo" overrides it and locks it.
  const o = await post(`/visits/${id}/utterance`, { speaker: 'doctor', text: 'Marathi mein bolo' });
  assert.equal(o.visit.patientLanguage, 'mr');
  assert.equal(o.visit.languageSource, 'set by voice');
  assert.equal(o.readback.text, 'ठीक आहे, मराठीत बोलू.');
  const p2 = await post(`/visits/${id}/utterance`, { speaker: 'patient', text: 'ek hafte se pet mein jalan hai, khaane ke baad khatti dakaar aati hai' });
  assert.equal(p2.visit.patientLanguage, 'mr'); // locked: not re-detected
  const ex = await (await fetch(`${base}/api/visits/${id}/explain`)).json();
  assert.equal(ex.lang, 'mr');

  // Low confidence: "Phir se boliye", draft unchanged (spoken lines only).
  const before = (await post(`/visits/${id}/utterance`, { text: 'Paracetamol 650 teen baar paanch din', source: 'openai' })).visit.draft;
  for (const [text, extra] of [['Thank you.', {}], ['hmm', {}], ['kuch bhi bolo yaar', {}], ['Paracetamol 500', { confidence: 0.2 }]]) {
    const r = await post(`/visits/${id}/utterance`, { text, source: 'browser', ...extra });
    assert.equal(r.readback.text, 'Phir se boliye.', text);
    assert.ok(r.lowConfidence, text);
    assert.deepEqual(r.visit.draft.medicines, before.medicines, text);
  }
  // Typed text is never treated as "not heard".
  assert.equal((await post(`/visits/${id}/utterance`, { text: 'kuch bhi bolo yaar', source: 'typed' })).lowConfidence, undefined);

  // Readback asks "Khaane se pehle ya baad?" for missing food; a short answer sets it.
  const seq = await post(`/visits/${id}/readback`);
  assert.equal(seq.sequence.items[0].askFood, true);
  assert.equal(seq.sequence.items[0].foodQuestion, 'Khaane se pehle ya baad?');
  const medId = before.medicines[0].id;
  const f = await post(`/visits/${id}/utterance`, { text: 'baad mein', expect: 'food', focusMedId: medId, source: 'openai' });
  assert.equal(f.visit.draft.medicines[0].food, 'After');
  assert.equal(f.readback.text, 'Theek hai, khaane ke baad.');

  // Doctor vocabulary: a personal spelling maps to a generic and the matcher uses it.
  assert.equal((await post('/vocabulary', { term: 'Paracip', generic: 'Nonexistent' })).status, 400);
  const v = await post('/vocabulary', { term: 'Paracip', generic: 'Paracetamol', brand: true });
  assert.equal(v.status, 201);
  const r = await post(`/visits/${id}/utterance`, { text: 'Paracip 500 do baar teen din', mode: 'dictation' });
  assert.ok(r.visit.draft.medicines.some((m) => m.generic === 'Paracetamol' && m.brand === 'Paracip 500'));
  const del = await fetch(`${base}/api/vocabulary/Paracip`, { method: 'DELETE' });
  assert.deepEqual((await del.json()).items, []);
});

test('Group B: "patient pregnant hai" by voice; dropdown on the card; red flag re-checks the draft', async () => {
  const a = await post('/visits/open/p-sunita', { fresh: true });
  const id = a.visit.id;
  await post(`/visits/${id}/utterance`, { text: 'Doxycycline 100 do baar paanch din' });
  const r = await post(`/visits/${id}/utterance`, { text: 'Patient pregnant hai, saat mahine' });
  assert.equal(r.card.alerts.pregnancy.status, 'pregnant');
  assert.equal(r.card.alerts.pregnancy.trimester, 3);
  assert.equal(r.readback.text, 'Pregnancy noted, trimester 3.', 'only the note; the warning is on screen');
  assert.ok(r.alerts.some((a) => a.code === 'pregnancy' && a.source === 'pregnancy said this visit'));
  assert.ok(r.visit.flags.some((f) => f.code === 'pregnancy' && f.severity === 'red'));
  const off = await post('/patients/p-sunita/pregnancy', { status: 'not pregnant' });
  assert.equal(off.card.alerts.pregnancy.status, 'not pregnant');
  assert.ok(!off.visit.flags.some((f) => f.code === 'pregnancy'));
  assert.equal((await post('/patients/p-sunita/pregnancy', { status: 'maybe' })).status, 400);
  const un = await post('/patients/p-sunita/pregnancy', { status: 'unknown' });
  assert.equal(un.card.alerts.pregnancy, null);
  assert.equal(un.card.alerts.canBePregnant, true);
});

test('Group C: after-care endpoint, refill re-order (kept for later), plays and follow-ups in the day summary', async () => {
  const a = await post('/visits/open/p-ramesh', { fresh: true });
  const id = a.visit.id;
  await post(`/visits/${id}/utterance`, { text: 'Azithromycin 500 roz ek vela teen divas' });
  const ac = await (await fetch(`${base}/api/visits/${id}/aftercare`)).json();
  assert.equal(ac.lang, 'mr');
  assert.ok(ac.refills.every((x) => x.estimated));
  assert.match(ac.refills[0].say, /(दिवसांत संपेल|संपली आहे)\.$/); // depends on today vs the demo dates
  assert.equal(ac.schedule[0].label, 'सकाळी');
  assert.match(ac.reminder, /^Ramesh, आजची औषधं\./);
  // Health card shows the run-out tag on regular medicines.
  const card = (await (await fetch(`${base}/api/patients/p-ramesh`)).json()).card;
  assert.equal(typeof card.currentMeds.find((m) => m.generic === 'Metformin').refill.daysLeft, 'number'); // run-out tag present (value depends on today)
  // Refill re-order, left as it was for later work (Sunita's last visit was in August: her medicines have run out).
  const o = await post('/patients/p-sunita/refill-order', { text: 'pehla', pincode: '411038', lang: 'mr' });
  assert.equal(o.order.kind, 'refill');
  assert.deepEqual(o.order.items.map((x) => x.generic), ['Levothyroxine', 'Vitamin D3']);
  assert.equal(o.order.items[0].quantity, '30 tablets (30 days)');
  assert.equal(o.order.pharmacy, 'Shree Medical (demo)');
  // Plays are tracked and counted after confirmation.
  await post(`/visits/${id}/played`, { kind: 'explanation', engine: 'openai' });
  await post(`/visits/${id}/confirm`, { answer: 'yes' });
  await post(`/visits/${id}/played`, { kind: 'reminder', engine: 'browser' });
  const d = await (await fetch(`${base}/api/day-summary`)).json();
  assert.ok(d.summary.voiceNotes.plays >= 1);
  assert.ok(d.summary.voiceNotes.patients >= 1);
  assert.ok('due' in d.summary.followUps && 'onTime' in d.summary.followUps);
});

test('Group D: lab photo needs the key; confirmed values go into vitals with their source', async () => {
  const a = await post('/visits/open/p-ramesh', { fresh: true });
  const id = a.visit.id;
  const r = await fetch(`${base}/api/visits/${id}/lab-photo`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: Buffer.alloc(5000) });
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /OpenAI key not set/);
  const saved = await post(`/visits/${id}/lab-values`, { values: [{ field: 'hba1c', value: 7.8, unit: '%' }, { field: 'fastingSugar', value: 142 }, { field: 'ldl', value: 1600 }] });
  assert.deepEqual(saved.saved.map((v) => v.field), ['hba1c', 'fastingSugar']);
  assert.equal(saved.visit.draft.vitals.hba1c, 7.8);
  assert.equal(saved.visit.draft.vitalsSource.hba1c, 'report photo (checked by doctor)');
  assert.ok(saved.visit.transcript.some((l) => /from report photo \(checked\): HbA1c 7\.8 %/.test(l.text)));
});

test('new patient form: validation, allergies drive safety, and error pages are plain HTML', async () => {
  assert.equal((await post('/patients', { name: '  ' })).status, 400);
  assert.equal((await post('/patients', { name: 'Test Age', age: 200 })).status, 400);
  assert.equal((await post('/patients', { name: 'Test Sex', sex: 'X' })).status, 400);
  const r = await post('/patients', { name: 'Sneha  Pawar', age: '31', sex: 'F', language: 'mr', phone: '+91 90000 00099', allergies: ['Penicillin', ' ', 'Sulfa'] });
  assert.equal(r.status, 201);
  assert.equal(r.patient.name, 'Sneha Pawar');
  assert.equal(r.patient.age, 31);
  assert.equal(r.patient.language, 'mr');
  assert.deepEqual(r.patient.allergies, [{ name: 'Penicillin' }, { name: 'Sulfa' }]);
  const open = await post(`/visits/open/${r.patient.id}`);
  const u = await post(`/visits/${open.visit.id}/utterance`, { text: 'Amoxicillin 500 teen baar paanch din' });
  assert.ok(u.visit.flags.some((f) => f.blocking && /Penicillin/.test(f.message)));

  for (const [url, status] of [['/nope', 404], ['/print/visit/missing/rx', 404], [`/print/visit/${open.visit.id}/rx`, 403]]) {
    const res = await fetch(`${base}${url}`);
    assert.equal(res.status, status, url);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(await res.text(), /Sanvaad Rx/);
  }
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});

test('AI suggestion endpoint: unknown suggestion is a clear 404; a fresh visit has none', async () => {
  const a = await post('/visits/open/p-priya');
  assert.deepEqual(a.visit.suggestions, []);
  const r = await post(`/visits/${a.visit.id}/suggestions/nope`, { accept: true });
  assert.equal(r.status, 404);
  assert.match(r.error, /no longer open/);
});

test('certificate-only visit: no empty prescription; the certificate is editable and can be backdated', async () => {
  const a = await post('/visits/open/p-irfan');
  const id = a.visit.id;
  await post(`/visits/${id}/consent`, { answer: 'yes' });
  const u = await post(`/visits/${id}/utterance`, { text: '2 din ka medical certificate banao' });
  assert.deepEqual(u.visit.draft.medicines, []);
  const doc = u.visit.draft.documents[0];
  assert.equal(doc.kind, 'medical_certificate');
  // Card says what is being confirmed: the certificate, not "0 medicines".
  const card = await (await fetch(`${base}/api/visits/${id}/confirm-card`)).json();
  assert.match(card.card?.summary || card.summary, /^Medical certificate for 2 days\. Confirm\?$/);
  // Backdated: leave from two days ago, 3 days.
  const d = new Date(); d.setDate(d.getDate() - 2);
  const from = d.toISOString().slice(0, 10);
  const e = await post(`/visits/${id}/edit`, { op: 'set', field: 'documents', value: [{ ...doc, days: 3, from }] });
  assert.equal(e.status, 200);
  assert.equal(e.visit.draft.documents[0].from, from);
  assert.equal(e.visit.draft.documents[0].days, 3);
  // Out of range and malformed dates are refused with a clear message.
  assert.equal((await post(`/visits/${id}/edit`, { op: 'set', field: 'documents', value: [{ ...doc, from: '2020-01-01' }] })).status, 422);
  assert.match((await post(`/visits/${id}/edit`, { op: 'set', field: 'documents', value: [{ ...doc, days: 0 }] })).error, /between 1 and 90/);
  // The printed certificate (after confirming): standard wording, rest from the (backdated) start date.
  assert.equal((await post(`/visits/${id}/confirm`, { text: 'haan' })).confirmed, true);
  const html = await (await fetch(`${base}/print/visit/${id}/doc/0`)).text();
  assert.match(html, /was suffering from .* and was advised rest for/s);
  assert.doesNotMatch(html, /examined by me/);
  assert.match(html, new RegExp(`from ${Number(from.slice(8))} [A-Z][a-z]{2} \\d{4} to`));
  assert.match(html, /for <strong>3 \(three\) days<\/strong>/i);
});

test('certificate backdated by voice: "10 tareekh se", "kal se", "parva pasun", "since the 10th"', async () => {
  const { parseDoctor } = await import('../server/parser.js');
  const { applyActions, emptyDraft } = await import('../server/draft.js');
  const doc = (t) => applyActions(emptyDraft({}), parseDoctor(t), { today: '2026-12-13' }).draft.documents[0];
  assert.deepEqual(doc('3 din ka medical certificate banao 10 tareekh se'), { kind: 'medical_certificate', days: 3, reason: null, from: '2026-12-10' });
  assert.equal(doc('do din ka certificate kal se').from, '2026-12-12');
  assert.deepEqual([doc('teen divsancha certificate parva pasun').days, doc('teen divsancha certificate parva pasun').from], [3, '2026-12-11']);
  assert.equal(doc('medical certificate for 3 days since the 10th').from, '2026-12-10');
  assert.equal(doc('medical certificate from 20th for 2 days').from, '2026-11-20', 'a later day of the month is last month');
  assert.equal(doc('2 din ka medical certificate banao').from, undefined, 'no start said: from the date of issue');
});

test('signature: optional image on every paper; without it a pen line, and every copy says when it was approved', async () => {
  const put = async (sig) => {
    const r = await fetch(`${base}/api/settings/signature`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signature: sig }) });
    return { status: r.status, ...(await r.json()) };
  };
  assert.equal((await put('javascript:alert(1)')).status, 422);
  assert.equal((await put('data:image/svg+xml;base64,PHN2Zz4=')).status, 422, 'SVG is never accepted (it can carry script)');
  const a = await post('/visits/open/p-sunita');
  const id = a.visit.id;
  await post(`/visits/${id}/consent`, { answer: 'yes' });
  await post(`/visits/${id}/utterance`, { text: 'Levothyroxine 50 roz subah khali pet tees din' });
  assert.equal((await post(`/visits/${id}/confirm`, { text: 'haan' })).confirmed, true);
  let html = await (await fetch(`${base}/print/visit/${id}/rx`)).text();
  assert.doesNotMatch(html, /class="sign-img"/, 'no signature uploaded: a pen line');
  assert.match(html, /class="sign-line"/);
  assert.match(html, /Approved in Sanvaad Rx on \d{1,2} [A-Z][a-z]{2} \d{4}/);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  assert.equal((await put(png)).ok, true);
  html = await (await fetch(`${base}/print/visit/${id}/rx`)).text();
  assert.match(html, /class="sign-img" src="data:image\/png;base64,/);
  const pdf = await fetch(`${base}/print/visit/${id}/rx.pdf`);
  assert.equal(pdf.status, 200, 'PDF still renders with the signature image');
  await fetch(`${base}/api/settings/signature`, { method: 'DELETE' });
  assert.doesNotMatch(await (await fetch(`${base}/print/visit/${id}/rx`)).text(), /class="sign-img"/);
});

test('"Add to my medicines": an unknown name flagged once is known from then on; notes stay off the prescription', async () => {
  const a = await post('/visits/open/p-kamala');
  const id = a.visit.id;
  await post(`/visits/${id}/consent`, { answer: 'yes' });
  let r = await post(`/visits/${id}/utterance`, { text: 'Orthoflex 200 do baar paanch din' });
  assert.ok(r.visit.flags.some((f) => f.code === 'not_in_list' && f.blocking));
  const add = await post('/vocabulary', { term: 'Orthoflex', own: true });
  assert.equal(add.status, 201);
  r = await (await fetch(`${base}/api/visits/${id}`)).json();
  assert.ok(!r.visit.flags.some((f) => ['not_in_list', 'ambiguous'].includes(f.code)), 'no longer flagged on this visit');
  const next = await post(`/visits/${id}/utterance`, { text: 'Orthoflex 200 raat ko paanch din' });
  assert.ok(!next.visit.flags.some((f) => f.code === 'not_in_list'), 'recognised from now on');
  // A line that is not understood is not copied onto the prescription as a note.
  const junk = await post(`/visits/${id}/utterance`, { text: 'asdkjh qwe zxcv lorem' });
  assert.deepEqual(junk.visit.draft.notes, []);
  await fetch(`${base}/api/vocabulary/Orthoflex`, { method: 'DELETE' });
});

test('consent: a question in reply ("recording to nahi hogi na?") is never read as "no", and the app says nothing about it', async () => {
  const a = await post('/visits/open/p-aarav', { fresh: true });
  const r = await post(`/visits/${a.visit.id}/consent`, { text: 'recording to nahi hogi na?', source: 'voice' });
  assert.equal(r.status, 422);
  assert.equal(r.question, true);
  assert.equal(r.say, undefined, 'nothing spoken');
  assert.equal((await (await fetch(`${base}/api/visits/${a.visit.id}`)).json()).visit.consent, null, 'nothing recorded as consent or refusal');
  const ok = await post(`/visits/${a.visit.id}/consent`, { text: 'ho chalel', source: 'voice' });
  assert.equal(ok.visit.consent.answer, 'yes');
});

test('doctor dictates the complaint in the third person: it lands in Complaints and the patient language stays', async () => {
  const a = await post('/visits/open/p-ramesh', { fresh: true });
  const id = a.visit.id;
  await post(`/visits/${id}/consent`, { answer: 'yes' });
  const r = await post(`/visits/${id}/utterance`, { text: 'Patient ko teen din se bukhar aur khansi hai.' });
  assert.ok(r.visit.draft.complaints.some((c) => /fever/i.test(c.en || '') && /cough/i.test(c.en || '')), JSON.stringify(r.visit.draft.complaints));
  assert.equal(r.languageChanged, undefined); // the doctor's Hinglish does not switch a Marathi patient to Hindi
  assert.equal(r.line.speaker, 'doctor');
});

test('a certificate can be added after the prescription is approved, by voice or the form, without amending it', async () => {
  const a = await post('/visits/open/p-priya', { fresh: true });
  const id = a.visit.id;
  await post(`/visits/${id}/utterance`, { text: 'UTI template lagao. Paanch din baad follow-up.' });
  const c = await post(`/visits/${id}/confirm`, { answer: 'yes' });
  assert.equal(c.visit.status, 'approved');
  const meds = JSON.stringify(c.visit.draft.medicines);
  const r = await post(`/visits/${id}/utterance`, { text: 'दो दिन का मेडिकल सर्टिफिकेट दे दो।' });
  assert.equal(r.visit.status, 'approved');
  assert.deepEqual(r.visit.draft.documents.map((d) => [d.kind, d.days]), [['medical_certificate', 2]]);
  assert.equal(JSON.stringify(r.visit.draft.medicines), meds, 'the approved prescription itself is unchanged');
  // Edit its days from the form after approval.
  const docs = r.visit.draft.documents.map((d) => ({ ...d, days: 3 }));
  const e = await post(`/visits/${id}/edit`, { op: 'set', field: 'documents', value: docs });
  assert.equal(e.visit.draft.documents[0].days, 3);
  // The certificate prints.
  const pr = await fetch(`${base}/print/visit/${id}/doc/0`);
  assert.equal(pr.status, 200);
  assert.match(await pr.text(), /3 \(three\) days/);
  // Still no medicine edits after approval.
  const bad = await fetch(`${base}/api/visits/${id}/utterance`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Cetirizine 10 raat ko paanch din' }) });
  assert.equal(bad.status, 409);
});
