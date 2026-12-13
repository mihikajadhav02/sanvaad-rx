import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSafety, canApprove } from '../server/safety.js';
import { emptyDraft, applyActions } from '../server/draft.js';
import { parseDoctor } from '../server/parser.js';

const TODAY = '2026-11-29';
function draftFor(patient, text, extra = {}) {
  return applyActions(emptyDraft(patient), parseDoctor(text), { patient, today: TODAY, ...extra }).draft;
}
const codes = (flags) => flags.map((f) => `${f.severity}:${f.code}`).sort();

const adult = { name: 'Test Adult', age: 40, allergies: [], currentMeds: [] };

test('allergy by class: penicillin covers amoxicillin, co-amoxiclav, ampicillin, cloxacillin', () => {
  const p = { ...adult, allergies: [{ name: 'Penicillin', reaction: 'Rash' }] };
  for (const drug of ['Amoxicillin 500', 'Augmentin 625', 'Ampicillin 500', 'Cloxacillin 500']) {
    const flags = checkSafety(draftFor(p, `${drug} teen baar paanch din`), p);
    const f = flags.find((x) => x.code === 'allergy');
    assert.ok(f, drug);
    assert.equal(f.severity, 'red');
    assert.equal(f.blocking, true);
    assert.match(f.spoken, /penicillin se allergy/);
  }
  assert.equal(canApprove(checkSafety(draftFor(p, 'Azithromycin 500 roz ek baar teen din'), p)), true);
});

test('allergy: sulfa covers cotrimoxazole', () => {
  const p = { ...adult, allergies: [{ name: 'Sulfa drugs' }] };
  assert.ok(checkSafety(draftFor(p, 'Septran 960 do baar paanch din'), p).some((f) => f.code === 'allergy'));
});

test('allergy override with a reason unblocks approval', () => {
  const p = { ...adult, allergies: [{ name: 'Penicillin' }] };
  const d = draftFor(p, 'Amoxicillin 500 teen baar paanch din');
  const flag = checkSafety(d, p).find((f) => f.code === 'allergy');
  assert.equal(canApprove(checkSafety(d, p)), false);
  d.overrides[flag.id] = 'Tolerated amoxicillin in 2025 without reaction';
  const after = checkSafety(d, p);
  assert.equal(after.find((f) => f.code === 'allergy').overridden, true);
  assert.equal(canApprove(after), true);
});

test('child dose: paracetamol mg/kg with suggested range; weight from the record (with its source) or asked, never guessed', () => {
  const opt = { today: TODAY };
  const child = { name: 'Kid', age: 7, weightKg: 22, vitals: [{ date: '2026-09-15', weightKg: 21.5 }, { date: '2026-11-29', weightKg: 22 }], allergies: [], currentMeds: [] };
  const f = checkSafety(draftFor(child, 'Paracetamol 650 teen vela teen divas'), child, opt).find((x) => x.code === 'child_dose');
  assert.equal(f.severity, 'red');
  assert.ok(f.alert && f.blocking);
  assert.match(f.message, /22 kg → 220–330 mg per dose/);
  assert.equal(f.source, '22 kg (from record, 29 Nov) → max 15 mg/kg per dose; age 7 (patient record)');
  assert.equal(f.rule, 'Child dose (mg/kg)');
  const ok = checkSafety(draftFor(child, 'Paracetamol syrup 250 per 5 ml, 6.5 ml, teen baar, teen din'), child, opt);
  assert.equal(ok.some((x) => x.code === 'child_dose'), false);
  const ibu = checkSafety(draftFor(child, 'Ibuprofen 400 teen baar teen din'), child, opt).find((x) => x.code === 'child_dose');
  assert.match(ibu.message, /110–220 mg/);
  // No weight in the last 30 days (an undated weight does not count): a quiet "Weight needed" prompt.
  const stale = { ...child, vitals: [{ date: '2026-09-15', weightKg: 21.5 }] };
  const w = checkSafety(draftFor(stale, 'Paracetamol 250 teen baar teen din'), stale, opt).find((x) => x.code === 'weight_needed');
  assert.ok(w && w.blocking && !w.alert && !w.spoken);
  assert.match(w.message, /^Weight needed/);
  assert.match(w.source, /last recorded 21.5 kg on 15 Sep, more than 30 days ago/);
  assert.equal(checkSafety(draftFor(stale, 'Paracetamol 250 teen baar teen din'), stale, opt).some((x) => x.code === 'child_dose'), false, 'never checked against a guessed weight');
  // A weight said this visit overrides the record.
  const said = checkSafety(draftFor(child, 'wazan 30 kilo. Paracetamol 650 teen baar teen din'), child, opt).find((x) => x.code === 'child_dose');
  assert.match(said.message, /30 kg → 300–450 mg/);
  assert.match(said.source, /^30 kg \(said this visit\)/);
});

