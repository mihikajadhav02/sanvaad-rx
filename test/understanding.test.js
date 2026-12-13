// OpenAI understanding: validation of GPT output and the fallbacks. No network: the extractor is mocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { llmToActions, understandDoctorLine, numbersSaid, wantsLLM, needsLLM } from '../server/understanding.js';
import { emptyDraft, applyActions } from '../server/draft.js';
import { parseDoctor } from '../server/parser.js';
import { checkSafety } from '../server/safety.js';

process.env.SANVAAD_SKIP_DOTENV = '1';
const patient = { name: 'Ramesh Patil', age: 58, allergies: [{ name: 'Penicillin' }], currentMeds: [] };
const ctx = { patient, templates: [], today: '2026-11-29' };
const med = (o) => ({ ref_id: null, name: 'Paracetamol', brand: null, form: null, strength_value: null, strength_unit: null, per_ml: null, dose_ml: null, dose_count: null, frequency: null, duration_days: null, food: null, ...o });
const apply = (draft, actions, mode = 'dictation') => applyActions(draft, actions, { ...ctx, mode }).draft;
const pick = (m) => [m.generic, m.strength, m.frequency, m.durationDays, m.food];

test('numbers said, in digits and words', () => {
  assert.deepEqual([...numbersSaid('Paracetamol, 650? नहीं, actually 500, teen baar, paanch din')].sort((a, b) => a - b), [3, 5, 500, 650]);
});

test('GPT output becomes the same draft the rules would build (last value wins)', () => {
  const { actions } = llmToActions({ mentions_medicines: true, removed_ids: [], medicines: [med({ strength_value: 500, strength_unit: 'mg', frequency: '1-1-1', duration_days: 5 })] }, emptyDraft(patient), 'Paracetamol 650... no, 500, three times a day, five days');
  assert.deepEqual(pick(apply(emptyDraft(patient), actions).medicines[0]), ['Paracetamol', '500 mg', '1-1-1', 5, null]);
});

test('invented numbers are refused (become "please confirm"), never used', () => {
  const { actions, dropped } = llmToActions({ mentions_medicines: true, removed_ids: [], medicines: [med({ strength_value: 1000, strength_unit: 'mg', frequency: '1-0-1', duration_days: 7 })] }, emptyDraft(patient), 'Paracetamol do baar');
  const d = apply(emptyDraft(patient), actions);
  assert.equal(d.medicines[0].strength, null);
  assert.equal(d.medicines[0].durationDays, null);
  assert.equal(dropped.length, 2);
  assert.ok(checkSafety(d, patient).some((f) => f.code === 'missing'));
});

test('weeks and months are accepted from what was said; brands only if said', () => {
  const { actions } = llmToActions({ mentions_medicines: true, removed_ids: [], medicines: [med({ name: 'Pantoprazole', brand: 'Pan 40', strength_value: 40, strength_unit: 'mg', frequency: '1-0-0', duration_days: 14, food: 'Before' })] }, emptyDraft(patient), 'Pantoprazole 40 subah khaali pet do hafte');
  const m = apply(emptyDraft(patient), actions).medicines[0];
  assert.deepEqual(pick(m), ['Pantoprazole', '40 mg', '1-0-0', 14, 'Before']);
  assert.equal(m.brand, null); // "Pan" was not said
});

test('removal by id and changes to an existing medicine; the same safety rules run on the result', () => {
  const start = apply(emptyDraft(patient), parseDoctor('Amoxicillin 500 teen baar paanch din. Paracetamol 650 teen baar paanch din'));
  assert.ok(checkSafety(start, patient).some((f) => f.code === 'allergy'));
  const [amox, para] = start.medicines;
  const { actions } = llmToActions({ mentions_medicines: true, removed_ids: [amox.id], medicines: [med({ ref_id: para.id, strength_value: 650, strength_unit: 'mg', frequency: '1-0-1', duration_days: 5 }), med({ name: 'Azithromycin', strength_value: 500, strength_unit: 'mg', frequency: '1-0-0', duration_days: 3 })] }, start, 'Amoxicillin hatao. Paracetamol do baar. Azithromycin 500 roz ek baar teen din');
  const d = apply(start, actions, 'edit');
  // The replacement takes the removed medicine's place (row 1).
  assert.deepEqual(d.medicines.map(pick), [['Azithromycin', '500 mg', '1-0-0', 3, null], ['Paracetamol', '650 mg', '1-0-1', 5, null]]);
  assert.equal(checkSafety(d, patient).filter((f) => f.severity === 'red').length, 0);
  // And if GPT suggests a penicillin, the allergy rule still fires.
  const bad = llmToActions({ mentions_medicines: true, removed_ids: [], medicines: [med({ name: 'Augmentin', strength_value: 625, strength_unit: 'mg', frequency: '1-0-1', duration_days: 5 })] }, emptyDraft(patient), 'Augmentin 625 do baar paanch din');
  assert.ok(checkSafety(apply(emptyDraft(patient), bad.actions), patient).some((f) => f.code === 'allergy'));
});

