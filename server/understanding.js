// Combines the two kinds of understanding for a doctor's line:
// - the rules parser always runs (vitals, tests, templates, documents, commands, and the fallback);
// - with a key, OpenAI handles the medicines. Its JSON is validated against the drug list and the
//   transcript (no invented numbers or brands), then the same safety rules run on the result.
// Falls back to the rules parser if there is no key, the call fails, or it takes over 4 s.
import { parseDoctor, NEG_WORDS } from './parser.js';
import { getDrug, findDrugMentions, dosesPerDay } from './drugs.js';
import { normalize, numberize, titleCase } from './text.js';
import { providerStatus } from './config.js';
import { extractMedicines } from './providers/openai-llm.js';
import { allow, count, limits } from './usage.js';

const MED_ACTIONS = new Set(['add_med', 'remove_med', 'update_med', 'change_value', 'set_value']);
const PATTERN = /^[0-9½]+(-[0-9½]+){2,3}$/;
const fmt = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

/** Numbers actually said in the transcript (digits or words, any script). */
export function numbersSaid(text) {
  const s = numberize(normalize(text));
  return new Set((s.match(/\d+(?:\.\d+)?/g) || []).map(Number));
}

/** Is this line about medicines at all? (Lines without one never go to the LLM.) */
export function wantsLLM(text, ruleActions, draft = null) {
  if (ruleActions.some((a) => a.type === 'template' || a.type === 'repeat_meds')) return false; // deterministic paths
  const named = findDrugMentions(numberize(normalize(text))).length > 0;
  if (ruleActions.some((a) => MED_ACTIONS.has(a.type))) {
    // "Fever since two days" reads like a duration edit, but with no medicine in the draft and none
    // named it can only be a complaint, unless a strength-like number suggests an unknown drug name.
    const onlyEdits = ruleActions.every((a) => !MED_ACTIONS.has(a.type) || a.type === 'update_med' || a.type === 'change_value');
    if (draft && !draft.medicines.length && !named && onlyEdits && ![...numbersSaid(text)].some((n) => n > 31)) return false;
    return true;
  }
  return named;
}

const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RE_CORRECTION = new RegExp(`(?<![\\p{L}\\p{M}])(?:${NEG_WORDS.map(esc).join('|')})(?![\\p{L}\\p{M}])`, 'iu');

/**
 * Latency routing. A "clean" medicine line is used straight from the rules parser (no network
 * round trip); only lines the rules parser may get wrong go to GPT. Returns null when the line is
 * clean, otherwise the reason it needs GPT.
 * Clean = only new medicines (or removals of a named one), no correction word, every name matched
 * without doubt, strength + frequency + duration present (duration not needed for SOS), and every
 * number said is explained by the result (a stray number usually means a drug name the rules
 * parser did not recognise).
 */
export function needsLLM(text, ruleActions) {
  if (RE_CORRECTION.test(normalize(text))) return 'correction word';
  const med = ruleActions.filter((a) => MED_ACTIONS.has(a.type));
  if (!med.length) return 'drug name not matched';
  if (med.some((a) => a.type !== 'add_med' && !(a.type === 'remove_med' && a.generic))) return 'edit of an earlier medicine';
  const adds = med.filter((a) => a.type === 'add_med').map((a) => a.med);
  if (adds.some((m) => m.ambiguous?.length)) return 'unclear drug name';
  for (const m of adds) {
    if (m.strengthValue == null) return 'strength missing';
    if (!m.frequency) return 'frequency missing';
    if (m.durationDays == null && m.frequency !== 'SOS') return 'duration missing';
  }
  const explained = new Set([1]);
  for (const a of ruleActions) {
    if (a.type === 'add_med') {
      const m = a.med;
      for (const v of [m.strengthValue, m.perMl, m.doseValue, dosesPerDay(m.frequency)]) if (v != null) explained.add(v);
      for (const v of `${m.generic} ${m.brand || ''}`.match(/\d+/g) || []) explained.add(Number(v)); // "Vitamin D3"

      if (m.strengthUnit === 'mg' && m.strengthValue >= 1000) explained.add(m.strengthValue / 1000);
      if (m.durationDays != null) [1, 7, 30].forEach((k) => explained.add(m.durationDays / k));
    } else {
      // Non-medicine findings on the same line (vitals, follow-up, certificate days...).
      for (const v of JSON.stringify(a).match(/\d+(?:\.\d+)?/g) || []) explained.add(Number(v));
    }
  }
  const stray = [...numbersSaid(text)].filter((n) => !explained.has(n));
  if (stray.length) return `unexplained number ${stray[0]}`;
  return null;
}

