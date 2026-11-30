// OpenAI understanding: transcript + current draft -> strict JSON of the medicines this line
// adds, changes or removes (corrections applied, last value wins). Responses API with a strict
// JSON schema. The caller validates the result and falls back to the rules parser on any problem.
import { config, getOpenAIKey } from '../config.js';
import { getCustomVocabulary } from '../drugs.js';

const URL = 'https://api.openai.com/v1/responses';

const nullable = (t, extra = {}) => ({ type: [t, 'null'], ...extra });
export const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['mentions_medicines', 'removed_ids', 'medicines'],
  properties: {
    mentions_medicines: { type: 'boolean', description: 'true if this transcript adds, changes or removes any medicine' },
    removed_ids: { type: 'array', items: { type: 'string' }, description: 'ids from current_medicines that the doctor removed' },
    medicines: {
      type: 'array',
      description: 'only medicines added or changed by this transcript, with their final values',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ref_id', 'name', 'brand', 'form', 'strength_value', 'strength_unit', 'per_ml', 'dose_ml', 'dose_count', 'frequency', 'duration_days', 'food'],
        properties: {
          ref_id: nullable('string', { description: 'id of the existing medicine this changes, or null for a new one' }),
          name: { type: 'string', description: 'generic name in English if known, else as spoken' },
          brand: nullable('string', { description: 'brand only if the doctor said a brand, e.g. "Dolo 650"' }),
          form: { type: ['string', 'null'], enum: ['tablet', 'capsule', 'syrup', 'drops', 'sachet', 'injection', null] },
          strength_value: nullable('number'),
          strength_unit: { type: ['string', 'null'], enum: ['mg', 'mcg', 'IU', 'g', null] },
          per_ml: nullable('number', { description: 'syrups: strength_value mg per this many ml' }),
          dose_ml: nullable('number', { description: 'syrups: ml per dose' }),
          dose_count: nullable('number', { description: 'tablets per dose if said (0.5 for half)' }),
          frequency: nullable('string', { description: 'morning-afternoon-night pattern like "1-0-1", "1-1-1-1", or "SOS" or "Weekly"' }),
          duration_days: nullable('integer'),
          food: { type: ['string', 'null'], enum: ['After', 'Before', 'Any', null] },
        },
      },
    },
  },
};

const INSTRUCTIONS = `You turn one line of an Indian OPD doctor's dictation into prescription changes.
The line may be Hinglish, Marathi, Hindi or English, in Roman or Devanagari script, mixed mid-sentence, and may come from speech-to-text.
Rules:
- Self-corrections: words like nahi, nahin, नहीं, नाही, no, not, actually, sorry, I mean, matlab mean the speaker replaced what came just before. The LAST value wins. "Paracetamol 650, nahi, 500" means 500. "Amoxicillin... nahi, Azithromycin 500" means only Azithromycin (do not include Amoxicillin; if Amoxicillin is in current_medicines, put its id in removed_ids).
- Return ONLY medicines this line adds or changes, with their final values. For a change, set ref_id to the existing id and copy unchanged fields from current_medicines. Removals ("hatao", "kadha", "remove", "band karo", "nako") go in removed_ids.
- A correction with no medicine named ("nahi, do baar", "650 nahi 500") applies to focus_id, or to the medicine whose value matches.
- Never invent anything. If strength, frequency, duration or food was not said (and is not in current_medicines for a change), use null.
- A number right after a medicine or brand name is its strength: "Domstal 10" = Domperidone 10 mg, "Dolo 650" = Paracetamol 650 mg (brand "Dolo 650").
- frequency: teen baar / teen vela / thrice / TDS = "1-1-1"; do baar / don vela / BD / subah-shaam / twice = "1-0-1"; ek baar / roz ek / OD / once / subah = "1-0-0"; dopahar = "0-1-0"; raat ko / ratri / at night / HS = "0-0-1"; char baar / QID = "1-1-1-1"; zarurat pe / SOS = "SOS"; hafte mein ek baar / weekly = "Weekly". Explicit patterns like 1-0-1 stay as said.
- duration_days: din/divas/days as days; hafta/aathavda/week x7; mahina/month x30.
- food: khaane ke baad / jevnanantar / after food = "After"; khaane se pehle / jevnapurvi / khaali pet / empty stomach = "Before".
- Syrups: "Paracetamol syrup 250 per 5 ml, 6.5 ml" = strength_value 250, strength_unit mg, per_ml 5, dose_ml 6.5, form syrup.
- Ignore everything that is not a medicine: vitals, complaints, tests, advice, templates, "pichli dawai continue", certificates, referrals, follow-up, commands like "theek hai", "print karo", "agla patient". If nothing about medicines changed, return mentions_medicines false and empty lists.`;