test('unknown medicine names are not guessed: they are flagged to confirm', () => {
  const { actions } = llmToActions({ mentions_medicines: true, removed_ids: [], medicines: [med({ name: 'Zorbacillin', strength_value: 500, strength_unit: 'mg' })] }, emptyDraft(patient), 'Zorbacillin 500');
  const d = apply(emptyDraft(patient), actions);
  assert.ok(checkSafety(d, patient).some((f) => f.code === 'ambiguous' && f.blocking));
});

test('fallbacks: no key, GPT error, slow GPT, and lines without medicines', async () => {
  const draft = emptyDraft(patient);
  const line = 'Paracetamol, 650? नहीं, actually 500.';
  delete process.env.OPENAI_API_KEY;
  let u = await understandDoctorLine(line, draft, ctx);
  assert.equal(u.understanding, 'rules');
  assert.equal(u.fallback, 'key not set');
  assert.equal(apply(draft, u.actions).medicines[0].strength, '500 mg'); // the rules parser handles it too

  process.env.OPENAI_API_KEY = 'sk-test-mocked-not-a-real-key-000000000000';
  try {
    u = await understandDoctorLine(line, draft, ctx, { extract: async () => { throw new Error('OpenAI 429 rate_limit_exceeded'); } });
    assert.equal(u.understanding, 'rules');
    assert.match(u.fallback, /429/);
    assert.equal(apply(draft, u.actions).medicines[0].strength, '500 mg');

    u = await understandDoctorLine(line, draft, ctx, { timeoutMs: 50, extract: ({ timeoutMs }) => new Promise((_, rej) => setTimeout(() => rej(new Error(`OpenAI took over ${timeoutMs / 1000} s`)), timeoutMs)) });
    assert.match(u.fallback, /took over/);

    u = await understandDoctorLine(line, draft, ctx, { extract: async () => ({ data: { mentions_medicines: true, removed_ids: [], medicines: [med({ strength_value: 500, strength_unit: 'mg' })] }, ms: 900, model: 'mock' }) });
    assert.equal(u.understanding, 'openai');
    assert.equal(apply(draft, u.actions).medicines[0].strength, '500 mg');

    let called = false;
    u = await understandDoctorLine('BP 132/84, temperature 100.4', draft, ctx, { extract: async () => { called = true; return {}; } });
    assert.equal(called, false);
    assert.equal(u.understanding, 'rules');
    assert.ok(!wantsLLM('Acidity wala template lagao', parseDoctor('Acidity wala template lagao', { templates: [{ id: 'acidity', name: 'Acidity', trigger: ['acidity template'] }] })));
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});

test('GPT may not substitute a medicine that was not clearly said ("Losix" -> Furosemide is asked, not saved)', () => {
  const { actions } = llmToActions({ mentions_medicines: true, removed_ids: [], medicines: [med({ name: 'Furosemide', strength_value: 40, strength_unit: 'mg', frequency: '1-0-0' })] }, emptyDraft(patient), 'Losix 40 once daily');
  const d = apply(emptyDraft(patient), actions);
  assert.deepEqual(d.medicines[0].ambiguous, ['Furosemide']);
  assert.ok(checkSafety(d, patient).some((f) => f.code === 'ambiguous' && f.blocking));
  // A brand that was said anchors the generic: "Lasix 40" -> Furosemide, no question.
  const ok = llmToActions({ mentions_medicines: true, removed_ids: [], medicines: [med({ name: 'Furosemide', brand: 'Lasix 40', strength_value: 40, strength_unit: 'mg' })] }, emptyDraft(patient), 'Lasix 40 once daily');
  assert.equal(apply(emptyDraft(patient), ok.actions).medicines[0].ambiguous, null);
});

test('a medicine GPT adds that is not in the transcript at all is asked, not saved', () => {
  const { actions, dropped } = llmToActions({ mentions_medicines: true, removed_ids: [], medicines: [med({ name: 'Azithromycin', strength_value: 500, strength_unit: 'mg' })] }, emptyDraft(patient), 'antibiotic 500 roz ek baar');
  assert.deepEqual(apply(emptyDraft(patient), actions).medicines[0].ambiguous, ['Azithromycin']);
  assert.match(dropped.join(' '), /not clearly said/);
});

test('daily caps: understanding falls back to rules when DAILY_LLM_LIMIT is reached', async () => {
  const { initUsage, usageStatus } = await import('../server/usage.js');
  const fakeStore = { db: {}, save() {} };
  initUsage(fakeStore);
  process.env.OPENAI_API_KEY = 'sk-test-mocked-not-a-real-key-000000000000';
  process.env.DAILY_LLM_LIMIT = '2';
  try {
    const extract = async () => ({ data: { mentions_medicines: true, removed_ids: [], medicines: [med({ strength_value: 500, strength_unit: 'mg' })] }, ms: 5, model: 'mock' });
    const line = 'Paracetamol 500 teen baar';
    assert.equal((await understandDoctorLine(line, emptyDraft(patient), ctx, { extract })).understanding, 'openai');
    assert.equal((await understandDoctorLine(line, emptyDraft(patient), ctx, { extract })).understanding, 'openai');
    const third = await understandDoctorLine(line, emptyDraft(patient), ctx, { extract });
    assert.equal(third.understanding, 'rules');
    assert.match(third.fallback, /daily OpenAI understanding limit reached \(2\)/);
    assert.deepEqual(usageStatus().llm, { used: 2, limit: 2 });
  } finally {
    delete process.env.OPENAI_API_KEY;
    delete process.env.DAILY_LLM_LIMIT;
  }
});

test('latency routing: clean lines use the rules result at once; only risky lines go to GPT', async () => {
  const route = (t) => needsLLM(t, parseDoctor(t, ctx));
  // Clean: one or more medicines, all fields said, names matched without doubt.
  for (const t of [
    'Paracetamol 650 teen vela paach divas jevnanantar',
    'Azithromycin 500 roz ek baar teen din',
    'Pan 40 subah khaali pet do hafte',
    'Metformin 500 BD after meals for one month',
    'Vitamin D3 60000 IU weekly for 8 weeks',
    'Ondansetron 4 SOS',
    'Dolo 650 teen baar paanch din. Crocin 500 do baar teen din',
    'Paracetamol hatao',
  ]) assert.equal(route(t), null, t);
  // Sent to GPT, with the reason shown in the "heard in" breakdown.
  assert.equal(route('Paracetamol 650 nahi 500 teen baar paanch din'), 'correction word');
  assert.equal(route('Azithromycin 500 once a day for 3 days, I mean 5 days'), 'correction word');
  assert.equal(route('Amoxicillin sorry Azithromycin 500 once a day'), 'correction word');
  assert.equal(route('Cefuxime 200 do baar paanch din'), 'unclear drug name');
  assert.equal(route('Losix 40 once daily'), 'unclear drug name');
  assert.equal(route('Paracetamol 650'), 'frequency missing');
  assert.equal(route('Pantoprazole 40 subah khaali pet'), 'duration missing');
  assert.equal(route('Paracetamol teen baar paanch din'), 'strength missing');
  assert.equal(route('Paracetamol 650 teen vela paach divas, Xyzolin 200 do vela'), 'unexplained number 200');
  assert.equal(route('Xyzolin 200 twice daily for 5 days'), 'unclear drug name', 'an unknown name is a new, unclear medicine, never an edit of another');
  // Complaint lines with a duration are not medicine lines.
  assert.equal(wantsLLM('Patient has fever and cough since two days', parseDoctor('Patient has fever and cough since two days', ctx), emptyDraft(patient)), false);

  process.env.OPENAI_API_KEY = 'sk-test-mocked-not-a-real-key-000000000000';
  try {
    let called = 0;
    const extract = async () => { called++; return { data: { mentions_medicines: true, removed_ids: [], medicines: [med({ strength_value: 500, strength_unit: 'mg', frequency: '1-1-1', duration_days: 5 })] }, ms: 5, model: 'mock' }; };
    const clean = await understandDoctorLine('Paracetamol 650 teen baar paanch din', emptyDraft(patient), ctx, { extract });
    assert.equal(called, 0);
    assert.equal(clean.understanding, 'rules');
    assert.equal(clean.fallback, 'clean line');
    const risky = await understandDoctorLine('Paracetamol 650 nahi 500 teen baar paanch din', emptyDraft(patient), ctx, { extract });
    assert.equal(called, 1);
    assert.equal(risky.understanding, 'openai');
    assert.equal(risky.reason, 'correction word');
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});

test('GPT shortened brand: keep the fuller form the rules parser read ("Thyronorm 50")', async () => {
  process.env.OPENAI_API_KEY = 'sk-test-mocked-not-a-real-key-000000000000';
  try {
    const extract = async () => ({ data: { mentions_medicines: true, removed_ids: [], medicines: [med({ name: 'Levothyroxine', brand: 'Thyronorm', strength_value: 50, strength_unit: 'mcg', frequency: '1-0-0', food: 'Before' })] }, ms: 5, model: 'mock' });
    const u = await understandDoctorLine('Thyronorm 50 subah upashi poti', emptyDraft(patient), ctx, { extract });
    assert.equal(u.understanding, 'openai'); // no duration: not a clean line
    const m = u.actions.find((a) => a.type === 'add_med').med;
    assert.equal(m.brand, 'Thyronorm 50');
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});

test('"Rules only" switch: the AI is never called for that line', async () => {
  const { understandDoctorLine } = await import('../server/understanding.js');
  let called = false;
  const prev = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-test-rules-only';
  try {
    const u = await understandDoctorLine('Paracetamol 650 nahi 500 teen baar', { medicines: [] }, {}, { rulesOnly: true, extract: async () => { called = true; return { data: {} }; } });
    assert.equal(called, false);
    assert.equal(u.understanding, 'rules');
    assert.match(u.fallback, /rules only/);
  } finally {
    if (prev === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prev;
  }
});
