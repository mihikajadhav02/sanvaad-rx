// Pharmacy demo parsing and the end-of-day summary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parsePincode, parsePharmacyChoice, isOrderRequest, orderLines, optionLine } from '../server/pharmacy.js';
import { dueDate, dueBy } from '../server/day.js';

const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));
const ph = seed.pharmacies;

test('order intent in Hinglish, Marathi, Hindi, English', () => {
  for (const t of ['Dawai mangwa do', 'औषधं मागवा', 'दवाई मंगवा दो', 'please order my medicines']) assert.ok(isOrderRequest(t), t);
  assert.ok(!isOrderRequest('khaane se pehle ya baad?'));
});

test('spoken pincodes', () => {
  for (const t of ['411038', '4 1 1 0 3 8', 'चार एक एक शून्य तीन आठ', 'four one one zero three eight', 'mera pincode 411038 hai', '४११०३८']) assert.equal(parsePincode(t), '411038', t);
  assert.equal(parsePincode('pata nahi'), null);
});

test('pharmacy choice by position or name, never guessed', () => {
  const cases = { doosra: 1, 'dusra wala': 1, 'pehla': 0, 'तिसरा': 2, '2': 1, 'Jan Aushadhi': 2, 'jan aushadhi wala': 2, 'Shree Medical': 0, 'Karve Road': 1, 'number 3': 2 };
  for (const [t, i] of Object.entries(cases)) assert.equal(parsePharmacyChoice(t, ph), i, t);
  assert.equal(parsePharmacyChoice('koi bhi', ph), null);
});

test('option lines and the order contents (medicine list only, with quantities)', () => {
  assert.equal(optionLine(ph[2], 3, 'hg'), '3. Jan Aushadhi Kendra, Kothrud (demo), 1.6 km, dukaan se lena hoga, generic dawaiyan, aksar sasti.');
  assert.match(optionLine(ph[0], 1, 'mr'), /30 मिनिटांत घरपोच/);
  const lines = orderLines({ medicines: [{ generic: 'Nitrofurantoin', brand: 'Niftran', strength: '100 mg', form: 'capsule', frequency: '1-0-1', durationDays: 5 }] });
  assert.deepEqual(lines, [{ generic: 'Nitrofurantoin', brand: 'Niftran', strength: '100 mg', form: 'capsule', quantity: '10 capsules' }]);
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
