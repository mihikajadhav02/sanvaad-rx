// Speaks patient-facing text: OpenAI TTS (cached MP3) when the server has a key, else the
// browser voice for the language (Marathi falls back to a Hindi voice reading Devanagari).
// Always reports which voice was used so the screen can say so.
import { speak as browserSpeak, pickVoice, stopSpeaking as stopBrowser, hasBrowserVoices } from './tts.js';

const SPEECH_LANG = { mr: 'mr-IN', hi: 'hi-IN', en: 'en-IN', hg: 'en-IN' }; // hg: Hinglish in Roman script
const urlCache = new Map();
let audio = null;
let openaiOk = null; // null = unknown, false after a failure (then browser for the session)

export function stopPatientVoice() {
  if (audio) {
    const a = audio;
    audio = null;
    a.pause();
    a.onended?.(); // settle the pending play promise
  }
  stopBrowser();
}

async function openaiUrl(text, lang) {
  const key = `${lang}|${text}`;
  if (urlCache.has(key)) return urlCache.get(key);
  const res = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, lang }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `TTS failed (${res.status})`), { status: res.status });
  urlCache.set(key, data.url);
  return data.url;
}

/**
 * Speak text in the patient's language. Resolves when finished.
 * Returns { engine: 'openai' | 'browser' | 'none', voice, note }.
 */
export async function speakPatient(text, lang, { ttsProvider = 'browser', onStart } = {}) {
  stopPatientVoice();
  let fallbackNote = null;
  if (ttsProvider === 'openai' && openaiOk !== false) {
    try {
      const url = await openaiUrl(text, lang);
      await new Promise((resolve, reject) => {
        audio = new Audio(url);
        let watchdog = setTimeout(resolve, 120000);
        const done = () => {
          clearTimeout(watchdog);
          resolve();
        };
        // If "ended" never fires (some devices), move on after the clip's length.
        audio.onloadedmetadata = () => {
          if (Number.isFinite(audio?.duration)) {
            clearTimeout(watchdog);
            watchdog = setTimeout(done, audio.duration * 1000 + 2500);
          }
        };
        audio.onplaying = () => onStart?.();
        audio.onended = done;
        audio.onerror = () => {
          clearTimeout(watchdog);
          reject(new Error('audio playback failed'));
        };
        audio.play().catch((e) => {
          clearTimeout(watchdog);
          reject(e);
        });
      });
      openaiOk = true;
      return { engine: 'openai', voice: 'OpenAI', note: null };
    } catch (e) {
      if (e.status) openaiOk = false; // key / quota problem: stop retrying this session
      fallbackNote = `OpenAI voice failed (${e.message}); using the browser voice.`;
    }
  }
  if (!(await hasBrowserVoices())) {
    onStart?.();
    return { engine: 'none', voice: null, note: fallbackNote || 'No voice available on this device: please read the text.' };
  }
  const want = SPEECH_LANG[lang] || 'en-IN';
  const v = pickVoice(want);
  const sameLang = v && v.lang.toLowerCase().startsWith(want.slice(0, 2));
  await browserSpeak(text, { lang: want, rate: 0.92, onStart: () => onStart?.() });
  return {
    engine: 'browser',
    voice: v ? `${v.name} (${v.lang})` : null,
    note: fallbackNote || (lang === 'mr' && !sameLang ? `No Marathi voice on this device: using ${v?.name || 'the default voice'}.` : null),
  };
}
