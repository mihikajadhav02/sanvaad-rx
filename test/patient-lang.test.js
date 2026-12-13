// Patient-facing templates (Marathi / Hindi / English), dose chart and teach-back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { explainMedicine, buildExplanation, teachBackTarget, teachBackQuestion, doseChart, numWord, durationPhrase, CONSENT_QUESTION } from '../server/lang.js';
import { parseTimesPerDay } from '../server/parser.js';
import { runDemoScenario } from '../server/demo.js';

const para = { generic: 'Paracetamol', brand: 'Dolo 650', strength: '650 mg', strengthValue: 650, form: 'tablet', frequency: '1-1-1', durationDays: 5, food: 'After' };

test('the brief’s Marathi example, word for word', () => {
  assert.equal(explainMedicine(para, 'mr'), 'पॅरासिटामॉल, जी डोलो नावाने मिळते: सकाळी, दुपारी आणि रात्री एक-एक गोळी, जेवणानंतर, पाच दिवस.');
});

test('Hindi and English versions of the same line', () => {
  assert.equal(explainMedicine(para, 'hi'), 'पैरासिटामोल, जो डोलो नाम से मिलती है: सुबह, दोपहर और रात एक-एक गोली, खाने के बाद, पांच दिन।');
  assert.equal(explainMedicine(para, 'en'), 'Paracetamol, known as Dolo: in the morning, afternoon and at night one tablet each time, after food, for five days.');
});

test('each frequency pattern has fixed phrases in all three languages', () => {
  const cases = { '1-0-1': ['सकाळी आणि रात्री एक-एक गोळी', 'सुबह और रात एक-एक गोली', 'in the morning and at night one tablet each time'], '1-0-0': ['सकाळी एक गोळी', 'सुबह एक गोली', 'in the morning one tablet'], '0-0-1': ['रात्री एक गोळी', 'रात को एक गोली', 'at night one tablet'], SOS: ['गरज लागेल तेव्हाच एक गोळी', 'ज़रूरत पड़ने पर ही एक गोली', 'only when needed one tablet'], Weekly: ['आठवड्यातून एकदा एक गोळी', 'हफ़्ते में एक बार एक गोली', 'once a week one tablet'] };
  for (const [f, [mr, hi, en]] of Object.entries(cases)) {
    const m = { generic: 'Cetirizine', frequency: f, form: 'tablet' };
    assert.ok(explainMedicine(m, 'mr').includes(mr), `${f} mr: ${explainMedicine(m, 'mr')}`);
    assert.ok(explainMedicine(m, 'hi').includes(hi), `${f} hi`);
    assert.ok(explainMedicine(m, 'en').includes(en), `${f} en: ${explainMedicine(m, 'en')}`);
  }
});

test('syrup amounts in ml, food before, durations in weeks and months', () => {
  const syrup = { generic: 'Paracetamol', form: 'syrup', frequency: '1-1-1', durationDays: 3, food: 'After', doseValue: 6.5, doseUnit: 'ml' };
  assert.equal(explainMedicine(syrup, 'mr'), 'पॅरासिटामॉल (पातळ औषध): सकाळी, दुपारी आणि रात्री साडेसहा-साडेसहा मिली, जेवणानंतर, तीन दिवस.');
  assert.match(explainMedicine(syrup, 'en'), /six and a half ml each time/);
  const ppi = { generic: 'Pantoprazole', brand: 'Pan 40', form: 'tablet', frequency: '1-0-0', durationDays: 14, food: 'Before' };
  assert.equal(explainMedicine(ppi, 'hi'), 'पैंटोप्राज़ोल, जो पैन नाम से मिलती है: सुबह एक गोली, खाने से पहले, खाली पेट, दो हफ़्ते।');
  assert.equal(durationPhrase(90, 'mr'), 'तीन महिने');
  assert.equal(numWord(6.5, 'hi'), 'साढ़े छह');
  assert.equal(numWord(2.5, 'mr'), 'अडीच');
});

test('dose chart slots', () => {
  assert.deepEqual(doseChart({ frequency: '1-0-1' }), { morning: true, afternoon: false, night: true, note: null });
  assert.equal(doseChart({ frequency: 'SOS' }).note, 'SOS');
});

test('teach-back: picks the antibiotic, asks in the patient’s language, accepts answers in any language', () => {
  const draft = { medicines: [{ ...para, id: 'm1' }, { id: 'm2', generic: 'Azithromycin', frequency: '1-0-0', form: 'tablet', durationDays: 3 }] };
  const t = teachBackTarget(draft);
  assert.equal(t.generic, 'Azithromycin');
  assert.equal(teachBackQuestion(t, 'mr'), 'मी नीट समजावलं का, हे पाहण्यासाठी: अझिथ्रोमायसिन ही गोळी दिवसातून किती वेळा घ्यायची?');
  for (const [ans, n] of [['एकदा', 1], ['दिवसातून एक वेळा', 1], ['ek baar', 1], ['once', 1], ['तीन वेळा', 3], ['three times', 3], ['सकाळी आणि रात्री', 2], ['दिन में दो बार', 2]]) assert.equal(parseTimesPerDay(ans), n, ans);
  assert.equal(parseTimesPerDay('pata nahi'), null);
});

test('consent question in Marathi matches the brief', () => {
  assert.match(CONSENT_QUESTION.mr, /आवाज जतन केला जात नाही/);
  assert.doesNotMatch(CONSENT_QUESTION.en, /record/i, 'warm wording: no "record"');
});

test('every seeded sample visit explains its prescription in the patient’s language', () => {
  const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));
  for (const p of seed.patients) {
    const { draft } = runDemoScenario(structuredClone(p), { templates: seed.templates, today: '2026-11-29' });
    const ex = buildExplanation(draft, p, p.language);
    assert.equal(ex.items.length, draft.medicines.length, p.id);
    assert.ok(ex.items.every((i) => i.text.length > 20 && !/undefined|null/.test(i.text)), `${p.id}: ${ex.items.map((i) => i.text).join(' | ')}`);
    if (p.language === 'mr') assert.match(ex.fullText, /तुमची औषधं/, p.id);
  }
});
