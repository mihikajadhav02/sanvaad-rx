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
  // Model names are configurable; defaults are revisited in Phase 5 against current OpenAI docs.
  models: {
    stt: env('OPENAI_STT_MODEL', 'gpt-4o-transcribe'),
    llm: env('OPENAI_LLM_MODEL', 'gpt-4o-mini'),
    tts: env('OPENAI_TTS_MODEL', 'gpt-4o-mini-tts'),
    ttsVoice: env('OPENAI_TTS_VOICE', 'alloy'),
  },
};

/** True when an OpenAI key is configured. The key itself is never exported. */
export function hasOpenAIKey() {
  return Boolean(env('OPENAI_API_KEY', ''));
}

/** Only for the server-side OpenAI provider module. */
export function getOpenAIKey() {
  return env('OPENAI_API_KEY', '');
}

/** Provider status for /api/health and the header chip. No secret values. */
export function providerStatus() {
  const key = hasOpenAIKey();
  return {
    keys: { OPENAI_API_KEY: key ? 'set' : 'not_set' },
    providers: {
      voice: key ? 'openai' : 'browser',
      understanding: key ? 'openai' : 'rules',
      tts: key ? 'openai' : 'browser',
    },
    models: key ? { ...config.models } : null,
  };
}
