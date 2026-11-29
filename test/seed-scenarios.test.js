// Acceptance tests: each seeded patient's `demo` block must produce its `demo.expected` outcome.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runDemoScenario } from '../server/demo.js';
import { printName } from '../server/drugs.js';

const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));
const P = Object.fromEntries(seed.patients.map((p) => [p.id, p]));
const run = (id) => runDemoScenario(structuredClone(P[id]), { templates: seed.templates, today: '2026-11-29' });
const generics = (d) => d.medicines.map((m) => m.generic);
const flagCodes = (flags) => flags.filter((f) => !f.overridden).map((f) => `${f.severity}:${f.code}`);

test('Ramesh: allergy caught on Amoxicillin; corrected to Azithromycin; regular meds untouched', () => {
  const r = run('p-ramesh');
  const [, first, second] = r.steps;
  assert.deepEqual(r.steps[0].complaint.symptoms, ['Fever', 'Cough (worse at night)', 'Sore throat']);
  assert.deepEqual(generics(first.draft), ['Paracetamol', 'Amoxicillin']);
  const allergy = first.flags.find((f) => f.code === 'allergy');
  assert.equal(allergy.severity, 'red');
  assert.equal(first.draft.medicines.find((m) => m.id === allergy.medId).generic, 'Amoxicillin');
  assert.match(allergy.spoken, /Ramesh ko penicillin se allergy hai/);
  assert.equal(first.canApprove, false);
  assert.deepEqual(first.draft.vitals, { tempF: 100.4, bp: '132/84' });
  assert.equal(first.draft.followUp.days, 5);

  assert.deepEqual(generics(second.draft), ['Paracetamol', 'Azithromycin']);
  const az = second.draft.medicines[1];
  assert.deepEqual([az.strength, az.frequency, az.durationDays], ['500 mg', '1-0-0', 3]);
  assert.equal(flagCodes(second.flags).filter((c) => c.startsWith('red')).length, 0);
  assert.equal(second.canApprove, true);
  // Diabetes and BP medicines stay in the health card, not in today's prescription.
  assert.deepEqual(P['p-ramesh'].currentMeds.map((m) => m.generic), ['Metformin', 'Amlodipine']);
  assert.ok(!generics(second.draft).includes('Metformin'));
  // Voice reply from 27 Nov pre-fills complaints.
  assert.equal(r.draft.complaints[0].source, 'voice-reply');
  assert.equal(r.draft.complaints[0].date, '2026-11-27');
});

test('Aarav: Paracetamol 650 mg flagged for a 22 kg child; syrup 6.5 ml accepted', () => {
  const r = run('p-aarav');
  const [, first, second] = r.steps;
  const f = first.flags.find((x) => x.code === 'child_dose');
  assert.equal(f.severity, 'red');
  assert.match(f.message, /22 kg → 220–330 mg per dose/);
  assert.equal(first.canApprove, false);
  assert.equal(second.draft.medicines.length, 1);
  const m = second.draft.medicines[0];
  assert.deepEqual([m.form, m.strength, m.dose, m.frequency, m.durationDays], ['syrup', '250 mg/5 ml', '6.5 ml', '1-1-1', 3]);
  assert.deepEqual(flagCodes(second.flags), []);
  assert.equal(second.canApprove, true);
});

test('Irfan: new patient by voice, acidity template, generic + brand printed, 2-day certificate', () => {
  const r = run('p-irfan');
  const np = r.steps[0].actions[0];
  assert.equal(np.name, 'new_patient');
  assert.deepEqual(np.patient, { name: 'Mohammed Irfan Shaikh', age: 34, sex: null });
  assert.deepEqual(r.steps[1].complaint.symptoms, ['Burning in stomach', 'Sour belching']);
  const d = r.draft;
  assert.deepEqual(d.medicines.map(printName), ['PANTOPRAZOLE 40 mg (Pan 40)', 'DOMPERIDONE 10 mg (Domstal)']);
  assert.equal(d.diagnosis, 'Acidity / gastritis');
  assert.deepEqual(d.advice.map((a) => a.text).slice(-2), ['Reduce smoking', 'Avoid late-night meals']);
  assert.deepEqual(d.documents, [{ kind: 'medical_certificate', days: 2, reason: 'Rest' }]);
  assert.deepEqual(flagCodes(r.flags), []);
  assert.equal(r.canApprove, true);
});

test('Kamala: Ibuprofen flagged (elderly NSAID + bleeding risk); Paracetamol instead; ortho referral; regular meds untouched', () => {
  const r = run('p-kamala');
  const [, first, second] = r.steps;
  const codes = flagCodes(first.flags);
  assert.ok(codes.includes('amber:elderly_nsaid'));
  assert.ok(codes.includes('red:bleeding_risk'));
  assert.match(first.flags.find((f) => f.code === 'bleeding_risk').message, /Aspirin \(regular\) \+ Clopidogrel \(regular\)/);
  assert.deepEqual(generics(second.draft), ['Paracetamol']);
  assert.deepEqual([second.draft.medicines[0].strength, second.draft.medicines[0].frequency, second.draft.medicines[0].durationDays], ['650 mg', '1-0-1', 5]);
  assert.deepEqual(flagCodes(second.flags), []);
  assert.deepEqual(second.draft.documents, [{ kind: 'referral', specialty: 'Orthopaedics' }]);
  assert.equal(P['p-kamala'].currentMeds.length, 4);
  assert.deepEqual(r.steps[0].complaint.symptoms, ['Knee pain', 'Difficulty climbing stairs']);
});

test('Sunita: "pichli dawai continue karo, teen mahine" repeats both medicines for 90 days; TSH + Vitamin D ordered', () => {
  const r = run('p-sunita');
  const d = r.draft;
  assert.deepEqual(generics(d), ['Levothyroxine', 'Vitamin D3']);
  assert.ok(d.medicines.every((m) => m.durationDays === 90 && m.source === 'repeat'));
  assert.deepEqual(d.medicines.map((m) => [m.strength, m.frequency, m.food]), [['50 mcg', '1-0-0', 'Before'], ['60000 IU', 'Weekly', 'After']]);
  assert.deepEqual(d.tests, ['TSH', 'Vitamin D']);
  assert.equal(d.followUp.days, 90);
  assert.deepEqual(flagCodes(r.flags), []);
  assert.equal(r.canApprove, true);
});

test('Priya: UTI template gives Nitrofurantoin 100 mg twice daily after food and urine routine', () => {
  const r = run('p-priya');
  const d = r.draft;
  assert.deepEqual(r.steps[0].complaint.symptoms, ['Burning urination', 'Frequent urination']);
  assert.equal(d.medicines.length, 1);
  const m = d.medicines[0];
  assert.deepEqual([m.generic, m.strength, m.frequency, m.food, m.durationDays], ['Nitrofurantoin', '100 mg', '1-0-1', 'After', 5]);
  assert.deepEqual(d.tests, ['Urine routine']);
  assert.ok(d.advice.some((a) => a.text === 'Drink plenty of water'));
  assert.equal(d.followUp.days, 5);
  assert.deepEqual(flagCodes(r.flags), []);
});
