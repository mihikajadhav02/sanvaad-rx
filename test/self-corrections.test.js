// Self-corrections inside one utterance must end with only the corrected value,
// and the readback must say the final version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDoctor } from '../server/parser.js';
import { emptyDraft, applyActions } from '../server/draft.js';
import { changeReadback, medicineLine } from '../server/readback.js';

const patient = { name: 'Test', age: 40, allergies: [], currentMeds: [] };
const TODAY = '2026-11-29';
function say(text, draft = emptyDraft(patient), mode = 'dictation') {
  const r = applyActions(draft, parseDoctor(text), { patient, today: TODAY, mode });
  return { ...r, readback: changeReadback(r.changes, r.draft)?.text || '' };
}
const pick = (m) => [m.generic, m.strength, m.frequency, m.durationDays, m.food];

test('"650 nahi, 500": strength ends at 500, readback says 500 only', () => {
  for (const t of ['Paracetamol 650 nahi, 500 teen baar paanch din', 'Paracetamol 650... nahi, 500, teen baar, paanch din', 'Paracetamol 650 sorry 500 teen baar paanch din']) {
    const r = say(t);
    assert.equal(r.draft.medicines.length, 1, t);
    assert.deepEqual(pick(r.draft.medicines[0]), ['Paracetamol', '500 mg', '1-1-1', 5, null], t);
    assert.match(r.readback, /Paracetamol 500/);
    assert.doesNotMatch(r.readback, /650/, t);
  }
});

test('brand with a corrected strength: "Dolo 650 nahi 500" keeps brand Dolo 500', () => {
  const m = say('Dolo 650 nahi 500 teen baar paanch din').draft.medicines[0];
  assert.deepEqual([m.brand, m.strength], ['Dolo 500', '500 mg']);
});

test('"teen baar... nahi, do baar": frequency ends at twice a day', () => {
  for (const t of ['Paracetamol 650 teen baar... nahi, do baar, paanch din', 'Paracetamol 650 teen baar nahi do baar paanch din', 'Paracetamol 650 teen nahi do baar paanch din', 'Paracetamol 650 teen vela, nahi, don vela, paach divas']) {
    const r = say(t);
    assert.deepEqual(pick(r.draft.medicines[0]), ['Paracetamol', '650 mg', '1-0-1', 5, null], t);
    assert.match(r.readback, /din mein do baar/, t);
    assert.doesNotMatch(r.readback, /teen baar/, t);
  }
});

test('"Amoxicillin... nahi, Azithromycin": only Azithromycin remains', () => {
  for (const t of ['Amoxicillin... nahi, Azithromycin 500 roz ek vela teen divas', 'Amoxicillin 500 teen baar nahi Azithromycin 500 roz ek baar teen din', 'Amoxicillin sorry Azithromycin 500 roz ek baar teen din']) {
    const r = say(t);
    assert.deepEqual(r.draft.medicines.map((m) => m.generic), ['Azithromycin'], t);
    assert.deepEqual(pick(r.draft.medicines[0]), ['Azithromycin', '500 mg', '1-0-0', 3, null], t);
    assert.doesNotMatch(r.readback, /Amoxicillin/, t);
  }
});

test('drug correction while editing removes the old drug from the draft (replace in place)', () => {
  const first = say('Ibuprofen 400 don vela paach divas. Cetirizine 10 raat ko paanch din');
  const r = say('Ibuprofen nahi, Paracetamol 650 don vela paach divas', first.draft, 'edit');
  assert.deepEqual(r.draft.medicines.map((m) => m.generic), ['Paracetamol', 'Cetirizine']);
  assert.match(r.readback, /Ibuprofen ki jagah Paracetamol 650, din mein do baar, paanch din/);
});

test('duration, timing and food corrections', () => {
  assert.equal(say('Paracetamol 650 teen baar paanch din nahi teen din').draft.medicines[0].durationDays, 3);
  assert.equal(say('Paracetamol 650 teen baar 5 din nahi, 3').draft.medicines[0].durationDays, 3);
  const p = say('Pantoprazole 40 raat ko nahi subah khaali pet 14 din').draft.medicines[0];
  assert.deepEqual([p.frequency, p.food], ['1-0-0', 'Before']);
  assert.equal(say('Paracetamol 650 teen baar khaane se pehle nahi khaane ke baad paanch din').draft.medicines[0].food, 'After');
});

test('Devanagari self-correction', () => {
  const m = say('पैरासिटामोल 650 नहीं 500 दिन में दो बार पांच दिन').draft.medicines[0];
  assert.deepEqual(pick(m), ['Paracetamol', '500 mg', '1-0-1', 5, null]);
});

test('"Amoxicillin nahi" on its own removes it; a bare "650 nahi 500" still corrects the draft', () => {
  const d = say('Amoxicillin 500 teen baar paanch din. Paracetamol 650 teen baar paanch din').draft;
  assert.deepEqual(say('Amoxicillin nahi', d, 'edit').draft.medicines.map((m) => m.generic), ['Paracetamol']);
  const r = say('650 nahi 500', d, 'edit');
  assert.equal(r.draft.medicines[1].strength, '500 mg');
  assert.match(r.readback, /Paracetamol 500/);
});

test('"nahi" that is not a correction is left alone', () => {
  // A patient-style negation inside advice, and "do" meaning "give", must not trigger corrections.
  assert.equal(say('Paracetamol 650 teen baar paanch din. Raat ko late mat khao').draft.medicines[0].frequency, '1-1-1');
  assert.equal(say('Azithromycin 500 roz ek baar teen din, khaane ke baad').draft.medicines[0].food, 'After');
});

