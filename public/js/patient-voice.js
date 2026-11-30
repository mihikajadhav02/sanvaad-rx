// Patient-facing speech: OpenAI TTS (cached MP3) when the server has a key, else the browser voice
// (Marathi falls back to a Hindi voice reading Devanagari).
//
// Autoplay: browsers (Firefox especially) block audio that does not follow a tap on *that* page.
// - One shared <audio> element is "unlocked" by the first tap or key press on the page.
// - Inside the embedded patient view, playback goes through the workspace's (parent's) unlocked
//   player, so sample visits started from the workspace are audible.
// - If playback is still blocked, the caller gets { blocked: true } and shows a big ▶ button.
import { speak as browserSpeak, pickVoice, stopSpeaking as stopBrowser, hasBrowserVoices, MUTED } from './tts.js';

const SPEECH_LANG = { mr: 'mr-IN', hi: 'hi-IN', en: 'en-IN', hg: 'en-IN' }; // hg: Hinglish in Roman script
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
const urlCache = new Map();
let player = null;
let unlocked = false;
let pending = null; // settles the clip currently playing
let openaiOk = null; // false after a key/quota failure: use the browser voice for this session

function getPlayer() {
  if (!player) {
    player = new Audio();
    player.preload = 'auto';
    player.muted = MUTED; // ?mute=1: the clip is fetched and "played" (events fire) but nothing is heard
  }
  return player;
}

/** Called on the first tap/key press: playing a silent clip inside a gesture unlocks the element. */
export function unlockAudio() {
  if (unlocked || pending) return;
  const p = getPlayer();
  p.src = SILENT_WAV;
  p.play().then(() => {
    unlocked = true;
    p.pause();
  }).catch(() => {});
}
if (typeof document !== 'undefined') {
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(ev, unlockAudio, { capture: true });
}

function stopLocal() {
  if (player) player.pause();
  if (pending) {
    const settle = pending;
    pending = null;
    settle({ ok: true, stopped: true });
  }
}

/** Play a URL on this page's player. Resolves { ok } at the end, or { ok:false, blocked|error }. */
export function playHere(url, { onStart } = {}) {
  stopLocal();
  const a = getPlayer();
  return new Promise((resolve) => {
    let watchdog = setTimeout(() => done({ ok: true }), 120000);
    function done(r) {
      clearTimeout(watchdog);
      a.onended = a.onerror = a.onplaying = a.onloadedmetadata = null;
      if (pending === done) pending = null;
      resolve(r);
    }
    pending = done;
    a.onloadedmetadata = () => {
      // If "ended" never fires on some devices, move on after the clip's length.
      if (Number.isFinite(a.duration)) {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => done({ ok: true }), a.duration * 1000 + 2500);
      }
    };
    a.onplaying = () => onStart?.();
    a.onended = () => done({ ok: true });
    a.onerror = () => done({ ok: false, error: 'the audio file could not be played' });
    a.src = url;
    a.play().catch((e) => done(e?.name === 'NotAllowedError' ? { ok: false, blocked: true } : { ok: false, error: e?.message || 'playback failed' }));
  });
}

/** The workspace exposes its player so the embedded patient view can use the unlocked one. */
export function exposeAudioHost() {
  window.sanvaadAudio = { playUrl: (url, opts) => playHere(url, opts), stop: stopLocal };
}
function host() {
  try {
    if (window.parent !== window && window.parent.sanvaadAudio) return window.parent.sanvaadAudio;
  } catch {
    /* cross-origin: no host */
  }
  return null;
}

export function stopPatientVoice() {
  stopLocal();
  try {
    host()?.stop();
  } catch {
    /* ignore */
  }
  stopBrowser();
}

async function openaiUrl(text, lang) {
  const key = `${lang}|${text}`;
  if (urlCache.has(key)) return urlCache.get(key);
  const res = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, lang }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `voice generation failed (${res.status})`), { status: res.status });
  urlCache.set(key, data.url);
  return data.url;
}

/**
 * Speak text in the patient's language. Resolves when finished.
 * onState('generating' | 'playing' | 'error', message?) lets the page show progress.
 * Returns { engine: 'openai'|'browser'|'none', voice, note, blocked?, url?, error? }.
 */
export async function speakPatient(text, lang, { ttsProvider = 'browser', onStart, onState } = {}) {
  stopPatientVoice();
  let note = null;
  let error = null;
  if (ttsProvider === 'openai' && openaiOk !== false) {
    try {
      onState?.('generating');
      const url = await openaiUrl(text, lang);
      onState?.('playing');
      const h = host();
      const r = h ? await h.playUrl(url, { onStart }) : await playHere(url, { onStart });
      if (r.ok) {
        openaiOk = true;
        return { engine: 'openai', voice: 'OpenAI', note: null, url };
      }
      if (r.blocked) return { engine: 'openai', voice: 'OpenAI', blocked: true, url, note: 'Your browser blocked sound: tap to play.' };
      error = r.error;
    } catch (e) {
      if (e.status) openaiOk = false; // key / quota problem: stop retrying this session
      error = e.message;
    }
    onState?.('error', error);
    note = `OpenAI voice failed (${error}); using the browser voice.`;
  }
  if (!(await hasBrowserVoices())) {
    onStart?.();
    return { engine: 'none', voice: null, note: note || 'No voice available on this device: please read the text.', error };
  }
  const want = SPEECH_LANG[lang] || 'en-IN';
  const v = pickVoice(want);
  const sameLang = v && v.lang.toLowerCase().startsWith(want.slice(0, 2));
  onState?.('playing');
  await browserSpeak(text, { lang: want, rate: 0.92, onStart: () => onStart?.() });
  return {
    engine: 'browser',
    voice: v ? `${v.name} (${v.lang})` : null,
    note: note || (lang === 'mr' && !sameLang ? `No Marathi voice on this device: using ${v?.name || 'the default voice'}.` : null),
    error,
  };
}