test('elderly + NSAID is amber', () => {
  const old = { ...adult, age: 70 };
  for (const d of ['Ibuprofen 400', 'Diclofenac 50', 'Aceclofenac 100', 'Meftal 500']) {
    const f = checkSafety(draftFor(old, `${d} do baar teen din`), old).find((x) => x.code === 'elderly_nsaid');
    assert.equal(f?.severity, 'amber', d);
  }
  assert.equal(checkSafety(draftFor(old, 'Paracetamol 650 do baar teen din'), old).length, 0);
});

test('interactions', () => {
  const onAspirin = { ...adult, currentMeds: [{ generic: 'Aspirin', strength: '75 mg' }] };
  assert.equal(checkSafety(draftFor(onAspirin, 'Ibuprofen 400 do baar teen din'), onAspirin).find((f) => f.code === 'bleeding_risk').severity, 'amber');
  const onWarfarin = { ...adult, currentMeds: [{ generic: 'Warfarin', strength: '5 mg' }] };
  assert.equal(checkSafety(draftFor(onWarfarin, 'Ibuprofen 400 do baar teen din'), onWarfarin).find((f) => f.code === 'bleeding_risk').severity, 'red');
  assert.match(checkSafety(draftFor(onWarfarin, 'Metronidazole 400 teen baar paanch din'), onWarfarin).find((f) => f.code === 'interaction').message, /INR/);
  assert.ok(checkSafety(draftFor(onWarfarin, 'Ciprofloxacin 500 do baar paanch din'), onWarfarin).some((f) => f.code === 'interaction'));
  const onClop = { ...adult, currentMeds: [{ generic: 'Clopidogrel', strength: '75 mg' }] };
  assert.match(checkSafety(draftFor(onClop, 'Omeprazole 20 subah 14 din'), onClop).find((f) => f.code === 'interaction').message, /pantoprazole/);
  const onStatin = { ...adult, currentMeds: [{ generic: 'Atorvastatin', strength: '20 mg' }] };
  assert.ok(checkSafety(draftFor(onStatin, 'Clarithromycin 500 do baar saat din'), onStatin).some((f) => f.code === 'interaction'));
});

test('duplicates: same generic (Dolo + Crocin) red, same class amber', () => {
  const flags = checkSafety(draftFor(adult, 'Dolo 650 teen baar paanch din. Crocin 500 do baar teen din'), adult);
  const dup = flags.find((f) => f.code === 'duplicate');
  assert.equal(dup.severity, 'red');
  assert.match(dup.message, /Dolo 650 and Crocin 500/);
  const cls = checkSafety(draftFor(adult, 'Cetirizine 10 raat ko paanch din. Levocetirizine 5 raat ko paanch din'), adult);
  assert.equal(cls.find((f) => f.code === 'class_duplicate').severity, 'amber');
});

test('dose sanity: above maximum is red; missing fields are yellow and block', () => {
  assert.equal(checkSafety(draftFor(adult, 'Paracetamol 1500 teen baar teen din'), adult).find((f) => f.code === 'max_single').severity, 'red');
  assert.equal(checkSafety(draftFor(adult, 'Paracetamol 1000 char baar 1-1-1-1 teen din'), adult).length, 0);
  const daily = checkSafety(draftFor(adult, 'Cetirizine 10 teen baar paanch din'), adult).find((f) => f.code === 'max_daily');
  assert.equal(daily.severity, 'red');
  const miss = checkSafety(draftFor(adult, 'Cetirizine raat ko'), adult).find((f) => f.code === 'missing');
  assert.equal(miss.severity, 'yellow');
  assert.equal(miss.blocking, true);
  assert.match(miss.message, /strength, duration/);
});

test('ambiguous name blocks approval and asks', () => {
  const flags = checkSafety(draftFor(adult, 'Cefuxime 200 do baar paanch din'), adult);
  const f = flags.find((x) => x.code === 'ambiguous');
  assert.equal(f.blocking, true);
  assert.match(f.spoken, /Cefixime ya Cefuroxime\?|Cefuroxime ya Cefixime\?/);
});