test('readback lines: brief format and asks for what is missing', () => {
  assert.equal(medicineLine({ generic: 'Paracetamol', strengthValue: 650, strengthUnit: 'mg', frequency: '1-1-1', durationDays: 5, food: 'After' }), 'Paracetamol 650, din mein teen baar, paanch din, khaane ke baad.');
  assert.equal(medicineLine({ generic: 'Cetirizine', strengthValue: null, frequency: '0-0-1', durationDays: null }), 'Cetirizine, kitne mg?, roz ek baar, raat ko, kitne din?.');
  assert.equal(medicineLine({ generic: 'Levothyroxine', strengthValue: 50, strengthUnit: 'mcg', frequency: '1-0-0', durationDays: 90, food: 'Before' }), 'Levothyroxine 50 microgram, roz ek baar, subah, teen mahine, khaane se pehle.');
  assert.equal(medicineLine({ generic: 'Paracetamol', form: 'syrup', dose: '6.5 ml', strengthValue: 250, perMl: 5, frequency: '1-1-1', durationDays: 3 }), 'Paracetamol syrup, 6.5 ml, din mein teen baar, teen din.');
});

test('a correction split across two clips (speaker paused): "Paracetamol 650" then "nahi, 500"', () => {
  const a = say('Paracetamol 650 teen baar paanch din');
  const b = say('nahi, 500', a.draft, 'edit');
  assert.deepEqual(pick(b.draft.medicines[0]), ['Paracetamol', '500 mg', '1-1-1', 5, null]);
  assert.match(b.readback, /^Paracetamol 500, din mein teen baar, paanch din\.$/);
  const c = say('Amoxicillin', emptyDraft(patient));
  const d = say('nahi, Azithromycin 500 roz ek vela teen divas', c.draft, 'edit');
  assert.deepEqual(d.draft.medicines.map((m) => m.generic), ['Azithromycin']);
  const e = say('nahi, do baar', a.draft, 'edit');
  assert.equal(e.draft.medicines[0].frequency, '1-0-1');
});

test('OpenAI mixed-script transcript (Latin drug names, Devanagari dosing words)', () => {
  // Real gpt-transcribe output for synthetic Hinglish/Marathi dictation.
  const r = say('Paracetamol 650, दिन में तीन बार, पाँच दिन, खाने के बाद, Amoxicillin 500 तीन वेला पाँच दिवस.');
  assert.deepEqual(r.draft.medicines.map(pick), [['Paracetamol', '650 mg', '1-1-1', 5, 'After'], ['Amoxicillin', '500 mg', '1-1-1', 5, null]]);
  assert.deepEqual(pick(say('Azithromycin 500, रोज एक बार, तीन दिन।').draft.medicines[0]), ['Azithromycin', '500 mg', '1-0-0', 3, null]);
});

test('negation spelling variants seen in real transcripts', () => {
  for (const neg of ['nahiin', 'nahin', 'nahee', 'nhi', 'नहीं', 'नहिं', 'नाही', 'नई', 'sorry']) {
    const r = say(`Amoxicillin, ${neg}, Azithromycin 500, रोज एक बार, तीन दिन.`);
    assert.deepEqual(r.draft.medicines.map((m) => m.generic), ['Azithromycin'], neg);
    assert.equal(r.draft.notes.length, 0, neg);
    assert.equal(say(`Paracetamol 650 ${neg} 500 teen baar paanch din`).draft.medicines[0].strength, '500 mg', neg);
  }
});

test('Phase 5: real transcripts with "?", "actually", "no", repeated "nahi"', () => {
  const a = say('Paracetamol, 650? नहीं, actually 500.');
  assert.deepEqual(a.draft.medicines.map((m) => [m.generic, m.strength]), [['Paracetamol', '500 mg']]);
  assert.match(a.readback, /Paracetamol 500/);
  assert.doesNotMatch(a.readback, /650/);
  const b = say('Paracetamol 650... no, 500, three times a day, five days');
  assert.deepEqual(pick(b.draft.medicines[0]), ['Paracetamol', '500 mg', '1-1-1', 5, null]);
  const c = say('Amoxicillin, nahi nahi, Azithromycin 500 roz ek baar teen din');
  assert.deepEqual(c.draft.medicines.map(pick), [['Azithromycin', '500 mg', '1-0-0', 3, null]]);
  for (const w of ['I mean', 'sorry', 'nahi nahi', 'no no', 'नाही', 'actually']) {
    assert.equal(say(`Paracetamol 650 ${w} 500 teen baar paanch din`).draft.medicines[0].strength, '500 mg', w);
  }
  // A real question mark that is not a correction keeps working as before.
  assert.equal(say('Paracetamol 650 teen baar paanch din. Fever kab se?').draft.medicines[0].strength, '650 mg');
});

test('Devanagari name + "650 नहीं 500" on the next line corrects the existing medicine (found in the judge check)', () => {
  for (const [first, fix] of [
    ['पैरासिटामोल 650 दिन में तीन बार पांच दिन खाने के बाद', 'पैरासिटामोल 650 नहीं 500'],
    ['पॅरासिटामॉल 650 तीन वेळा पाच दिवस', 'पॅरासिटामॉल 650 नाही, 500'],
    ['Paracetamol 650 din mein teen baar paanch din', 'Paracetamol 650 nahi, 500'],
  ]) {
    const r = say(fix, say(first).draft, 'edit');
    assert.equal(r.draft.medicines.length, 1, fix);
    assert.equal(r.draft.medicines[0].strength, '500 mg', fix);
    assert.equal(r.draft.medicines[0].frequency, '1-1-1', fix);
    assert.doesNotMatch(r.readback, /650/, fix);
  }
});
