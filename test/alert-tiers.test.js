// Doctor feedback (Aurangabad GP, 12 Dec): too many warnings. Three tiers, acute-only emergencies, a "why" on each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSafety, canApprove } from '../server/safety.js';
import { findDangerSigns } from '../server/emergency.js';
import { emptyDraft, applyActions } from '../server/draft.js';
import { parseDoctor } from '../server/parser.js';

const TODAY = '2026-11-29';
const draftFor = (p, text) => applyActions(emptyDraft(p), parseDoctor(text), { patient: p, today: TODAY }).draft;

test('tiers: red pops up and blocks; amber never blocks or pops up; every flag has a rule (why)', () => {
  const old = { name: 'Kamala', age: 67, allergies: [{ name: 'Penicillin' }], currentMeds: [] };
  const flags = checkSafety(draftFor(old, 'Ibuprofen 400 do baar teen din. Amoxicillin 500 teen baar paanch din'), old, { today: TODAY });
  const allergy = flags.find((f) => f.code === 'allergy');
  const elderly = flags.find((f) => f.code === 'elderly_nsaid');
  assert.ok(allergy.severity === 'red' && allergy.alert && allergy.blocking);
  assert.ok(elderly.severity === 'amber' && !elderly.alert && !elderly.blocking);
  for (const f of flags) assert.ok(f.rule && f.source, `${f.code} has a why`);
  assert.equal(canApprove(flags), false);
  assert.equal(canApprove(flags.filter((f) => f.severity !== 'red')), true);
});

test('emergency is acute only: breathless on stairs / walking is an amber note, at rest stays red', () => {
  const lv = (t) => findDangerSigns(t, { includeAmber: true }).map((x) => `${x.code}:${x.level}`);
  assert.deepEqual(lv('seedhi chadhte waqt saans phoolti hai'), ['breathless_effort:amber']);
  assert.deepEqual(lv('I get breathless climbing stairs'), ['breathless_effort:amber']);
  assert.deepEqual(lv('seene mein dard chalne par hota hai'), ['chest_pain_effort:amber']);
  assert.deepEqual(lv('saans phool rahi hai, baithe baithe bhi'), ['breathless:red']);
  assert.deepEqual(lv('can not breathe even at rest'), ['breathless:red']);
  assert.deepEqual(lv('chest pain since morning'), ['chest_pain:red']);
  // Default callers (patient page, 108 text) only ever see acute signs.
  assert.deepEqual(findDangerSigns('I get breathless climbing stairs'), []);
});
