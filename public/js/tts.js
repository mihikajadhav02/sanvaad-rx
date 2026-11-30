/** Automated and headless runs open the app with ?mute=1: speech still runs (same timing, same events) but is silent. */
export const MUTED = typeof location !== 'undefined' && new URLSearchParams(location.search).get('mute') === '1';
// Browser text-to-speech (speechSynthesis). OpenAI TTS replaces this in Phase 5 when the key is set.
// Picks the best voice for the language and reports which one was used.

const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
let voices = [];
function loadVoices() {
  voices = synth ? synth.getVoices() : [];
}
if (synth) {
  loadVoices();
  synth.addEventListener?.('voiceschanged', loadVoices);
}

const PREFS = {
  'mr-IN': ['mr-IN', 'hi-IN'], // few systems ship a Marathi voice; Hindi reads Devanagari well enough
  'hi-IN': ['hi-IN'],
  'en-IN': ['en-IN', 'en-GB', 'en-US', 'en'],
};
const norm = (l) => String(l || '').replace('_', '-').toLowerCase();

export function pickVoice(lang) {
  if (!voices.length) loadVoices();
  for (const want of PREFS[lang] || [lang, 'en']) {
    const w = norm(want);
    const exact = voices.filter((v) => norm(v.lang) === w);
    const v = exact.find((x) => /google|natural|enhanced|premium/i.test(x.name)) || exact[0] || voices.find((x) => norm(x.lang).startsWith(w.split('-')[0]) && w.includes('-') === false);
    if (v) return v;
  }
  return voices.find((v) => v.default) || voices[0] || null;
}

let current = null;
export const ttsAvailable = Boolean(synth);
export function isSpeaking() {
  return Boolean(synth?.speaking);
}
export function stopSpeaking() {
  current = null;
  synth?.cancel();
}

/**
 * Speak text. Resolves when finished (or immediately if speech is unavailable).
 * onStart(performance.now(), voiceName) fires when audio actually starts (used for latency).
 */
/** Voices load asynchronously in some browsers; wait briefly once. */
let voicesReady = null;
function waitForVoices() {
  if (!synth) return Promise.resolve([]);
  if (synth.getVoices().length) return Promise.resolve(synth.getVoices());
  voicesReady ||= new Promise((resolve) => {
    const done = () => {
      loadVoices();
      resolve(voices);
    };
    synth.addEventListener?.('voiceschanged', done, { once: true });
    setTimeout(done, 400);
  });
  return voicesReady;
}

export async function hasBrowserVoices() {
  return (await waitForVoices()).length > 0;
}

export async function speak(text, opts = {}) {
  // Muted automated runs: log what would be said, so a check can prove what is (and is not) spoken.
  if (MUTED && text) console.info(`[say] ${text}`);
  // No voices at all (some headless / minimal systems): show text only, do not wait on a silent engine.
  if (synth && text && !(await waitForVoices()).length) {
    opts.onStart?.(performance.now(), null);
    return { voice: null };
  }
  return speakNow(text, opts);
}

function speakNow(text, { lang = 'en-IN', rate = 1.05, onStart } = {}) {
  return new Promise((resolve) => {
    if (!synth || !text) {
      onStart?.(performance.now(), null);
      resolve({ voice: null });
      return;
    }
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    // ?mute=1 (automated / headless runs): everything is spoken exactly as usual, at volume 0.
    if (MUTED) u.volume = 0;
    const v = pickVoice(lang);
    if (v) {
      u.voice = v;
      u.lang = v.lang;
    } else u.lang = lang;
    u.rate = rate;
    const token = {};
    current = token;
    let started = false;
    const fireStart = () => {
      if (started) return;
      started = true;
      onStart?.(performance.now(), v?.name || null);
    };
    u.onstart = fireStart;
    const done = () => {
      fireStart();
      clearTimeout(watchdog);
      if (current === token) current = null;
      resolve({ voice: v?.name || null });
    };
    u.onend = done;
    u.onerror = done;
    // Some engines never fire onend for long text: give up after a generous estimate.
    const watchdog = setTimeout(done, 2500 + text.length * 120);
    synth.speak(u);
  });
}
