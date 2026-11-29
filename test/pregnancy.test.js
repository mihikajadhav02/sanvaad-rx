// Group B: pregnancy check (curated demo list, needs clinical review).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSafety } from '../server/safety.js';
import { emptyDraft, applyActions } from '../server/draft.js';
import { parseDoctor, parsePregnancy } from '../server/parser.js';

const today = '2026-11-30';
const draftFor = (p, t) => applyActions(emptyDraft(p), parseDoctor(t), { patient: p, today }).draft;
const preg = (trimester) => ({ name: 'Asha', age: 28, sex: 'F', allergies: [], currentMeds: [], pregnancy: { status: 'pregnant', trimester } });
const flag = (p, t) => checkSafety(draftFor(p, t), p).find((f) => f.code === 'pregnancy');

test('parsePregnancy: voice phrases, trimester from months/weeks, "not pregnant"', () => {
  assert.deepEqual(parsePregnancy('Patient pregnant hai'), { status: 'pregnant', trimester: null });
  assert.deepEqual(parsePregnancy('garbhavati aahe, saat mahine'), { status: 'pregnant', trimester: 3 });
  assert.deepEqual(parsePregnancy('pregnant hai, third trimester'), { status: 'pregnant', trimester: 3 });
  assert.deepEqual(parsePregnancy('गर्भवती है, दूसरी तिमाही'), { status: 'pregnant', trimester: 2 });
  assert.deepEqual(parsePregnancy('10 weeks pregnant'), { status: 'pregnant', trimester: 1 });
  assert.deepEqual(parsePregnancy('pregnant nahi hai'), { status: 'not pregnant', trimester: null });
  assert.equal(parsePregnancy('Paracetamol 650 teen baar'), null);
});

test('unsafe drugs in pregnancy are flagged with the reason (demo list)', () => {
  const ibu3 = flag(preg(3), 'Ibuprofen 400 do baar teen din');
  assert.equal(ibu3.severity, 'red');
  assert.match(ibu3.message, /third trimester.*ductus/);
  assert.match(ibu3.message, /demo list, needs clinical review/);
  assert.equal(ibu3.blocking, true);
  assert.equal(flag(preg(1), 'Ibuprofen 400 do baar teen din').severity, 'amber');
  assert.match(flag(preg(null), 'Ibuprofen 400 do baar teen din').message, /trimester not recorded/);
  for (const d of ['Doxycycline 100 do baar paanch din', 'Atorvastatin 20 raat ko 30 din', 'Warfarin 5 roz ek baar 30 din', 'Telmisartan 40 subah 30 din']) {
    assert.equal(flag(preg(2), d)?.severity, 'red', d);
  }
  assert.equal(flag(preg(2), 'Ciprofloxacin 500 do baar paanch din').severity, 'amber');
  assert.equal(flag(preg(2), 'Paracetamol 650 teen baar paanch din'), undefined);
  assert.equal(flag({ ...preg(3), pregnancy: { status: 'not pregnant' } }, 'Ibuprofen 400 do baar'), undefined);
});