let reasoningUnsupported = false;

/** One call; throws on timeout / HTTP error / refusal. Returns { data, ms, model }. */
export async function extractMedicines({ transcript, draft, timeoutMs = 4000 }) {
  const key = getOpenAIKey();
  if (!key) throw Object.assign(new Error('OpenAI key not set'), { status: 503 });
  const current = draft.medicines.map((m) => ({
    id: m.id, name: m.generic, brand: m.brand || null, form: m.form || null, strength_value: m.strengthValue ?? null, strength_unit: m.strengthUnit || null,
    per_ml: m.perMl ?? null, dose_ml: m.doseUnit === 'ml' ? m.doseValue : null, frequency: m.frequency || null, duration_days: m.durationDays ?? null, food: m.food || null,
  }));
  const body = {
    model: config.models.llm,
    instructions: INSTRUCTIONS,
    input: JSON.stringify({ transcript, current_medicines: current, focus_id: draft.focusMedId || null, doctor_vocabulary: getCustomVocabulary().map((v) => `${v.term} = ${v.generic}`) }),
    text: { format: { type: 'json_schema', name: 'prescription_update', strict: true, schema: SCHEMA } },
    max_output_tokens: 1200,
    store: false,
  };
  if (!reasoningUnsupported && config.models.llmReasoning) body.reasoning = { effort: config.models.llmReasoning };

  const t0 = performance.now();
  let res;
  try {
    res = await fetch(URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const reason = e.name === 'TimeoutError' ? `took over ${timeoutMs / 1000} s` : `network error (${e.cause?.code || e.message})`;
    console.warn(`[llm] OpenAI ${reason} · model=${config.models.llm}`);
    throw Object.assign(new Error(`OpenAI ${reason}`), { status: 504, code: e.name === 'TimeoutError' ? 'timeout' : 'network' });
  }
  const json = await res.json().catch(() => ({}));
  const ms = Math.round(performance.now() - t0);
  if (!res.ok) {
    const msg = String(json?.error?.message || `HTTP ${res.status}`).replace(/\bsk-[\w*.-]+/g, '[key]').slice(0, 300);
    const code = json?.error?.code || json?.error?.type || '';
    console.warn(`[llm] OpenAI error ${res.status} ${code}: ${msg} · model=${config.models.llm} request-id=${res.headers.get('x-request-id') || '-'}`);
    if (res.status === 400 && /reasoning|effort/i.test(msg)) reasoningUnsupported = true; // next call without it
    throw Object.assign(new Error(`OpenAI ${res.status}${code ? ` ${code}` : ''}: ${msg}`), { status: res.status, code: code || `http_${res.status}` });
  }
  if (json.status === 'incomplete') throw Object.assign(new Error(`OpenAI response incomplete (${json.incomplete_details?.reason || 'unknown'})`), { status: 502 });
  const parts = (json.output || []).flatMap((o) => o.content || []);
  const refusal = parts.find((c) => c.type === 'refusal');
  if (refusal) throw Object.assign(new Error('OpenAI refused'), { status: 502 });
  const text = json.output_text || parts.find((c) => c.type === 'output_text')?.text;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw Object.assign(new Error('OpenAI returned no valid JSON'), { status: 502 });
  }
  console.log(`[llm] ${ms} ms model=${json.model || config.models.llm} meds=${data.medicines?.length ?? 0} removed=${data.removed_ids?.length ?? 0} reasoning_tokens=${json.usage?.output_tokens_details?.reasoning_tokens ?? '-'}`);
  return { data, ms, model: json.model || config.models.llm };
}

