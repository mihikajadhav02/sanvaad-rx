// Consultation bugs found by the QA pass (13 Dec): each test reproduces one report and must stay fixed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer } from './helpers/server.js';
import { parseDoctor } from '../server/parser.js';
import { emptyDraft } from '../server/draft.js';

const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));
const irfan = seed.patients.find((p) => p.id === 'p-irfan');
const parse = (t) => parseDoctor(t, { patient: irfan, templates: seed.templates, today: '2026-12-13', draft: emptyDraft(irfan) });
const meds = (t) => parse(t).filter((a) => a.type === 'add_med').map((a) => a.med);
let base, stop;
before(async () => ({ base, stop } = await startTestServer('sanvaad-qa-consult')));
after(() => stop?.());
const post = async (u, b) => {
  const r = await fetch(`${base}/api${u}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};

test('an unknown brand is a new, unclear medicine, never dosing for the one before', () => {
  for (const [t, name] of [['Benadryl syrup 10 ml raat ko', 'Benadryl'], ['Cheston cold teen baar 3 din', 'Cheston Cold'], ['Tab Sinarest do baar 3 din', 'Sinarest'], ['Glimisave M2 subah', 'Glimisave M2']]) {
    const acts = parse(t);
    assert.ok(!acts.some((a) => a.type === 'update_med'), `${t}: ${JSON.stringify(acts)}`);
    const m = acts.find((a) => a.type === 'add_med')?.med;
    assert.equal(m?.generic, name, t);
    assert.deepEqual(m.ambiguous, [name], 'must be confirmed');
  }
  assert.equal(meds('Benadryl syrup 10 ml raat ko')[0].form, 'syrup');
  // Everyday words are never taken for a medicine name.
  for (const t of ['Kaal ratri pasun taap aahe, 101 hota', 'nahi do baar', 'subah khali pet', 'teen baar karo']) assert.ok(!meds(t).length, t);
});

test('history ("teen din se"), questions and follow-ups never change a medicine\'s days', () => {
  for (const t of ['Patient ko teen din se bukhar hai', 'Do din se bukhar hai kya?']) assert.ok(!parse(t).some((a) => a.changes?.durationDays), t);
  for (const [t, days] of [['ek hafte baad dikhao', 7], ['paanch din baad milte hain', 5]]) {
    const a = parse(t);
    assert.deepEqual(a.map((x) => x.type), ['follow_up'], t);
    assert.equal(a[0].days, days);
  }
  assert.ok(parse('teen din').some((a) => a.changes?.durationDays === 3), 'a plain duration still edits');
});

test('a form word before a name belongs to that medicine', () => {
  assert.deepEqual(meds('Syrup Paracetamol 5 ml teen baar 3 din').map((m) => [m.form, m.dose]), [['syrup', '5 ml']]);
  assert.deepEqual(meds('Paracetamol 650 teen baar aur syrup Cetirizine 5 ml raat ko').map((m) => [m.generic, m.form, m.dose]),
    [['Paracetamol', 'tablet', null], ['Cetirizine', 'syrup', '5 ml']]);
});

test('combination brands are flagged for the doctor, known combinations are not', () => {
  for (const t of ['Montair LC raat ko', 'Telma H 40 roz subah', 'Zerodol SP do baar', 'Glycomet GP 1 subah', 'Omez D subah']) {
    const m = meds(t)[0];
    assert.ok(m.ambiguous?.length && m.combination, `${t}: ${JSON.stringify(m)}`);
  }
  for (const t of ['Pan D subah', 'Augmentin 625 do baar 5 din', 'Dolo 650 teen baar', 'Telma 40 roz']) assert.ok(!meds(t)[0].ambiguous, t);
});

test('"ek goli subah, ek goli raat" is a dose, never 1 mg', () => {
  const m = meds('Paracetamol ek goli subah ek goli raat ko khane ke baad 5 din')[0];
  assert.deepEqual([m.strength, m.dose, m.frequency, m.durationDays], [null, '1 tablet', '1-0-1', 5]);
});

test('"chest clear" is a finding; "CBC, ESR, CRP karwa lo" orders all three', () => {
  assert.ok(!meds('throat congested, chest clear').length);
  assert.deepEqual(parse('CBC, ESR, CRP karwa lo').flatMap((a) => a.tests || []), ['CBC', 'ESR', 'CRP']);
});

test('hand edits: checked values, and a capsule count stays capsules', async () => {
  const v = (await post('/visits/open/p-priya', { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  const r = await post(`/visits/${v}/utterance`, { speaker: 'doctor', text: 'Amoxicillin 500 teen baar 5 din' });
  const id = r.visit.draft.medicines[0].id;
  const e = await post(`/visits/${v}/edit`, { op: 'med_update', medId: id, fields: { doseValue: 2, doseUnit: 'tablet' } });
  assert.equal(e.visit.draft.medicines[0].dose, '2 capsule');
  assert.equal((await post(`/visits/${v}/edit`, { op: 'med_update', medId: id, fields: { form: 'banana' } })).status, 422);
  for (const d of ['2026-02-30', '2025-01-01', '2026-13-45']) assert.equal((await post(`/visits/${v}/edit`, { op: 'set', field: 'followUp', value: d })).status, 422, d);
  assert.equal((await post(`/visits/${v}/edit`, { op: 'set', field: 'diagnosis', value: { a: 1 } })).status, 422);
  assert.equal((await post(`/visits/${v}/edit`, { op: 'set', field: 'diagnosis', value: 'A'.repeat(5000) })).status, 422);
  assert.equal((await post(`/visits/${v}/edit`, { op: 'set', field: 'diagnosis', value: 'Viral fever' })).status, 200);
});
