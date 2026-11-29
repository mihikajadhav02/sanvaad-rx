// Daily caps for the paid OpenAI calls (for a public demo link):
// DAILY_STT_LIMIT, DAILY_TTS_LIMIT, DAILY_LLM_LIMIT (unset or 0 = unlimited). Counted per local day,
// persisted in the store. When a cap is reached the feature falls back exactly as with no key.
import { todayISO } from './store.js';

const KINDS = ['stt', 'tts', 'llm'];
let store = null;

export function limits() {
  const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
  return { stt: n(process.env.DAILY_STT_LIMIT), tts: n(process.env.DAILY_TTS_LIMIT), llm: n(process.env.DAILY_LLM_LIMIT) };
}

export function initUsage(s) {
  store = s;
}

function today() {
  const db = store?.db;
  if (!db) return null;
  const d = todayISO();
  if (!db.usage || db.usage.date !== d) db.usage = { date: d, stt: 0, tts: 0, llm: 0 };
  return db.usage;
}

/** True if another call of this kind is allowed today. */
export function allow(kind) {
  const lim = limits()[kind];
  if (!lim) return true;
  const u = today();
  return !u || u[kind] < lim;
}

export function count(kind) {
  const u = today();
  if (!u) return;
  u[kind] += 1;
  store.save();
}

export function usageStatus() {
  const u = today() || { date: todayISO(), stt: 0, tts: 0, llm: 0 };
  const lim = limits();
  return Object.fromEntries([['date', u.date], ...KINDS.map((k) => [k, { used: u[k], limit: lim[k] || null }])]);
}

export class DailyLimitError extends Error {
  constructor(kind) {
    const name = { stt: 'speech-to-text', tts: 'text-to-speech', llm: 'OpenAI understanding' }[kind];
    super(`Daily ${name} limit reached (${limits()[kind]}): using the no-key fallback until tomorrow`);
    this.status = 429;
    this.code = 'daily_limit';
  }
}
