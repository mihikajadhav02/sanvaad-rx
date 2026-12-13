// Regressions for the gaps found by the held-out set and by real transcripts of synthetic speech
// (30 Nov 2026). The transcript lines below are what gpt-transcribe actually returned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDoctor } from '../server/parser.js';
import { emptyDraft, applyActions, missingFields } from '../server/draft.js';
import { normalize, numberize } from '../server/text.js';
import { findDrugMentions } from '../server/drugs.js';
import { checkSafety } from '../server/safety.js';

process.env.SANVAAD_SKIP_DOTENV = '1';
const P = { id: 'x', name: 'Test', age: 40, allergies: [], currentMeds: [], visits: [] };
const ctx = { patient: P, templates: [], today: '2026-11-30' };
const meds = (t) => applyActions(emptyDraft(P), parseDoctor(t, ctx), ctx).draft.medicines;
const one = (t) => {
  const m = meds(t);
  assert.equal(m.length, 1, `${t} -> ${m.map((x) => x.generic).join(', ')}`);
  return m[0];
};
const num = (t) => numberize(normalize(t));

test('spoken numbers from transcripts (never a wrong strength)', () => {
  assert.equal(num('Vitamin D3 60,000 IU'), 'vitamin d3 60000 iu'); // was "60,0" -> 60 IU
  assert.equal(num('1,00,000'), '100000');
  assert.equal(num('six fifty'), '650'); // was 6 mg
  assert.equal(num('six five zero'), '650');
  assert.equal(num('two fifty'), '250');
  assert.equal(num('twenty five'), '25');
  assert.equal(num('साडे सहाशे'), '650'); // was 600.5
  assert.equal(num('पाचशो'), '500');
  assert.equal(num('सिक्स फिफ्टी'), '650');
  assert.equal(num('टेन'), '10');
  assert.equal(num('वन'), 'वन'); // "forest": only a number inside a digit run
  assert.equal(num('650, 500'), '650, 500'); // a correction, not 650500
});

test('real transcripts end up with the right medicine and strength', () => {
  const cases = [
    ['Vitamin D3 60,000 IU weekly for 8 weeks.', 'Vitamin D3', '60000 IU'],
    ['Paracetamol six five zero, दिन में तीन बार, पाँच दिन, खाने के बाद.', 'Paracetamol', '650 mg'],
    ['Paracetamol 500, nahi nahi, six fifty, din mein teen baar, teen din.', 'Paracetamol', '650 mg'],
    ['पॅरासिटामॉल साडे सहाशे दोन वेळा पाच दिवस जेवणानंतर.', 'Paracetamol', '650 mg'],
    ['मेटफॉर्मिन पाचशो सकाळ संध्याकाळ जेवणानंतर तीस दिवस.', 'Metformin', '500 mg'],
    ['सेटिरिजीन टेन रात्री पाच दिवस.', 'Cetirizine', '10 mg'],
    ['पान 40, सुबह खाली पेट, दो हफ्ते।', 'Pantoprazole', '40 mg'],
    ['Azith 500, OD, three days after food.', 'Azithromycin', '500 mg'],
  ];
  for (const [t, g, st] of cases) {
    const m = one(t);
    assert.equal(m.generic, g, t);
    assert.equal(m.strength, st, t);
    assert.ok(!m.ambiguous?.length, t);
  }
});

test('look-alike / sound-alike drugs: an inexact match asks, never guesses', () => {
  for (const t of ['सेफोक्सीम 200 दो बार पांच दिन।', 'सॅफॉक्सिम 200 डोलबार पांच दिन.', 'Cefuxime 200 do baar paanch din']) {
    const m = one(t);
    assert.deepEqual(m.ambiguous, ['Cefixime', 'Cefuroxime'], t);
    assert.ok(checkSafety({ ...emptyDraft(P), medicines: [m] }, P).some((f) => f.code === 'ambiguous' && f.blocking), t);
  }
  // Exact names and clear Devanagari spellings do not ask.
  for (const t of ['cefixime 200', 'पॅरासिटामॉल 650', 'सेटिरिजीन 10', 'सिप्रोफ्लॉक्सासिन 500']) assert.ok(findDrugMentions(num(t)).every((x) => !x.ambiguous), t);
  // "पान" (paan) only counts as Pan when a strength follows.
  assert.equal(findDrugMentions(num('पान खाऊ नका')).length, 0);
  assert.equal(findDrugMentions(num('पानी ज़्यादा पियो')).length, 0);
});

