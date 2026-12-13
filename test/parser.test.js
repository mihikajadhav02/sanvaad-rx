import { test } from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { numberize, transliterate, similarity } from '../server/text.js';
import { findDrugMentions, printName } from '../server/drugs.js';
import { parseDoctor, parsePatient, parseYesNo, detectLanguage, extractFrequency, parseNewPatient, parseVitals } from '../server/parser.js';

const meds = (text, ctx) => parseDoctor(text, ctx).filter((a) => a.type === 'add_med').map((a) => a.med);
const one = (text) => {
  const m = meds(text);
  assert.equal(m.length, 1, `expected one medicine in "${text}", got ${m.length}`);
  return m[0];
};

test('numbers: Hinglish, Marathi, English, Devanagari, compounds and decimals', () => {
  const cases = {
    'paanch din': '5 din', 'paach divas': '5 divas', 'पाच दिवस': '5 दिवस', 'पांच दिन': '5 दिन', 'teen vela': '3 vela', 'तीन वेळा': '3 वेळा',
    'do baar': '2 baar', 'don vela': '2 vela', 'दोन वेळा': '2 वेळा', 'दो बार': '2 बार', 'char baar': '4 baar', 'chhe din': '6 din', 'saha divas': '6 divas',
    'saat din': '7 din', 'aath din': '8 din', 'nau din': '9 din', 'das din': '10 din', 'daha divas': '10 divas', 'दहा दिवस': '10 दिवस',
    'pandrah din': '15 din', 'पंधरा दिवस': '15 दिवस', 'bees din': '20 din', 'vees divas': '20 divas', 'tees din': '30 din', 'chaudah din': '14 din',
    'saade chhe sau': '650', 'paanch sau': '500', 'dhai sau': '250', 'saade 6 ml': '6.5 ml', 'saath hazaar': '60000', 'do sau pachaas': '250',
    'पाचशे': '500', 'साडेसहाशे': '650', 'अडीचशे': '250', 'temp 100.4': 'temp 100.4', 'ek hafte se': '1 hafte se', 'five days': '5 days',
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(numberize(input), want, input);
});

test('numbers: "do" / "don" stay words unless a unit follows', () => {
  assert.equal(numberize('dawai mangwa do'), 'dawai mangwa do');
  assert.equal(numberize('bata do please'), 'bata do please');
  assert.equal(numberize('do hafte'), '2 hafte');
  assert.equal(numberize('teen, paanch'), '3, 5');
});

test('transliteration feeds fuzzy drug matching', () => {
  assert.match(transliterate('पैरासिटामोल'), /^pairaasitaamol$/);
  assert.ok(similarity('पैरासिटामोल', 'paracetamol') >= 0.85);
  assert.ok(similarity('मेटफॉर्मिन', 'metformin') >= 0.85);
});

test('frequency table', () => {
  const f = (s) => extractFrequency(numberize(s))[0];
  const cases = {
    'teen baar': '1-1-1', 'teen vela': '1-1-1', 'तीन बार': '1-1-1', 'तीन वेळा': '1-1-1', thrice: '1-1-1', TDS: '1-1-1', tid: '1-1-1',
    'do baar': '1-0-1', 'don vela': '1-0-1', 'दो बार': '1-0-1', 'दोन वेळा': '1-0-1', 'subah-shaam': '1-0-1', 'सकाळ-संध्याकाळ': '1-0-1', twice: '1-0-1', BD: '1-0-1',
    'ek baar': '1-0-0', 'roz ek': '1-0-0', 'एक वेळा': '1-0-0', once: '1-0-0', OD: '1-0-0', subah: '1-0-0', 'सकाळी': '1-0-0',
    dopahar: '0-1-0', 'दुपारी': '0-1-0', 'raat ko': '0-0-1', ratri: '0-0-1', 'रात्री': '0-0-1', HS: '0-0-1', 'at night': '0-0-1',
    'char baar': '1-1-1-1', QID: '1-1-1-1', 'zarurat pe': 'SOS', 'garaj lagli tar': 'SOS', SOS: 'SOS', 'as needed': 'SOS',
    'hafte mein ek baar': 'Weekly', 'aathvadyatun ekda': 'Weekly', weekly: 'Weekly', '1-0-1': '1-0-1', '0-0-1': '0-0-1', 'din mein teen baar': '1-1-1',
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(f(input.toLowerCase()), want, input);
});

test('Hinglish medicine line: strength, frequency, duration, food', () => {
  const m = one('Paracetamol 650 din mein teen baar paanch din khaane ke baad');
  assert.deepEqual([m.generic, m.strength, m.frequency, m.durationDays, m.food], ['Paracetamol', '650 mg', '1-1-1', 5, 'After']);
});

test('Marathi medicine line', () => {
  const m = one('Paracetamol 650 teen vela paach divas jevnanantar');
  assert.deepEqual([m.strength, m.frequency, m.durationDays, m.food], ['650 mg', '1-1-1', 5, 'After']);
});

test('Devanagari medicine lines (browser hi-IN / mr-IN output)', () => {
  const hi = one('पैरासिटामोल 650 दिन में तीन बार पांच दिन खाने के बाद');
  assert.deepEqual([hi.generic, hi.strength, hi.frequency, hi.durationDays, hi.food], ['Paracetamol', '650 mg', '1-1-1', 5, 'After']);
  const mr = one('पॅरासिटामॉल साडेसहाशे दोन वेळा पाच दिवस जेवणानंतर');
  assert.deepEqual([mr.generic, mr.strength, mr.frequency, mr.durationDays, mr.food], ['Paracetamol', '650 mg', '1-0-1', 5, 'After']);
});

test('brand spoken -> generic kept with brand; printed GENERIC strength (Brand)', () => {
  const m = one('Dolo 650 teen baar teen din');
  assert.equal(m.generic, 'Paracetamol');
  assert.equal(m.brand, 'Dolo 650');
  assert.equal(m.strength, '650 mg');
  assert.equal(printName(m), 'PARACETAMOL 650 mg (Dolo 650)');
  const brands = { Augmentin: 'Amoxicillin + Clavulanic Acid', Clavam: 'Amoxicillin + Clavulanic Acid', Azee: 'Azithromycin', Pantocid: 'Pantoprazole', Telma: 'Telmisartan',
    Glycomet: 'Metformin', Amlong: 'Amlodipine', Ecosprin: 'Aspirin', Clopilet: 'Clopidogrel', Atorva: 'Atorvastatin', Thyronorm: 'Levothyroxine', Cetzine: 'Cetirizine',
    Domstal: 'Domperidone', Niftran: 'Nitrofurantoin', Brufen: 'Ibuprofen', Crocin: 'Paracetamol', Calpol: 'Paracetamol' };
  for (const [brand, generic] of Object.entries(brands)) assert.equal(one(`${brand} 1-0-1 5 din`).generic, generic, brand);
  assert.equal(one('Pan 40 subah khaali pet 14 din').generic, 'Pantoprazole');
});

test('short brand needs a strength; ordinary words never become drugs', () => {
  assert.equal(findDrugMentions('pan ka patta').length, 0);
  assert.equal(meds('Paani zyada piyo. Smoking kam karo. Follow up 5 din baad.').length, 0);
  assert.equal(meds('Temperature 101, wazan 22 kilo').length, 0);
});

test('syrup with concentration and ml dose', () => {
  const m = one('Paracetamol syrup 250 per 5 ml, 6.5 ml, din mein teen baar, teen din');
  assert.deepEqual([m.form, m.strength, m.dose, m.frequency, m.durationDays], ['syrup', '250 mg/5 ml', '6.5 ml', '1-1-1', 3]);
  assert.equal(one('Paracetamol syrup 250 per 5 ml saade 6 ml teen baar').dose, '6.5 ml');
});

test('strength with units: mcg, IU / 60K', () => {
  assert.equal(one('Thyronorm 50 mcg subah khaali pet').strength, '50 mcg');
  const d = one('Uprise D3 60K hafte mein ek baar 8 hafte');
  assert.deepEqual([d.generic, d.brand, d.strength, d.frequency, d.durationDays], ['Vitamin D3', 'Uprise D3 60K', '60000 IU', 'Weekly', 56]);
});

test('missing strength or duration stays empty (never guessed)', () => {
  const m = one('Cetirizine raat ko');
  assert.equal(m.strength, null);
  assert.equal(m.durationDays, null);
  assert.equal(m.frequency, '0-0-1');
  assert.equal(m.food, null);
});

test('ambiguous drug name asks instead of guessing', () => {
  const m = one('Cefuxime 200 do baar paanch din');
  assert.deepEqual(m.ambiguous.sort(), ['Cefixime', 'Cefuroxime']);
  assert.equal(one('Cefixime 200 do baar paanch din').ambiguous, null);
});

test('durations', () => {
  assert.equal(one('Azithromycin 500 roz ek vela teen divas').durationDays, 3);
  assert.equal(one('Pantoprazole 40 subah do hafte').durationDays, 14);
  assert.equal(one('Metformin 500 1-0-1 ek mahina').durationDays, 30);
  assert.equal(one('Metformin 500 1-0-1 teen mahine').durationDays, 90);
  assert.equal(one('Metformin 500 1-0-1 5 days').durationDays, 5);
});

test('vitals', () => {
  assert.deepEqual(parseVitals('bp 132/84').vitals, { bp: '132/84' });
  assert.deepEqual(parseVitals('temp 100.4').vitals, { tempF: 100.4 });
  assert.deepEqual(parseVitals('taap 101').vitals, { tempF: 101 });
  assert.deepEqual(parseVitals('ताप 101').vitals, { tempF: 101 });
  assert.deepEqual(parseVitals('pulse 88').vitals, { pulse: 88 });
  assert.deepEqual(parseVitals('fasting 128').vitals, { fastingSugar: 128 });
  assert.deepEqual(parseVitals('sugar 180').vitals, { randomSugar: 180 });
  assert.deepEqual(parseVitals('wazan 22 kilo').vitals, { weightKg: 22 });
  assert.deepEqual(parseVitals('वजन 22').vitals, { weightKg: 22 });
});

test('tests, templates, repeat, documents, follow-up, commands', () => {
  const templates = [{ id: 'viral-fever', name: 'Viral fever', trigger: ['viral fever template', 'ताप टेम्पलेट'] }];
  const types = (t) => parseDoctor(t, { templates }).map((a) => a.type);
  assert.deepEqual(parseDoctor('CBC aur sugar test likho')[0], { type: 'tests', tests: ['CBC', 'Blood sugar (fasting and PP)'] });
  assert.deepEqual(parseDoctor('HbA1c aur lipid profile karao')[0].tests, ['HbA1c', 'Lipid profile']);
  assert.equal(parseDoctor('Viral fever template lagao', { templates })[0].id, 'viral-fever');
  assert.equal(parseDoctor('ताप टेम्पलेट लावा', { templates })[0].id, 'viral-fever');
  assert.deepEqual(parseDoctor('Pichli dawai continue karo, teen mahine')[0], { type: 'repeat_meds', durationDays: 90 });
  assert.deepEqual(parseDoctor('Orthopaedic ko referral letter banao')[0], { type: 'document', kind: 'referral', specialty: 'Orthopaedics' });
  assert.deepEqual(parseDoctor('ऑर्थोपेडिकला रेफरल लेटर बनवा')[0], { type: 'document', kind: 'referral', specialty: 'Orthopaedics' });
  assert.deepEqual(parseDoctor('Do din ka medical certificate banao, aaram ke liye')[0], { type: 'document', kind: 'medical_certificate', days: 2, reason: 'Rest' });
  assert.equal(parseDoctor('Follow-up 5 tarikh')[0].dayOfMonth, 5);
  assert.equal(parseDoctor('teen din baad follow-up')[0].days, 3);
  assert.equal(parseDoctor('after one week follow up')[0].days, 7);
  assert.equal(parseDoctor('Paach divsanni follow-up')[0].days, 5);
  const cmd = (t) => parseDoctor(t).find((a) => a.type === 'command')?.name;
  assert.equal(cmd('Agla patient'), 'next_patient');
  assert.equal(cmd('पुढचा रुग्ण'), 'next_patient');
  assert.equal(cmd('Aaj ka summary'), 'day_summary');
  assert.equal(cmd('आजचा सारांश'), 'day_summary');
  assert.equal(cmd('Prescription banao'), 'build_draft');
  assert.equal(cmd('प्रिस्क्रिप्शन बनवा'), 'build_draft');
  assert.equal(cmd('Theek hai'), 'approve');
  assert.equal(cmd('ठीक आहे'), 'approve');
  assert.equal(cmd('Print karo'), 'print');
  assert.equal(cmd('Phir se bolo'), 'repeat_readback');
  assert.equal(cmd('Ye patient ne kaha tha'), 'move_to_patient');
  assert.deepEqual(parseDoctor('Ramesh ka summary')[0], { type: 'command', name: 'patient_summary', patientName: 'Ramesh' });
  assert.deepEqual(parseDoctor('रमेशचा सारांश')[0], { type: 'command', name: 'patient_summary', patientName: 'रमेश' });
  assert.deepEqual(types('Theek hai, agla patient'), ['command', 'command']);
});

test('new patient by voice', () => {
  assert.deepEqual(parseNewPatient('Naya patient, Mohammed Irfan Shaikh, 34 saal.'), { name: 'Mohammed Irfan Shaikh', age: 34, sex: null });
  assert.deepEqual(parseNewPatient('new patient Anita Joshi 45 years female'), { name: 'Anita Joshi', age: 45, sex: 'F' });
  assert.deepEqual(parseNewPatient('naya patient Ramesh Das, chalis saal'), { name: 'Ramesh Das', age: 40, sex: null });
});

test('patient complaints: symptoms, duration, English summary', () => {
  const r = parsePatient('Don divas zale taap aahe, ratri khup khokla yeto, ghasa dukhto.');
  assert.deepEqual(r.symptoms, ['Fever', 'Cough (worse at night)', 'Sore throat']);
  assert.equal(r.duration, '2 days');
  assert.equal(r.summaryEn, 'Fever, cough (worse at night) and sore throat for 2 days');
  assert.deepEqual(parsePatient('बुखार है, सिर दर्द, तीन दिन से').symptoms, ['Fever', 'Headache']);
  assert.equal(parsePatient('बुखार है, सिर दर्द, तीन दिन से').duration, '3 days');
  assert.deepEqual(parsePatient('Doctor, two days se urine mein burning ho rahi hai, baar baar jaana padta hai.').symptoms, ['Burning urination', 'Frequent urination']);
  assert.equal(parsePatient('Kaal ratri pasun taap aahe').duration, 'since last night');
  assert.deepEqual(parsePatient('ek hafte se pet mein jalan hai, khatti dakaar aati hai').symptoms, ['Burning in stomach', 'Sour belching']);
});

test('consent yes / no in three languages', () => {
  for (const y of ['हो', 'हां', 'हाँ', 'ho', 'haan', 'ji', 'theek hai', 'yes', 'हो, चालेल', 'ठीक आहे', 'harkat nahi']) assert.equal(parseYesNo(y), 'yes', y);
  for (const n of ['नाही', 'नहीं', 'nahi', 'no', 'nako', 'नको']) assert.equal(parseYesNo(n), 'no', n);
  assert.equal(parseYesNo('kya bola?'), null);
});

test('language detection', () => {
  assert.equal(detectLanguage('Don divas zale taap aahe'), 'mr');
  assert.equal(detectLanguage('ek hafte se pet mein jalan hai'), 'hi');
  assert.equal(detectLanguage('I have had a fever for two days'), 'en');
  assert.equal(detectLanguage('मला दोन दिवसांपासून ताप आहे'), 'mr');
  assert.equal(detectLanguage('मुझे दो दिन से बुखार है'), 'hi');
});

test('template by a short name: "fever template" opens Viral fever, but only when one template has that word', () => {
  const templates = [
    { id: 'viral-fever', name: 'Viral fever', trigger: ['viral fever template'] },
    { id: 'uti', name: 'Urinary tract infection', trigger: ['uti template', 'urine infection template'] },
    { id: 'dengue-fever', name: 'Dengue fever', trigger: ['dengue template'] },
  ];
  const tpl = (t, list = templates) => parseDoctor(t, { templates: list }).find((a) => a.type === 'template')?.id;
  assert.equal(tpl('urine template'), 'uti');
  assert.equal(tpl('fever template', templates.slice(0, 2)), 'viral-fever');
  assert.equal(tpl('fever template'), null, 'two templates have "fever": do not guess');
  assert.equal(tpl('dengue fever template'), 'dengue-fever');
});

test('switching template replaces the previous one; the doctor\'s own medicines and edits stay', async () => {
  const { applyActions, emptyDraft } = await import('../server/draft.js');
  const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));
  const patient = seed.patients.find((p) => p.id === 'p-priya');
  const ctx = { patient, templates: seed.templates, today: '2026-12-13', mode: 'dictation' };
  let draft = emptyDraft(patient);
  const say = (text) => ({ draft } = applyActions(draft, parseDoctor(text, { templates: seed.templates }), ctx));
  say('Acidity template lagao');
  say('Cetirizine 10 mg raat ko ek paanch din');
  say('Domperidone 7 din');                       // the doctor changed a template medicine: it stays
  say('UTI template lagao');
  const meds = draft.medicines.map((m) => m.generic);
  assert.ok(meds.includes('Nitrofurantoin'));
  assert.ok(!meds.includes('Pantoprazole'), 'untouched acidity medicine removed');
  assert.ok(meds.includes('Domperidone'), 'edited template medicine kept');
  assert.ok(meds.includes('Cetirizine'), 'doctor\'s own medicine kept');
  const acidity = seed.templates.find((t) => t.id === 'acidity');
  assert.ok(!draft.advice.some((a) => (acidity.advice || []).includes(a.text)), 'acidity advice removed');
  assert.equal(draft.diagnosis, 'Urinary tract infection');
});

