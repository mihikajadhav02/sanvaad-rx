// Pharmacy: the shop the patient names, the WhatsApp message to it, and the end-of-day summary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { findPharmacy, pharmacyMessage, parsePharmacyChoice, searchTerm, onlineMessages, ONLINE_PHARMACIES } from '../server/pharmacy.js';
import { shareMessage, READY_AT } from '../server/questions.js';
import { dueDate, dueBy, computeDaySummary } from '../server/day.js';

const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));
const ph = seed.pharmacies;
const doctor = seed.doctor;
const priya = seed.patients.find((p) => p.id === 'p-priya');
const RX = { medicines: [
  { id: 'm1', generic: 'Nitrofurantoin', brand: 'Niftran', strength: '100 mg', form: 'capsule', dose: '1 capsule', frequency: '1-0-1', durationDays: 5, food: 'After' },
  { id: 'm2', generic: 'Paracetamol', brand: 'Dolo 650', strength: '650 mg', form: 'tablet', frequency: 'SOS', food: 'After' },
], tests: [], advice: [], documents: [] };

test('every seeded shop has a WhatsApp number', () => {
  for (const p of ph) assert.match(p.phone, /^\+91 \d{5} \d{5}$/, p.name);
});

test('the shop the patient names: matched to a known shop by its name, else unknown (never guessed)', () => {
  assert.equal(findPharmacy(ph, 'Karve Road Chemists').id, 'ph-2');
  assert.equal(findPharmacy(ph, 'shree medical').id, 'ph-1');
  assert.equal(findPharmacy(ph, 'Jan Aushadhi').id, 'ph-3');
  assert.equal(findPharmacy(ph, 'Apollo Pharmacy, Paud Road'), null);
  assert.equal(findPharmacy(ph, 'medical'), null, 'a generic word alone is no shop');
  assert.equal(findPharmacy(ph, ''), null);
});