test('held-out gaps: night, SOS, ORS packets, alternatives', () => {
  assert.equal(one('Cetirizine 10 raatri ek, paach divas').frequency, '0-0-1');
  assert.equal(one('Ondansetron 4 mg zarurat pade toh, ulti ke liye').frequency, 'SOS');
  const ors = one('ORS do packet roz, teen din');
  assert.deepEqual([ors.generic, ors.doseValue, ors.doseUnit, ors.frequency, ors.durationDays], ['ORS', 1, 'sachet', '1-0-1', 3]);
  assert.deepEqual(missingFields(ors), []); // ORS has no strength to miss
  const el = one('Electral 1 packet din mein teen baar, do din');
  assert.equal(el.strength, null); // "1 packet" is a dose, never "1 mg"
  assert.equal(el.frequency, '1-1-1');
  assert.equal(one('Telma 40 roz').frequency, '1-0-0');
  // Thinking aloud between alternatives: only the dosed, final choice is kept.
  const c = one('Cefixime ya cefuroxime... cefixime 200 BD seven days');
  assert.deepEqual([c.generic, c.strength, c.frequency, c.durationDays, c.ambiguous ?? null], ['Cefixime', '200 mg', '1-0-1', 7, null]);
  assert.equal(one('Cefixime या Cefuroxime. Cefixime, do baar BD, seven days').generic, 'Cefixime'); // across a full stop
  // Never decided: one medicine, asked.
  assert.deepEqual(one('Cefixime ya cefuroxime 200 do baar paanch din').ambiguous, ['Cefixime', 'Cefuroxime']);
});

test('an unknown medicine name never edits the medicine on screen (mentor break-it, 13 Dec)', async () => {
  const { parseDoctor } = await import('../server/parser.js');
  const { applyActions, emptyDraft } = await import('../server/draft.js');
  const { checkSafety } = await import('../server/safety.js');
  let d = applyActions(emptyDraft({}), parseDoctor('Augmentin 625 do baar paanch din'), { today: '2026-12-13' }).draft;
  for (const t of ['Xyzomab 200 ek baar', 'Rantac 150 do baar', 'Montek LC raat ko ek']) d = applyActions(d, parseDoctor(t), { today: '2026-12-13', mode: 'edit' }).draft;
  const aug = d.medicines.find((m) => m.generic === 'Amoxicillin + Clavulanic Acid');
  assert.equal(aug.frequency, '1-0-1', 'Augmentin untouched');
  assert.deepEqual(d.medicines.filter((m) => m.notInList).map((m) => m.generic), ['Xyzomab', 'Rantac', 'Montek LC']);
  const flags = checkSafety(d, { age: 40 });
  assert.equal(flags.filter((f) => f.code === 'not_in_list' && f.severity === 'red' && f.blocking).length, 3);
  // Real edits of the focused medicine still work.
  assert.equal(parseDoctor('ek baar subah khali pet')[0].type, 'update_med');
  assert.equal(parseDoctor('nahi 500')[0].type, 'set_value');
  // Pan-D is a known combination now, not "Pan" (Pantoprazole alone).
  assert.equal(parseDoctor('Pan-D ek baar subah khali pet')[0].med.generic, 'Pantoprazole + Domperidone');
  assert.equal(parseDoctor('Pan 40 ek baar subah')[0].med.generic, 'Pantoprazole');
});
