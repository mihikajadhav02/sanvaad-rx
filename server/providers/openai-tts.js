// OpenAI text-to-speech (gpt-4o-mini-tts via /v1/audio/speech), cached on disk so the same
// line is never paid for twice. Concurrent requests for the same text share one call.
// Note: gpt-4o-mini-tts is scheduled to shut down on 6 Jan 2027 (migration: Realtime API).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { config, getOpenAIKey } from '../config.js';
import { allow, count, DailyLimitError } from '../usage.js';

const URL = 'https://api.openai.com/v1/audio/speech';
const TIMEOUT_MS = 30000;

const INSTRUCTIONS = {
  mr: 'Speak in Marathi with a natural Maharashtrian accent. Speak slowly and clearly, warm and reassuring, for an elderly patient at a clinic. Pause briefly between medicines. Read numbers clearly.',
  hi: 'Speak in Hindi with a natural Indian accent. Speak slowly and clearly, warm and reassuring, for an elderly patient at a clinic. Pause briefly between medicines. Read numbers clearly.',
  en: 'Speak Indian English slowly and clearly, warm and reassuring, for a patient at a clinic. Pause briefly between medicines.',
  hg: 'The text is Hindi written in Roman script (Hinglish). Speak it as natural Hindi with an Indian accent, slowly and clearly, warm and reassuring.',
  doctor: 'Speak short Hinglish confirmations quickly and clearly, in a neutral Indian accent.',
};

const cacheDir = () => path.join(config.dataDir, 'tts-cache');
const inflight = new Map();

export function ttsKey(text, lang) {
  return createHash('sha256').update(JSON.stringify([config.models.tts, config.models.ttsVoice, INSTRUCTIONS[lang] || '', text])).digest('hex').slice(0, 32);
}
export function cachedPath(hash) {
  return /^[a-f0-9]{32}$/.test(hash) ? path.join(cacheDir(), `${hash}.mp3`) : null;
}

/** Returns { hash, cached, ms } once the MP3 exists in the cache. */
export async function synthesize(text, lang = 'en') {
  const key = getOpenAIKey();
  if (!key) throw Object.assign(new Error('OpenAI key not set'), { status: 503 });
  const input = String(text).slice(0, 4000);
  const hash = ttsKey(input, lang);
  const file = cachedPath(hash);
  if (fs.existsSync(file)) return { hash, cached: true, ms: 0 };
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
        body: JSON.stringify({ model: config.models.tts, voice: config.models.ttsVoice, input, instructions: INSTRUCTIONS[lang] || INSTRUCTIONS.en, response_format: 'mp3' }),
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
    console.log(`[tts] ${ms} ms ${lang} ${input.length} chars -> ${buf.length} bytes (${config.models.tts}/${config.models.ttsVoice})`);
    return { hash, cached: false, ms };
  })();
  inflight.set(hash, job);
  try {
    return await job;
  } finally {
    inflight.delete(hash);
  }
}