/**
 * Doctor-facing only: a patient's question in plain English (one short line). The patient never
 * sees this text; their answers use fixed templates or the doctor's own words.
 */
export async function translateForDoctor(text, { timeoutMs = 6000 } = {}) {
  const key = getOpenAIKey();
  if (!key) throw Object.assign(new Error('OpenAI key not set'), { status: 503 });
  const body = {
    model: config.models.llm,
    instructions: 'Translate the patient\'s question (Marathi, Hindi, Hinglish or English) into one short, plain English question for their doctor. Keep medicine names as said. Output only the translation.',
    input: String(text).slice(0, 500),
    max_output_tokens: 120,
    store: false,
  };
  if (!reasoningUnsupported && config.models.llmReasoning) body.reasoning = { effort: config.models.llmReasoning };
  let res;
  try {
    res = await fetch(URL, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw Object.assign(new Error(e.name === 'TimeoutError' ? 'OpenAI timeout' : 'network error'), { status: 504 });
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`OpenAI ${res.status}: ${String(json?.error?.message || '').replace(/\bsk-[\w*.-]+/g, '[key]').slice(0, 200)}`), { status: res.status });
  const out = json.output_text || (json.output || []).flatMap((o) => o.content || []).find((c) => c.type === 'output_text')?.text || '';
  return out.trim().replace(/^"|"$/g, '').slice(0, 300);
}

/**
 * Automatic speakers: ONE call over the whole conversation so far (numbered lines) plus a short
 * summary of the patient's health card -> who said each line. Medicines are not extracted here:
 * each doctor line still goes through the validated understanding path (eval: 0 wrong drugs).
 */
const LABEL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['lines'],
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['n', 'speaker', 'sure'],
        properties: { n: { type: 'integer' }, speaker: { type: 'string', enum: ['doctor', 'patient'] }, sure: { type: 'boolean' } },
      },
    },
  },
};
const LABEL_INSTRUCTIONS = `You label who spoke each line of an Indian OPD consultation between a doctor and a patient (or the patient's family member).
Lines may be Hindi, Marathi, English or a mix, in Roman or Devanagari script, and come from speech recognition, so expect errors.
The doctor: asks history questions, examines, states vitals and findings, names medicines with strength / frequency / duration, orders tests, gives advice, follow-up, commands to the app ("template lagao", "print karo", "undo karo").
The patient: describes their own symptoms in the first person, answers questions, says which medicines they already take, asks how to take a medicine, asks for an order.
Short replies ("haan", "theek hai", "ok") belong to whoever is answering the previous line.
Return one entry per input line with its number n. sure=false when the words do not make it clear.`;

export async function labelSpeakers({ lines, card, timeoutMs = 8000 }) {
  const key = getOpenAIKey();
  if (!key) throw Object.assign(new Error('OpenAI key not set'), { status: 503 });
  const body = {
    model: config.models.llm,
    instructions: LABEL_INSTRUCTIONS,
    input: JSON.stringify({ patient: card, lines: lines.map((l) => ({ n: l.n, text: l.text })) }),
    text: { format: { type: 'json_schema', name: 'speaker_labels', strict: true, schema: LABEL_SCHEMA } },
    max_output_tokens: 1500,
    store: false,
  };
  if (!reasoningUnsupported && config.models.llmReasoning) body.reasoning = { effort: config.models.llmReasoning };
  const t0 = performance.now();
  let res;
  try {
    res = await fetch(URL, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw Object.assign(new Error(e.name === 'TimeoutError' ? 'OpenAI timeout' : 'network error'), { status: 504 });
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`OpenAI ${res.status}: ${String(json?.error?.message || '').replace(/\bsk-[\w*.-]+/g, '[key]').slice(0, 200)}`), { status: res.status });
  const text = json.output_text || (json.output || []).flatMap((o) => o.content || []).find((c) => c.type === 'output_text')?.text;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw Object.assign(new Error('OpenAI returned no valid JSON'), { status: 502 });
  }
  const ms = Math.round(performance.now() - t0);
  console.log(`[llm] speaker labels ${ms} ms model=${json.model || config.models.llm} lines=${lines.length}`);
  return { labels: Array.isArray(data.lines) ? data.lines : [], ms, model: json.model || config.models.llm };
}
