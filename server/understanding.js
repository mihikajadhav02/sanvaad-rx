// Combines the two kinds of understanding for a doctor's line:
// - the rules parser always runs (vitals, tests, templates, documents, commands, and the fallback);
// - with a key, OpenAI handles the medicines. Its JSON is validated against the drug list and the
//   transcript (no invented numbers or brands), then the same safety rules run on the result.
// Falls back to the rules parser if there is no key, the call fails, or it takes over 4 s.
import { parseDoctor } from './parser.js';
import { getDrug, findDrugMentions } from './drugs.js';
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

/** Should this line go to the LLM? Only when it is about medicines (saves time and money). */
export function wantsLLM(text, ruleActions) {
  if (ruleActions.some((a) => a.type === 'template' || a.type === 'repeat_meds')) return false; // deterministic paths
  if (ruleActions.some((a) => MED_ACTIONS.has(a.type))) return true;
  return findDrugMentions(numberize(normalize(text))).length > 0;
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
export async function understandDoctorLine(text, draft, ctx, { timeoutMs = 4000, extract = extractMedicines } = {}) {
  const ruleActions = parseDoctor(text, ctx);
  const result = { actions: ruleActions, understanding: 'rules', llmMs: null, fallback: null, dropped: [] };
  if (providerStatus().providers.understanding !== 'openai') return { ...result, fallback: 'key not set' };
  if (!wantsLLM(text, ruleActions)) return { ...result, fallback: 'no medicines in this line' };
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
      if (!a.med.brand && rm.brand) a.med.brand = rm.brand;
    }
    return {
      actions: [...ruleActions.filter((a) => !MED_ACTIONS.has(a.type)), ...actions],
      understanding: 'openai',
      llmMs: result.llmMs,
      fallback: null,
      dropped,
      model: out.model,
    };
  } catch (e) {
    result.llmMs = Math.round(performance.now() - t0);
    return { ...result, fallback: e.message };
  }
}