test('the message to the shop: the medicines exactly as prescribed, brand names included; no prices, quantities or substitutes', () => {
  const m = pharmacyMessage({ shop: ph[1], draft: RX, patient: priya, doctor, date: '13 Dec 2026' });
  assert.equal(m.phone, '919000000072');
  assert.equal(m.text, [
    `Prescription for Priya S. from ${doctor.name} (13 Dec 2026). Please keep these ready:`,
    '1. NITROFURANTOIN 100 mg (Niftran) · 1 capsule · 1-0-1 (morning, night) · 5 days · After food',
    '2. PARACETAMOL 650 mg (Dolo 650) · 1 tablet · When needed (SOS) · As needed · After food',
  ].join('\n'));
  assert.doesNotMatch(m.text, /₹|price|cost|generic|cheaper|substitut|tablets \(|capsules\b|Sharma/i);
  assert.equal(m.url, `https://wa.me/919000000072?text=${encodeURIComponent(m.text)}`);
  // A shop with no number on record: WhatsApp opens and the clinic picks the shop's chat.
  assert.match(pharmacyMessage({ shop: { name: 'Apollo' }, draft: RX, patient: priya, doctor }).url, /^https:\/\/wa\.me\/\?text=/);
});

test('the shop\'s message links the prescription PDF when the server address is known', () => {
  const m = pharmacyMessage({ shop: ph[1], draft: RX, patient: priya, doctor, pdfUrl: 'https://clinic.example/print/visit/v1/rx.pdf' });
  assert.ok(m.text.endsWith('\n\nPrescription (PDF): https://clinic.example/print/visit/v1/rx.pdf'), m.text);
});

test('online pharmacies: one text each for 1mg, PharmEasy and Apollo 24/7, a search link per medicine, in the patient\'s language', () => {
  assert.deepEqual(ONLINE_PHARMACIES.map((o) => o.name), ['Tata 1mg', 'PharmEasy', 'Apollo 24/7']);
  assert.equal(searchTerm(RX.medicines[0]), 'Niftran 100 mg');
  assert.equal(searchTerm(RX.medicines[1]), 'Dolo 650', 'a brand with its number is searched as said');
  assert.equal(searchTerm({ generic: 'Cetirizine', strength: '10 mg' }), 'Cetirizine 10 mg');
  assert.equal(searchTerm({ generic: 'Paracetamol', form: 'syrup', strength: '120 mg/5 ml' }), 'Paracetamol syrup 120 mg/5 ml');
  const en = onlineMessages(RX, 'en');
  assert.deepEqual(en.map((o) => o.id), ['1mg', 'pharmeasy', 'apollo']);
  assert.equal(en[0].text, [
    'Find your medicines on Tata 1mg (buying online is your choice):',
    '💊 Niftran 100 mg: https://www.1mg.com/search/all?name=Niftran%20100%20mg',
    '💊 Dolo 650: https://www.1mg.com/search/all?name=Dolo%20650',
  ].join('\n'));
  assert.match(en[1].text, /\n💊 Dolo 650: https:\/\/pharmeasy\.in\/search\/all\?name=Dolo%20650$/);
  assert.match(en[2].text, /\n💊 Dolo 650: https:\/\/www\.apollopharmacy\.in\/search-medicines\/Dolo%20650$/);
  assert.match(onlineMessages(RX, 'hi')[0].text, /^Tata 1mg पर अपनी दवाइयां खोजें/);
  assert.match(onlineMessages(RX, 'mr')[2].text, /^Apollo 24\/7 वर तुमची औषधं शोधा/);
  for (const o of en) assert.doesNotMatch(o.text, /₹|price|cart/i);
  // All three go inside the patient's one WhatsApp message, before the link to their page.
  const msg = shareMessage(RX, priya, doctor, 'en', { link: 'http://x/p/v1', online: en });
  for (const o of en) assert.ok(msg.includes(`\n\n${o.text}\n`), o.name);
  assert.ok(msg.endsWith('download the PDF: http://x/p/v1'));
  assert.doesNotMatch(shareMessage(RX, priya, doctor, 'en', {}), /1mg|PharmEasy|Apollo/);
});

test('the patient\'s WhatsApp message: one line about the shop, in their language, and nothing about cost or ordering', () => {
  const marathi = { ...priya, name: 'Ramesh Patil', language: 'mr' };
  assert.equal(READY_AT.mr('Karve Road Chemists'), 'औषधं Karve Road Chemists येथे तयार ठेवली जात आहेत.');
  assert.equal(READY_AT.hi('Karve Road Chemists'), 'दवाइयां Karve Road Chemists पर तैयार रखी जा रही हैं।');
  for (const [lang, p] of [['en', priya], ['mr', marathi], ['hi', priya]]) {
    const with_ = shareMessage(RX, p, doctor, lang, { link: 'http://x/p/v1', pharmacy: 'Karve Road Chemists' });
    const without = shareMessage(RX, p, doctor, lang, { link: 'http://x/p/v1' });
    const added = with_.split('\n').filter((l) => !without.split('\n').includes(l));
    assert.deepEqual(added, [`🏪 ${READY_AT[lang]('Karve Road Chemists')}`], lang);
    assert.doesNotMatch(with_, /₹|\/cart\/|order online|ऑनलाइन/i, lang);
  }
  assert.ok(shareMessage(RX, priya, doctor, 'en', { pharmacy: 'Karve Road Chemists' }).includes('🏪 Medicines being kept ready at Karve Road Chemists.'));
});

test('refill re-ordering (kept for later): pharmacy choice by position or name', () => {
  const cases = { doosra: 1, 'dusra wala': 1, 'pehla': 0, 'तिसरा': 2, '2': 1, 'Jan Aushadhi': 2, 'jan aushadhi wala': 2, 'Shree Medical': 0, 'Karve Road': 1, 'number 3': 2 };
  for (const [t, i] of Object.entries(cases)) assert.equal(parsePharmacyChoice(t, ph), i, t);
  assert.equal(parsePharmacyChoice('koi bhi', ph), null);
});

test('day summary: prescriptions sent to a shop are counted per visit; no teach-back', () => {
  const v = (id, pharmacy) => ({ id, patientId: 'p-priya', date: '2026-12-13', draft: { documents: [], tests: [] }, ...(pharmacy ? { pharmacy } : {}) });
  const db = { patients: { 'p-priya': priya }, sessions: {}, visits: [v('a', { name: 'Karve Road Chemists' }), v('b'), v('c', { name: 'Apollo' })] };
  const s = computeDaySummary(db, '2026-12-13');
  assert.equal(s.toPharmacy, 2);
  assert.deepEqual(s.visits.map((x) => x.pharmacy), ['Karve Road Chemists', null, 'Apollo']);
  assert.equal('teachback' in s, false);
  assert.equal('orders' in s, false);
});

test('due dates from pending notes', () => {
  assert.equal(dueDate({ text: 'HbA1c test ordered on 12 Nov, not done yet' }, '2026-11-29'), '2026-11-26');
  assert.equal(dueDate({ text: 'Lipid profile due Dec 2026' }, '2026-11-29'), '2026-12-01');
  assert.equal(dueDate({ due: '2026-12-04' }, '2026-11-29'), '2026-12-04');
  // A month-only date is due during that month: overdue only once the month is over.
  assert.equal(dueBy({ text: 'Lipid profile due Dec 2026' }, '2026-12-02'), '2026-12-31');
  assert.equal(dueBy({ text: 'Typhoid booster due Feb 2027' }, '2027-02-10'), '2027-02-28');
  assert.equal(dueBy({ due: '2026-12-04' }, '2026-11-29'), '2026-12-04');
  assert.equal(dueBy({ text: 'HbA1c test ordered on 12 Nov, not done yet' }, '2026-11-29'), '2026-11-26');
});

test('time saved: an estimate against a handwritten prescription (2 min), never negative', async () => {
  const { timeSaved } = await import('../server/day.js');
  assert.equal(timeSaved([]), null);
  const t = timeSaved([30000, 60000, 150000]); // 30 s, 60 s, 2.5 min
  assert.deepEqual(t, { estimate: true, assumedSecPerRx: 120, visits: 3, savedMinutes: 2.5 }); // 90 + 60 + 0 s
  process.env.HANDWRITTEN_RX_SECONDS = '180';
  try {
    assert.equal(timeSaved([60000]).savedMinutes, 2);
  } finally {
    delete process.env.HANDWRITTEN_RX_SECONDS;
  }
});
