// Spoken lines of the ▶ sample visits (the doctor's and the patient's own words, not the app's
// readback). Each line plays to the end before the next one starts.
//   1. a pre-recorded clip from /audio/samples/manifest.json (Sarvam Bulbul v3, shipped in the
//      repo, so judges hear natural voices with no key)
//   2. OpenAI text-to-speech, when the server has a key
//   3. the browser voice
// While 1 or 2 plays, a small "AI-generated voice (Sarvam Bulbul)" / "(OpenAI)" label is shown.
// Every line fires window "sanvaad:line-audio" events ({ phase: 'start'|'end', role, source, text })
// and a console line, so muted automated runs (?mute=1) can check what was played.
import { playHere } from './patient-voice.js';
import { speak as browserSpeak } from './tts.js';

const SPEECH_LANG = { mr: 'mr-IN', hi: 'hi-IN', en: 'en-IN' };

// OpenAI fallback voices (no recording for a line): Dr. Anjali marin; men cedar, women coral.
// The take-home explanation keeps its own voice (marin), set elsewhere.
export const DOCTOR_VOICE = 'marin';
export function patientVoice(patient, text = '') {
  if (/^\((mother|wife|daughter|sister)\)/i.test(text)) return 'coral'; // a relative speaks for the patient
  if (/^\((father|husband|son|brother)\)/i.test(text)) return 'cedar';
  return patient?.sex === 'M' ? 'cedar' : 'coral';
}
export const voiceFor = (role, patient, text) => (role === 'doctor' ? DOCTOR_VOICE : patientVoice(patient, text));

/** "(mother) Kaal ratri…" → "Kaal ratri…": the stage direction is not spoken. */
export const spokenText = (text) => String(text || '').replace(/^\([^)]*\)\s*/, '').trim();

let manifest = null;
async function loadManifest() {
  if (manifest) return manifest;
  manifest = fetch('/audio/samples/manifest.json')
    .then((r) => (r.ok ? r.json() : { lines: [] }))
    .catch(() => ({ lines: [] }));
  return manifest;
}
/** The recording made for exactly this line, said by this speaker in this patient's visit (if any). */
export async function recordingFor(text, role, patientId) {
  const m = await loadManifest();
  const t = spokenText(text);
  const hit = (m.lines || []).find((l) => l.text === t && l.role === role && l.patientId === patientId);
  return hit ? { url: `/audio/samples/${hit.file}`, provider: m.providerLabel || 'Sarvam Bulbul', voice: hit.voice } : null;
}

let label = null;
function showLabel(provider) {
  if (typeof document === 'undefined') return;
  label ||= document.getElementById('ai-voice-label');
  if (!label) return;
  label.hidden = !provider;
  if (provider) label.textContent = `AI-generated voice (${provider})`;
}
function emit(detail) {
  console.info(`[line-audio] ${detail.phase} ${detail.patientId || '-'} ${detail.role} ${detail.source}${detail.voice ? `/${detail.voice}` : ''}${detail.label ? ` [${detail.label}]` : ''} | ${detail.text}`);
  window.dispatchEvent(new CustomEvent('sanvaad:line-audio', { detail }));
}

let openaiOk = true;
/**
 * Speak one sample line in its speaker's voice; resolves when it has finished.
 * opts: { role: 'doctor'|'patient', patient, hint, ttsProvider: 'openai'|'browser' }
 */
export async function speakLine(text, { role, patient, hint = '', ttsProvider = 'browser' } = {}) {
  const t = spokenText(text);
  if (!t) return { source: 'none' };
  const voice = voiceFor(role, patient, hint || text); // hint: the line as written, e.g. "(mother) …"
  const lang = patient?.language || 'hi';
  const base = { role, text: t, voice, patientId: patient?.id || null };
  const rec = await recordingFor(t, role, patient?.id || null);
  let url = rec?.url || null;
  let source = rec ? 'recording' : null;
  let provider = rec?.provider || null;
  if (rec) base.voice = rec.voice;
  if (!url && ttsProvider === 'openai' && openaiOk) {
    try {
      const res = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: t, lang, role, voice }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        url = data.url;
        source = 'openai';
        provider = 'OpenAI';
      } else if (res.status === 401 || res.status === 429 || res.status === 503) openaiOk = false;
    } catch {
      /* fall through to the browser voice */
    }
  }
  if (url) {
    const lbl = `AI-generated voice (${provider})`;
    showLabel(provider);
    emit({ phase: 'start', source, ...base, label: lbl });
    const r = await playHere(url);
    showLabel(null);
    emit({ phase: 'end', source, ok: r.ok, ...base, label: lbl });
    if (r.ok || r.blocked) return { source, ...r };
  }
  emit({ phase: 'start', source: 'browser', ...base, voice: null });
  const out = await browserSpeak(t, { lang: SPEECH_LANG[lang] || 'hi-IN', rate: 0.95 });
  emit({ phase: 'end', source: 'browser', ...base, voice: out?.voice || null });
  return { source: 'browser' };
}
