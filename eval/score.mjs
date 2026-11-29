// Scoring shared by the accuracy eval (eval/run.mjs) and the transcription comparison.
// A case passes when the draft afterwards has exactly the expected medicines with the expected
// fields (null = not said, must stay empty) and unclear names are flagged for confirmation.
// "Wrong drugs saved" = a medicine in the draft that was not meant and not flagged to confirm.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { parseDoctor } = await import(path.join(root, 'server/parser.js'));
const { emptyDraft, applyActions } = await import(path.join(root, 'server/draft.js'));
const { understandDoctorLine } = await import(path.join(root, 'server/understanding.js'));
const { dosesPerDay } = await import(path.join(root, 'server/drugs.js'));

const seed = JSON.parse(fs.readFileSync(path.join(root, 'demo-data/seed.json'), 'utf8'));
const defaultPatient = { id: 'eval', name: 'Eval Patient', age: 40, sex: 'M', allergies: [], currentMeds: [], visits: [] };
export const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); // local date
export const LANG = { mr: 'Marathi', hi: 'Hindi / Hinglish', en: 'English' };
const CORE = ['generic', 'strength', 'frequency', 'durationDays', 'food'];

/** Expectation as an object; the original array form is [generic, strength, frequency, durationDays, food]. */
export const normExpect = (e) => (Array.isArray(e) ? Object.fromEntries(CORE.map((k, i) => [k, e[i] ?? null])) : e);
const normBrand = (b) => (b == null ? null : String(b).toLowerCase().replace(/\s+/g, ''));

function fieldOf(m, key) {
  if (key === 'brand') return normBrand(m.brand);
  if (key === 'unitsPerDay') {
    const per = dosesPerDay(m.frequency);
    return per == null ? null : (m.doseValue ?? 1) * per;
  }
  return m[key] ?? null;
}
const want = (e, key) => (key === 'brand' ? normBrand(e[key]) : e[key] ?? null);

export const describe = (m) => [m.generic, m.strength, m.frequency, m.durationDays != null ? `${m.durationDays}d` : null, m.food, m.brand ? `(${m.brand})` : null].map((v) => v ?? '–').join(' ');
export const describeExpect = (e) => Object.entries(e).map(([k, v]) => (k === 'generic' ? v : `${k}=${v ?? '–'}`)).join(' ');

/**
 * Score one case. `text` overrides the sentence (e.g. a transcript of it); `engine` is 'rules' or 'openai'.
 */
export async function scoreCase(c, engine, { text = c.text, timeoutMs = 8000 } = {}) {
  const patient = c.patient ? seed.patients.find((p) => p.id === c.patient) : defaultPatient;
  const ctx = { patient, templates: seed.templates, today };
  let draft = emptyDraft(patient);
  if (c.start) draft = applyActions(draft, parseDoctor(c.start, ctx), ctx).draft;
  const mode = c.start ? 'edit' : 'dictation';
  let actions;
  let used = 'rules';
  let ms = 0;
  if (engine === 'openai') {
    const t0 = performance.now();
    const u = await understandDoctorLine(text, draft, ctx, { timeoutMs });
    ms = Math.round(performance.now() - t0);
    actions = u.actions;
    used = u.understanding === 'openai' ? 'openai' : `rules (${u.fallback})`;
  } else actions = parseDoctor(text, ctx);
  const out = applyActions(draft, actions, { ...ctx, mode }).draft;

  const got = out.medicines.filter((m) => !m.ambiguous?.length);
  const asked = out.medicines.filter((m) => m.ambiguous?.length).flatMap((m) => m.ambiguous);
  const expected = c.expect.map(normExpect);
  const expGenerics = new Set(expected.map((e) => e.generic));
  const wrongDrugs = got.filter((g) => !expGenerics.has(g.generic)).map((g) => g.generic);
  const askedOk = (c.ask || []).every((name) => asked.includes(name));

  let fields = 0;
  let fieldsRight = 0;
  let allMatch = got.length === expected.length;
  const usedIdx = new Set();
  for (const e of expected) {
    const keys = Object.keys(e);
    // Prefer the candidate that matches the most fields (two Paracetamols, for example).
    let best = -1;
    let bestScore = -1;
    got.forEach((g, i) => {
      if (usedIdx.has(i) || g.generic !== e.generic) return;
      const sc = keys.filter((k) => JSON.stringify(fieldOf(g, k)) === JSON.stringify(want(e, k))).length;
      if (sc > bestScore) [best, bestScore] = [i, sc];
    });
    if (best >= 0) usedIdx.add(best);
    for (const k of keys) {
      fields++;
      const ok = best >= 0 && JSON.stringify(fieldOf(got[best], k)) === JSON.stringify(want(e, k));
      if (ok) fieldsRight++;
      else allMatch = false;
    }
  }
  const pass = allMatch && askedOk && !(asked.length && !c.ask);
  return { pass, got: got.map(describe), expected: expected.map(describeExpect), asked, wrongDrugs, fields, fieldsRight, used, ms };
}

/** Score a whole set; `textFor(c)` can supply a transcript per case. */
export async function evaluate(cases, engine, { textFor = null } = {}) {
  const rows = [];
  for (const c of cases) rows.push({ c, r: await scoreCase(c, engine, textFor ? { text: textFor(c) } : {}) });
  const by = {};
  for (const { c, r } of rows) {
    const b = (by[c.lang] ||= { n: 0, pass: 0, fields: 0, fieldsRight: 0, wrong: 0 });
    b.n++;
    b.pass += r.pass ? 1 : 0;
    b.fields += r.fields;
    b.fieldsRight += r.fieldsRight;
    b.wrong += r.wrongDrugs.length;
  }
  const total = Object.values(by).reduce((a, b) => ({ n: a.n + b.n, pass: a.pass + b.pass, fields: a.fields + b.fields, fieldsRight: a.fieldsRight + b.fieldsRight, wrong: a.wrong + b.wrong }), { n: 0, pass: 0, fields: 0, fieldsRight: 0, wrong: 0 });
  return { engine, rows, by, total };
}

export const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');
