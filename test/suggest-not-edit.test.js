// GP feedback (12 Dec): "it should suggest, not edit". An AI change to a medicine the doctor already
// prescribed (that the literal reading of the line does not make) waits as a suggestion chip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitAiEdits, medSummary } from '../server/understanding.js';
import { emptyDraft, applyActions } from '../server/draft.js';
import { parseDoctor } from '../server/parser.js';

const patient = { name: 'Ramesh', age: 58, allergies: [], currentMeds: [] };
const ctx = { patient, today: '2026-12-13' };
const apply = (d, acts) => applyActions(d, acts, { ...ctx, mode: 'edit' }).draft;
const base = applyActions(emptyDraft(patient), parseDoctor('Paracetamol 650 teen baar paanch din'), ctx).draft;
const para = base.medicines[0];

test('AI change the literal reading does not make: becomes a suggestion; the prescription keeps what was said', () => {
  const text = 'theek hai, khaana time pe khaana';
  const rules = parseDoctor(text);
  const u = { understanding: 'openai', actions: [{ type: 'set_med', medId: para.id, med: { ...para, strengthValue: 500, strength: '500 mg', frequency: '1-0-1' } }] };
  const out = splitAiEdits(u, base, rules, apply);
  assert.equal(out.suggestions.length, 1);
  const sug = out.suggestions[0];
  assert.equal(sug.generic, 'Paracetamol');
  assert.equal(sug.before, medSummary(para));
  assert.match(sug.after, /500 mg, 1-0-1/);
  assert.deepEqual(apply(base, out.actions).medicines.map(medSummary), [medSummary(para)], 'nothing changed until "Use"');
  // "Use" applies exactly the AI's version.
  assert.match(medSummary(apply(base, [sug.action]).medicines[0]), /500 mg, 1-0-1/);
});

test('AI removal not said literally: a suggestion, not a silent delete', () => {
  const u = { understanding: 'openai', actions: [{ type: 'remove_med', medId: para.id, generic: 'Paracetamol' }] };
  const out = splitAiEdits(u, base, parseDoctor('achha'), apply);
  assert.equal(out.suggestions[0].after, null);
  assert.equal(apply(base, out.actions).medicines.length, 1);
});

test('when the doctor clearly dictated the change, the AI and the literal reading agree: applied, no chip', () => {
  const text = 'Paracetamol do baar';
  const rules = parseDoctor(text);
  const literal = apply(base, rules).medicines[0];
  const u = { understanding: 'openai', actions: [{ type: 'set_med', medId: para.id, med: { ...literal } }] };
  const out = splitAiEdits(u, base, rules, apply);
  assert.equal(out.suggestions.length, 0);
  assert.equal(out.actions, u.actions);
});

test('rules-only understanding (no key) and new medicines are never held back', () => {
  const u = { understanding: 'rules', actions: parseDoctor('Cetirizine 10 raat ko paanch din') };
  assert.equal(splitAiEdits(u, base, u.actions, apply).suggestions.length, 0);
  const ai = { understanding: 'openai', actions: [{ type: 'add_med', med: { ...para, generic: 'Cetirizine', strengthValue: 10, strength: '10 mg', frequency: '0-0-1', durationDays: 5 } }] };
  assert.equal(splitAiEdits(ai, base, [], apply).suggestions.length, 0);
});

test('a medicine the AI simply did not mention is never offered as "Remove X"', async () => {
  const { splitAiEdits } = await import('../server/understanding.js');
  const draft = { medicines: [
    { id: 'm1', generic: 'Amoxicillin', strength: '500 mg', frequency: '1-1-1', durationDays: 5 },
    { id: 'm2', generic: 'Paracetamol', strength: '650 mg', frequency: '1-1-1', durationDays: 5 },
  ] };
  // The AI rebuilt the list with only Paracetamol removed... and Amoxicillin dropped by accident.
  const apply = (d, acts) => ({ medicines: acts.some((x) => x.type === 'wipe') ? [] : d.medicines.filter((m) => !acts.some((x) => x.type === 'remove_med' && x.medId === m.id)) });
  const u = { understanding: 'openai', actions: [{ type: 'wipe' }, { type: 'remove_med', medId: 'm2', generic: 'Paracetamol' }] };
  const rules = [{ type: 'remove_med', medId: 'm2', generic: 'Paracetamol' }];
  const { suggestions } = splitAiEdits(u, draft, rules, apply);
  assert.ok(!suggestions.some((x) => x.generic === 'Amoxicillin'), JSON.stringify(suggestions));
});
