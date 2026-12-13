// Sarvam Bulbul v3 text-to-speech: the Indian voice for the app's own spoken lines (consent question,
// confirmation read-back, "Print, PDF or WhatsApp"). The same voices as the recorded sample visits.
// Cached on disk (same folder and URL as OpenAI clips), so each line is paid for once.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { config } from '../config.js';
import { allow, count, DailyLimitError } from '../usage.js';
import { cachedPath } from './openai-tts.js';

const URL = 'https://api.sarvam.ai/text-to-speech';
const MODEL = 'bulbul:v3';
const TIMEOUT_MS = 15000;
const CODES = { mr: 'mr-IN', hi: 'hi-IN', hg: 'hi-IN', en: 'en-IN', 'mr-IN': 'mr-IN', 'hi-IN': 'hi-IN', 'en-IN': 'en-IN' };
const inflight = new Map();

export const getSarvamKey = () => (process.env.SARVAM_API_KEY || '').trim();
export const hasSarvamKey = () => getSarvamKey().length >= 10;
export const sarvamVoice = () => (process.env.SARVAM_VOICE || 'shreya').trim().toLowerCase();

export function sarvamHash(text, lang, voice = sarvamVoice()) {
  return createHash('sha256').update(JSON.stringify(['sarvam', MODEL, voice, CODES[lang] || 'en-IN', text])).digest('hex').slice(0, 32);
}

/** Returns { hash, cached, ms, voice } once the MP3 is in the cache. */
export async function sarvamSynthesize(text, lang = 'en', { fetchImpl = fetch } = {}) {
  const key = getSarvamKey();
  if (!key) throw Object.assign(new Error('SARVAM_API_KEY not set'), { status: 503 });
  const voice = sarvamVoice();
  const hash = sarvamHash(text, lang, voice);
  const file = cachedPath(hash);
  if (fs.existsSync(file)) return { hash, cached: true, ms: 0, voice };
  if (inflight.has(hash)) return inflight.get(hash);
  if (!allow('tts')) throw new DailyLimitError('tts'); // cached lines above are still served
  const job = (async () => {
    const t0 = performance.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      count('tts');
      const res = await fetchImpl(URL, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'api-subscription-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, 1500), language_code: CODES[lang] || 'en-IN', model: MODEL, speaker: voice, output_audio_codec: 'mp3', speech_sample_rate: 24000 }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(body.audios)) throw Object.assign(new Error(`Sarvam ${res.status}: ${JSON.stringify(body.error || body).slice(0, 160)}`), { status: 502 });
      fs.mkdirSync(path.join(config.dataDir, 'tts-cache'), { recursive: true });
      fs.writeFileSync(file, Buffer.from(body.audios.join(''), 'base64'));
      return { hash, cached: false, ms: Math.round(performance.now() - t0), voice };
    } finally {
      clearTimeout(timer);
    }
  })();
  inflight.set(hash, job);
  try { return await job; } finally { inflight.delete(hash); }
}