test('consent: speech-to-text writing "हो" as "Oh." is a yes, only as the whole reply', async () => {
  const { parseConsentReply } = await import('../server/parser.js');
  for (const t of ['Oh.', 'O', 'Hoe.', 'Oh oh.', 'Ho. Yes.', 'हो', 'chalel']) assert.equal(parseConsentReply(t), 'yes', t);
  for (const t of ['Nahi.', 'nako']) assert.equal(parseConsentReply(t), 'no', t);
  for (const t of ['Oh, I have fever', 'Who is the doctor', 'Paracetamol 500']) assert.equal(parseConsentReply(t), null, t);
});

test('"X ki jagah Y" / "X ऐवजी Y" / "instead of X give Y" swap the medicine, never keep X twice', async () => {
  const { applyActions, emptyDraft } = await import('../server/draft.js');
  const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));
  const patient = seed.patients.find((p) => p.id === 'p-irfan');
  for (const line of ['Domperidone ki jagah Ondansetron 4 mg do baar teen din', 'Domperidone ke badle Ondansetron 4 mg', 'Domperidone ऐवजी Ondansetron 4 mg', 'instead of Domperidone give Ondansetron 4 mg twice a day']) {
    let draft = emptyDraft(patient);
    const ctx = { patient, templates: seed.templates, today: '2026-12-13', mode: 'dictation' };
    ({ draft } = applyActions(draft, parseDoctor('Acidity template lagao', { templates: seed.templates }), ctx));
    ({ draft } = applyActions(draft, parseDoctor(line, { templates: seed.templates }), ctx));
    assert.deepEqual(draft.medicines.map((m) => m.generic), ['Pantoprazole', 'Ondansetron'], line);
  }
});
