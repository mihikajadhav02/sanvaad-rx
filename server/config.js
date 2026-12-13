// Central configuration. Secrets are read here and never leave the server.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Load .env from the project root if present (Node >= 20.12). Never logged.
// Tests set SANVAAD_SKIP_DOTENV=1 so `npm test` always runs as if no key were configured.
try {
  if (process.env.SANVAAD_SKIP_DOTENV !== '1') process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  /* no .env: run with browser speech + rules + browser voices */
}

const env = (name, fallback) => {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : fallback;
};

export const config = {
  port: Number(env('PORT', '3000')),
  dataDir: env('DATA_DIR', path.join(ROOT, 'data')),
  seedFile: env('SEED_FILE', path.join(ROOT, 'demo-data', 'seed.json')),
  // Base URL for links sent to patients (WhatsApp share). PUBLIC_URL wins; on Railway the generated
  // domain is used (TLS ends at Railway's edge, so the app itself only sees http). Otherwise the
  // request's own host is used, which is right for localhost and Docker.
  // Live lookup of product links on online pharmacies' public search pages (PharmEasy). 'off' keeps
  // only the saved table and search links (tests run with it off: no outside calls).
  pharmacyLiveLookup: env('PHARMACY_LIVE_LOOKUP', 'on') !== 'off',
  publicUrl: (env('PUBLIC_URL', '') || (env('RAILWAY_PUBLIC_DOMAIN', '') ? `https://${env('RAILWAY_PUBLIC_DOMAIN', '')}` : '')).replace(/\/+$/, '') || null,
  // Behind another reverse proxy that sets X-Forwarded-Proto/Host, set TRUST_PROXY=1.
  trustProxy: env('TRUST_PROXY', '') === '1',
  // Model names are configurable; defaults are revisited in Phase 5 against current OpenAI docs.
  models: {
    // gpt-transcribe: current recommended STT model (gpt-4o-transcribe / whisper-1 shut down 26 Feb 2027).
    stt: env('OPENAI_STT_MODEL', 'gpt-transcribe'),
    // Understanding: gpt-6-luna is OpenAI's most efficient model for focused tasks; reasoning "none" for latency.
    // (gpt-4o-mini / gpt-4.1-mini shut down 14 Jan 2027; gpt-5-mini / nano 11 Dec 2026.)
    llm: env('OPENAI_LLM_MODEL', 'gpt-6-luna'),
    llmReasoning: env('OPENAI_LLM_REASONING', 'none'),
    // Lab report photos (image input): gpt-6.1-terra is described as built for visual reasoning.
    vision: env('OPENAI_VISION_MODEL', 'gpt-6.1-terra'),
    tts: env('OPENAI_TTS_MODEL', 'gpt-4o-mini-tts'), // /v1/audio/speech; shuts down 6 Jan 2027
    ttsVoice: env('OPENAI_TTS_VOICE', 'marin'), // OpenAI recommends marin or cedar
  },
};

// The .env.example placeholder (or any obvious placeholder) counts as "key not set".
const PLACEHOLDER_KEY = /^(sk-)?(your|xxx|placeholder|changeme|replace|<)/i;

/** Only for the server-side OpenAI provider module. */
export function getOpenAIKey() {
  const k = env('OPENAI_API_KEY', '');
  return PLACEHOLDER_KEY.test(k) ? '' : k;
}

/** True when a real-looking OpenAI key is configured. The key itself is never exported. */
export function hasOpenAIKey() {
  return Boolean(getOpenAIKey());
}

// Which OpenAI paths exist in the code. A provider shows as "openai" only when the key is set
// AND the path is implemented, so the status chip never claims more than is actually running.
// Phase 5 flips these to true as each provider lands.
export const OPENAI_IMPLEMENTED = { voice: true, understanding: true, tts: true };

/** Provider status for /api/health and the header chip. No secret values. */
export function providerStatus() {
  const key = hasOpenAIKey();
  const use = (k) => key && OPENAI_IMPLEMENTED[k];
  const sarvam = (process.env.SARVAM_API_KEY || '').trim().length >= 10; // the Indian voice for the app's own lines
  return {
    keys: { OPENAI_API_KEY: key ? 'set' : 'not_set', SARVAM_API_KEY: sarvam ? 'set' : 'not_set' },
    providers: {
      voice: use('voice') ? 'openai' : 'browser',
      understanding: use('understanding') ? 'openai' : 'rules',
      tts: use('tts') ? 'openai' : 'browser',
      // Consent question, confirmation read-back, Print / PDF / WhatsApp: Sarvam Bulbul when its key is set.
      appVoice: sarvam ? 'sarvam' : 'browser',
    },
    openaiPending: key && !Object.values(OPENAI_IMPLEMENTED).every(Boolean),
    models: key ? { ...config.models } : null,
  };
}
