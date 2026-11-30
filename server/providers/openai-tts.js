// OpenAI text-to-speech (gpt-4o-mini-tts via /v1/audio/speech), cached on disk so the same
// line is never paid for twice. Concurrent requests for the same text share one call.
// Note: gpt-4o-mini-tts is scheduled to shut down on 6 Jan 2027 (migration: Realtime API).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { config, getOpenAIKey } from '../config.js';
import { allow, count, DailyLimitError } from '../usage.js';
import { speechText } from '../lang.js';

const URL = 'https://api.openai.com/v1/audio/speech';
const TIMEOUT_MS = 30000;

// Warm and unhurried for an elderly patient; native pronunciation for Marathi / Hindi.
const BASE = 'Warm, calm and unhurried, like a friendly clinic assistant in India. Speak slowly and clearly for an elderly patient.';
export const INSTRUCTIONS = {
  mr: `${BASE} Speak Marathi with natural Marathi pronunciation. Pause briefly at each comma.`,
  hi: `${BASE} Speak Hindi with natural Hindi pronunciation. Pause briefly at each comma.`,
  en: `${BASE} Use a natural Indian English accent. Pause briefly at each comma.`,
  hg: `${BASE} The text is Hindi written in Roman script (Hinglish): speak it as natural Hindi with natural Hindi pronunciation.`,
  doctor: 'Speak short Hinglish confirmations quickly and clearly, in a neutral Indian accent.',
};

// Sample visits: the doctor's and the patient's own spoken lines (not the app's readback).
export const ROLE_INSTRUCTIONS = {
  doctor: 'a calm, warm Indian doctor in Pune, natural pace, speaking Marathi/Hindi as a native speaker',
  patient: 'a tired but friendly middle-aged Indian patient, natural conversational pace, native Marathi/Hindi speaker',
};

// Built-in voices of gpt-4o-mini-tts (OpenAI text-to-speech guide). OpenAI recommends marin or cedar.
export const VOICES = ['marin', 'cedar', 'coral', 'sage', 'shimmer', 'ballad', 'verse', 'ash', 'alloy', 'echo', 'fable', 'nova', 'onyx'];
// Default for every language: marin (OpenAI's recommended quality voice). The patient-facing Marathi
// and Hindi templates speak in the feminine first person ("पाठवते", "भेज देती हूँ"), so a female voice fits.
let chosen = {};
export function setTtsVoices(map) {
  chosen = Object.fromEntries(Object.entries(map || {}).filter(([l, v]) => ['mr', 'hi', 'en'].includes(l) && VOICES.includes(v)));
}
export function voiceFor(lang) {
  const l = lang === 'hg' ? 'hi' : lang;
  return chosen[l] || (VOICES.includes(config.models.ttsVoice) ? config.models.ttsVoice : 'marin');
}

// Fixed sample per language for the Settings preview (generated once per voice, then cached).
export const PREVIEW_TEXT = {
  mr: 'नमस्कार, मी तुमची औषधं समजावून सांगते. पॅरासिटामॉल, सकाळी आणि रात्री एक गोळी, जेवणानंतर, पाच दिवस.',
  hi: 'नमस्ते, मैं आपकी दवाइयां समझाती हूँ। पैरासिटामोल, सुबह और रात एक गोली, खाने के बाद, पांच दिन।',
  en: 'Hello, I will explain your medicines. Paracetamol, one tablet in the morning and at night, after food, for five days.',
};

const cacheDir = () => path.join(config.dataDir, 'tts-cache');
const inflight = new Map();

/** Cache key: model + voice + instructions + text, so a new voice or new instructions make new audio. */
export function ttsKey(text, lang, voice = voiceFor(lang), instructions = INSTRUCTIONS[lang] || INSTRUCTIONS.en) {
  return createHash('sha256').update(JSON.stringify([config.models.tts, voice, instructions, text])).digest('hex').slice(0, 32);
}
export function cachedPath(hash) {
  return /^[a-f0-9]{32}$/.test(hash) ? path.join(cacheDir(), `${hash}.mp3`) : null;
}

/** Returns { hash, cached, ms } once the MP3 exists in the cache. */
export async function synthesize(text, lang = 'en', { voice = null, role = null } = {}) {
  const key = getOpenAIKey();
  if (!key) throw Object.assign(new Error('OpenAI key not set'), { status: 503 });
  const v = voice && VOICES.includes(voice) ? voice : voiceFor(lang);
  // Marathi / Hindi: Devanagari, numbers as words, short comma-separated phrases (the screen text is unchanged).
  // A sample line is spoken as written (it is what the speaker said); app text gets speechText().
  const instructions = ROLE_INSTRUCTIONS[role] || INSTRUCTIONS[lang] || INSTRUCTIONS.en;
  const input = (role ? String(text) : speechText(String(text), lang)).slice(0, 4000);
  const hash = ttsKey(input, lang, v, instructions);
  const file = cachedPath(hash);
  if (fs.existsSync(file)) return { hash, cached: true, ms: 0, voice: v };
  if (inflight.has(hash)) return inflight.get(hash);
  if (!allow('tts')) throw new DailyLimitError('tts'); // cached clips above are still served
  count('tts');
  const job = (async () => {
    const t0 = performance.now();
    let res;
    try {
      res = await fetch(URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: config.models.tts, voice: v, input, instructions, response_format: 'mp3' }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      const reason = e.name === 'TimeoutError' ? `timed out after ${TIMEOUT_MS / 1000} s` : `network error (${e.cause?.code || e.message})`;
      console.warn(`[tts] OpenAI unreachable: ${reason}`);
      throw Object.assign(new Error(`OpenAI ${reason}`), { status: 504 });
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const msg = String(body?.error?.message || `HTTP ${res.status}`).replace(/\bsk-[\w*.-]+/g, '[key]').slice(0, 300);
      const code = body?.error?.code || body?.error?.type || '';
      console.warn(`[tts] OpenAI error ${res.status} ${code}: ${msg} · model=${config.models.tts} request-id=${res.headers.get('x-request-id') || '-'}`);
      throw Object.assign(new Error(`OpenAI ${res.status}${code ? ` ${code}` : ''}: ${msg}`), { status: res.status });
    }
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(cacheDir(), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
    const ms = Math.round(performance.now() - t0);
    console.log(`[tts] ${ms} ms ${lang} ${input.length} chars -> ${buf.length} bytes (${config.models.tts}/${v})`);
    return { hash, cached: false, ms, voice: v };
  })();
  inflight.set(hash, job);
  try {
    return await job;
  } finally {
    inflight.delete(hash);
  }
}
