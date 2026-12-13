// OpenAI speech-to-text. Audio arrives as bytes, is sent to OpenAI and dropped: never written to disk.
// Default model gpt-transcribe (prompt + keywords[] + languages[]). If the API rejects the language
// hints or the model, we retry once with a safer request and remember what worked.
import { config, getOpenAIKey } from '../config.js';
import { DRUGS, getCustomVocabulary } from '../drugs.js';

const URL = 'https://api.openai.com/v1/audio/transcriptions';
const TIMEOUT_MS = 12000;

// Keywords must not contain <, >, CR or LF (the API rejects the whole request).
const clean = (s) => String(s).replace(/[<>\r\n]/g, ' ').trim();

const DOSING_WORDS = [
  'teen baar', 'do baar', 'ek baar', 'din mein', 'teen vela', 'don vela', 'ek vela', 'roz', 'subah', 'shaam', 'raat ko', 'dopahar',
  'jevnanantar', 'jevnapurvi', 'khaane ke baad', 'khaane se pehle', 'khaali pet', 'upashi poti', 'paanch din', 'paach divas', 'teen divas',
  'hafte mein ek baar', 'zarurat pe', 'hatao', 'kadha', 'nahi', 'theek hai', 'prescription banao', 'agla patient', 'follow-up', 'template lagao',
  'pichli dawai continue karo', 'medical certificate', 'referral letter', 'syrup', 'ml', 'mg',
];
const TESTS = ['CBC', 'HbA1c', 'TSH', 'Vitamin D', 'lipid profile', 'LFT', 'KFT', 'urine routine', 'ECG', 'X-ray', 'Widal', 'NS1'];

/** Vocabulary hints: drug generics + brands, dosing words, tests. */
export function sttKeywords() {
  const names = new Set();
  for (const d of DRUGS) {
    names.add(d.generic);
    for (const b of d.brands || []) names.add(b);
  }
  // The doctor's own spellings first, so they are never cut by a keyword limit.
  return [...getCustomVocabulary().map((v) => v.term), ...names, ...DOSING_WORDS, ...TESTS].map(clean).filter(Boolean);
}

const PROMPTS = {
  doctor:
    'Indian OPD doctor dictating a prescription in Hinglish and Marathi. Paracetamol 650, din mein teen baar, paanch din, khaane ke baad. ' +
    'Amoxicillin 500 teen vela paach divas, jevnanantar. Pantoprazole 40 subah khaali pet. Azithromycin 500 roz ek vela, teen divas. ' +
    'Dolo 650 nahi, 500. BP 132/84, temperature 100.4. Paracetamol syrup 250 per 5 ml, 6.5 ml. Prescription banao. Agla patient.',
  patient: {
    mr: 'रुग्ण आपली तक्रार मराठीत सांगत आहे. दोन दिवसांपासून ताप आहे, रात्री खोकला येतो, घसा दुखतो.',
    hi: 'मरीज़ अपनी तकलीफ़ हिंदी में बता रहा है। दो दिन से बुखार है, पेट में जलन है।',
    en: 'A patient describing symptoms. Fever for two days, cough at night, burning urination.',
  },
};

// What worked last time (so a rejected option is not retried on every clip).
let working = null;

function buildForm({ audio, mimeType, filename, model, prompt, keywords, languages, singleLanguage }) {
  const form = new FormData();
  form.append('file', new Blob([audio], { type: mimeType }), filename);
  form.append('model', model);
  if (prompt) form.append('prompt', prompt);
  for (const k of keywords || []) form.append('keywords[]', k);
  for (const l of languages || []) form.append('languages[]', l);
  if (singleLanguage) form.append('language', singleLanguage);
  return form;
}

const EXT = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/aac': 'm4a' };

/**
 * Transcribe one short clip.
 * speaker: 'doctor' | 'patient'; lang: patient's language ('mr' | 'hi' | 'en').
 * Returns { text, model, ms, attempt }.
 */
export async function transcribe(audio, { mimeType = 'audio/webm', speaker = 'doctor', lang = 'hi', context = '' } = {}) {
  const key = getOpenAIKey();
  if (!key) throw Object.assign(new Error('OPENAI_API_KEY not set'), { status: 503 });
  const baseType = String(mimeType).split(';')[0].trim().toLowerCase() || 'audio/webm';
  const filename = `clip.${EXT[baseType] || 'webm'}`;
  // Previous words of the conversation as context: clips are cut at pauses, so a slow speaker's sentence
  // can arrive in pieces; the transcriber continues it instead of starting cold.
  const base = speaker === 'doctor' ? PROMPTS.doctor : PROMPTS.patient[lang] || PROMPTS.patient.en;
  const prompt = context ? `${base} Conversation so far: ${context}` : base;
  const languages = speaker === 'doctor' ? ['hi', 'mr', 'en'] : [...new Set([lang, 'en'])];
  const model = config.models.stt;
  const isGptTranscribe = /^gpt-transcribe/.test(model);

  // Attempt plan: full hints -> without language hints -> legacy model with prompt only.
  const plans = [
    isGptTranscribe
      ? { id: 'full', model, prompt, keywords: speaker === 'doctor' ? sttKeywords() : [], languages }
      : { id: 'legacy-model', model, prompt: `${prompt} ${sttKeywords().slice(0, 80).join(', ')}` },
    isGptTranscribe ? { id: 'no-languages', model, prompt, keywords: speaker === 'doctor' ? sttKeywords() : [] } : null,
    { id: 'fallback-model', model: 'gpt-4o-transcribe', prompt: `${prompt} ${sttKeywords().slice(0, 80).join(', ')}` },
  ].filter(Boolean);
  const start = working ? plans.findIndex((p) => p.id === working) : 0;

  let lastErr = null;
  for (const plan of plans.slice(Math.max(0, start))) {
    const t0 = performance.now();
    let res;
    try {
      res = await fetch(URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: buildForm({ audio, mimeType: baseType, filename, ...plan }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      const reason = e.name === 'TimeoutError' ? `timed out after ${TIMEOUT_MS / 1000} s` : `network error (${e.cause?.code || e.message})`;
      console.warn(`[stt] OpenAI unreachable: ${reason} · model=${plan.model} attempt=${plan.id}`);
      throw Object.assign(new Error(`OpenAI ${reason}`), { status: 504, code: 'openai_unreachable' });
    }
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      working = plan.id;
      return { text: String(body.text || '').trim(), model: plan.model, ms: Math.round(performance.now() - t0), attempt: plan.id, languages: body.languages || null };
    }
    // Error text can echo a masked key fragment: never pass anything key-shaped on.
    const msg = String(body?.error?.message || `HTTP ${res.status}`).replace(/\bsk-[\w*.-]+/g, '[key]').slice(0, 300);
    const code = body?.error?.code || body?.error?.type || null;
    console.warn(`[stt] OpenAI error ${res.status}${code ? ` ${code}` : ''}: ${msg} · model=${plan.model} attempt=${plan.id} request-id=${res.headers.get('x-request-id') || '-'}`);
    const hint = res.status === 401 ? ' (check OPENAI_API_KEY)' : res.status === 429 ? ' (rate limit or quota)' : '';
    lastErr = Object.assign(new Error(`OpenAI ${res.status}${code ? ` ${code}` : ''}: ${msg}${hint}`), { status: res.status, code: code || `http_${res.status}` });
    // Auth / quota / rate errors will not be fixed by a different request shape.
    if ([401, 403, 429].includes(res.status) || res.status >= 500) break;
  }
  throw lastErr;
}