function resolveDrug(name, brand) {
  const direct = getDrug(name) || (brand && getDrug(String(brand).replace(/\s*[\d.]+\s*k?$/i, '')));
  if (direct) return { drug: direct, ambiguous: null };
  const m = findDrugMentions(normalize(`${name} 1`))[0]; // "1" gives the fuzzy matcher a dose context
  if (m) return { drug: m.drug, ambiguous: m.ambiguous };
  return { drug: null, ambiguous: [titleCase(name)] };
}

/**
 * Convert validated LLM output into draft actions.
 * Returns { actions, dropped: [why...] } — dropped lists values we refused (shown to the doctor as "please confirm").
 */
export function llmToActions(data, draft, transcript) {
  const nums = numbersSaid(transcript);
  const text = normalize(transcript);
  const dropped = [];
  const actions = [];
  const byId = new Map(draft.medicines.map((m) => [m.id, m]));
  // Every medicine must be anchored in what was said: the same matcher (with its "ask if unsure"
  // rule) runs on the transcript. GPT may not turn "Losix" into Furosemide on its own.
  const said = new Map();
  for (const m of findDrugMentions(numberize(normalize(transcript)))) {
    const prev = said.get(m.drug.generic);
    if (!prev || (prev.ambiguous && !m.ambiguous)) said.set(m.drug.generic, m);
  }

  for (const id of data.removed_ids || []) if (byId.has(id)) actions.push({ type: 'remove_med', medId: id, generic: byId.get(id).generic });

  for (const x of data.medicines || []) {
    const existing = x.ref_id && byId.get(x.ref_id);
    const resolved = resolveDrug(x.name, x.brand);
    const { drug } = resolved;
    let { ambiguous } = resolved;
    if (drug && !(existing && existing.generic === drug.generic)) {
      const m = said.get(drug.generic);
      if (!m) {
        ambiguous = [drug.generic];
        dropped.push(`${drug.generic} (not clearly said: please confirm)`);
      } else if (m.ambiguous) ambiguous = m.ambiguous;
    }
    const unit = x.strength_unit === 'g' ? 'mg' : x.strength_unit || drug?.unit || 'mg';
    const sv = x.strength_value == null ? null : x.strength_unit === 'g' ? x.strength_value * 1000 : x.strength_value;
    // A number is accepted only if it was said, or it is unchanged from the current draft.
    const ok = (v, old) => v == null || v === old || nums.has(v);
    const okDays = (d, old) => d == null || d === old || nums.has(d) || nums.has(d / 7) || nums.has(d / 30);
    const keep = (field, v, test, old) => {
      if (test) return v;
      dropped.push(`${field} ${v} for ${x.name} (not in what was said)`);
      return existing ? old : null;
    };
    let strengthValue = keep('strength', sv, ok(sv, existing?.strengthValue) || (x.strength_unit === 'g' && nums.has(x.strength_value)), existing?.strengthValue ?? null);
    // "Domstal 10": a number in a spoken brand is the strength when it is a usual strength of that drug.
    if (strengthValue == null && x.brand && drug) {
      const n = Number((/([\d.]+)\s*k?\s*$/i.exec(String(x.brand)) || [])[1]);
      if (n && nums.has(n) && drug.strengths.includes(n)) strengthValue = n;
    }
    const perMl = keep('per ml', x.per_ml, ok(x.per_ml, existing?.perMl), existing?.perMl ?? null);
    const doseMl = keep('dose', x.dose_ml, ok(x.dose_ml, existing?.doseUnit === 'ml' ? existing.doseValue : null), existing?.doseUnit === 'ml' ? existing.doseValue : null);
    const durationDays = keep('duration', x.duration_days, okDays(x.duration_days, existing?.durationDays), existing?.durationDays ?? null);
    let frequency = x.frequency && (PATTERN.test(x.frequency) || ['SOS', 'Weekly'].includes(x.frequency)) ? x.frequency : null;
    if (x.frequency && !frequency) dropped.push(`frequency "${x.frequency}" for ${x.name}`);
    if (!frequency && existing) frequency = existing.frequency;
    // Brand only if it was actually said.
    const brandBase = x.brand ? String(x.brand).toLowerCase().replace(/\s*[\d.]+\s*k?$/i, '').trim() : null;
    const brandSaid = brandBase && new RegExp(`(?<![\\p{L}\\p{N}])${brandBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'iu').test(text);
    const brand = brandSaid ? x.brand : existing?.brand ?? null;
    const form = x.form || existing?.form || (perMl ? 'syrup' : drug?.form) || 'tablet';
    const doseValue = doseMl ?? (x.dose_count != null && nums.has(x.dose_count) ? x.dose_count : x.dose_count === 0.5 ? 0.5 : null);
    const doseUnit = doseMl != null ? 'ml' : doseValue != null ? (form === 'capsule' ? 'capsule' : 'tablet') : null;
    const med = {
      generic: drug?.generic || titleCase(x.name),
      brand,
      form,
      strength: strengthValue == null ? null : perMl ? `${fmt(strengthValue)} mg/${fmt(perMl)} ml` : `${fmt(strengthValue)} ${unit}`,
      strengthValue,
      strengthUnit: strengthValue == null ? null : unit,
      perMl: perMl ?? null,
      dose: doseValue == null ? null : `${fmt(doseValue)} ${doseUnit}`,
      doseValue,
      doseUnit,
      frequency,
      durationDays,
      food: x.food || existing?.food || null,
      notes: '',
      source: 'voice',
      ambiguous: ambiguous || null,
    };
    actions.push(existing ? { type: 'set_med', medId: existing.id, med } : { type: 'add_med', med });
  }
  return { actions, dropped };
}

/**
 * Understand one doctor line. Returns { actions, understanding: 'openai'|'rules', llmMs, fallback, dropped }.
 */
export async function understandDoctorLine(text, draft, ctx, { timeoutMs = 4000, extract = extractMedicines, rulesOnly = false } = {}) {
  const ruleActions = parseDoctor(text, ctx);
  const result = { actions: ruleActions, understanding: 'rules', llmMs: null, fallback: null, dropped: [] };
  // "Rules only" switch (How it works panel): the AI is not called at all for this line.
  if (rulesOnly) return { ...result, fallback: 'rules only (switched on)' };
  if (providerStatus().providers.understanding !== 'openai') return { ...result, fallback: 'key not set' };
  if (!wantsLLM(text, ruleActions, draft)) return { ...result, fallback: 'no medicines in this line' };
  const reason = needsLLM(text, ruleActions);
  if (!reason) return { ...result, fallback: 'clean line', routed: 'clean line' };
  result.reason = reason;
  if (!allow('llm')) return { ...result, fallback: `daily OpenAI understanding limit reached (${limits().llm})` };
  const t0 = performance.now();
  try {
    count('llm');
    const out = await extract({ transcript: text, draft, timeoutMs });
    result.llmMs = Math.round(performance.now() - t0);
    if (!out.data.mentions_medicines && !(out.data.medicines || []).length && !(out.data.removed_ids || []).length) {
      // GPT saw no medicine change; trust the rules parser for this line.
      return { ...result, fallback: 'OpenAI saw no medicine change' };
    }
    const { actions, dropped } = llmToActions(out.data, draft, text);
    // Cross-check: a field GPT left empty is filled from the rules parser's reading of the same line
    // (same medicine). GPT's explicit values always win; only gaps are filled.
    const ruleMeds = ruleActions.filter((a) => a.type === 'add_med' && !a.med.ambiguous).map((a) => a.med);
    for (const a of actions) {
      if (a.type !== 'add_med' && a.type !== 'set_med') continue;
      const rm = ruleMeds.find((m) => m.generic === a.med.generic);
      if (!rm) continue;
      if (a.med.strengthValue == null && rm.strengthValue != null) Object.assign(a.med, { strength: rm.strength, strengthValue: rm.strengthValue, strengthUnit: rm.strengthUnit, perMl: rm.perMl });
      for (const k of ['frequency', 'durationDays', 'food']) if (a.med[k] == null && rm[k] != null) a.med[k] = rm[k];
      // Brand: keep the fuller spoken form ("Thyronorm 50", not "Thyronorm"), never a different brand.
      if (rm.brand && (!a.med.brand || (rm.brand.toLowerCase().startsWith(a.med.brand.toLowerCase()) && rm.brand.length > a.med.brand.length))) a.med.brand = rm.brand;
    }
    return {
      actions: [...ruleActions.filter((a) => !MED_ACTIONS.has(a.type)), ...actions],
      understanding: 'openai',
      llmMs: result.llmMs,
      fallback: null,
      reason,
      dropped,
      model: out.model,
    };
  } catch (e) {
    result.llmMs = Math.round(performance.now() - t0);
    return { ...result, fallback: e.message };
  }
}

// ---- Suggest, don't edit (GP feedback, 12 Dec) ----
const SIG = ['generic', 'strengthValue', 'perMl', 'doseValue', 'doseUnit', 'frequency', 'durationDays', 'food'];
const sig = (m) => (m ? SIG.map((k) => String(m[k] ?? '')).join('|') : 'removed');
/** "Paracetamol 650 mg, 1-1-1, 5 days" */
export function medSummary(m) {
  if (!m) return 'removed';
  return [m.generic, m.strength, m.frequency, m.durationDays != null ? `${m.durationDays} days` : null].filter(Boolean).join(', ');
}

/**
 * Only what the doctor clearly dictated changes the prescription. When the AI's reading of a line would
 * change or remove a medicine that is already in the draft, and the rules parser's literal reading of the
 * same line would not make that same change, the line keeps its literal reading and the AI's version
 * becomes a suggestion the doctor accepts or ignores with one tap.
 *   apply(draft, actions) -> the draft after those actions (pure).
 * Returns { actions, suggestions: [{ medId, generic, before, after, action }] }.
 */
export function splitAiEdits(u, draft, ruleActions, apply) {
  if (u.understanding !== 'openai' || !draft.medicines.length) return { actions: u.actions, suggestions: [] };
  const aiMeds = apply(draft, u.actions).medicines;
  const ruleMeds = apply(draft, ruleActions).medicines;
  const suggestions = [];
  for (const m of draft.medicines) {
    const a = aiMeds.find((x) => x.id === m.id) || null;
    const r = ruleMeds.find((x) => x.id === m.id) || null;
    if (sig(a) === sig(m) || sig(a) === sig(r)) continue; // the AI left it alone, or the literal reading agrees
    // A medicine missing from the AI's version is only a "remove" if the AI explicitly said remove THAT medicine.
    // (A reply that simply did not mention it, or rebuilt the list, must never turn into "Remove X" chips.)
    if (!a) {
      const named = (x) => String(x || '').toLowerCase() === m.generic.toLowerCase();
      const saidRemove = u.actions.some((x) => x.type === 'remove_med' && (x.medId === m.id || named(x.generic) || named(x.target) || named(x.med?.generic)));
      if (!saidRemove) continue;
    }
    const { id, ...fields } = a || {};
    suggestions.push({
      medId: m.id, generic: m.generic, before: medSummary(m), after: a ? medSummary(a) : null,
      action: a ? { type: 'set_med', medId: m.id, med: fields } : { type: 'remove_med', medId: m.id, generic: m.generic },
    });
  }
  if (!suggestions.length) return { actions: u.actions, suggestions };
  // The literal reading of this line, plus any new medicine only the AI caught (already checked against what was said).
  const ruleGenerics = new Set(ruleMeds.map((m) => m.generic));
  const aiAdds = u.actions.filter((a) => a.type === 'add_med' && !ruleGenerics.has(a.med.generic));
  return { actions: [...ruleActions, ...aiAdds], suggestions };
}
