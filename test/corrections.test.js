// Voice-correction commands applied to a draft during readback ("edit" mode).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyDraft, applyActions } from '../server/draft.js';
import { parseDoctor } from '../server/parser.js';

const TODAY = '2026-11-29';
const patient = { name: 'Test', age: 40, allergies: [], currentMeds: [] };
function start(text) {
  return applyActions(emptyDraft(patient), parseDoctor(text), { patient, today: TODAY }).draft;
}
function edit(draft, text, focusMedId) {
  return applyActions({ ...draft, focusMedId: focusMedId ?? draft.focusMedId }, parseDoctor(text), { patient, today: TODAY, mode: 'edit' });
}
const names = (d) => d.medicines.map((m) => m.generic);

test('"Nahi, do baar" changes the medicine just read back', () => {
  let d = start('Paracetamol 650 teen baar paanch din. Cetirizine 10 raat ko paanch din');
  const para = d.medicines[0].id;
  const r = edit(d, 'Nahi, do baar', para);
  assert.equal(r.draft.medicines[0].frequency, '1-0-1');
  assert.equal(r.draft.medicines[1].frequency, '0-0-1');
  assert.deepEqual(r.changes.map((c) => c.kind), ['updated']);
});

test('remove: "Paracetamol hatao" / "Paracetamol kadha" / Devanagari', () => {
  for (const cmd of ['Paracetamol hatao', 'Paracetamol kadha', 'पैरासिटामोल हटाओ']) {
    const d = start('Paracetamol 650 teen baar paanch din. Cetirizine 10 raat ko paanch din');
    const r = edit(d, cmd);
    assert.deepEqual(names(r.draft), ['Cetirizine'], cmd);
    assert.equal(r.changes[0].kind, 'removed');
  }
});

test('replace keeps the position: "Amoxicillin hatao, Azithromycin 500 roz ek baar teen din"', () => {
  const d = start('Amoxicillin 500 teen baar paanch din. Paracetamol 650 teen baar paanch din');
  const r = edit(d, 'Amoxicillin hatao, Azithromycin 500 roz ek baar teen din');
  assert.deepEqual(names(r.draft), ['Azithromycin', 'Paracetamol']);
  const az = r.draft.medicines[0];
  assert.deepEqual([az.strength, az.frequency, az.durationDays], ['500 mg', '1-0-0', 3]);
  assert.equal(r.changes[1].replaces, 'Amoxicillin');
});

test('add: "Pantoprazole 40 add karo, subah khaali pet"', () => {
  const d = start('Paracetamol 650 teen baar paanch din');
  const r = edit(d, 'Pantoprazole 40 add karo, subah khaali pet');
  const p = r.draft.medicines[1];
  assert.deepEqual([p.generic, p.strength, p.frequency, p.food], ['Pantoprazole', '40 mg', '1-0-0', 'Before']);
  assert.equal(r.draft.focusMedId, p.id);
});

test('"650 nahi 500" changes strength (and the brand that carried it)', () => {
  const d = start('Dolo 650 teen baar paanch din');
  const r = edit(d, '650 nahi 500');
  assert.equal(r.draft.medicines[0].strength, '500 mg');
  assert.equal(r.draft.medicines[0].brand, 'Dolo 500');
});

test('"Follow-up 5 tarikh" sets the next 5th', () => {
  const r = edit(start('Paracetamol 650 teen baar paanch din'), 'Follow-up 5 tarikh');
  assert.equal(r.draft.followUp.date, '2026-12-05');
});

test('commands come back for the voice loop to act on', () => {
  const d = start('Paracetamol 650 teen baar paanch din');
  assert.deepEqual(edit(d, 'Phir se bolo').commands.map((c) => c.name), ['repeat_readback']);
  assert.deepEqual(edit(d, 'Ye patient ne kaha tha').commands.map((c) => c.name), ['move_to_patient']);
  assert.deepEqual(edit(d, 'Theek hai').commands.map((c) => c.name), ['approve']);
});

test('in edit mode naming a medicine already in the draft updates it (child syrup correction)', () => {
  const d = start('Paracetamol 650 teen vela teen divas');
  const r = edit(d, 'Paracetamol syrup 250 per 5 ml, 6.5 ml, din mein teen baar, teen din');
  assert.equal(r.draft.medicines.length, 1);
  const m = r.draft.medicines[0];
  assert.deepEqual([m.form, m.strength, m.dose, m.frequency, m.durationDays], ['syrup', '250 mg/5 ml', '6.5 ml', '1-1-1', 3]);
});

test('edit mode: a different brand of the same salt is added (duplicate stays visible); same brand updates', () => {
  let d = start('Dolo 650 teen baar paanch din');
  const crocin = edit(d, 'Crocin 500 do baar teen din');
  assert.deepEqual(crocin.draft.medicines.map((m) => m.brand), ['Dolo 650', 'Crocin 500']);
  const same = edit(d, 'Dolo 500 do baar');
  assert.equal(same.draft.medicines.length, 1);
  assert.deepEqual([same.draft.medicines[0].strength, same.draft.medicines[0].frequency], ['500 mg', '1-0-1']);
});
