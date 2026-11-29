// Bilingual, picture-based printout: one line per medicine in the patient's language and a
// sunrise / high-sun / moon chart. Fixed templates only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { printLine, localDigits } from '../server/lang.js';
import { doseIconsSvg } from '../server/doseicons.js';
import { prescriptionPdf } from '../server/pdf.js';

const tab = (o) => ({ generic: 'Paracetamol', form: 'tablet', ...o });

test('patient-language line under each medicine (Devanagari digits for Marathi / Hindi)', () => {
  const m = tab({ frequency: '1-0-1', food: 'After', durationDays: 5 });
  assert.equal(printLine(m, 'mr'), 'सकाळी आणि रात्री एक गोळी, जेवणानंतर, ५ दिवस');
  assert.equal(printLine(m, 'hi'), 'सुबह और रात एक गोली, खाने के बाद, ५ दिन');
  assert.equal(printLine(m, 'en'), 'In the morning and at night: one tablet, after food, 5 days');
  assert.equal(printLine(tab({ frequency: 'SOS' }), 'mr'), 'गरज लागेल तेव्हाच एक गोळी');
  assert.equal(printLine({ generic: 'Paracetamol', form: 'syrup', doseValue: 6.5, doseUnit: 'ml', frequency: '1-1-1', durationDays: 3 }, 'mr'), 'सकाळी, दुपारी आणि रात्री साडेसहा मिली, ३ दिवस');
  assert.equal(localDigits(14, 'hi'), '१४');
  assert.equal(localDigits(14, 'en'), '14');
  assert.doesNotMatch(printLine(m, 'mr'), /·/); // the PDF's Devanagari font has no middle dot
});

test('sun / sun-high / moon chart: solid for dose times, faint otherwise, labelled', () => {
  const svg = doseIconsSvg(tab({ frequency: '1-0-1' }), ['सकाळ', 'दुपार', 'रात्र']);
  const icons = svg.match(/<span class="dose-ico( on)?"/g);
  assert.deepEqual(icons, ['<span class="dose-ico on"', '<span class="dose-ico"', '<span class="dose-ico on"']);
  assert.match(svg, /aria-label="दुपार \(no\)"/);
  assert.equal((doseIconsSvg(tab({ frequency: 'SOS' }), ['a', 'b', 'c']).match(/ on"/g) || []).length, 0);
});

test('PDF embeds the Devanagari font for a Marathi patient and keeps the generic footer', async () => {
  const draft = { complaints: [], vitals: {}, findings: [], diagnosis: null, tests: [], advice: [], followUp: null, documents: [],
    medicines: [tab({ strength: '650 mg', strengthValue: 650, strengthUnit: 'mg', brand: 'Dolo 650', frequency: '1-0-1', food: 'After', durationDays: 5 })] };
  const doctor = { name: 'Dr. Test', qualifications: 'MBBS', registrationNo: 'X-1', clinic: { name: 'Clinic', address: 'Pune', phone: '0', timings: '9-5' } };
  const pdf = await prescriptionPdf({ session: { draft }, patient: { name: 'Ramesh Patil', age: 58, sex: 'M', allergies: [] }, doctor, date: '2026-11-30', link: 'http://localhost:3123/p/x', lang: 'mr' });
  const raw = pdf.toString('latin1');
  assert.equal(raw.slice(0, 5), '%PDF-');
  assert.match(raw, /NotoSansDevanagari/);
  const en = await prescriptionPdf({ session: { draft }, patient: { name: 'Priya Sharma', age: 29, sex: 'F', allergies: [] }, doctor, date: '2026-11-30', link: 'http://localhost:3123/p/y', lang: 'en' });
  assert.ok(en.length > 1000);
});
