// Doctor workspace: queue, health card, voice loop (consent, dictation, readback, voice edits,
// approval), timer and latency measurement.
import { api } from './api.js';
import { $, $$, esc, fmtDate, fmtTime, LANG_LABEL, isLocalHost } from './util.js';
import { renderHealthCard, rememberFold } from './healthcard.js';
import { renderDraft, describeChanges } from './draft.js';
import { phantomFromSilence } from './vad.js';
import { ClipEngine, BrowserEngine, browserSpeechSupported, clipRecordingSupported } from './voice.js';
import { speak, stopSpeaking as stopBrowserSpeech, ttsAvailable, MUTED } from './tts.js';
import { createDemoPlayer } from './demo.js';
import { startTour } from './tour.js';
import { initWelcome } from './welcome.js';
import { exposeAudioHost, unlockAudio, speakPatient, playHere, stopPatientVoice } from './patient-voice.js';
import { speakLine } from './line-voice.js';

const SPEECH_LANG = { mr: 'mr-IN', hi: 'hi-IN', en: 'en-IN' };
const READBACK_LANG = 'en-IN'; // short Hinglish in Roman script reads best with an Indian-English voice
const GAP_MS = 1300; // listening gap after each readback item, for "nahi, do baar"
const STATUS_LABEL = { waiting: 'Waiting', in_consultation: 'Now', done: 'Done' };
const PROVIDER_LABEL = { openai: 'OpenAI', browser: 'browser', rules: 'rules' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = {
  home: null, // the home screen's data (GET /api/home), when no patient is open
  trace: [], // the last lines, step by step (Settings › Under the hood)
  audio: { recorded: 0, transcribed: 0, dropped: 0, failed: 0 },
  rulesOnly: (() => { try { return localStorage.getItem('sanvaad.rulesOnly') === 'on'; } catch { return false; } })(),
  health: null,
  doctor: null,
  queue: [],
  patient: null,
  card: null,
  visit: null,
  speaker: 'doctor',
  engine: 'none', // openai | browser | none (typing)
  engineNote: '',
  sttFailures: 0,
  wantListening: false,
  speaking: false,
  seq: null, // running readback sequence { interrupted }
  focusMedId: null,
  consentListening: false,
  consentTimer: null,
  press: null,
  chain: Promise.resolve(),
  timerHandle: null,
  doctorLang: localStorage.getItem('sanvaad.doctorLang') || 'en-IN',
  templates: [],
  playingId: null,
  confirm: { open: false, card: null, pendingAction: null, confirmed: false },
  drugs: [],
  editingMed: null, // medicine id being edited by tap, or 'new'
  editingBox: null, // 'vitals' | 'findings' | 'diagnosis' | 'tests' | 'advice' | 'followUp'
  editOther: {}, // "Other…" chosen in strength / duration
  lastSaid: null, // last readback, for ▶ replay
  foodWait: null, // { medId, resolve } while waiting for "khaane se pehle ya baad?"
  bargeIn: localStorage.getItem('sanvaad.bargeIn') !== 'off',
  vocabulary: [],
  // Automatic speakers: no Doctor / Patient toggle; each line is labelled from its words (Settings).
  auto: localStorage.getItem('sanvaad.autoSpeakers') !== 'off',
  // Safety alerts are shown (with a soft chime), never spoken, unless the doctor turns this on.
  readAlerts: localStorage.getItem('sanvaad.readAlerts') === 'on',
  alertPop: [], // new safety alerts shown in the pop-up above the draft (until fixed, overridden or closed)
  inflight: 0, // clips being transcribed / understood (mic state "Processing")
  refreshCtl: null, // the running background pass (aborted when a newer one starts)
};
const curSpeaker = () => (state.auto ? 'auto' : state.speaker);

// ---------------------------------------------------------------- engines
const handlers = {
  onLevel: (v) => ($('#mic-level-bar').style.width = `${Math.round(v * 100)}%`),
  onSpeechStart: () => {
    // Doctor spoke during a readback gap: stop the sequence (unless we just asked about food).
    if (state.seq && !state.speaking && !state.foodWait) state.seq.interrupted = true;
  },
  onState: () => renderMicState(),
  onError: (e) => toast(e.message, true),
  // From the level meter, per utterance: "too quiet" / "too loud" (clears when the level is fine).
  onLevelHint: (hint) => {
    const el = $('#mic-hint');
    el.hidden = !hint;
    el.textContent = hint === 'quiet' ? '🔈 Too quiet: move closer to the mic or speak up.' : hint === 'loud' ? '🔊 Too loud: move back a little.' : '';
  },
  // A clip that was mostly silence was not sent (no transcription, no "Phir se boliye").
  onDropped: () => {
    state.audio.dropped++;
    setInterim('(only silence or noise: not sent)');
  },
  onRecorded: () => state.audio.recorded++,
  // The doctor started talking over the readback: stop speaking at once and listen.
  onBargeIn: () => {
    if (!state.bargeIn || !state.speaking) return;
    if (state.seq) state.seq.interrupted = true;
    sayToken++; // the running say() will not resume anything
    stopSpeaking();
    state.speaking = false;
    resumeListening();
    renderMicState();
    setInterim('Listening…');
  },
};
const clip = new ClipEngine({ ...handlers, onSegment: (seg) => onClip(seg) });
const browser = new BrowserEngine({
  ...handlers,
  onText: (r) => onBrowserText(r),
  onInterim: (t) => ($('#interim').textContent = t),
});
// While voice is "unavailable" but OpenAI is being retried, the recorder is still the mic (tap stops it).
const eng = () => (state.engine === 'openai' || (state.engine === 'unavailable' && state.fallback) ? clip : state.engine === 'browser' ? browser : null);

function chooseEngine() {
  if (state.health?.providers.voice === 'openai' && clipRecordingSupported()) state.engine = 'openai';
  else if (browserSpeechSupported()) state.engine = 'browser';
  else state.engine = 'none';
}

// Browser speech listens in one language. With automatic speakers (and for the patient) that is the
// patient's language: an en-IN recogniser turns "tumhi sanga" into "Tum Hi Sanga".
const recLang = (speaker = curSpeaker()) => (speaker === 'doctor' ? state.doctorLang : SPEECH_LANG[state.patient?.language] || 'hi-IN');

async function startListening() {
  const e = eng();
  if (!e) return toast(noVoiceMessage(), true);
  state.wantListening = true;
  try {
    await e.startContinuous(recLang());
  } catch (err) {
    state.wantListening = false;
    micError(err);
  }
  renderMicState();
}
function stopListening() {
  state.wantListening = false;
  eng()?.stop();
  if (state.fallback) clip.stop();
  $('#interim').textContent = '';
  renderMicState();
}
function pauseListening() {
  const e = eng();
  if (e?.active) e.pause();
  if (state.fallback && clip.active) clip.pause();
}
function resumeListening() {
  const e = eng();
  if (!e) return;
  if (state.fallback && clip.active) clip.resume();
  if (e.active) e.resume();
  else if (state.wantListening && !state.consentListening) e.startContinuous(recLang()).catch(micError);
}
function micError(err) {
  toast(err?.name === 'NotAllowedError' ? 'Microphone permission denied. Allow the mic in the address bar, or type below.' : err?.message || String(err), true);
}

/** Errors where trying OpenAI again cannot help: bad or missing key, daily cap. */
const permanentSttError = (err) => err.code === 'daily_limit' || err.status === 401 || err.status === 403 || err.status === 503;

/**
 * One clip to OpenAI, retried once (a blip or an odd clip should not cost the doctor a line).
 * Never called with an empty blob (the recorder drops those).
 */
async function sttWithRetry(blob, opts) {
  try {
    return await api.stt(blob, opts);
  } catch (err) {
    if (!err.status || permanentSttError(err)) throw err; // server down / no key: retrying is pointless
    await new Promise((r) => setTimeout(r, 400));
    return api.stt(blob, opts);
  }
}

/**
 * OpenAI transcription of a clip failed (after its retry). One failed clip only asks to repeat.
 * After 2 failed clips in a row: Chrome/Edge switch to browser speech in the patient's language
 * and keep listening, while the recorder keeps quietly testing OpenAI (at most one clip every
 * 20 s); the first success switches back by itself. Bad key / daily cap / no browser speech:
 * "Voice unavailable" with Retry (never a fake "listening" state). If our own server is
 * unreachable, browser speech would not help either, so that always shows the Retry banner.
 */
function sttFailed(err) {
  state.sttFailures++;
  const unreachable = !err.status; // fetch itself failed: the local server is down or restarting
  console.warn(`[voice] OpenAI transcription failed (${state.sttFailures} in a row): ${err.status || 'unreachable'} ${err.message}`);
  if (!unreachable && !permanentSttError(err) && state.sttFailures < 2) {
    toast(`Transcription failed: ${err.message}. Please repeat.`, true);
    return;
  }
  const keepListening = state.wantListening;
  // Keep the reason short: first sentence of OpenAI's message ("Incorrect API key provided: [key] ...").
  const reason = unreachable ? 'is `npm start` still running?' : err.message.replace(/(\[key\])[^()]*?(\(check OPENAI_API_KEY\))?$/, '$1 $2').trim();
  // Keep testing OpenAI in the background unless retrying cannot help (bad key, cap, server down).
  const probe = !unreachable && !permanentSttError(err) && clip.mode === 'continuous';
  if (!probe) clip.stop();
  state.fallback = probe ? { lastProbeAt: performance.now(), inflight: false } : null;
  if (!unreachable && browserSpeechSupported()) {
    state.engine = 'browser';
    state.engineNote = 'OpenAI failed';
    toast(`OpenAI speech failed twice (${reason}). Using browser speech${probe ? ' for now; OpenAI is retried in the background' : ''}.`, true);
    showVoiceError(null);
    if (keepListening) browser.startContinuous(recLang()).catch(micError);
  } else {
    if (!probe) state.wantListening = false;
    state.engine = 'unavailable';
    state.engineNote = unreachable ? 'server unreachable' : 'OpenAI failed';
    showVoiceError(`Voice unavailable: ${unreachable ? 'server not reachable' : 'OpenAI failed'} (${reason}).${probe ? ' Still listening: OpenAI is retried every 20 s and comes back by itself.' : ''} Type, use Wispr Flow, or retry.`);
  }
  renderStatusChip();
  renderMicState();
}

/**
 * On browser speech after OpenAI failures: a clip from the still-running recorder tests OpenAI.
 * Its words were already taken by browser speech, so the result is only used to switch back.
 */
function probeOpenAI(seg) {
  const f = state.fallback;
  if (!f || f.inflight || performance.now() - f.lastProbeAt < 20000) return;
  f.inflight = true;
  f.lastProbeAt = performance.now();
  const lang = state.patient?.language || 'hi';
  const speaker = curSpeaker();
  api.stt(seg.blob, { speaker: speaker === 'patient' ? 'patient' : speaker === 'auto' ? 'auto' : 'doctor', lang }).then(
    (out) => {
      if (state.fallback !== f) return;
      // No browser speech heard this clip: its words are used (otherwise browser speech already has them).
      const useText = state.engine === 'unavailable' && out.text;
      state.fallback = null;
      state.sttFailures = 0;
      state.engine = 'openai';
      state.engineNote = '';
      if (browser.active) browser.stop();
      showVoiceError(null);
      console.info('[voice] OpenAI transcription works again: switched back');
      toast('OpenAI speech is working again: switched back.');
      renderStatusChip();
      renderMicState();
      if (useText) state.chain = state.chain.then(() => (state.consentListening ? handleConsentAnswer(out.text, 'voice') : handleText(out.text, speaker, { engine: 'openai' }, 'voice')));
    },
    (err) => {
      f.inflight = false;
      console.warn(`[voice] OpenAI still failing: ${err.status || 'unreachable'} ${err.message}`);
      if (permanentSttError(err) && state.fallback === f) {
        state.fallback = null;
        clip.stop();
      }
    },
  );
}

function showVoiceError(text) {
  $('#voice-error').hidden = !text;
  $('#voice-error-text').textContent = text || '';
}

/** Retry: re-check the server and OpenAI, then go back to OpenAI voice. */
async function retryVoice() {
  $('#voice-error-text').textContent = 'Checking…';
  try {
    state.health = await api.health();
  } catch {
    showVoiceError('Voice unavailable: server not reachable (is `npm start` still running?). Type, use Wispr Flow, or retry.');
    return;
  }
  state.engineNote = '';
  state.sttFailures = 0;
  state.fallback = null;
  chooseEngine();
  renderStatusChip();
  renderMicState();
  if (state.engine === 'openai') {
    showVoiceError(null);
    toast('Voice is back (OpenAI). Tap the mic to listen.');
  } else if (state.engine === 'none') {
    showVoiceError('Voice unavailable: OpenAI key not set on the server, and this browser has no working speech recognition. Type, use Wispr Flow, or retry.');
  } else showVoiceError(null);
}

// ---------------------------------------------------------------- captured speech
function onClip(seg) {
  if (state.engine !== 'openai') return probeOpenAI(seg);
  const speaker = state.consentListening ? 'patient' : curSpeaker();
  const lang = speaker === 'patient' ? state.patient?.language || 'hi' : 'hi';
  const timing = { engine: 'openai', speechEndAt: seg.speechEndAt, cutAt: seg.cutAt };
  const up0 = performance.now();
  setInterim('Transcribing…');
  state.inflight++;
  renderMicState();
  // Upload starts at once (even if an earlier clip is still being handled); results are applied in order.
  // The last line or two of the conversation go along as context: a fragment from a slow speaker
  // ("aur khansi bhi") is transcribed with what came before it.
  const context = (state.visit?.transcript || []).filter((l) => !l.undone && l.source !== 'manual').slice(-2).map((l) => l.text).join(' ');
  const stt = sttWithRetry(seg.blob, { speaker, lang, context }).then((out) => {
    timing.sttMs = performance.now() - up0;
    return out;
  });
  stt.catch(() => {}); // handled in the chain
  state.chain = state.chain.then(async () => {
    let out;
    try {
      out = await stt;
    } catch (err) {
      setInterim('');
      state.audio.failed++;
      return sttFailed(err);
    }
    state.sttFailures = 0;
    state.audio.transcribed++;
    timing.sttServerMs = out.ms;
    timing.queueMs = Math.max(0, performance.now() - up0 - timing.sttMs);
    setInterim('');
    if (!out.text) return;
    // A near-silent clip that came back as "Thank you." / "Thanks for watching": the transcriber's invention.
    if (phantomFromSilence(out.text, seg.voicedMs)) return;
    if (state.consentListening) return handleConsentAnswer(out.text, 'voice');
    await handleText(out.text, speaker, timing, 'voice');
  }).finally(() => {
    state.inflight = Math.max(0, state.inflight - 1);
    renderMicState();
  });
}

function onBrowserText({ text, speechEndAt, finalAt, confidence }) {
  setInterim('');
  const timing = { engine: 'browser', speechEndAt, cutAt: finalAt, confidence };
  state.chain = state.chain.then(() => (state.consentListening ? handleConsentAnswer(text, 'voice') : handleText(text, curSpeaker(), timing, 'voice')));
}

function setInterim(t) {
  $('#interim').textContent = t;
}

// ---------------------------------------------------------------- utterances
// A short yes / no while consent is still open ("Ho. Yes.", "हो", "haan ji", "nahi"): it answers the
// consent question, however it arrived. Before, it only did when the question had been read aloud first,
// so with no speaking voice (or a tap on the mic) the answer became a doctor line and consent stayed open.
const CONSENT_WORD = /(^|[\s.,!।])(ho|hoy|haan|han|ha|haa|ji|yes|ok|okay|chalel|chalega|theek|thik|हो|होय|हां|हाँ|हा|जी|ठीक|चालेल|चलेगा|no|nahi|nahin|nako|naahi|नाही|नहीं|नको)(?=$|[\s.,!।])/iu;
// Speech-to-text often writes a short Marathi "हो" as "Oh." / "O" / "Hoe": as the whole reply, that is a yes.
const MISHEARD_HO = /^(?:oh|o|hoe|hoo|who|hoh|ohh)(?:[\s.,!।]+(?:oh|o|hoe|hoo|who|hoh|ohh))*[\s.,!।]*$/i;
const looksLikeConsentReply = (text) => MISHEARD_HO.test(text.trim()) || (text.trim().split(/\s+/).length <= 10 && !/\d/.test(text) && CONSENT_WORD.test(text.trim())); // speech-to-text often repeats: "हाँ, ठीक है। हाँ, ठीक है।"

async function handleText(text, speaker, timing, source) {
  if (!state.visit) return handleCommandOnly(text, timing);
  if (!state.visit.consent && state.visit.status !== 'approved' && !state.playingId && looksLikeConsentReply(text)) {
    return handleConsentAnswer(text, source === 'typed' ? 'typed' : 'voice');
  }
  // The doctor tapped 🎤 on a patient's question: this line is the answer.
  if (state.answerFor && speaker !== 'patient') {
    const { visitId, qid } = state.answerFor;
    state.answerFor = null;
    try {
      await sendAnswer(visitId, qid, text, source === 'voice' ? 'voice' : source);
    } catch (err) {
      showError(err);
    }
    return { spoken: Promise.resolve() };
  }
  // With automatic speakers a bare "haan" could be the patient: only an explicit "confirm" answers the card.
  const mayAnswer = speaker === 'doctor' || (speaker === 'auto' && /\b(confirm|approve|pakka|कन्फर्म)\b/iu.test(text));
  if (state.confirm.open && !state.confirm.confirmed && mayAnswer) {
    // The card is waiting for an answer: yes confirms, no goes back; anything else is an edit.
    const answered = await answerConfirm(text, source === 'voice' ? state.engine : source, timing);
    if (answered) return answered;
  }
  if (speaker === 'patient' && state.visit.consent?.answer !== 'yes') {
    return toast(state.visit.doctorOnly ? 'Patient declined recording: doctor-only dictation.' : 'Ask for consent before recording the patient.', true);
  }
  const mode = state.visit.draft.medicines.length ? 'edit' : 'dictation';
  const p0 = performance.now();
  let r;
  try {
    const fw = speaker !== 'patient' ? state.foodWait : null;
    r = await api.utterance(state.visit.id, {
      speaker, text, mode, source: source === 'voice' ? state.engine : source,
      focusMedId: fw ? fw.medId : state.focusMedId,
      expect: fw ? 'food' : undefined,
      confidence: timing?.confidence ?? undefined,
      rulesOnly: state.rulesOnly || undefined,
    });
    if (fw) {
      state.foodWait = null;
      fw.resolve(true);
    }
  } catch (err) {
    if (err.status === 409) {
      // Approved already: commands like "agla patient" still work.
      const cmd = await api.command({ text }).catch(() => null);
      if (cmd?.commands?.length) return runCommands(cmd, timing);
      toast(err.message);
      return { spoken: say('Prescription approve ho chuka hai. Agla patient boliye.') };
    }
    showError(err);
    // Don't lose what the doctor typed: put it back so Enter retries it.
    if (source === 'typed' && !$('#transcript-input').value.trim()) $('#transcript-input').value = text;
    return { spoken: Promise.resolve() };
  }
  if (timing) {
    timing.parseMs = performance.now() - p0;
    timing.understanding = r.understanding || null;
  }
  // Pipeline trace for "How it works": what happened to this line, step by step.
  state.trace.unshift({
    at: Date.now(), text, said: speaker, speaker: r.line?.speaker || speaker, why: r.line?.speakerWhy || null, source,
    engine: r.understanding?.engine || (r.line ? 'rules' : null), reason: r.understanding?.reason || null, fallback: r.understanding?.fallback || null,
    ms: r.understanding?.ms ?? null, totalMs: Math.round(performance.now() - p0), sttMs: timing?.sttMs ? Math.round(timing.sttMs) : null,
    changes: describeChanges(r.changes || [], r.commands || []), alerts: (r.alerts || []).map((a) => `${a.rule || a.code}`), suggestions: (r.suggestions || []).length,
  });
  state.trace.length = Math.min(state.trace.length, 12);
  const prevChanged = r.visit.changed;
  applyVisit(r.visit);
  if (r.alerts?.length) onAlerts(r.alerts);
  if (r.emergency) {
    renderEmergency();
    announceEmergency(r.emergency);
  }
  if (speaker === 'auto' && r.line) scheduleRefresh();
  if (r.question || r.answeredQuestion) {
    // A patient's question (straight to the card above the draft) or "Jawab: …" answered.
    refreshInbox();
    if (r.question) toast(`Patient asked: “${r.question.text}”${r.question.en && r.question.en !== r.question.text ? ` (${r.question.en})` : ''}`);
    if (r.answeredQuestion && r.patientSay) {
      if (r.card) state.card = r.card;
      toast(`Answer sent to the patient: “${r.patientSay.text}”`);
      speakPatient(r.patientSay.text, r.patientSay.lang === 'hg' ? 'hi' : r.patientSay.lang, { ttsProvider: state.health?.providers.tts || 'browser' }).catch(() => {});
    }
  }
  const touched = [...r.changes].reverse().find((c) => c.medId && (c.kind === 'added' || c.kind === 'updated'));
  if (touched) state.focusMedId = touched.medId;
  renderTranscript();
  // An automatic update never wipes what the doctor is typing into an open editor: it waits.
  if (speaker === 'auto' && editorBusy()) state.draftStale = true;
  else {
    renderDraftView();
    if (speaker === 'auto' && r.changes.length) highlight(prevChanged);
  }
  renderDrugMentions();
  const line = $('#last-change');
  if (r.languageChanged) onLanguageChanged(r.languageChanged);
  if (r.card) {
    state.card = r.card;
    $('#card').innerHTML = renderHealthCard(state.card);
  }
  const u = r.understanding;
  const how = u && state.health?.providers.understanding === 'openai' && r.changes.some((c) => c.medId)
    ? u.engine === 'openai' ? ` · understood by OpenAI${u.reason ? ` (${u.reason})` : ''}, ${(u.ms / 1000).toFixed(1)} s` : ` · rules parser (${u.fallback})`
    : '';
  const who = speaker === 'auto' && r.line ? `${r.line.speaker === 'doctor' ? 'Doctor' : 'Patient'}${r.line.speakerUncertain ? ' (check speaker)' : ''}: ` : '';
  line.textContent = who + (r.undone ? r.readback.text : r.question ? 'Patient question: shown above for your answer.' : r.answeredQuestion ? 'Answer sent to the patient.' : (describeChanges(r.changes, r.commands) || (speaker === 'auto' ? 'kept in the transcript.' : 'Nothing recognised: kept in the transcript.')) + how);
  line.hidden = false;
  if (u?.dropped?.length) toast(`Please confirm: ${u.dropped.join('; ')}`, true);
  if (r.lowConfidence) line.textContent = `Not heard clearly (${r.lowConfidence}): “${text}”. Phir se boliye. The draft is unchanged.`;
  if (r.lowConfidence) toast(`Not heard clearly: “${text}”. Please say it again.`, true);

  // What to say back, in order: readback of this line, then command results.
  const sayParts = [];
  if (r.readback) sayParts.push(r.readback.text);
  const sayLang = r.readback?.lang ? { mr: 'mr-IN', hi: 'hi-IN', en: 'en-IN' }[r.readback.lang] : undefined;
  let after = null;
  for (const c of r.commands) {
    // Never name a warning aloud: it is on screen ("Pehle screen dekhiye").
    if (c.name === 'approve' && r.approval) sayParts.push(r.approval.ok || !state.readAlerts ? r.approval.say : `${r.approval.say} ${r.approval.blocking.map((f) => f.spoken || f.message).join(' ')}`);
    if (c.name === 'patient_summary' && r.summary) sayParts.push(r.summary.text);
    if (c.name === 'move_to_patient' && r.moved) sayParts.push(r.moved.say);
    if (c.name === 'next_patient') after = () => aglaPatient();
    if (c.name === 'new_patient') after = () => createPatient(c.patient);
    if (c.name === 'print') openPrint('rx');
    if (c.name === 'export_record' && state.patient) window.location.href = `/api/patients/${encodeURIComponent(state.patient.id)}/export`;
  }
  if (r.approval?.ok) {
    state.card = r.approval.card;
    renderAll();
  } else if (r.moved) renderAll();
  if (r.confirm) {
    openConfirm(r.confirm, r.pendingAction || null);
    sayParts.push(r.confirm.summary);
  }
  if (r.action) after = () => runAction(r.action);
  if (r.daySummary) {
    openDaySummary(r.daySummary);
    sayParts.push(r.daySummary.speech);
  }
  if (r.alreadyConfirmed) sayParts.push('Pehle hi confirm ho chuka hai.');

  // Speech is not awaited (so the next clip is processed while this one is read back),
  // except before switching patient, which would cut the speech off. Callers that need to wait
  // (the sample-visit player) await the returned `spoken` promise.
  let spoken = Promise.resolve();
  if (r.sequence) {
    spoken = (sayParts.length ? say(sayParts.join(' '), { timing }) : Promise.resolve()).then(() => runSequence(r.sequence, sayParts.length ? null : timing));
  } else if (sayParts.length) {
    spoken = say(sayParts.join(' '), { timing, ...(sayLang ? { lang: sayLang } : {}) });
  } else if (timing) {
    recordLatency(timing, performance.now(), speaker === 'patient' ? 'complaint' : 'draft');
  }
  if (after) {
    await spoken;
    await after();
  }
  return { spoken };
}

/** No patient open (or approved): only commands make sense. */
async function handleCommandOnly(text, timing) {
  const r = await api.command({ text }).catch(showError);
  if (!r) return { spoken: Promise.resolve() };
  if (!r.commands.length) {
    toast('Open a patient first, or say “agla patient”.', true);
    return { spoken: Promise.resolve() };
  }
  return runCommands(r, timing);
}

async function runCommands(r, timing) {
  let spoken = Promise.resolve();
  for (const c of r.commands) {
    if (c.name === 'next_patient') await aglaPatient();
    else if (c.name === 'new_patient') await createPatient(c.patient);
    else if (c.name === 'patient_summary' && r.summary) spoken = say(r.summary.text, { timing });
    else if (c.name === 'day_summary' && r.daySummary) {
      openDaySummary(r.daySummary);
      spoken = say(r.daySummary.speech, { timing });
    }
    else toast(`“${c.name.replace(/_/g, ' ')}” needs a patient open. Pick one from the queue first.`);
  }
  return { spoken };
}

/** "Agla patient": save (approve) the current visit if it has a prescription, then open the next token. */
async function aglaPatient() {
  const v = state.visit;
  if (v && v.status !== 'approved' && v.draft.medicines.length) {
    // Nothing is saved without the doctor's confirmation: show the card instead of moving on.
    const card = await openConfirmFromServer();
    toast('Confirm this prescription first (say “theek hai”), then “agla patient”.');
    await say(`Pehle confirm kijiye. ${card?.summary || ''}`, { indian: true });
    return;
  }
  closeConfirm();
  await openNext();
}

// ---------------------------------------------------------------- speaking + latency
// The consent question, the confirmation read-back and "Print, PDF or WhatsApp" use the Indian voice
// (Sarvam Bulbul, server key) when it is set; everything else, and any failure, uses the browser voice.
let appClipPlaying = false;
function stopSpeaking() {
  stopBrowserSpeech();
  if (appClipPlaying) { appClipPlaying = false; stopPatientVoice(); }
}
async function speakIndian(text, { lang, onStart }) {
  if (MUTED || state.health?.providers?.appVoice !== 'sarvam') return speak(text, { lang, onStart });
  try {
    const r = await api.appVoice(text, lang);
    appClipPlaying = true;
    const out = await playHere(r.url, { onStart: () => onStart?.(performance.now(), null) });
    appClipPlaying = false;
    if (out.ok) return { voice: 'sarvam' };
    if (out.blocked) return speak(text, { lang, onStart }); // autoplay blocked: the browser voice still works
    throw new Error(out.error);
  } catch (err) {
    appClipPlaying = false;
    console.warn(`[voice] Sarvam voice unavailable (${err.message}); using the browser voice`);
    return speak(text, { lang, onStart });
  }
}

let sayToken = 0;
async function say(text, { lang = READBACK_LANG, timing = null, indian = false } = {}) {
  if (!text) return;
  const mine = ++sayToken; // a newer readback replaces an older one
  state.lastSaid = { text, lang };
  $('#btn-replay').hidden = false;
  pauseListening();
  state.speaking = true;
  renderMicState();
  const calledAt = performance.now();
  await (indian ? speakIndian : speak)(text, { lang, onStart: (t) => timing && recordLatency(timing, t, 'readback', t - calledAt) });
  if (mine !== sayToken) return;
  state.speaking = false;
  await sleep(180); // let the room go quiet before listening again
  if (mine !== sayToken) return;
  resumeListening();
  renderMicState();
}

function recordLatency(timing, readyAt, kind, ttsStartMs = null) {
  if (!timing?.speechEndAt) return;
  const total = readyAt - timing.speechEndAt;
  const parts = {
    endpointMs: timing.cutAt != null ? timing.cutAt - timing.speechEndAt : null,
    sttMs: timing.sttMs ?? null,
    queueMs: timing.queueMs ?? null,
    parseMs: timing.parseMs ?? null,
    llmMs: timing.understanding?.engine === 'openai' ? timing.understanding.ms : null,
    ttsStartMs,
  };
  const tu = timing.understanding;
  const uEngine = tu ? (tu.engine === 'openai' ? `OpenAI${tu.reason ? `: ${tu.reason}` : ''}` : `rules${tu.fallback && tu.fallback !== 'key not set' ? `: ${tu.fallback}` : ''}`) : 'rules';
  const route = tu?.engine === 'openai' ? `OpenAI${tu.reason ? ` · ${tu.reason}` : ''}` : tu?.fallback === 'clean line' ? 'rules · clean line' : 'rules';
  const el = $('#latency');
  el.hidden = false;
  el.textContent = `${kind === 'readback' ? 'heard' : 'noted'} in ${(total / 1000).toFixed(1)} s · ${route}`;
  el.classList.toggle('slow', total > 2000);
  const f = (ms) => (ms == null ? '–' : `${(ms / 1000).toFixed(2)} s`);
  el.title = `${timing.engine === 'openai' ? 'OpenAI' : 'Browser'} speech · pause detection ${f(parts.endpointMs)} · ${timing.engine === 'openai' ? 'upload + transcription' : 'recognition'} ${f(parts.sttMs)} · ${parts.queueMs > 50 ? `waited for previous line ${f(parts.queueMs)} · ` : ''}understanding ${f(parts.parseMs)} (${uEngine}${parts.llmMs != null ? `, model ${f(parts.llmMs)}` : ''}) · voice start ${f(parts.ttsStartMs)}`;
  console.info(`[latency] ${Math.round(total)} ms ${kind}`, Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v == null ? null : Math.round(v)])));
  api.latency({ totalMs: total, ...parts, engine: timing.engine, kind, understanding: tu?.engine || 'rules', route }).catch(() => {});
}

/** Full readback: one medicine at a time, with a short listening gap after each for corrections. */
async function runSequence(seq, timing) {
  if (state.seq) state.seq.interrupted = true;
  const token = { interrupted: false };
  state.seq = token;
  for (const [i, item] of seq.items.entries()) {
    if (token.interrupted) break;
    if (item.medId) {
      state.focusMedId = item.medId;
      renderDraftView();
    }
    const last = i === seq.items.length - 1;
    await say(item.text + (last && !seq.red.length && seq.closing && !item.askFood ? ` ${seq.closing}` : ''), { timing: i === 0 ? timing : null });
    if (token.interrupted) break;
    if (item.askFood && eng()?.active) {
      // "Khaane se pehle ya baad?": wait for a short spoken answer (or move on after a few seconds).
      const answered = new Promise((resolve) => (state.foodWait = { medId: item.medId, resolve }));
      await say(item.foodQuestion || 'Khaane se pehle ya baad?');
      setInterim('Khaane se pehle ya baad? (say “pehle” / “baad”)');
      await Promise.race([answered, sleep(7000)]);
      state.foodWait = null;
      setInterim('');
      if (token.interrupted) break;
      if (last && !seq.red.length && seq.closing) await say(seq.closing);
    }
    if (eng()?.active && !last) await waitGap(GAP_MS, token);
  }
  // Red flags: on screen only, unless "Read safety alerts aloud" is on.
  if (!token.interrupted && seq.red.length && state.readAlerts) await say(seq.red.join(' '));
  if (state.seq === token) state.seq = null;
}
async function waitGap(ms, token) {
  const end = performance.now() + ms;
  while (performance.now() < end && !token.interrupted) await sleep(50);
}

// ---------------------------------------------------------------- consent
async function askConsent() {
  const v = state.visit;
  if (!v || v.consent) return;
  $('#consent-status').textContent = '';
  await say(v.consentPrompt.text, { lang: v.consentPrompt.speechLang, indian: true });
  // While the question was read out the doctor may have tapped Yes / No, moved on, or the tour started:
  // then there is nothing to listen for.
  if (state.visit?.id !== v.id || state.visit?.consent || document.body.dataset.tour) return;
  const e = eng();
  if (!e) {
    $('#consent-status').textContent = '';
    return;
  }
  state.consentListening = true;
  renderMicState();
  $('#consent-status').textContent = '';
  try {
    await e.listenOnce(SPEECH_LANG[state.patient.language] || 'hi-IN');
  } catch (err) {
    state.consentListening = false;
    micError(err);
    return;
  }
  clearTimeout(state.consentTimer);
  state.consentTimer = setTimeout(() => {
    if (!state.consentListening) return;
    state.consentListening = false;
    e.stop();
    $('#consent-status').textContent = '';
    if (state.wantListening) startListening();
  }, 15000); // room for a slow answer plus transcription; a late yes / no still answers consent (handleText)
}

async function handleConsentAnswer(text, source) {
  state.consentListening = false;
  clearTimeout(state.consentTimer);
  try {
    const r = await api.consent(state.visit.id, source === 'tap' ? { answer: text, source } : { text, source });
    applyVisit(r.visit);
    renderAll();
    await say(r.say.text, { lang: r.say.speechLang, indian: true });
    // Automatic speakers: after consent the whole consultation is listened to (not in a sample or the tour).
    if (state.auto && r.visit.consent?.answer === 'yes' && eng() && !state.playingId && !document.body.dataset.tour) state.wantListening = true;
    // "No": the mic goes off and stays off. The doctor can type, or tap the mic to dictate on their own.
    if (r.visit.consent?.answer === 'no') {
      state.wantListening = false;
      if (eng()?.active) stopListening();
    }
  } catch (err) {
    if (err.status === 422) $('#consent-status').textContent = err.data?.question ? `Patient asked something (“${text}”): answer them, then tap Yes or No.` : `Heard “${text}”. Tap Yes or No.`;
    else showError(err);
  }
  // Still in "listen for the yes / no" mode (a tap answered first): switch to listening to the visit,
  // otherwise the first sentence would end the listening.
  if (state.wantListening && (!eng()?.active || eng()?.mode === 'once')) startListening();
  renderMicState();
}

// ---------------------------------------------------------------- patients / queue
async function openPatient(id, { fresh = false, autoConsent = true, sample = false } = {}) {
  // Opening a patient yourself stops a ▶ sample that is playing: its lines must never go into this visit.
  if (!sample && demo.playing) demo.stop();
  if (state.seq) state.seq.interrupted = true;
  stopSpeaking();
  // A new patient has not said yes yet: never carry the mic over from the last one.
  state.wantListening = false;
  if (eng()?.active) stopListening();
  const r = await api.openVisit(id, { fresh, sample });
  state.alertPop = [];
  state.patient = r.patient;
  state.card = r.card;
  state.visit = r.visit;
  state.focusMedId = null;
  if (state.speaker === 'patient') setSpeaker('doctor');
  $('#last-change').hidden = true;
  $('#latency').hidden = true;
  await refreshState();
  renderAll();
  // Not during the tour: it taps Yes itself and never opens the microphone.
  if (autoConsent && !document.body.dataset.tour && !state.visit.consent && state.visit.status !== 'approved' && (ttsAvailable || state.health?.providers?.appVoice === 'sarvam')) askConsent();
}

function closePatient() {
  stopSpeaking();
  clearInterval(state.timerHandle);
  Object.assign(state, { patient: null, card: null, visit: null, focusMedId: null });
  $('#card').hidden = true;
  $('#card-empty').hidden = false;
  renderAll();
  renderQueue();
}

// ---------------------------------------------------------------- home (no patient open)
// The doctor's start screen between patients: who is next and what to know before they walk in,
// what needs the doctor, what was done today, and the day's numbers.
const SEX_LABEL = { M: 'M', F: 'F' };
const fmtClock = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};
const fmtDur = (ms) => {
  if (ms == null) return null;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

async function loadHome() {
  if (state.patient) return;
  if (loadHome.inflight) return loadHome.inflight;
  loadHome.inflight = loadHomeNow().finally(() => { loadHome.inflight = null; });
  return loadHome.inflight;
}
async function loadHomeNow() {
  const seq = (loadHome.seq = (loadHome.seq || 0) + 1);
  let h;
  try {
    h = await api.home();
  } catch (err) {
    console.error('[home]', err);
    return;
  }
  if (seq !== loadHome.seq || state.patient) return; // a patient opened while this was loading
  state.home = h;
  renderHome();
}

function markHomeNav(on) {
  const b = $('#btn-nav-home');
  b.classList.toggle('active', on);
  if (on) b.setAttribute('aria-current', 'page');
  else b.removeAttribute('aria-current');
}

function renderHome() {
  const h = state.home;
  if (!h) return;
  markHomeNav(true);
  const surname = h.doctor.name.split(/\s+/).filter(Boolean).at(-1);
  $('#home-greeting').textContent = surname ? `${greeting()}, Dr. ${surname}` : greeting();
  const day = new Date(`${h.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long' });
  const { total, done } = h.counts;
  $('#home-sub').textContent = [`${day}, ${fmtDate(h.date)}`, total ? `${done} of ${total} seen` : ''].filter(Boolean).join(' · ');

  // Up next (or the patient still open from before)
  const n = h.hero;
  const play = $('#home-play');
  if (n) {
    // Only what the doctor must know before the patient sits down: who, and any allergy.
    const facts = [n.age != null ? `${n.age} ${SEX_LABEL[n.sex] || ''}`.trim() : '', LANG_LABEL[n.language] || n.language, n.isNew ? 'New patient' : ''].filter(Boolean);
    const allergy = n.allergies.length
      ? `<span class="hchip hchip-red" title="Allergy">Allergy: ${n.allergies.map(esc).join(', ')}</span>`
      : n.isNew ? '' : '<span class="hchip hchip-ok">No known allergies</span>';
    $('#home-next-card').innerHTML = `
      <div class="hn-kicker">${n.resume ? 'With you now' : 'Up next'}</div>
      <div class="hn-row">
        <span class="hn-token" aria-label="Token ${esc(n.token)}">${esc(n.token)}</span>
        <div class="hn-who">
          <div class="hn-name">${esc(n.name)}</div>
          <div class="hn-facts">${facts.map(esc).join(' · ')}</div>
        </div>
        ${allergy ? `<div class="hn-allergy">${allergy}</div>` : ''}
      </div>`;
    $('#btn-next').textContent = n.resume ? `Continue with ${n.name.split(' ')[0]}` : `Start visit · ${n.name.split(' ')[0]}`;
    $('#btn-next').dataset.id = n.id;
    play.hidden = !n.hasDemo;
    play.dataset.play = n.hasDemo ? n.id : '';
  } else {
    $('#home-next-card').innerHTML = total
      ? `<div class="hn-kicker">Queue finished</div><div class="hn-name">All ${total} patients seen</div><div class="hn-facts">Add a walk-in, or look back over the day.</div>`
      : `<div class="hn-kicker">Queue empty</div><div class="hn-name">No patients yet today</div><div class="hn-facts">Add the first patient to start.</div>`;
    $('#btn-next').textContent = '+ New patient';
    delete $('#btn-next').dataset.id;
    play.hidden = true;
    play.dataset.play = '';
  }
  const nq = h.questions.length;
  $('#home-q-count').hidden = !nq;
  $('#home-q-count').textContent = nq;
  $('#home-q-sub').textContent = nq ? `${nq} waiting for your answer` : 'None waiting';
}

function wireHome() {
  $('#btn-nav-home').addEventListener('click', () => goHome());
  $('#home-questions').addEventListener('click', () => $('#btn-inbox').click());
  $('#home-settings').addEventListener('click', () => $('#btn-settings').click());
  $('#consult-empty').addEventListener('click', (e) => {
    const open = e.target.closest('[data-open]');
    if (open) return openPatient(open.dataset.open).catch(showError);
    if (e.target.closest('[data-inbox]')) $('#btn-inbox').click();
  });
}

function goHome() {
  if (state.patient) closePatient();
  else loadHome();
  $('#consult-empty').scrollIntoView?.({ block: 'start' });
}

/**
 * Who "Next patient" opens: the first waiting patient AFTER the one on screen, in token order;
 * only when nobody after is waiting, the first one skipped earlier. Never the patient on screen.
 */
function nextWaiting() {
  const q = state.queue || [];
  const cur = state.patient ? q.findIndex((x) => x.id === state.patient.id) : -1;
  const ok = (x) => x.status === 'waiting' && x.id !== state.patient?.id;
  return q.slice(cur + 1).find(ok) || q.slice(0, Math.max(cur, 0)).find(ok) || null;
}

async function openNext() {
  const n = nextWaiting();
  if (n) return openPatient(n.id);
  toast('Queue finished. Open “Aaj ka summary” for the day’s numbers.');
  return say('Queue khatam.');
}

/**
 * Small form in a dialog (replaces window.prompt, which blocks the page and can't validate).
 * Resolves with { name: value } or null if cancelled.
 */
function askForm({ title, intro = '', submit = 'OK', fields, validate = null }) {
  const dlg = $('#form-dialog');
  $('#form-title').textContent = title;
  $('#form-intro').textContent = intro;
  $('#form-intro').hidden = !intro;
  $('#form-submit').textContent = submit;
  const err = $('#form-error');
  err.hidden = true;
  const attrs = (f) => ['min', 'max', 'step', 'maxlength', 'placeholder', 'autocomplete'].filter((k) => f[k] != null).map((k) => ` ${k}="${esc(String(f[k]))}"`).join('');
  $('#form-fields').innerHTML = fields.map((f) => {
    const id = `ff-${f.name}`;
    const ctl = f.type === 'select'
      ? `<select id="${id}" name="${f.name}">${f.options.map(([v, l]) => `<option value="${esc(v)}"${String(f.value ?? '') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`
      : f.type === 'textarea'
        ? `<textarea id="${id}" name="${f.name}" rows="3"${attrs(f)}>${esc(f.value ?? '')}</textarea>`
        : `<input id="${id}" name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value ?? '')}"${attrs(f)}${f.type === 'number' ? ' inputmode="decimal"' : ''} />`;
    return `<label class="${f.full ? 'full' : ''}" for="${id}"><span>${esc(f.label)}${f.required ? ' <span class="req" aria-hidden="true">*</span>' : ''}</span>${ctl}${f.hint ? `<span class="hint">${esc(f.hint)}</span>` : ''}</label>`;
  }).join('');
  return new Promise((resolve) => {
    const form = $('#form-body');
    const done = (v) => {
      form.removeEventListener('submit', onSubmit);
      dlg.removeEventListener('cancel', onCancel);
      dlg.querySelectorAll('[data-form-cancel]').forEach((b) => b.removeEventListener('click', onCancel));
      if (dlg.open) dlg.close();
      resolve(v);
    };
    const fail = (name, msg) => {
      err.textContent = msg;
      err.hidden = false;
      form.querySelectorAll('[aria-invalid]').forEach((x) => x.removeAttribute('aria-invalid'));
      const el = form.elements[name];
      if (el) {
        el.setAttribute('aria-invalid', 'true');
        el.focus();
      }
    };
    function onSubmit(e) {
      e.preventDefault();
      const v = Object.fromEntries(fields.map((f) => [f.name, String(form.elements[f.name].value ?? '')]));
      const missing = fields.find((f) => f.required && !v[f.name].trim());
      if (missing) return fail(missing.name, `${missing.label.replace(/\s*\(.*\)$/, '')} is required.`);
      const bad = validate?.(v);
      if (bad) return fail(bad[0], bad[1]);
      done(v);
    }
    function onCancel(e) {
      e.preventDefault();
      done(null);
    }
    form.addEventListener('submit', onSubmit);
    dlg.addEventListener('cancel', onCancel);
    dlg.querySelectorAll('[data-form-cancel]').forEach((b) => b.addEventListener('click', onCancel));
    dlg.showModal();
    form.querySelector('input, select, textarea')?.focus();
  });
}

async function createPatient(p) {
  if (!p?.name) return toast('Name not heard. Say: “Naya patient, <name>, <age> saal”.', true);
  const r = await api.newPatient(p);
  // During a sample visit the player asks for consent itself (once), right after this.
  await openPatient(r.patient.id, { autoConsent: !state.playingId, sample: Boolean(state.playingId) }); // "Naya patient…" inside a ▶ sample is part of it
}

async function refreshState() {
  const s = await api.state();
  state.doctor = s.doctor;
  state.queue = s.queue.items;
  state.templates = s.templates;
  renderTemplates();
  renderSampleButtons();
  $('#queue-date').textContent = fmtDate(s.queue.date);
  $('#seeded-at').textContent = `Seeded ${new Date(s.seededAt).toLocaleString()}`;
  renderHeader();
  renderQueue();
}

function applyVisit(v) {
  state.visit = v;
  if (state.focusMedId && !v.draft.medicines.some((m) => m.id === state.focusMedId)) state.focusMedId = null;
  if (v.status === 'approved') refreshState().catch(() => {});
}

// ---------------------------------------------------------------- rendering
function renderStatusChip() {
  const chip = $('#status-chip');
  if (!state.health) {
    chip.textContent = 'Server unreachable';
    chip.className = 'status-chip status-bad';
    return;
  }
  const p = state.health.providers;
  const voice = state.engine === 'openai' ? 'OpenAI' : state.engine === 'browser' ? 'browser' : state.engine === 'unavailable' ? 'unavailable' : 'typing only';
  const ttsLabel = p.tts === 'openai' ? 'OpenAI (patient) + browser (readback)' : PROVIDER_LABEL[p.tts];
  // The doctor sees one calm word; the engineering detail is in the tooltip (and Settings › Under the hood).
  const full = `Voice: ${voice}${state.engineNote ? ` (${state.engineNote})` : ''} · Understanding: ${PROVIDER_LABEL[p.understanding]} · TTS: ${ttsLabel}${state.health.keys.OPENAI_API_KEY === 'set' ? '' : ' · OpenAI key not set'}`;
  chip.textContent = state.engineNote ? 'Voice problem' : state.engine === 'openai' || state.engine === 'browser' ? 'Voice ready' : 'Typing only';
  chip.className = `status-chip ${state.engineNote ? 'status-bad' : state.engine === 'openai' ? 'status-ok' : 'status-local'}`;
  const keySet = state.health.keys.OPENAI_API_KEY === 'set';
  chip.title = [
    full,
    `Speech-to-text live: ${voice}${state.health.models && state.engine === 'openai' ? ` (${state.health.models.stt})` : ''}.`,
    keySet ? 'OpenAI key set.' : 'OpenAI key not set.',
  ].join(' ');
  $('#speech-banner').hidden = state.engine !== 'none';
  if (state.engine === 'none' && state.health.keys.OPENAI_API_KEY === 'set') {
    $('#speech-banner').textContent = 'This browser cannot record audio for OpenAI. Use a current Firefox, Chrome or Edge, or type / use Wispr Flow.';
  }
}

function renderHeader() {
  const d = state.doctor;
  if (!d) return;
  const el = $('#clinic-line');
  el.innerHTML = `<strong>${esc(d.name)}</strong><span>${esc(d.clinic.name)}</span>`;
  el.title = `${d.name}, ${d.qualifications} · Reg. ${d.registrationNo} · ${d.clinic.name}`;
}

function renderQueue() {
  $('#queue').innerHTML = state.queue
    .map(
      (q) => `<li>
        ${q.hasDemo ? `<button type="button" class="q-play ${state.playingId === q.id ? 'playing' : ''}" data-play="${esc(q.id)}" title="${state.playingId === q.id ? 'Stop sample visit' : `Play sample visit: ${esc(q.name)}`}" aria-label="Play sample visit for ${esc(q.name)}">${state.playingId === q.id ? '■' : '▶'}</button>` : ''}
        <button type="button" class="queue-item ${state.patient?.id === q.id ? 'active' : ''}" data-id="${esc(q.id)}" title="${esc(q.name)}">
          <span class="token">${esc(q.token)}</span>
          <span class="q-main">
            <span class="q-name">${esc(q.name)}</span>
            <span class="q-sub">${esc(q.age ?? '')} ${esc(q.sex ?? '')} · <span class="lang">${esc(LANG_LABEL[q.language] || q.language)}</span></span>
          </span>
          <span class="chip chip-${esc(q.status)}">${esc(STATUS_LABEL[q.status] || q.status)}</span>
        </button>
      </li>`,
    )
    .join('');
  renderRailNext();
}

/** The one coloured button in the bottom bar: who is next. */
function renderRailNext() {
  const b = document.getElementById('btn-rail-next');
  if (!b) return;
  const n = nextWaiting();
  b.disabled = !n;
  b.innerHTML = n ? `Next patient <span class="rail-next-token">${esc(n.token)}</span>` : 'Queue done';
  b.title = n ? `Open token ${n.token}, ${n.name}. Or say “Agla patient”.` : 'Everyone on today’s list has been seen. Say “Aaj ka summary” for the day.';
}

// ---------------------------------------------------------------- remove from today's list
// Never approved: the patient is deleted. Anyone with a record is only taken off today's list.
const queueMenu = { el: null, suppressClick: false };
function closeQueueMenu() {
  queueMenu.el?.remove();
  queueMenu.el = null;
  document.removeEventListener('pointerdown', onQueueMenuOutside, true);
  document.removeEventListener('keydown', onQueueMenuKey, true);
  window.removeEventListener('resize', closeQueueMenu);
}
function onQueueMenuOutside(e) { if (!queueMenu.el?.contains(e.target)) closeQueueMenu(); }
function onQueueMenuKey(e) { if (e.key === 'Escape') { e.preventDefault(); closeQueueMenu(); } }
function openQueueMenu(id, x, y) {
  const q = state.queue.find((x2) => x2.id === id);
  if (!q) return;
  closeQueueMenu();
  const del = !q.hasRecord;
  const el = document.createElement('div');
  el.className = 'queue-menu';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', `Remove ${q.name}`);
  el.innerHTML = `<div class="qm-name">${esc(q.name)} <span class="qm-token">${esc(q.token)}</span></div>
    <p class="qm-text">${del
      ? 'Delete this patient? Nothing was approved for them, so they are removed completely.'
      : 'Take them off today’s list? Their record and prescriptions are kept. Add them again by name to bring them back.'}</p>
    <div class="qm-actions">
      <button type="button" class="btn btn-sm qm-remove">${del ? 'Delete patient' : 'Remove from list'}</button>
      <button type="button" class="btn btn-secondary btn-sm qm-cancel">Cancel</button>
    </div>`;
  document.body.append(el);
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
  el.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
  queueMenu.el = el;
  el.querySelector('.qm-cancel').addEventListener('click', closeQueueMenu);
  el.querySelector('.qm-remove').addEventListener('click', () => removeFromQueue(q).catch(showError));
  el.querySelector('.qm-cancel').focus();
  document.addEventListener('pointerdown', onQueueMenuOutside, true);
  document.addEventListener('keydown', onQueueMenuKey, true);
  window.addEventListener('resize', closeQueueMenu);
}
async function removeFromQueue(q) {
  closeQueueMenu();
  if (state.playingId === q.id) $(`[data-play="${q.id}"]`)?.click(); // stop its sample visit first
  const r = await api.removeFromQueue(q.id);
  if (state.patient?.id === q.id) closePatient();
  await refreshState();
  loadHome();
  toast(r.deleted ? `${q.name} deleted.` : `${q.name} taken off today’s list. Their record is kept.`);
}

function renderTemplates() {
  const sel = $('#template-select');
  sel.innerHTML = `<option value="">Template…</option>${state.templates.map((t) => `<option value="${esc(t.trigger)}">${esc(t.name)}</option>`).join('')}`;
}

function renderSampleButtons() {
  const sampleButtons = document.getElementById('sample-buttons');
  if (!sampleButtons) return; // the home screen no longer lists samples (the start card and ▶ in the queue do)
  sampleButtons.innerHTML = state.queue
    .filter((q) => q.hasDemo)
    .map((q) => `<button type="button" class="btn btn-secondary btn-sm" data-play="${esc(q.id)}">▶ ${esc(q.token)} · ${esc(q.name.split(' ')[0])}</button>`)
    .join('');
}

/** AI suggestions: the AI read a change to a medicine you already prescribed. Nothing changes until you tap "Use". */
function renderSuggestions() {
  const box = $('#ai-suggestions');
  const list = state.visit?.status === 'approved' ? [] : state.visit?.suggestions || [];
  box.hidden = !list.length;
  box.innerHTML = list.map((x) => `<div class="sug" data-sug="${esc(x.id)}">
      <div class="sug-text"><span class="sug-tag">AI suggestion</span> ${x.after ? `Change ${esc(x.generic)} to <strong>${esc(x.after.startsWith(`${x.generic}, `) ? x.after.slice(x.generic.length + 2) : x.after)}</strong>` : `Remove <strong>${esc(x.generic)}</strong>`}<div class="sug-now">Now: ${esc(x.before)}</div></div>
      <div class="sug-actions"><button type="button" class="btn btn-primary btn-sm" data-sug-accept>Use</button><button type="button" class="btn btn-secondary btn-sm" data-sug-dismiss>Keep mine</button></div>
    </div>`).join('');
}

/** Where the doctor is in the visit: Consent -> Talk -> Review -> Hand over. Until consent, the rest waits. */
function renderStage() {
  const v = state.visit;
  const order = ['consent', 'listen', 'review', 'handover'];
  const stage = !v ? null : !v.consent ? 'consent' : v.status === 'approved' ? 'handover' : v.draft.medicines.length ? 'review' : 'listen';
  $('#consult').dataset.stage = stage || '';
  const at = order.indexOf(stage);
  document.querySelectorAll('#visit-steps [data-step]').forEach((li, i) => {
    li.className = i === 0 && v?.consent?.answer === 'no' ? 'declined' : i < at ? 'done' : i === at ? 'current' : '';
    if (i === at) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });
}

const localToday = () => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; };
/** Edit a certificate / referral by hand: days, the start date (can be backdated), the reason, the specialty. */
async function editDocument(index, remove = false) {
  const v = state.visit;
  const docs = structuredClone(v.draft.documents);
  const d = docs[Number(index)];
  if (!d) return;
  if (remove) {
    docs.splice(Number(index), 1);
  } else {
    const cert = d.kind === 'medical_certificate';
    const fields = d.kind === 'referral'
      ? [{ name: 'specialty', label: 'Refer to (specialty)', value: d.specialty || '', maxlength: 40, full: true }, { name: 'reason', label: 'Reason', value: d.reason || '', maxlength: 80, full: true }]
      : [
        ...(cert ? [{ name: 'days', label: 'Rest days', type: 'number', min: 1, max: 90, value: d.days ?? '' }] : []),
        { name: 'from', label: cert ? 'Leave starts on' : 'Fit to resume from', type: 'date', value: d.from || localToday() },
        ...(cert ? [{ name: 'illness', label: 'Suffering from', value: d.illness || v.draft.diagnosis || v.draft.complaints.map((c) => c.en).filter(Boolean)[0] || '', placeholder: 'e.g. viral fever', maxlength: 80, full: true },
          { name: 'reason', label: 'Advised', value: d.reason || 'rest', maxlength: 80, full: true }] : []),
      ];
    const x = await askForm({
      title: `Edit ${DOC_NAME[d.kind]?.toLowerCase() || 'document'}`,
      intro: cert ? 'The leave can start before today, for example ill since the 10th.' : '',
      submit: 'Save', fields,
      validate: (y) => (cert && !validDays(y.days) ? ['days', 'Rest days: a whole number from 1 to 90.'] : d.kind === 'referral' && !y.specialty.trim() ? ['specialty', 'Which specialty?'] : null),
    });
    if (!x) return;
    Object.assign(d, x, cert ? { days: Number(x.days) } : {});
    if (d.from === localToday()) delete d.from;
  }
  try {
    const r = await api.edit(v.id, { op: 'set', field: 'documents', value: docs });
    applyVisit(r.visit);
    renderAll();
  } catch (err) {
    showError(err);
  }
}

function renderAll() {
  const fhirOk = Boolean(state.visit && (state.visit.status === 'approved' || state.visit.amending));
  $('#btn-export-fhir').disabled = !fhirOk;
  $('#btn-card-fhir').disabled = !fhirOk;
  $('#card-actions').hidden = !state.patient;
  renderVisitQuestions();
  renderSuggestions();
  renderStage();
  renderEmergency();
  $('#btn-undo').disabled = !state.visit?.canUndo;
  const p = state.patient;
  $('#consult-empty').hidden = Boolean(p);
  $('#consult').hidden = !p;
  document.body.classList.toggle('has-patient', Boolean(p));
  markHomeNav(!p);
  if ((p?.id || null) !== renderAll.lastPatient) {
    renderAll.lastPatient = p?.id || null;
    setTab(p ? 'visit' : 'queue');
    if (!p) loadHome();
  }
  if (!p) {
    $('#timer-value').textContent = '--:--';
    $('#timer').classList.remove('running');
    return;
  }
  const q = state.queue.find((x) => x.id === p.id);
  $('#btn-play-sample').hidden = !q?.hasDemo;
  $('#btn-play-sample').textContent = state.playingId === p.id ? '■ Stop sample visit' : '▶ Play sample visit';
  const token = state.queue.find((q) => q.id === p.id)?.token;
  $('#consult-token').textContent = `Token ${token ?? ''} · ${LANG_LABEL[p.language] || p.language}`;
  renderConsultAlerts();
  renderHistoryPeek();
  $('#consult-name').textContent = p.name;
  $('#card-empty').hidden = true;
  $('#card').hidden = false;
  $('#card').innerHTML = renderHealthCard(state.card);
  $('#btn-export').disabled = false;
  $('#speaker-toggle').hidden = state.auto;
  if ($('#handoff-qr-box').dataset.visit !== state.visit?.id) {
    $('#handoff-qr-box').hidden = true;
    $('#handoff-qr').setAttribute('aria-expanded', 'false');
  }
  renderConsent();
  renderTranscript();
  renderDraftView();
  renderDrugMentions();
  renderTimer();
  renderMicState();
}

function renderConsent() {
  const v = state.visit;
  const panel = $('#consent-panel');
  const banner = $('#consent-banner');
  const patientBtn = $('[data-speaker="patient"]');
  if (!v.consent) {
    panel.hidden = false;
    banner.hidden = true;
    $('#consent-text').textContent = v.consentPrompt.text;
    $('#consent-text').lang = v.consentPrompt.lang;
    const g = v.consentPrompt.giver;
    $('#consent-giver').textContent = g.relation === 'self' ? '' : `· asking ${g.name} (${g.relation})`;
    $('#consent-status').textContent = '';
  } else {
    panel.hidden = true;
    const c = v.consent;
    // Given: a quiet tick on the Consent step (details on hover). Refused: stays on screen, it changes how the app works.
    banner.hidden = c.answer === 'yes';
    const who = c.by?.relation && c.by.relation !== 'self' ? ` by ${c.by.name} (${c.by.relation})` : '';
    banner.className = `consent-banner ${c.answer === 'no' ? 'no' : ''}`;
    banner.textContent = c.answer === 'yes'
      ? `Consent recorded${who} at ${fmtTime(c.timestamp)}${c.transcript ? ` (“${c.transcript}”)` : ''}. Patient audio is transcribed, never stored.`
      : `Patient said no${who}. The mic is off: type, or tap the mic to dictate on your own.`;
  }
  // Consent given: a small tick next to the token (details on hover). The step bar is gone: the screen
  // itself shows the step (consent question, Approve, hand-over panel).
  const mark = $('#consent-mark');
  mark.hidden = v.consent?.answer !== 'yes';
  mark.title = v.consent?.answer === 'yes' ? banner.textContent : '';
  patientBtn.disabled = v.consent?.answer !== 'yes';
  patientBtn.title = patientBtn.disabled ? 'Needs the patient’s consent' : '';
}

function renderTranscript() {
  const el = $('#transcript');
  const lines = state.visit?.transcript || [];
  const SRC = {}; // no engine / source labels on screen
  el.innerHTML = lines.length
    ? lines
        .map((l) => {
          const name = l.speaker === 'doctor' ? 'Doctor' : 'Patient';
          // Automatic speakers: the label is a one-tap flip (re-runs extraction).
          const flippable = state.visit.auto && state.visit.status !== 'approved' && l.source !== 'manual' && !l.undo;
          const who = flippable
            ? `<button type="button" class="who who-flip" data-flip="${esc(l.id)}" title="Tap if this was the ${l.speaker === 'doctor' ? 'patient' : 'doctor'}" aria-label="${name}: tap to change to ${l.speaker === 'doctor' ? 'Patient' : 'Doctor'}">${name} ⇄</button>`
            : `<span class="who">${name}</span>`;
          const tag = l.speakerUncertain ? ' <span class="check-speaker">check speaker</span>' : l.speakerBy === 'ai' ? ' <span class="muted small">(AI)</span>' : '';
          return `<div class="line line-${esc(l.speaker)} ${l.movedFromDoctor ? 'moved' : ''}${l.undone ? ' undone' : ''}"${l.undone ? ' title="Undone"' : ''}>${who}${tag} ${esc(l.text)}<span class="src"></span></div>`;
        })
        .join('')
    : '<div class="muted small">Nothing said yet.</div>';
  el.scrollTop = el.scrollHeight;
  // The live bar shows the last line heard, like a caption; the full conversation is one tab away.
  // Hand edits ("✎ edited Azithromycin: food") are not something heard: they stay out of the caption.
  const last = [...lines].reverse().find((l) => !l.undone && l.source !== 'manual');
  const cap = $('#live-caption');
  if (cap) cap.innerHTML = last ? `<span class="cap-who">${last.speaker === 'doctor' ? 'Doctor' : 'Patient'}</span> ${esc(last.text)}` : '';
  const cnt = $('#transcript-count');
  if (cnt) cnt.textContent = lines.length ? String(lines.length) : '';
}

function renderDraftView() {
  const v = state.visit;
  // Every draft change can make Undo available (or not), not only a full redraw.
  $('#btn-undo').disabled = !v?.canUndo;
  if (!v) return;
  const locked = v.status === 'approved';
  if (locked) {
    state.editingMed = null;
    state.editingBox = null;
  }
  if (state.editingMed && state.editingMed !== 'new' && !v.draft.medicines.some((m) => m.id === state.editingMed)) state.editingMed = null;
  $('#draft').innerHTML = renderDraft(v.draft, {
    flags: v.flags, missing: v.missing, focusId: state.focusMedId, locked,
    editingMed: state.editingMed, editingBox: state.editingBox, drugs: state.drugs, other: state.editOther,
  });
  renderStage();
  $('#rx-state').textContent = locked ? 'Approved' : 'Draft';
  $('#rx-state').classList.toggle('ok', locked);
  const emptyRx = !v.draft.medicines.length && !v.draft.tests.length && !v.draft.advice.length && !v.draft.documents.length;
  $('#btn-approve').disabled = locked || !v.canApprove || emptyRx;
  $('#template-select').disabled = locked;
  $('#btn-continue').disabled = locked || !(state.patient?.currentMeds || []).some((m) => !m.course);
  $('#btn-documents').disabled = false; // certificates and referrals are separate papers: allowed after approval too
  $('#btn-approve').title = v.canApprove ? (v.auto ? 'Approve: short readback, then the confirm card (or say “prescription theek hai”)' : 'Approve (or say “theek hai”)') : 'Resolve the red / yellow items first';
  $('#approve-row').hidden = locked && !v.amending;
  const nRed = v.flags.filter((f) => f.blocking && f.severity === 'red').length;
  const nFill = v.flags.filter((f) => f.blocking && f.severity !== 'red').length;
  $('#approve-hint').textContent = locked ? '' : v.canApprove ? '' : [nRed && `${nRed} must-fix`, nFill && `${nFill} to fill in`].filter(Boolean).join(' · ');
  if (!locked && v.canApprove && emptyRx) $('#approve-hint').textContent = '';
  $('#approve-hint').className = `small approve-hint ${v.canApprove && !emptyRx ? 'ok' : 'blocked'}`;
  $('#btn-lab-photo').disabled = locked;
  // After confirmation: one clear "Hand to patient" panel.
  $('#handoff').hidden = !(locked && v.confirmedAt);
  if (locked && v.confirmedAt) {
    const papers = visitPapers(v);
    const rxPaper = papers.find((p) => p.key === 'rx');
    $('#handoff-rx-row').hidden = !rxPaper;
    $('#handoff-rx-detail').textContent = rxPaper?.detail || '';
    if (!rxPaper) $('#handoff-qr-box').hidden = true;
    $('#handoff-docs').innerHTML = papers.filter((p) => p.key !== 'rx').map((p) => `<div class="paper"><div class="paper-name">${esc(p.label)} <span class="paper-detail">${esc(p.detail)}</span></div>
      <div class="handoff-row"><button type="button" class="btn btn-secondary" data-print-paper="${esc(p.key)}">Print</button></div></div>`).join('');
    // Nothing to explain without medicines: then "Next patient" is the next step.
    $('#handoff-explain').hidden = !v.draft.medicines.length;
    renderShop(v);
    $('#handoff-next').className = `btn ${v.draft.medicines.length ? 'btn-secondary' : 'btn-primary'} btn-lg`;
  }
  const ab = $('#approved-banner');
  ab.hidden = !locked;
  if (locked) {
    const ms = new Date(v.approvedAt) - new Date(v.startedAt);
    const nextText = v.draft.medicines.length ? ' Next, explain it to the patient.' : '';
    const vers = v.versions || [];
    ab.innerHTML = `${esc(`✓ Approved.${nextText}`)}
      <button type="button" class="btn btn-secondary btn-sm btn-amend" id="btn-amend">✎ Amend prescription (v${Math.max(2, vers.length + 1)})</button>
      ${vers.length > 1 ? `<div class="versions-line">${vers.map((x) => `v${x.v} ${esc(fmtTime(x.at))}${x.reason ? `: ${esc(x.reason)}${x.changes ? ` (${esc(x.changes)})` : ''}` : ''}`).join(' · ')}</div>` : ''}`;
  }
  const amb = $('#amend-banner');
  amb.hidden = !v.amending;
  if (v.amending) amb.innerHTML = `✎ Editing version ${esc(v.amending.version)}. Approve again when done.`;
  renderSafetyPop();
}

function renderMicState() {
  const e = eng();
  const mic = $('#mic-btn');
  const mode = e?.mode || 'off';
  mic.classList.toggle('listening', mode === 'continuous' || mode === 'once');
  mic.classList.toggle('ptt', mode === 'ptt');
  mic.classList.toggle('speaking', state.speaking);
  mic.setAttribute('aria-pressed', String(mode !== 'off'));
  $('#rec-dot').classList.toggle('on', mode !== 'off' && !state.speaking && !e?.paused);
  const label = state.engine === 'openai' ? 'OpenAI' : 'browser';
  let text;
  if (e?.isStalled) text = 'Mic stopped · tap to resume';
  else if (state.engine === 'unavailable') text = state.fallback ? 'OpenAI not responding · retrying every 20 s (type meanwhile) · tap to stop' : 'Voice unavailable (see the banner above). Type below, or press Retry.';
  else if (!e) text = 'Voice needs Chrome/Edge, or an OpenAI key. Type below.';
  else if (state.speaking) text = 'Speaking… (mic paused)';
  else if (state.consentListening) text = 'Listening for consent…';
  else if (mode === 'ptt') text = 'Recording… release to send';
  else if (state.auto) {
    // One simple state: Listening / Paused / Processing (with the level meter).
    text = state.inflight ? 'Processing…' : mode === 'continuous' && !e.paused ? 'Listening · tap to pause' : 'Paused · tap to listen';
  } else if (mode === 'continuous') text = `Listening (${label}) · ${state.speaker === 'doctor' ? 'Doctor' : 'Patient'} · tap to stop`;
  else text = 'Tap to listen · hold to talk (or hold Space)';
  $('#mic-status').textContent = text;
  $('#mic-btn').classList.toggle('processing', Boolean(state.auto && state.inflight));
}

// ---------------------------------------------------------------- automatic speakers
/** The doctor is typing in a medicine / box editor right now. */
const editorBusy = () => Boolean((state.editingMed || state.editingBox) && document.activeElement?.closest('#draft'));
document.addEventListener('focusout', () => {
  setTimeout(() => {
    if (state.draftStale && !editorBusy()) {
      state.draftStale = false;
      renderDraftView();
    }
  }, 0);
});

/** "Just changed": a short highlight on what this update changed (no jump, no re-layout). */
function highlight(keys = []) {
  for (const k of keys) {
    const [kind, id, field] = k.split(':');
    const el = kind === 'med' ? $(`.med-row[data-med-id="${CSS.escape(id)}"]`) : $(`[data-edit-box="${CSS.escape(kind)}"], [data-box="${CSS.escape(kind)}"]`);
    if (!el) continue;
    el.classList.remove('just-changed');
    void el.offsetWidth; // restart the animation
    el.classList.add('just-changed');
    void field;
  }
}

/**
 * The background pass over the whole conversation (only with a key; the server caches it and drops
 * stale runs). A newer line aborts the older request.
 */
function scheduleRefresh() {
  if (state.health?.keys.OPENAI_API_KEY !== 'set' || !state.visit?.auto) return;
  state.refreshCtl?.abort();
  const ctl = new AbortController();
  state.refreshCtl = ctl;
  const id = state.visit.id;
  setTimeout(async () => {
    if (ctl.signal.aborted) return;
    try {
      const r = await api.refresh(id, ctl.signal);
      if (ctl.signal.aborted || state.visit?.id !== id || r.pass !== 'openai') return;
      applyVisit(r.visit);
      renderTranscript();
      if (editorBusy()) state.draftStale = true;
      else renderDraftView();
      renderDrugMentions();
      if (r.relabelled) {
        highlight(r.changed);
        $('#last-change').textContent = `${r.relabelled} line${r.relabelled > 1 ? 's' : ''} moved to the right speaker.`;
        $('#last-change').hidden = false;
      }
      if (r.alerts?.length) onAlerts(r.alerts);
      if (r.readback) say(r.readback.text);
    } catch (err) {
      if (err.name !== 'AbortError') console.warn('[refresh]', err.message);
    }
  }, 400);
}

/** Rest days on a certificate: a whole number of days, 1 to 90 (the form said max 90 but took 400). */
const validDays = (d) => Number.isInteger(Number(d)) && Number(d) >= 1 && Number(d) <= 90;

async function flipSpeaker(lineId) {
  const v = state.visit;
  const line = v?.transcript.find((l) => l.id === lineId);
  if (!line) return;
  // The patient declined: every line is the doctor's, there is nothing to flip.
  if (v.doctorOnly) return toast('The patient declined recording: every line is the doctor’s.');
  const to = line.speaker === 'doctor' ? 'patient' : 'doctor';
  try {
    const r = await api.flipSpeaker(v.id, lineId, to);
    applyVisit(r.visit);
    renderTranscript();
    renderDraftView();
    renderDrugMentions();
    highlight(r.changed);
    $('#last-change').textContent = `Now ${to === 'doctor' ? 'Doctor' : 'Patient'}: “${line.text.slice(0, 60)}”. Draft re-worked.`;
    $('#last-change').hidden = false;
    if (r.alerts?.length) onAlerts(r.alerts);
    if (r.readback) say(r.readback.text);
  } catch (err) {
    showError(err);
  }
}

/** Drugs the patient mentioned: the doctor decides (a patient line never adds a medicine). */
function renderDrugMentions() {
  const el = $('#drug-mentions');
  const list = state.visit && state.visit.status !== 'approved' ? state.visit.drugMentions || [] : [];
  el.hidden = !list.length;
  el.innerHTML = list
    .map((d) => `<div class="dm-card"><span>Patient mentioned <strong>${esc(d.generic)}</strong>. Add to prescription or note as current medicine?</span>
      <span class="dm-actions"><button type="button" class="btn btn-secondary btn-sm" data-dm="${esc(d.id)}" data-dm-action="add">Add to prescription</button>
      <button type="button" class="btn btn-secondary btn-sm" data-dm="${esc(d.id)}" data-dm-action="current">Current medicine</button>
      <button type="button" class="btn btn-ghost btn-sm" data-dm="${esc(d.id)}" data-dm-action="ignore">Ignore</button></span></div>`)
    .join('');
}

// ---------------------------------------------------------------- timer
const indiaDay = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
function fmtElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function renderTimer() {
  clearInterval(state.timerHandle);
  const v = state.visit;
  if (!v) return;
  const start = new Date(v.startedAt).getTime();
  // Stops at confirmation (the confirmed time stays on screen); never shows a visit from another day.
  const end = v.approvedAt || v.confirmedAt;
  const stale = (t) => t - start > 6 * 3600e3 || indiaDay(start) !== indiaDay(t);
  const tick = () => {
    const t = end ? new Date(end).getTime() : Date.now();
    $('#timer-value').textContent = stale(t) ? '--:--' : fmtElapsed(t - start);
  };
  tick();
  $('#timer').classList.toggle('running', !end);
  if (!end) state.timerHandle = setInterval(tick, 500);
}

// ---------------------------------------------------------------- misc UI
function setSpeaker(s, { force = false } = {}) {
  if (s === 'patient' && !force && state.visit?.consent?.answer !== 'yes') {
    toast(state.visit?.doctorOnly ? 'Patient declined recording: doctor-only dictation.' : 'Ask for consent first.', true);
    return;
  }
  state.speaker = s;
  $$('.speaker-toggle .seg').forEach((x) => x.classList.toggle('active', x.dataset.speaker === s));
  if (state.engine === 'browser' && browser.active) browser.setLang(recLang());
  renderMicState();
}

let toastTimer;
function toast(msg, isError = false) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.className = `toast ${isError ? 'err' : ''}`;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 5000);
}
function showError(err) {
  console.error(err);
  // The server no longer has the visit on screen (it restarted, or someone reset the demo data):
  // reopen the patient instead of failing on every line.
  if (err?.status === 404 && /visit not found/i.test(err.message || '') && state.patient && !state.recovering) return recoverVisit();
  toast(err?.message || String(err), true);
}

async function recoverVisit() {
  state.recovering = true;
  const name = state.patient.name.split(' ')[0];
  try {
    await openPatient(state.patient.id);
    toast(`The server had restarted, so ${name}'s visit was opened again. Please say or type the last line again.`, true);
  } catch {
    // The patient is gone too (demo data reset): start again from today's list.
    toast('The demo data was reset on the server. Reloading…', true);
    setTimeout(() => location.reload(), 1500);
  } finally {
    state.recovering = false;
  }
}

async function openSettings() {
  const dlg = $('#settings');
  const h = state.health;
  $('#settings-providers').innerHTML = h
    ? `OpenAI key: <strong>${h.keys.OPENAI_API_KEY === 'set' ? 'set' : 'key not set'}</strong>.
       Voice live now: <strong>${esc(state.engine === 'openai' ? 'OpenAI' : state.engine === 'browser' ? 'browser (Web Speech)' : 'typing only')}</strong>${state.engineNote ? ` (${esc(state.engineNote)})` : ''}.
       Understanding: ${esc(PROVIDER_LABEL[h.providers.understanding])}, TTS: ${esc(PROVIDER_LABEL[h.providers.tts])}.
       ${h.models ? `<div class="small">Models: STT ${esc(h.models.stt)}, LLM ${esc(h.models.llm)}, TTS ${esc(h.models.tts)} (${esc(h.models.ttsVoice)})</div>` : ''}`
    : 'Server unreachable.';
  $('#doctor-lang').value = state.doctorLang;
  try {
    const u = (await api.health()).usage;
    $('#usage').textContent = ['stt', 'tts', 'llm'].map((k) => `${{ stt: 'Speech-to-text', tts: 'Voice', llm: 'Understanding' }[k]} ${u[k].used}${u[k].limit ? ` / ${u[k].limit}` : ''}`).join(' · ') + ` today${u.stt.limit || u.tts.limit || u.llm.limit ? ' (daily caps set)' : ' (no daily caps)'}`;
  } catch {
    $('#usage').textContent = '';
  }
  $('#barge-in').checked = state.bargeIn;
  loadVocabulary();
  window.loadTemplates?.();
  loadVoices();
  loadClinic();
  try {
    const m = await api.metrics();
    $('#latency-stats').innerHTML = m.count
      ? `Median <strong>${(m.medianMs / 1000).toFixed(2)} s</strong> · 90th percentile ${(m.p90Ms / 1000).toFixed(2)} s · ${m.under2s}% under 2 s (${m.count} measured)
         ${['rules', 'openai'].filter((k) => m.byRoute?.[k]?.count).map((k) => `<div class="muted">${k === 'rules' ? 'Clean lines (rules, no GPT)' : 'Lines sent to GPT'}: median ${(m.byRoute[k].medianMs / 1000).toFixed(2)} s · ${m.byRoute[k].under2s}% under 2 s (${m.byRoute[k].count})</div>`).join('')}
         <div class="log-wrap" style="max-height:140px;margin-top:0.4rem"><table class="log"><thead><tr><th>Time</th><th>Total</th><th>Engine</th><th>Pause</th><th>STT</th><th>Understanding</th><th>Voice</th></tr></thead><tbody>
         ${m.recent.map((x) => `<tr><td>${esc(fmtTime(x.at))}</td><td>${(x.totalMs / 1000).toFixed(2)} s</td><td>${esc(x.engine)}</td><td>${x.endpointMs ?? '–'}</td><td>${x.sttMs ?? '–'}</td><td>${x.parseMs ?? '–'} ${esc(x.route ? `(${x.route})` : x.understanding === 'openai' ? '(OpenAI)' : '(rules)')}</td><td>${x.ttsStartMs ?? '–'}</td></tr>`).join('')}
         </tbody></table></div>`
      : 'No measurements yet. Speak a medicine line to measure.';
    const log = await api.accessLog();
    $('#access-log').innerHTML = log.entries.length
      ? log.entries.map((e) => `<tr><td>${esc(fmtTime(e.time))}</td><td>${esc(e.action)}</td><td>${esc(e.patientName || e.patientId || '–')}</td></tr>`).join('')
      : '<tr><td colspan="3" class="muted">No access yet.</td></tr>';
  } catch {
    $('#access-log').innerHTML = '<tr><td colspan="3" class="muted">Could not load the access log.</td></tr>';
  }
  if (!dlg.open) dlg.showModal();
}

// ---------------------------------------------------------------- mic button + push-to-talk
const noVoiceMessage = () => (state.engine === 'unavailable' ? 'Voice unavailable: press Retry in the red banner, or type below.' : 'Voice needs Chrome/Edge or an OpenAI key here. Type below instead.');

async function pressStart() {
  const e = eng();
  if (!e) return toast(noVoiceMessage(), true);
  if (state.seq) state.seq.interrupted = true;
  stopSpeaking();
  if (e.isStalled) {
    // Browser speech gave up restarting: one tap starts it again.
    state.press = null;
    await e.startContinuous(recLang()).catch(micError);
    return renderMicState();
  }
  state.press = { at: performance.now(), wasContinuous: e.mode === 'continuous' };
  if (!state.press.wasContinuous) state.press.started = e.pttStart(recLang()).catch((err) => micError(err));
  renderMicState();
}
async function pressEnd() {
  const p = state.press;
  state.press = null;
  const e = eng();
  if (!p || !e) return;
  const held = performance.now() - p.at;
  if (p.wasContinuous) {
    if (held < 450) stopListening();
    return;
  }
  await p.started;
  if (held < 300) {
    e.pttCancel();
    await startListening(); // a tap toggles continuous listening
  } else e.pttEnd();
  renderMicState();
}

// ---------------------------------------------------------------- wiring
function wire() {
  $('#queue').addEventListener('click', (e) => {
    const btn = e.target.closest('.queue-item');
    if (btn && queueMenu.suppressClick) { queueMenu.suppressClick = false; return; } // the end of a long-press
    if (btn) openPatient(btn.dataset.id).catch(showError);
  });
  // Remove a patient: right-click on a laptop, long-press on a phone.
  $('#queue').addEventListener('contextmenu', (e) => {
    const btn = e.target.closest('.queue-item');
    if (!btn) return;
    e.preventDefault();
    openQueueMenu(btn.dataset.id, e.clientX, e.clientY);
  });
  $('#queue').addEventListener('pointerdown', (e) => {
    const btn = e.target.closest('.queue-item');
    if (!btn || e.pointerType === 'mouse') return;
    const start = { x: e.clientX, y: e.clientY };
    const cancel = () => { clearTimeout(timer); btn.removeEventListener('pointermove', move); };
    const move = (m) => { if (Math.hypot(m.clientX - start.x, m.clientY - start.y) > 10) cancel(); };
    const timer = setTimeout(() => {
      cancel();
      queueMenu.suppressClick = true;
      navigator.vibrate?.(15);
      openQueueMenu(btn.dataset.id, start.x, start.y);
    }, 550);
    btn.addEventListener('pointermove', move);
    // Some phones send no click after a long-press: never let the flag swallow the next real tap.
    btn.addEventListener('pointerup', () => { cancel(); if (queueMenu.suppressClick) setTimeout(() => { queueMenu.suppressClick = false; }, 400); }, { once: true });
    btn.addEventListener('pointercancel', cancel, { once: true });
  });
  $('#btn-next').addEventListener('click', () => {
    const id = $('#btn-next').dataset.id;
    if (id) return openPatient(id).catch(showError);
    if (state.home && !state.home.hero) return $('#btn-new-patient').click();
    return openNext().catch(showError);
  });
  $('#btn-home').addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // let a new-tab click through
    e.preventDefault();
    goHome();
  });
  $('#btn-rail-next').addEventListener('click', () => aglaPatient().catch(showError));
  $('#btn-voice-retry').addEventListener('click', () => retryVoice().catch(showError));
  $('#btn-lab-photo').addEventListener('click', () => {
    if (state.health?.keys.OPENAI_API_KEY !== 'set') return toast('OpenAI key not set: reading report photos needs the key. Type the values in Vitals instead.', true);
    $('#lab-photo-input').click();
  });
  $('#lab-photo-input').addEventListener('change', (e) => {
    readLabPhoto(e.target.files[0]);
    e.target.value = '';
  });
  $('#btn-lab-save').addEventListener('click', () => saveLabValues());
  $('#btn-lab-cancel').addEventListener('click', () => $('#lab-dialog').close());
  $('#btn-lab-close').addEventListener('click', () => $('#lab-dialog').close());
  $('#card').addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-pregnancy]');
    if (!sel || !state.patient) return;
    const [status, tri] = sel.value.split('-');
    const r = await api.pregnancy(state.patient.id, { status, trimester: tri ? Number(tri) : null }).catch(showError);
    if (!r) return;
    state.card = r.card;
    if (r.visit) applyVisit(r.visit);
    renderAll();
    const red = (r.visit?.flags || []).filter((f) => f.code === 'pregnancy' && f.severity === 'red');
    if (red.length) say(red.map((f) => f.spoken).filter(Boolean).join(' '));
  });
  $('#barge-in').addEventListener('change', (e) => {
    state.bargeIn = e.target.checked;
    localStorage.setItem('sanvaad.bargeIn', state.bargeIn ? 'on' : 'off');
  });
  $('#vocab-add').addEventListener('click', async () => {
    const term = $('#vocab-term').value.trim();
    if (!term) return;
    try {
      state.vocabulary = (await api.addVocabulary({ term, generic: $('#vocab-generic').value, brand: $('#vocab-brand').checked })).items;
      $('#vocab-term').value = '';
      renderVocabulary();
    } catch (err) {
      toast(err.message, true);
    }
  });
  $('#vocab-list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-vocab-del]');
    if (!b) return;
    state.vocabulary = (await api.deleteVocabulary(b.dataset.vocabDel)).items;
    renderVocabulary();
  });
  $('#btn-replay').addEventListener('click', () => state.lastSaid && say(state.lastSaid.text, { lang: state.lastSaid.lang }));
  // Sample-visit buttons are taps too: unlock audio for the patient explanation that follows.
  document.addEventListener('click', (e) => e.target.closest('[data-play]') && unlockAudio(), { capture: true });
  $('#btn-day-summary').addEventListener('click', () => showDaySummary().catch(showError));
  $('#btn-day-close').addEventListener('click', () => $('#day-dialog').close());
  $('#btn-day-speak').addEventListener('click', () => lastDay && say(lastDay.speech));
  $('#print-dialog').addEventListener('close', () => {
    if (state.confirm.open && !$('#confirm-dialog').open) $('#confirm-dialog').showModal();
  });
  $('#btn-patient-close').addEventListener('click', () => closePatientView());
  $('#patient-dialog').addEventListener('close', () => {
    if ($('#patient-frame').src !== 'about:blank') closePatientView();
  });
  $('#btn-print-close').addEventListener('click', () => $('#print-dialog').close());
  $('#btn-print-now').addEventListener('click', () => $('#print-frame').contentWindow?.print());
  $('#print-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-print-tab]');
    if (b) openPrint(b.dataset.printTab);
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-play]');
    if (b) playSample(b.dataset.play).catch(showError);
  });
  $('#btn-play-sample').addEventListener('click', () => state.patient && playSample(state.patient.id).catch(showError));
  $('#btn-demo-stop').addEventListener('click', () => demo.stop());
  $('#template-select').addEventListener('change', (e) => {
    const trigger = e.target.value;
    e.target.value = '';
    if (trigger) state.chain = state.chain.then(() => handleText(`${trigger} lagao`, 'doctor', null, 'button')).catch(showError);
  });
  $('#btn-continue').addEventListener('click', async () => {
    const v = await askForm({
      title: 'Continue regular medicines',
      intro: 'Or say: “Pichli dawai continue karo, teen mahine”.',
      submit: 'Continue',
      fields: [{ name: 'days', label: 'For how many days?', type: 'number', min: 1, max: 365, value: '90', required: true, full: true }],
      validate: (x) => (!(Number(x.days) >= 1 && Number(x.days) <= 365) ? ['days', 'Enter 1 to 365 days.'] : null),
    });
    if (!v) return;
    const days = Number(v.days);
    state.chain = state.chain.then(() => handleText(`Pichli dawai continue karo, ${Number(days)} din`, 'doctor', null, 'button')).catch(showError);
  });
  // "Continue these" on the health card: the same as More → Continue regular medicines.
  $('#card').addEventListener('click', (e) => {
    if (e.target.closest('[data-continue-meds]') && state.visit?.status !== 'approved') $('#btn-continue').click();
  });
  $('#btn-new-patient').disabled = false;
  $('#btn-new-patient').addEventListener('click', async () => {
    const v = await askForm({
      title: 'New patient',
      submit: 'Add and open',
      fields: [
        { name: 'name', label: 'Name', required: true, full: true, maxlength: 80, autocomplete: 'off' },
        { name: 'age', label: 'Age (years)', type: 'number', min: 0, max: 120, step: 'any' },
        { name: 'sex', label: 'Sex', type: 'select', options: [['', '–'], ['F', 'Female'], ['M', 'Male'], ['O', 'Other']] },
        { name: 'language', label: 'Language', type: 'select', options: [['mr', 'मराठी Marathi'], ['hi', 'हिंदी Hindi'], ['en', 'English']], value: 'mr' },
        { name: 'phone', label: 'Phone', type: 'tel', placeholder: '+91…', maxlength: 20 },
        { name: 'allergies', label: 'Allergies', hint: 'comma-separated, e.g. Penicillin, Sulfa; leave empty if none', full: true, maxlength: 200 },
      ],
      validate: (x) => (x.age !== '' && (Number(x.age) < 0 || Number(x.age) > 120) ? ['age', 'Age must be between 0 and 120.'] : null),
    });
    if (!v) return;
    createPatient({
      name: v.name.trim(), age: v.age === '' ? null : Number(v.age), sex: v.sex || null, language: v.language, phone: v.phone.trim() || null,
      allergies: v.allergies.split(/[,;]/).map((a) => a.trim()).filter(Boolean),
    }).catch(showError);
  });

  const mic = $('#mic-btn');
  mic.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try {
      mic.setPointerCapture(e.pointerId); // keep receiving pointerup if the finger slides off
    } catch {
      /* synthetic or already-released pointer */
    }
    pressStart();
  });
  mic.addEventListener('pointerup', () => pressEnd());
  mic.addEventListener('pointercancel', () => pressEnd());
  mic.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (eng()?.mode === 'continuous') stopListening();
      else startListening();
    }
  });
  // Hold Space anywhere (outside text fields) for push-to-talk.
  const typing = (t) => t.closest('input, textarea, select, button, [contenteditable]');
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat || typing(e.target) || !state.visit || $('#settings').open) return;
    e.preventDefault();
    pressStart();
  });
  document.addEventListener('keyup', (e) => {
    if (e.code !== 'Space' || !state.press) return;
    e.preventDefault();
    pressEnd();
  });

  $$('.speaker-toggle .seg').forEach((b) => b.addEventListener('click', () => setSpeaker(b.dataset.speaker)));

  $('#transcript-input').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    e.preventDefault();
    const text = e.target.value.trim();
    if (!text) return;
    e.target.value = '';
    state.chain = state.chain.then(() => handleText(text, curSpeaker(), null, 'typed')).catch(showError);
  });

  $('#btn-ask-consent').addEventListener('click', () => askConsent().catch(showError));
  $$('[data-consent]').forEach((b) => b.addEventListener('click', () => handleConsentAnswer(b.dataset.consent, 'tap')));

  // Amend a confirmed prescription (v2, v3...): reason required.
  $('#approved-banner').addEventListener('click', async (e) => {
    if (!e.target.closest('#btn-amend') || !state.visit) return;
    const f = await askForm({
      title: 'Amend this prescription',
      intro: 'A new version is made with your reason. The patient keeps seeing the current version until you confirm the new one.',
      submit: 'Start amending',
      fields: [{ name: 'reason', label: 'Reason (saved with the new version)', type: 'textarea', required: true, full: true, maxlength: 200 }],
      validate: (x) => (x.reason.trim().length < 3 ? ['reason', 'Please give a reason.'] : null),
    });
    if (!f) return;
    try {
      const r = await api.amend(state.visit.id, f.reason.trim());
      applyVisit(r.visit);
      renderAll();
      say(r.say);
    } catch (err) {
      showError(err);
    }
  });
  $('#btn-undo').addEventListener('click', async () => {
    if (!state.visit) return;
    try {
      const r = await api.undo(state.visit.id);
      applyVisit(r.visit);
      renderAll();
      $('#last-change').textContent = r.say;
      $('#last-change').hidden = false;
      say(r.say);
    } catch (err) {
      showError(err);
    }
  });
  $('#btn-approve').addEventListener('click', async () => {
    const card = await openConfirmFromServer().catch(showError);
    if (card) state.lastSpeech = say(card.summary, { indian: true });
  });
  $('#btn-confirm-yes').addEventListener('click', () => answerConfirm('yes', 'button'));
  $('#btn-confirm-back').addEventListener('click', () => answerConfirm('no', 'button'));
  $('#btn-confirm-close').addEventListener('click', () => closeConfirm());
  $('#confirm-dialog').addEventListener('cancel', () => closeConfirm());
  $('#act-print').addEventListener('click', () => runAction('print'));
  $('#act-pdf').addEventListener('click', () => runAction('download_pdf'));
  $('#act-send').addEventListener('click', () => runAction('send'));
  // Automatic speakers: tap a label to flip it; answer "add or current medicine?".
  $('#transcript').addEventListener('click', (e) => {
    const b = e.target.closest('[data-flip]');
    if (b) flipSpeaker(b.dataset.flip);
  });
  $('#ai-suggestions').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sug-accept], [data-sug-dismiss]');
    const row = e.target.closest('[data-sug]');
    if (!b || !row || !state.visit) return;
    try {
      const r = await api.suggestion(state.visit.id, row.dataset.sug, b.hasAttribute('data-sug-accept'));
      applyVisit(r.visit);
      renderAll();
      if (r.alerts?.length) onAlerts(r.alerts);
    } catch (err) {
      showError(err);
    }
  });
  $('#drug-mentions').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-dm]');
    if (!b || !state.visit) return;
    try {
      const r = await api.drugMention(state.visit.id, b.dataset.dm, b.dataset.dmAction);
      applyVisit(r.visit);
      renderAll();
      highlight(r.changed);
    } catch (err) {
      showError(err);
    }
  });
  // "Hand to patient" after confirmation.
  $('#handoff-print').addEventListener('click', () => runAction('print'));
  $('#handoff-pdf').addEventListener('click', () => runAction('download_pdf'));
  $('#handoff-next').addEventListener('click', () => openNext().catch(showError));
  $('#handoff-docs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-print-paper]');
    if (b) openPrint(b.dataset.printPaper);
  });
  $('#handoff-send').addEventListener('click', () => runAction('send').catch(showError));
  $('#handoff-qr').addEventListener('click', () => {
    const box = $('#handoff-qr-box');
    const v = state.visit;
    if (!v) return;
    if (box.dataset.visit !== v.id) {
      box.dataset.visit = v.id;
      box.innerHTML = `<img src="/api/visits/${encodeURIComponent(v.id)}/qr.svg?px=168" width="168" height="168" alt="QR code to the patient's page"><div class="small muted">The patient scans this: their medicines, read aloud in their language, on their own phone.</div>`;
    }
    box.hidden = !box.hidden;
    $('#handoff-qr').setAttribute('aria-expanded', String(!box.hidden));
  });
  // "Medicines from which shop?": the patient names it, the clinic notes it and taps Send.
  $('#shop-form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveShop().catch(showError);
  });
  $('#shop-name').addEventListener('input', showShopPhone);
  $('#shop-change').addEventListener('click', () => {
    state.shopEditing = state.visit?.id || null;
    $('#shop-name').value = state.visit?.pharmacy?.name || '';
    $('#shop-phone').value = '';
    renderShop(state.visit);
    $('#shop-name').focus();
  });
  $('#handoff-explain').addEventListener('click', async () => {
    unlockAudio();
    const pv = await openPatientView();
    if (pv) pv.playAll().catch(() => {});
  });
  // The "More" menu closes after a choice (or a click elsewhere).
  $('#more-menu').addEventListener('click', (e) => {
    if (e.target.closest('button.more-item')) $('#more-menu').open = false;
  });
  $('#template-select').addEventListener('change', () => ($('#more-menu').open = false));
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#more-menu')) $('#more-menu').open = false;
  });
  // Documents: one entry per kind, each asking only what it needs (said by voice works too).
  document.querySelectorAll('[data-doc]').forEach((btn) => btn.addEventListener('click', async () => {
    if (!state.visit) return;
    $('#more-menu').open = false;
    const kind = btn.dataset.doc;
    const today = localToday();
    const fields = kind === 'medical'
      ? [{ name: 'days', label: 'Rest days', type: 'number', min: 1, max: 90, value: '2' }, { name: 'from', label: 'Leave starts on', type: 'date', value: today }]
      : kind === 'fitness' ? [{ name: 'from', label: 'Fit to resume from', type: 'date', value: today }]
        : [{ name: 'specialty', label: 'Refer to (specialty)', placeholder: 'e.g. Orthopaedic', maxlength: 40, full: true }];
    const v = await askForm({
      title: { medical: 'Medical certificate', fitness: 'Fitness certificate', referral: 'Referral letter' }[kind],
      intro: { medical: 'Or say: “3 din ka medical certificate, 10 tareekh se”.', fitness: 'Or say: “Fitness certificate banao”.', referral: 'Or say: “Orthopaedic la referral letter banva”.' }[kind],
      submit: 'Add', fields,
      validate: (x) => (kind === 'referral' && !x.specialty.trim() ? ['specialty', 'Which specialty?'] : kind === 'medical' && !validDays(x.days) ? ['days', 'Rest days: a whole number from 1 to 90.'] : null),
    });
    if (!v) return;
    const text = kind === 'medical' ? `${Number(v.days)} din ka medical certificate banao` : kind === 'fitness' ? 'Fitness certificate banao' : `${v.specialty.trim()} ke liye referral letter banao`;
    state.chain = state.chain.then(async () => {
      await handleText(text, 'doctor', null, 'button');
      renderAll(); // also after approval, where the new paper joins the hand-over list
      // A start date other than today: set it on the document just added (same as Edit).
      if (v.from && v.from !== today) {
        const docs = structuredClone(state.visit.draft.documents);
        const i = docs.findLastIndex((d) => d.kind === (kind === 'medical' ? 'medical_certificate' : 'fitness_certificate'));
        if (i >= 0) {
          docs[i].from = v.from;
          const r = await api.edit(state.visit.id, { op: 'set', field: 'documents', value: docs });
          applyVisit(r.visit);
          renderAll();
        }
      }
    }).catch(showError);
  }));
  $('#read-alerts').checked = state.readAlerts;
  $('#read-alerts').addEventListener('change', (e) => {
    state.readAlerts = e.target.checked;
    localStorage.setItem('sanvaad.readAlerts', state.readAlerts ? 'on' : 'off');
  });
  // The safety pop-up: Change opens the medicine's editor, Override asks for a reason, × closes it.
  $('#safety-pop').addEventListener('click', (e) => {
    if (e.target.closest('[data-pop-close]')) {
      state.alertPop = [];
      renderSafetyPop();
      return;
    }
    alertAction(e);
  });
  $('#auto-speakers').checked = state.auto;
  $('#auto-speakers').addEventListener('change', (e) => {
    state.auto = e.target.checked;
    localStorage.setItem('sanvaad.autoSpeakers', state.auto ? 'on' : 'off');
    if (state.auto && state.speaker === 'patient') setSpeaker('doctor');
    renderAll();
  });

  // Keyboard: Enter / Space on a medicine row or an editable box does what a tap does.
  $('#draft').addEventListener('keydown', (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || !e.target.matches('.med-row[role="button"], [data-edit-box][role="button"]')) return;
    e.preventDefault();
    e.target.click();
  });
  $('#draft').addEventListener('click', (e) => {
    const pd = e.target.closest('[data-print-doc]');
    if (pd) {
      openPrint(pd.dataset.printDoc);
      return;
    }
    if (handleEditClick(e)) return;
    if (alertAction(e)) return;
    const row = e.target.closest('.med-row');
    if (row && state.visit?.status !== 'approved') {
      // Tap a row: select it for voice corrections and open the editor.
      state.focusMedId = row.dataset.medId;
      state.editingMed = state.editingMed === row.dataset.medId ? null : row.dataset.medId;
      state.editOther = {};
      renderDraftView();
      // Opened from the keyboard (Enter on a row): focus moves into the editor, so Tab and Escape work there.
      if (state.editingMed && e.detail === 0) $('#draft [data-f]:not([disabled])')?.focus();
    }
  });
  $('#draft').addEventListener('change', (e) => onEditChange(e).catch(showError));
  $('#draft').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-box-input]:not(textarea), [data-v]')) {
      e.preventDefault();
      saveBox(state.editingBox).catch(showError);
    }
    if (e.key === 'Escape' && (state.editingBox || state.editingMed)) {
      state.editingBox = null;
      state.editingMed = null;
      renderDraftView();
    }
  });

  $('#btn-settings').addEventListener('click', () => openSettings().catch(showError));
  $('#doctor-lang').addEventListener('change', (e) => {
    state.doctorLang = e.target.value;
    localStorage.setItem('sanvaad.doctorLang', state.doctorLang);
    if (state.engine === 'browser' && browser.active && state.speaker === 'doctor') browser.setLang(state.doctorLang);
  });
  $('#btn-reset').addEventListener('click', async () => {
    if (!confirm('Reset all demo data to the original seed? Visits and changes made today will be lost.')) return;
    try {
      await api.reset(); // first: if it is refused (once a minute), nothing on screen changes
    } catch (err) {
      return showError(err);
    }
    demo.stop();
    $('#demo-bar').hidden = true;
    stopListening();
    stopSpeaking();
    clearInterval(state.timerHandle);
    Object.assign(state, { patient: null, card: null, visit: null, focusMedId: null });
    $('#timer-value').textContent = '--:--';
    $('#timer').classList.remove('running');
    $('#card').hidden = true;
    $('#card-empty').hidden = false;
    $('#btn-export').disabled = true;
    renderAll();
    await refreshState();
    await openSettings();
  });
  $('#btn-card-fhir').addEventListener('click', () => $('#btn-export-fhir').click());
  $('#btn-export-fhir').addEventListener('click', () => {
    if (state.visit) window.location.href = `/api/visits/${encodeURIComponent(state.visit.id)}/fhir?download=1`;
  });
  $('#btn-export').addEventListener('click', () => {
    if (state.patient) window.location.href = `/api/patients/${encodeURIComponent(state.patient.id)}/export`;
  });
}

// ---------------------------------------------------------------- patient language
const LANG_NAME = { mr: 'Marathi', hi: 'Hindi', en: 'English' };
function onLanguageChanged(ch) {
  if (state.patient) state.patient.language = ch.to;
  toast(`Patient language: ${LANG_NAME[ch.to]}${ch.by === 'voice' ? ' (set by voice)' : ' (detected from their answer)'}.`);
  if (state.engine === 'browser' && browser.active && state.speaker === 'patient') browser.setLang(recLang());
  renderAll();
}

// ---------------------------------------------------------------- doctor's vocabulary (Settings)
async function loadVocabulary() {
  try {
    state.vocabulary = (await api.vocabulary()).items;
  } catch {
    state.vocabulary = [];
  }
  renderVocabulary();
}
function renderVocabulary() {
  $('#vocab-list').innerHTML = state.vocabulary.length
    ? state.vocabulary.map((v) => `<li><strong>${esc(v.term)}</strong> ${v.own ? '<span class="tag">my medicine</span>' : `= ${esc(v.generic)}`}${v.brand ? ' <span class="tag">brand</span>' : ''} <button type="button" class="btn-link" data-vocab-del="${esc(v.term)}">remove</button></li>`).join('')
    : '<li class="muted">None yet.</li>';
  $('#vocab-generic').innerHTML = state.drugs.map((d) => `<option value="${esc(d.generic)}">${esc(d.generic)}</option>`).join('');
}

// ---------------------------------------------------------------- manual editing (tap)
function fillDrugList() {
  const opts = [];
  for (const d of state.drugs) {
    opts.push(`<option value="${esc(d.generic)}">`);
    for (const b of d.brands) opts.push(`<option value="${esc(b)} (${esc(d.generic)})">`);
  }
  $('#drug-list').innerHTML = opts.join('');
}

/** Apply one manual edit; safety re-runs on the server; show the new readback line. */
async function manualEdit(body) {
  try {
    const r = await api.edit(state.visit.id, body);
    applyVisit(r.visit);
    if (r.focusMedId) state.focusMedId = r.focusMedId;
    renderTranscript();
    renderDraftView();
    if (state.confirm.open) closeConfirm(); // an edit goes back to the draft
    const line = $('#last-change');
    line.hidden = false;
    line.innerHTML = r.readback
      ? `✎ ${esc(r.readback)} <button type="button" class="btn-link" data-replay="${esc(r.readback)}" title="Play this readback">▶</button>`
      : `✎ ${esc(describeChanges(r.changes) || 'Saved')}`;
    return r;
  } catch (err) {
    toast(err.message, true);
    renderDraftView();
    return null;
  }
}

function handleEditClick(e) {
  const t = e.target;
  const rmId = t.closest('[data-remove-id]');
  if (rmId) {
    state.editingMed = null;
    manualEdit({ op: 'med_remove', medId: rmId.dataset.removeId });
    return true;
  }
  if (t.closest('[data-add-med]')) {
    state.editingMed = 'new';
    state.editOther = {};
    renderDraftView();
    $('#draft [data-edit-med="new"] [data-f="name"]')?.focus();
    return true;
  }
  if (t.closest('[data-edit-done]')) {
    state.editingMed = null;
    state.editOther = {};
    renderDraftView();
    return true;
  }
  if (t.closest('.med-edit')) return true; // clicks inside the editor
  const save = t.closest('[data-box-save]');
  if (save) {
    saveBox(save.dataset.boxSave).catch(showError);
    return true;
  }
  if (t.closest('[data-box-cancel]')) {
    state.editingBox = null;
    renderDraftView();
    return true;
  }
  const replay = t.closest('[data-replay]');
  if (replay) {
    say(replay.dataset.replay);
    return true;
  }
  const addBox = t.closest('[data-add-box]');
  if (addBox && state.visit?.status !== 'approved') {
    state.editingBox = addBox.dataset.addBox;
    renderDraftView();
    $(`#draft [data-edit-box="${state.editingBox}"] input, #draft [data-edit-box="${state.editingBox}"] textarea`)?.focus();
    return true;
  }
  const editDoc = t.closest('[data-edit-doc], [data-remove-doc]');
  if (editDoc && state.visit?.status !== 'approved') {
    editDocument(editDoc.dataset.editDoc ?? editDoc.dataset.removeDoc, editDoc.hasAttribute('data-remove-doc'));
    return true;
  }
  const boxEl = t.closest('[data-edit-box]');
  if (boxEl && !t.closest('button, a') && state.visit?.status !== 'approved') {
    if (state.editingBox === boxEl.dataset.editBox) return true; // typing inside it
    state.editingBox = boxEl.dataset.editBox;
    renderDraftView();
    $(`#draft [data-edit-box="${state.editingBox}"] input, #draft [data-edit-box="${state.editingBox}"] textarea`)?.focus();
    return true;
  }
  return false;
}

async function onEditChange(e) {
  const el = e.target.closest('[data-f]');
  const row = e.target.closest('[data-edit-med]');
  if (!el || !row) return;
  const id = row.dataset.editMed;
  const f = el.dataset.f;
  const val = el.value;
  if (id === 'new') {
    if (f !== 'name' || !val.trim()) return;
    const r = await manualEdit({ op: 'med_add', fields: { name: val.trim() } });
    const added = r?.changes.find((c) => c.kind === 'added');
    if (added) state.editingMed = added.medId;
    renderDraftView();
    return;
  }
  const up = (fields) => manualEdit({ op: 'med_update', medId: id, fields });
  if (f === 'name' && val.trim()) return up({ name: val.trim() });
  if (f === 'brand') return up({ brand: val.trim() });
  if (f === 'strength') {
    if (val === 'other') {
      state.editOther = { ...state.editOther, strength: true };
      return renderDraftView();
    }
    state.editOther = { ...state.editOther, strength: false };
    if (!val) return up({ strengthValue: null });
    const [v, unit, per] = val.split('|');
    return up({ strengthValue: Number(v), strengthUnit: unit, perMl: per ? Number(per) : null });
  }
  if (f === 'strengthOther' || f === 'strengthUnit') {
    const box = row.querySelector('[data-f="strengthOther"]');
    const unit = row.querySelector('[data-f="strengthUnit"]')?.value;
    if (box?.value) return up({ strengthValue: Number(box.value), strengthUnit: unit, perMl: null });
    return;
  }
  if (f === 'doseMl') return up({ doseValue: val === '' ? null : Number(val), doseUnit: 'ml' });
  if (f === 'doseCount') return up({ doseValue: Number(val), doseUnit: 'tablet' });
  if (f === 'frequency') return up({ frequency: val || null });
  if (f === 'duration') {
    if (val === 'other') {
      state.editOther = { ...state.editOther, duration: true };
      return renderDraftView();
    }
    state.editOther = { ...state.editOther, duration: false };
    return up({ durationDays: val ? Number(val) : null });
  }
  if (f === 'durationOther' && val) return up({ durationDays: Number(val) });
  if (f === 'food') return up({ food: val || null });
}

async function saveBox(name) {
  if (!name) return;
  const el = $(`#draft [data-edit-box="${name}"]`);
  let value;
  if (name === 'vitals') {
    value = {};
    el.querySelectorAll('[data-v]').forEach((i) => {
      if (i.value.trim()) value[i.dataset.v] = i.value.trim();
    });
  } else value = el.querySelector('[data-box-input]')?.value ?? '';
  state.editingBox = null;
  await manualEdit({ op: 'set', field: name, value });
}

// ---------------------------------------------------------------- lab report photo
async function readLabPhoto(file) {
  if (!state.visit || !file) return;
  if (state.health?.keys.OPENAI_API_KEY !== 'set') return toast('OpenAI key not set: reading report photos needs the key. Type the values in Vitals instead.', true);
  $('#lab-body').innerHTML = '<p class="muted">⏳ Reading the report… (the photo is not stored)</p>';
  $('#lab-dialog').showModal();
  try {
    const res = await fetch(`/api/visits/${state.visit.id}/lab-photo`, { method: 'POST', headers: { 'Content-Type': file.type || 'image/jpeg' }, body: file });
    const r = await res.json();
    if (!res.ok) throw new Error(r.error || 'could not read the photo');
    if (!r.values.length) {
      $('#lab-body').innerHTML = `<p>${r.isLabReport ? 'No BP, sugar, HbA1c, TSH or lipid values could be read clearly.' : 'This does not look like a lab report.'}</p>`;
      return;
    }
    $('#lab-body').innerHTML = `<p class="small" style="color:var(--amber)"><strong>From report photo, check values</strong> against the paper before saving. Untick anything wrong.${r.reportDate ? ` Report date: ${esc(fmtDate(r.reportDate))}.` : ''}</p>
      <table class="log"><thead><tr><th></th><th>Value</th><th>As printed</th><th></th></tr></thead><tbody>
      ${r.values.map((v, i) => `<tr><td><input type="checkbox" data-lab-i="${i}" checked></td><td><strong>${esc(v.label)}</strong></td><td class="muted small">${esc(v.printedAs)}</td>
        <td><input type="text" data-lab-v="${i}" value="${esc(v.value)}" style="width:6rem"> ${esc(v.unit)}</td></tr>`).join('')}
      </tbody></table>${r.rejected.length ? `<p class="small muted">Not used (unclear or implausible): ${esc(r.rejected.join('; '))}</p>` : ''}`;
    state.labValues = r.values;
  } catch (err) {
    $('#lab-body').innerHTML = `<p style="color:var(--red)">${esc(err.message)}</p>`;
  }
}

async function saveLabValues() {
  const vals = (state.labValues || [])
    .map((v, i) => ({ ...v, value: $(`[data-lab-v="${i}"]`)?.value, keep: $(`[data-lab-i="${i}"]`)?.checked }))
    .filter((v) => v.keep);
  $('#lab-dialog').close();
  if (!vals.length) return;
  try {
    const r = await api.labValues(state.visit.id, { values: vals });
    applyVisit(r.visit);
    renderTranscript();
    renderDraftView();
    toast(`Saved from report photo: ${r.saved.map((v) => v.label).join(', ')}.`);
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------------------------------------------------------------- end-of-day summary
const secs = (ms) => (ms == null ? '–' : ms >= 60000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${Math.round(ms / 1000)} s`);
let lastDay = null;
function openDaySummary(d) {
  lastDay = d;
  const s = d.summary;
  const tile = (n, label, tone = '') => `<div class="day-tile ${tone}"><div class="day-n">${esc(n)}</div><div class="day-l">${esc(label)}</div></div>`;
  $('#day-body').innerHTML = `
    <div class="muted small">${esc(fmtDate(s.date))}</div>
    <div class="day-grid">
      ${tile(s.seen, 'patients seen')}
      ${tile(secs(s.avgRxMs), 'average prescription time')}
      ${tile(s.timeSaved ? `~${s.timeSaved.savedMinutes} min` : '–', 'saved today (estimate)', s.timeSaved?.savedMinutes ? 'green' : '')}
      ${tile(s.allergiesCaught, 'allergies caught', s.allergiesCaught ? 'red' : '')}
      ${tile(s.safetyWarnings, 'safety warnings', s.safetyWarnings ? 'amber' : '')}
      ${tile(s.certificates, 'certificates')}
      ${tile(s.referrals, 'referrals')}
      ${tile(s.labOrders, 'lab orders')}
      ${tile(s.toPharmacy, 'prescriptions sent to a shop')}
      ${tile(s.voiceNotes.patients ? `${s.voiceNotes.patients}/${s.seen}` : '0', `patients played their voice note (${s.voiceNotes.plays} plays)`)}
      ${tile(s.followUps.due ? `${s.followUps.onTime}/${s.followUps.due}` : '–', 'follow-ups returned on time')}
    </div>
    ${s.fastest ? `<p class="small">Fastest visit: <strong>${esc(s.fastest.patient)}</strong> in ${esc(secs(s.fastest.ms))} (Rx timer).</p>` : ''}
    ${s.timeSaved ? `<p class="small muted">Time saved is an <strong>estimate</strong>: it assumes a handwritten prescription takes about ${esc(Math.round(s.timeSaved.assumedSecPerRx / 60))} minutes and compares each visit's Rx timer (patient opened → confirmed) against that; a slower visit counts as zero, never negative.</p>` : ''}
    <p class="small">Patient questions: ${esc(s.questions.answered)} answered from the prescription, ${esc(s.questions.toDoctor)} sent to the doctor${s.questions.answeredByDoctor ? `, ${esc(s.questions.answeredByDoctor)} answered by you` : ''}</p>
    ${s.questions.unanswered?.length ? `<h3>Questions waiting for your answer</h3><ul class="day-due">${s.questions.unanswered.map((q) => `<li><strong>${esc(q.patient)}</strong>: “${esc(q.text)}”${q.en && q.en !== q.text ? ` <span class="tag">${esc(q.en)}</span>` : ''}</li>`).join('')}</ul>` : ''}
    <h3>Overdue and due this week</h3>
    ${s.due.length ? `<ul class="day-due">${s.due.map((x) => `<li class="${x.status === 'overdue' ? 'od' : ''}"><strong>${esc(x.patient)}</strong>: ${esc(x.text)} <span class="tag">${esc(x.status)} · ${esc(fmtDate(x.due))}</span></li>`).join('')}</ul>` : '<p class="muted small">Nothing overdue.</p>'}
    ${s.visits.length ? `<h3>Visits</h3><table class="log"><thead><tr><th>Patient</th><th>Rx time</th><th>Medicines from</th></tr></thead><tbody>${s.visits.map((v) => `<tr><td>${esc(v.patient)}</td><td>${esc(secs(v.ms))}</td><td>${esc(v.pharmacy || '–')}</td></tr>`).join('')}</tbody></table>` : ''}
    <p class="day-speech">🔊 ${esc(d.speech)}</p>`;
  const dlg = $('#day-dialog');
  if (!dlg.open) dlg.showModal();
}

async function showDaySummary({ speak: doSpeak = true } = {}) {
  const d = await api.daySummary();
  openDaySummary(d);
  if (doSpeak) await say(d.speech);
  return d;
}

// ---------------------------------------------------------------- final confirmation card
function openConfirm(card, pendingAction = null) {
  state.confirm = { open: true, card, pendingAction, confirmed: Boolean(card.confirmedAt) };
  renderConfirm();
  const dlg = $('#confirm-dialog');
  if (!dlg.open) dlg.showModal();
}

async function openConfirmFromServer(pendingAction = null) {
  if (!state.visit) return null;
  const { card } = await api.confirmCard(state.visit.id);
  openConfirm(card, pendingAction);
  return card;
}

function closeConfirm() {
  const wasConfirmed = state.confirm.confirmed;
  state.confirm = { open: false, card: null, pendingAction: null, confirmed: false };
  if ($('#confirm-dialog').open) $('#confirm-dialog').close();
  // Approved: the next step (hand to the patient) is what the doctor needs to see.
  if (wasConfirmed && !$('#handoff').hidden) $('#handoff').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function renderConfirm() {
  const { card, confirmed } = state.confirm;
  if (!card) return;
  const sexAge = [card.patient.age != null ? `${card.patient.age} y` : '', card.patient.sex || ''].filter(Boolean).join(' ');
  $('#confirm-card').innerHTML = `
    <div class="cc-patient">${esc(card.patient.name)} <span class="muted small">${esc(sexAge)}</span></div>
    <div class="cc-allergy ${card.allergies.length ? '' : 'none'}">${card.allergies.length ? `ALLERGIES: ${esc(card.allergies.join(', '))}` : 'No known allergies'}</div>
    ${card.medicines.length ? `<table class="cc-meds"><thead><tr><th>Medicine</th><th>When</th><th>Days</th><th>Food</th></tr></thead><tbody>
      ${card.medicines.map((m) => `<tr><td><strong>${esc(m.name)}</strong>${m.dose ? ` · ${esc(m.dose)}` : ''}</td><td>${esc(m.frequency || '?')}<div class="muted small">${esc(m.when || '')}</div></td><td>${m.days != null ? esc(m.days) : /SOS/i.test(m.frequency || '') ? 'as needed' : '?'}</td><td>${esc(m.food || '—')}</td></tr>`).join('')}
    </tbody></table>` : state.visit?.draft.documents.length ? '' : '<div class="cc-row muted">No medicines.</div>'}
    ${(state.visit?.draft.documents || []).length ? `<div class="cc-row"><span class="cc-k">Documents</span>${esc(visitPapers(state.visit).filter((p) => p.key !== 'rx' && p.key !== 'lab').map((p) => `${p.label}${p.detail ? `, ${p.detail}` : ''}`).join(' · '))}</div>` : ''}
    ${card.tests.length ? `<div class="cc-row"><span class="cc-k">Tests</span>${esc(card.tests.join(', '))}</div>` : ''}
    ${card.advice.length ? `<div class="cc-row"><span class="cc-k">Advice</span>${esc(card.advice.join(' · '))}</div>` : ''}
    ${card.followUp || card.medicines.length ? `<div class="cc-row"><span class="cc-k">Follow-up</span>${card.followUp ? esc(fmtDate(card.followUp)) : '—'}</div>` : ''}
    ${card.overridden.map((o) => `<div class="cc-override">Overridden: ${esc(o.message)} <em>Reason: ${esc(o.reason)}</em></div>`).join('')}
    ${card.blocking.map((b) => `<div class="cc-block">● ${esc(b.message)}</div>`).join('')}`;
  $('#confirm-say').textContent = confirmed ? 'Confirmed ✓' : card.summary;
  $('#confirm-buttons').hidden = confirmed;
  $('#btn-confirm-yes').disabled = !card.canConfirm;
  $('#btn-confirm-yes').title = card.canConfirm ? '' : 'Resolve the red / yellow items first';
  $('#confirm-actions').hidden = !confirmed;
  // QR code to the patient's own page: they scan it with their phone before leaving.
  const qr = $('#confirm-qr');
  qr.hidden = !confirmed;
  if (confirmed && qr.dataset.visit !== state.visit.id) {
    qr.dataset.visit = state.visit.id;
    qr.innerHTML = `<img src="/api/visits/${encodeURIComponent(state.visit.id)}/qr.svg?px=168" width="168" height="168" alt="QR code to the patient's page">
      <div><strong>Patient scans this</strong><div class="small muted">Their medicines, read aloud in their language, on their own phone.</div><div class="small qr-link" id="confirm-qr-link"></div></div>`;
  }
  // A certificate-only visit has nothing to send as a prescription: just print its papers.
  const rx = hasRx(state.visit);
  const first = state.visit ? visitPapers(state.visit)[0] : null;
  $('#act-pdf').hidden = !rx;
  $('#act-send').hidden = !rx;
  $('#confirm-family').hidden = !rx;
  if (!rx) qr.hidden = true;
  $('#act-print').textContent = rx || !first ? 'Print' : `Print ${first.label.toLowerCase()}`;
  $('#confirm-title').textContent = confirmed ? (rx ? 'Print, PDF or WhatsApp' : 'Print') : 'Read back and confirm';
}

/** Answer the open card by voice/typing/tap. Returns { spoken } if handled, or null if it was an edit. */
async function answerConfirm(text, source, timing = null) {
  try {
    const r = await api.confirm(state.visit.id, { text, source });
    if (r.cancelled) {
      closeConfirm();
      return { spoken: say(r.say, { timing, indian: true }) };
    }
    applyVisit(r.visit);
    if (r.approval?.card) state.card = r.approval.card;
    state.confirm.card = r.card;
    state.confirm.confirmed = true;
    renderAll();
    renderConfirm();
    loadFamilyLinks();
    const pending = state.confirm.pendingAction;
    state.confirm.pendingAction = null;
    const spoken = say(r.say, { timing, indian: true });
    if (pending) spoken.then(() => runAction(pending));
    return { spoken };
  } catch (err) {
    if (err.status === 409) {
      const card = err.data?.card;
      if (card) {
        state.confirm.card = card;
        renderConfirm();
      }
      return { spoken: say(err.data?.say || 'Pehle screen dekhiye.', { timing }) };
    }
    if (err.status === 422) {
      // Not a yes/no: it is an edit. Close the card and treat the line as dictation.
      closeConfirm();
      toast('Back to the draft.');
      return null;
    }
    showError(err);
    return { spoken: Promise.resolve() };
  }
}

async function loadFamilyLinks() {
  try {
    const sh = await api.share(state.visit.id);
    state.share = sh;
    if ($('#confirm-qr-link')) $('#confirm-qr-link').innerHTML = `<a href="${esc(sh.link)}" target="_blank" rel="noopener">${esc(sh.link)}</a>`;
    $('#confirm-family').innerHTML = sh.links.length
      ? `WhatsApp: ${sh.links.map((l) => `<a class="wa-chip" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.name.split(' ')[0])}${l.relation !== 'patient' ? ` (${esc(l.relation)})` : ''}</a>`).join(' ')}`
      : '<span class="muted">No phone number on record.</span>';
  } catch {
    $('#confirm-family').textContent = '';
  }
}

// ---------------------------------------------------------------- medicines from which shop?
/** Known shop names for typing the one the patient says (A to Z, never ranked). */
async function loadShopNames() {
  if (state.shopNames) return state.shopNames;
  try {
    state.shopNames = (await api.pharmacies()).pharmacies.map((p) => p.name);
  } catch {
    state.shopNames = [];
  }
  $('#shop-list').innerHTML = state.shopNames.map((n) => `<option value="${esc(n)}"></option>`).join('');
  return state.shopNames;
}
/** The number field only when the name is not a shop the clinic knows. */
function showShopPhone() {
  const name = $('#shop-name').value.trim().toLowerCase();
  const known = (state.shopNames || []).some((n) => n.toLowerCase() === name);
  $('#shop-phone').hidden = !name || known;
}
function renderShop(v) {
  const box = $('#handoff-shop');
  box.hidden = !v?.draft.medicines.length;
  if (box.hidden) return;
  loadShopNames();
  if (box.dataset.visit !== v.id) {
    // Another visit: start with empty fields.
    box.dataset.visit = v.id;
    $('#shop-name').value = '';
    $('#shop-phone').value = '';
    $('#shop-phone').hidden = true;
  }
  const shop = v.pharmacy;
  const editing = state.shopEditing === v.id;
  $('#shop-form').hidden = Boolean(shop) && !editing;
  $('#shop-done').hidden = !shop || editing;
  if (shop) {
    // The visit's copy has no PDF link (it needs this server's public address): fetch the full message once.
    const key = `${v.id}|${shop.at}|${v.confirmedAt}`;
    const full = state.shopMsg?.key === key ? state.shopMsg.pharmacy : null;
    if (!full && state.shopMsgLoading !== key) {
      state.shopMsgLoading = key;
      api.getPharmacy(v.id).then((r) => {
        state.shopMsg = { key, pharmacy: r.pharmacy };
        if (state.visit?.id === v.id) renderShop(state.visit);
      }).catch(() => {}).finally(() => { if (state.shopMsgLoading === key) state.shopMsgLoading = null; });
    }
    const msg = (full || shop).wa;
    $('#shop-label').textContent = shop.name;
    $('#shop-send').href = msg.url;
    $('#shop-send').textContent = `Send prescription to ${shop.name}${shop.phone ? '' : ' (pick the chat)'}`;
    $('#shop-send').title = msg.text;
  }
}
async function saveShop() {
  const v = state.visit;
  const name = $('#shop-name').value.trim();
  if (!v || !name) {
    $('#shop-name').focus();
    return null;
  }
  const phone = $('#shop-phone').hidden ? '' : $('#shop-phone').value.trim();
  const r = await api.setPharmacy(v.id, { name, ...(phone ? { phone } : {}) });
  state.shopEditing = null;
  state.share = null; // the patient's WhatsApp message now says where the medicines are kept ready
  state.visit = { ...state.visit, pharmacy: r.pharmacy };
  state.shopMsg = { key: `${v.id}|${r.pharmacy.at}|${state.visit.confirmedAt}`, pharmacy: r.pharmacy }; // carries the PDF link
  renderShop(state.visit);
  toast(`Noted: ${r.pharmacy.name}. Tap Send to give the shop the prescription.`);
  return r.pharmacy;
}

/** After confirmation: print, PDF or WhatsApp (voice or tap). */
async function runAction(name) {
  const v = state.visit;
  if (!v?.confirmedAt) return openConfirmFromServer(name);
  if (name === 'print') return openPrint('rx');
  if (name === 'download_pdf') return downloadPdf();
  if (name === 'send') return sendWhatsApp();
}

function downloadPdf() {
  const v = state.visit;
  const a = document.createElement('a');
  a.href = `/print/visit/${v.id}/rx.pdf`;
  a.download = state.share?.pdf?.filename || '';
  document.body.append(a);
  a.click();
  a.remove();
  toast('PDF downloaded.');
}

/** navigator.share with the PDF where supported (phones, Safari, Chrome); else the wa.me link. */
async function sendWhatsApp() {
  const sh = state.share || (state.share = await api.share(state.visit.id));
  if (!sh.links.length) return toast('No phone number on record for this patient.', true);
  try {
    if (navigator.canShare) {
      const blob = await (await fetch(sh.pdf.url)).blob();
      const file = new File([blob], sh.pdf.filename, { type: 'application/pdf' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], text: sh.message, title: 'Prescription' });
        toast('Shared with the PDF attached.');
        return;
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') return; // the doctor closed the share sheet
    // NotAllowedError (no tap, e.g. voice) or unsupported: fall back to the link.
  }
  const w = window.open(sh.links[0].url, '_blank', 'noopener');
  if (!w) toast('Tap “Send on WhatsApp” to open WhatsApp (the browser blocked the pop-up).');
}

// ---------------------------------------------------------------- print preview
const PRINTABLE = new Set(['medical_certificate', 'fitness_certificate', 'referral']);
/** A visit hands over papers, not always a prescription: the prescription only if it has something on it,
 *  then each certificate / referral letter, then the lab order. */
function hasRx(v) {
  const d = v?.draft;
  return Boolean(d && (d.medicines.length || d.advice.length || d.followUp));
}
function visitPapers(v) {
  const d = v.draft;
  const papers = [];
  if (hasRx(v)) papers.push({ key: 'rx', label: 'Prescription', detail: d.medicines.length ? `${d.medicines.length} medicine${d.medicines.length === 1 ? '' : 's'}` : '' });
  d.documents.forEach((doc, i) => {
    if (!PRINTABLE.has(doc.kind)) return;
    const detail = doc.kind === 'referral' ? (doc.specialty ? `to ${doc.specialty}` : '') : doc.days ? `${doc.days} day${doc.days === 1 ? '' : 's'}` : '';
    papers.push({ key: String(i), label: DOC_NAME[doc.kind], detail });
  });
  if (d.tests.length) papers.push({ key: 'lab', label: DOC_NAME.lab_order, detail: d.tests.join(', ') });
  return papers;
}
const DOC_NAME = { rx: 'Prescription', medical_certificate: 'Medical certificate', fitness_certificate: 'Fitness certificate', referral: 'Referral letter', lab_order: 'Lab order' };

/** Open the A4 preview: 'rx' or a document index. */
function openPrint(which = 'rx') {
  const v = state.visit;
  if (!v) return;
  if (!v.confirmedAt) {
    openConfirmFromServer('print');
    return;
  }
  const url = (k) => (k === 'rx' ? `/print/visit/${v.id}/rx` : k === 'lab' ? `/print/visit/${v.id}/lab` : `/print/visit/${v.id}/doc/${k}`);
  const tabs = visitPapers(v).map((p) => ({ key: p.key, label: p.label, url: url(p.key) }));
  if (hasRx(v)) tabs.push({ key: 'pdf', label: 'PDF', url: `/print/visit/${v.id}/rx.pdf?inline=1` });
  if (!tabs.length) return toast('Nothing to print yet.', true);
  const current = tabs.find((t) => t.key === String(which)) || tabs[0];
  $('#print-tabs').innerHTML = tabs.map((t) => `<button type="button" class="seg ${t === current ? 'active' : ''}" data-print-tab="${esc(t.key)}">${esc(t.label)}</button>`).join('');
  const frame = $('#print-frame');
  // On a phone the A4 page is shrunk to the frame's width (it was cut off on the right); printing is unaffected.
  frame.onload = () => {
    try {
      const doc = frame.contentDocument;
      if (doc?.documentElement && frame.clientWidth < 820 && !/\.pdf/.test(current.url)) doc.documentElement.style.zoom = String(Math.max(0.3, (frame.clientWidth - 8) / 820));
    } catch { /* not same-origin: leave it */ }
  };
  frame.src = current.url;
  const dlg = $('#print-dialog');
  if (!dlg.open) dlg.showModal();
}

// ---------------------------------------------------------------- patient view (explanation, questions)
/** Open the patient view in a dialog. Resolves with the embedded page's API once loaded. */
function openPatientView() {
  const v = state.visit;
  if (!v) return Promise.resolve(null);
  stopListening(); // the patient view may use the microphone for questions
  stopSpeaking();
  const url = `/p/${v.id}?embed=1${new URLSearchParams(location.search).get('mute') === '1' ? '&mute=1' : ''}`;
  $('#patient-open-tab').href = `/p/${v.id}`;
  const frame = $('#patient-frame');
  const loaded = new Promise((resolve) => {
    frame.onload = async () => {
      const api2 = frame.contentWindow?.sanvaadPatient;
      if (api2) await api2.ready.catch(() => {});
      resolve(api2 || null);
    };
  });
  frame.src = url;
  const dlg = $('#patient-dialog');
  if (!dlg.open) dlg.showModal();
  return loaded;
}

async function closePatientView() {
  const frame = $('#patient-frame');
  try {
    frame.contentWindow?.sanvaadPatient && frame.contentWindow.document.querySelectorAll('audio').forEach((a) => a.pause());
  } catch {
    /* ignore */
  }
  frame.src = 'about:blank';
  $('#patient-dialog').close();
  if (state.visit) {
    const r = await api.getVisit(state.visit.id).catch(() => null);
    if (r) {
      applyVisit(r.visit);
      renderDraftView();
    }
  }
}

// ---------------------------------------------------------------- sample visits
const isLastToken = (id) => {
  const samples = state.queue.filter((q) => q.hasDemo);
  return samples.length > 0 && samples.at(-1).id === id;
};
const demo = createDemoPlayer({
  input: () => $('#transcript-input'),
  // Sample visits speak every line in its speaker's voice (recording → OpenAI → browser voice).
  speakLine: (text, role, hint, patient) => speakLine(text, { role, patient: patient || state.patient, hint, ttsProvider: state.health?.providers.tts }),
  stopLine: () => stopPatientVoice(),
  setSpeaker,
  isAuto: () => state.auto,
  // Automatic speakers: the sample sends lines unlabelled, exactly like the microphone does.
  approve: async () => {
    await state.chain; // every line said so far is in the draft
    const card = await openConfirmFromServer();
    if (card) await say(card.summary, { indian: true });
  },
  confirmYes: async () => {
    const r = await answerConfirm('yes', 'button');
    await r?.spoken;
    if (!state.visit?.confirmedAt) throw new Error('the prescription could not be confirmed (see the card)');
  },
  submit: (text, speaker) => {
    const p = state.chain.then(() => handleText(text, state.auto ? 'auto' : speaker, null, 'sample'));
    state.chain = p.catch(() => {});
    return p;
  },
  openPatient,
  closePatient: async () => closePatient(),
  askConsentAloud: async () => {
    const v = state.visit;
    $('#consent-status').textContent = '';
    await say(v.consentPrompt.text, { lang: v.consentPrompt.speechLang, indian: true });
  },
  answerConsent: async (answer) => {
    const g = state.visit.consentPrompt.giver;
    $('#consent-status').textContent = `${g.relation === 'self' ? state.patient.name : `${g.name} (${g.relation})`}: “${answer}”`;
    await sleep(700);
    await handleConsentAnswer(answer, 'voice');
  },
  narrate: (text, { done = false, error = false } = {}) => {
    $('#demo-bar').hidden = false;
    $('#demo-bar').className = `demo-bar ${done ? 'done' : ''} ${error ? 'error' : ''}`;
    $('#demo-text').textContent = text;
    $('#btn-demo-stop').hidden = done;
  },
  onPlaying: (id) => {
    state.playingId = id;
    renderQueue();
    if (state.patient) $('#btn-play-sample').textContent = id === state.patient.id ? '■ Stop sample visit' : '▶ Play sample visit';
  },
  stopSpeaking: () => {
    if (state.seq) state.seq.interrupted = true;
    stopSpeaking();
  },
  extraSteps: (patient) => ['Print preview', 'PDF', ...(/certificate|referral|test|template|follow/i.test(patient.demo.dialogue ? patient.demo.dialogue.map((l) => l.text).join(' ') : `${patient.demo.doctorSays} ${patient.demo.thenDoctorSays || ''}`) ? ['Documents'] : []), ...(patient.demo.namesShop ? ['Medicines from which shop?'] : []), 'Explain to patient', ...((patient.currentMeds || []).some((m) => !m.course) ? ['Reminders'] : []), ...(patient.demo.patientAsks ? ['Patient asks'] : []), 'WhatsApp share', ...(isLastToken(patient.id) ? ['Aaj ka summary'] : [])],
  afterApproval: async (patient, t) => {
    await t.sleep(900); // let the judge see the confirmed card with Print / PDF / WhatsApp
    closeConfirm();
    t.step('Print preview', 'A4 · generic in capitals, brand in brackets');
    openPrint('rx');
    await t.sleep(2500);
    t.step('PDF', `${state.share?.pdf?.filename || 'A4 PDF'} · same content as the print`);
    openPrint('pdf');
    await t.sleep(1800);
    // Every other document of the visit: certificate, referral letter, lab order.
    const docs = [
      ...state.visit.draft.documents.map((d, i) => (PRINTABLE.has(d.kind) ? { key: i, label: DOC_NAME[d.kind] } : null)).filter(Boolean),
      ...(state.visit.draft.tests.length ? [{ key: 'lab', label: DOC_NAME.lab_order }] : []),
    ];
    for (const d of docs) {
      t.step('Documents', `${d.label}, prefilled from the visit`);
      openPrint(d.key);
      await t.sleep(2200);
    }
    $('#print-dialog').close();

    if (patient.demo.namesShop) {
      // The patient names the shop; the clinic only writes it down and taps Send.
      t.step('Medicines from which shop?', `${patient.name.split(' ')[0]}: “${patient.demo.namesShop}” · the clinic notes it and sends the shop the medicines as prescribed · the doctor never chooses`);
      $('#handoff-shop').scrollIntoView({ behavior: 'smooth', block: 'center' });
      const input = $('#shop-name');
      input.value = '';
      for (const ch of patient.demo.namesShop) {
        input.value += ch;
        await t.sleep(45);
      }
      showShopPhone();
      await saveShop();
      t.check();
      await t.sleep(2200);
    }

    const LN = { mr: 'Marathi', hi: 'Hindi', en: 'English' };
    // The patient's own words in these steps are spoken too (in the patient's voice).
    const patientLine = (text) => (text ? speakLine(text, { role: 'patient', patient, hint: patient.demo.patientSays, ttsProvider: state.health?.providers.tts }) : null);
    t.step('Explain to patient', `${LN[patient.language] || ''} · fixed templates · dose chart`);
    const pv = await openPatientView();
    t.check();
    if (pv) {
      const heard = await pv.playAll();
      t.check();
      if (heard?.blocked && !heard.tapped) toast('Your browser blocked sound: tap ▶ Play explanation in the patient view to hear it.', true);
      if ((patient.currentMeds || []).some((m) => !m.course)) {
        t.step('Reminders', 'today’s schedule by morning / afternoon / night, spoken in the patient’s language');
        await pv.playReminder();
        t.check();
      }
      if (patient.demo.patientAsks) {
        t.step('Patient asks', `“${patient.demo.patientAsks}” · answered only from her prescription`);
        await patientLine(patient.demo.patientAsks);
        t.check();
        await pv.ask(patient.demo.patientAsks);
        t.check();
        await t.sleep(2000);
      }
      const fam = (patient.family || []).filter((f) => f.getsMessages).map((f) => `${f.name.split(' ')[0]} (${f.relation})`);
      t.step('WhatsApp share', `to ${patient.name.split(' ')[0]}${fam.length ? ` and ${fam.join(', ')}` : ''}${state.health?.providers.tts === 'openai' ? ' · with MP3 voice note' : ''}`);
      pv.showShare();
      await t.sleep(2200);
    }
    await closePatientView();
    if (isLastToken(patient.id)) {
      t.step('Aaj ka summary', 'end of the day');
      await showDaySummary();
      t.check();
    }
  },
});

async function playSample(id) {
  if (demo.playing) {
    const same = state.playingId === id;
    demo.stop();
    if (same) return;
    await sleep(300);
  }
  stopListening();
  const { patient } = await api.patient(id);
  await demo.play(patient);
}

/** Test hook (only with ?debug=1): inject a recorded clip as if the mic had captured it. */
function installDebugHook() {
  if (new URLSearchParams(location.search).get('debug') !== '1') return;
  window.sanvaadDebug = {
    clip: (blob) => {
      const t = performance.now();
      onClip({ blob, mime: blob.type, speechEndAt: t, cutAt: t, reason: 'debug' });
    },
    state: () => ({ engine: state.engine, visit: state.visit?.id, speaking: state.speaking }),
  };
}

// ---------------------------------------------------------------- danger signs (doctor side)
function renderEmergency() {
  const box = $('#emergency-banner');
  const list = state.visit?.emergency || [];
  const watch = state.visit?.watch || [];
  box.hidden = !list.length && !watch.length;
  box.classList.toggle('em-amber-only', !list.length && !!watch.length);
  if (!list.length) {
    box.innerHTML = watch.length ? `<div class="em-watch">⚠ Check: ${esc(watch.map((e) => e.en).join(', '))} <span class="small">“${esc(watch[0].text)}”. Not an emergency sign; nothing shown to the patient.</span></div>` : '';
    return;
  }
  box.innerHTML = `<div class="em-title">⚠ DANGER SIGN${list.length > 1 ? 'S' : ''}: ${esc(list.map((e) => e.en).join(', ').toUpperCase())}</div>
    ${list.map((e) => `<div class="em-quote">“${esc(e.text)}” <span class="small">(${e.source === 'question' ? 'patient question' : 'patient'}, ${esc(fmtTime(e.at))})</span></div>`).join('')}
    <div class="em-note">Flagged from a fixed list of danger words, not a diagnosis. The patient's page tells them to call 108 or go to the nearest hospital.</div>
    ${watch.length ? `<div class="em-watch">⚠ Check: ${esc(watch.map((e) => e.en).join(', '))}</div>` : ''}`;
}
const spokenEmergency = new Set();
/** Say each new danger sign once per visit. */
function announceEmergency(em) {
  const fresh = (em?.fresh || []).filter((e) => !spokenEmergency.has(`${state.visit?.id}:${e.code}`));
  if (!fresh.length) return null;
  fresh.forEach((e) => spokenEmergency.add(`${state.visit?.id}:${e.code}`));
  // A quiet alert for the doctor (the red banner above); the patient's own page tells them to call 108.
  chime();
  console.info(`[safety-alert] emergency: ${fresh.map((e) => e.en).join(', ')}`);
  return state.readAlerts ? say(`Dhyan dein: danger sign. ${fresh.map((e) => e.en).join(', ')}.`, { lang: 'en-IN' }) : null;
}

// ---------------------------------------------------------------- safety alerts (doctor only)
let audioCtx = null;
/** A soft two-note chime (no words). Silent with ?mute=1. */
function chime() {
  if (MUTED) return;
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime;
    for (const [i, f] of [660, 880].entries()) {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * 0.16);
      g.gain.exponentialRampToValueAtTime(0.06, t + i * 0.16 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.16 + 0.35);
      o.connect(g).connect(audioCtx.destination);
      o.start(t + i * 0.16);
      o.stop(t + i * 0.16 + 0.4);
    }
  } catch {
    /* no audio: the alert is still on screen */
  }
}
/** Change / Override with reason (from the pop-up or the flag by the medicine). True if handled. */
function alertAction(e) {
  const own = e.target.closest('[data-own-med]');
  if (own && state.visit?.status !== 'approved') {
    const m = state.visit.draft.medicines.find((x) => x.id === own.dataset.ownMed);
    if (m) addOwnMedicine(m.generic);
    return true;
  }
  const ch = e.target.closest('[data-change-med]');
  if (ch && state.visit?.status !== 'approved') {
    state.focusMedId = ch.dataset.changeMed;
    state.editingMed = ch.dataset.changeMed;
    renderDraftView();
    $(`.med-edit[data-edit-med="${CSS.escape(ch.dataset.changeMed)}"] input, .med-edit[data-edit-med="${CSS.escape(ch.dataset.changeMed)}"] select`)?.focus();
    return true;
  }
  const ov = e.target.closest('[data-override]');
  if (!ov) return false;
  const f = state.visit.flags.find((x) => x.id === ov.dataset.override);
  askForm({
    title: 'Override this safety alert?',
    intro: `${f?.message || ''}${f?.source ? ` (Source: ${f.source})` : ''}`,
    submit: 'Override',
    fields: [{ name: 'reason', label: 'Reason (required, saved with the prescription)', type: 'textarea', required: true, full: true, maxlength: 300 }],
  }).then((v) => {
    const reason = v?.reason;
    if (reason && reason.trim()) {
      api.override(state.visit.id, { flagId: ov.dataset.override, reason: reason.trim() }).then((r) => {
        applyVisit(r.visit);
        renderDraftView();
      }).catch(showError);
    }
  });
  return true;
}

/** New safety alerts from the server: shown by the medicine and in a pop-up, a soft chime, no speech. */
function onAlerts(alerts) {
  for (const a of alerts) {
    console.info(`[safety-alert] ${a.code}: ${a.message}${a.source ? ` (source: ${a.source})` : ''}`);
    if (!state.alertPop.some((x) => x.id === a.id)) state.alertPop.push(a);
  }
  chime();
  renderSafetyPop();
  if (state.readAlerts) {
    const words = alerts.map((a) => a.spoken).filter(Boolean);
    if (words.length) say(words.join(' '));
  }
}
function renderSafetyPop() {
  const box = $('#safety-pop');
  const flags = state.visit?.flags || [];
  // Only what is still wrong: fixed or overridden alerts leave the pop-up (the row flag stays as history).
  state.alertPop = state.alertPop.filter((a) => flags.some((f) => f.id === a.id && !f.overridden));
  const items = state.alertPop.map((a) => ({ ...a, ...flags.find((f) => f.id === a.id) }));
  box.hidden = !items.length || state.visit?.status === 'approved';
  // The alert shown in the pop-up is not repeated in full by the medicine: one line points up to it.
  document.querySelectorAll('.flag.shown-above').forEach((el) => el.classList.remove('shown-above'));
  if (box.hidden) return;
  document.querySelector(`.flag[data-flag-id="${CSS.escape(items[0].id)}"]`)?.classList.add('shown-above');
  const med = (id) => state.visit.draft.medicines.find((m) => m.id === id);
  // One red alert at a time (alert fatigue); the rest wait their turn, amber checks are only counted.
  const a = items[0];
  const amberCount = flags.filter((f) => f.severity === 'amber' && !f.overridden).length;
  box.innerHTML = `<div class="sp-head"><span>⛔ Must fix${items.length > 1 ? ` · 1 of ${items.length}` : ''}</span><button type="button" class="btn-link" data-pop-close aria-label="Close the pop-up (the alert stays by the medicine)">×</button></div>
    ${[a].map((a) => `<div class="sp-item">
      <div class="sp-msg"><strong>${esc(med(a.medId)?.generic || 'Prescription')}:</strong> ${esc(a.message)}</div>
      <div class="sp-actions">${a.code === 'not_in_list' ? `<button type="button" class="btn btn-primary btn-sm" data-own-med="${esc(a.medId)}">Add to my medicines</button>` : ''}${a.medId ? `<button type="button" class="btn btn-secondary btn-sm" data-change-med="${esc(a.medId)}">Change</button>` : ''}${a.code !== 'ambiguous' ? `<button type="button" class="btn btn-secondary btn-sm" data-override="${esc(a.id)}">Override with reason…</button>` : ''}</div>
    </div>`).join('')}
`;
}

// ---------------------------------------------------------------- patient questions (doctor side)
const Q_LANG = { mr: 'मराठी', hi: 'हिंदी', hg: 'Hinglish', en: 'English' };

function questionCard(q, { showPatient = false } = {}) {
  return `<div class="qcard${showPatient ? ' inbox-item' : ''}${q.urgent ? ' urgent' : ''}" data-qid="${esc(q.id)}" data-visit="${esc(q.visitId)}">
    ${q.urgent ? '<div class="q-urgent">⚠ DANGER SIGN: the patient was told to call 108 / go to the nearest hospital</div>' : ''}
    <div class="q-who">${showPatient ? `${esc(q.patientName)}${q.token != null ? ` · token ${esc(q.token)}` : ''} · ` : ''}Patient asked${q.duringVisit && !q.visitApproved ? ' (during the visit)' : ''} · ${esc(Q_LANG[q.lang] || q.lang)} · ${esc(fmtTime(q.at))}</div>
    <div class="q-text">“${esc(q.text)}”</div>
    <div class="q-en">${q.en ? `English: ${esc(q.en)}` : '<span class="muted">English translation needs the OpenAI key; the question is shown as asked.</span>'}</div>
    ${q.suggested ? `<div class="q-sug">From the draft: ${esc(q.suggested)}</div>` : ''}
    <div class="q-row">
      <input type="text" data-q-input placeholder="Your answer, e.g. khaane ke baad / nahi / 5 din tak daaru nahi" aria-label="Answer for ${esc(q.text)}">
      <button type="button" class="btn btn-secondary btn-sm" data-q-mic title="Answer by voice" aria-label="Answer by voice">🎤</button>
      <button type="button" class="btn btn-secondary btn-sm" data-q-quick="haan">Haan</button>
      <button type="button" class="btn btn-secondary btn-sm" data-q-quick="nahi">Nahi</button>
      <button type="button" class="btn btn-primary btn-sm" data-q-send>Send</button>
    </div>
  </div>`;
}

async function refreshInbox() {
  try {
    const r = await api.inbox();
    state.inbox = r.questions;
  } catch {
    return;
  }
  const badge = $('#inbox-count');
  badge.textContent = String(state.inbox.length);
  badge.hidden = !state.inbox.length;
  $('#btn-inbox').setAttribute('aria-label', `Patient questions: ${state.inbox.length} waiting`);
  renderVisitQuestions();
  if ($('#inbox-dialog').open) renderInbox();
}

function renderVisitQuestions() {
  const box = $('#visit-questions');
  const mine = (state.inbox || []).filter((q) => q.visitId === state.visit?.id);
  box.hidden = !mine.length;
  box.innerHTML = mine.map((q) => questionCard(q)).join('');
}

function renderInbox() {
  const items = state.inbox || [];
  $('#inbox-body').innerHTML = items.length ? items.map((q) => questionCard(q, { showPatient: true })).join('') : '<p class="muted">No questions waiting. 🎉</p>';
}

/** Send the doctor's answer; during the visit the patient hears it now, in their language. */
async function sendAnswer(visitId, qid, text, source = 'typed') {
  if (!text.trim()) return toast('Type or say an answer first.', true);
  const r = await api.answerQuestion(visitId, qid, { text, source });
  if (state.visit?.id === visitId && r.visit) {
    applyVisit(r.visit);
    if (r.card) state.card = r.card;
    renderAll();
  }
  toast(`Answer sent to the patient: “${r.say.text}”${r.changes?.length ? ' · prescription updated' : ''}`);
  if (state.visit?.id === visitId && state.visit.status !== 'approved') {
    // The patient is in the room: say it in their language (patient voice, not the doctor's readback voice).
    speakPatient(r.say.text, r.say.lang === 'hg' ? 'hi' : r.say.lang, { ttsProvider: state.health?.providers.tts || 'browser' }).catch(() => {});
  }
  state.answerFor = null;
  await refreshInbox();
  return r;
}

function wireQuestions() {
  const onClick = (e) => {
    const card = e.target.closest('.qcard');
    if (!card) return;
    const { qid, visit } = card.dataset;
    const input = card.querySelector('[data-q-input]');
    if (e.target.closest('[data-q-send]')) sendAnswer(visit, qid, input.value).catch(showError);
    else if (e.target.closest('[data-q-quick]')) sendAnswer(visit, qid, e.target.closest('[data-q-quick]').dataset.qQuick, 'tap').catch(showError);
    else if (e.target.closest('[data-q-mic]')) {
      // The next thing the doctor says is the answer to this question.
      state.answerFor = { visitId: visit, qid };
      toast('Speak your answer now.');
      if (state.visit?.id === visit) {
        setSpeaker('doctor');
        startListening();
      } else toast('Open that patient to answer by voice, or type the answer.', true);
    }
  };
  const onKey = (e) => {
    if (e.key !== 'Enter' || !e.target.matches('[data-q-input]')) return;
    e.preventDefault();
    const card = e.target.closest('.qcard');
    sendAnswer(card.dataset.visit, card.dataset.qid, e.target.value).catch(showError);
  };
  for (const root of [$('#visit-questions'), $('#inbox-body')]) {
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKey);
  }
  $('#btn-inbox').addEventListener('click', async () => {
    await refreshInbox();
    renderInbox();
    $('#inbox-dialog').showModal();
  });
  $('#btn-inbox-close').addEventListener('click', () => $('#inbox-dialog').close());
  setInterval(() => refreshInbox(), 15000); // questions from patients' phones arrive any time
}

// ---------------------------------------------------------------- patient voice (Settings)
const PV_LANG = { mr: 'मराठी', hi: 'हिंदी', en: 'English' };
async function loadVoices() {
  let v;
  try {
    v = await api.voices();
  } catch {
    $('#pvoice-rows').innerHTML = '<span class="muted small">Could not load voices.</span>';
    return;
  }
  const off = !v.keySet;
  $('#pvoice-rows').innerHTML = ['mr', 'hi', 'en'].map((l) => `<div class="pvoice-row">
      <label for="pv-${l}">${PV_LANG[l]}</label>
      <select id="pv-${l}" data-pv-lang="${l}" ${off ? 'disabled' : ''}>${v.voices.map((x) => `<option value="${x}"${x === v.chosen[l] ? ' selected' : ''}>${x}${x === 'marin' || x === 'cedar' ? ' (recommended)' : ''}</option>`).join('')}</select>
      <button type="button" class="btn btn-secondary btn-sm" data-pv-preview="${l}" ${off ? 'disabled' : ''}>▶ Preview</button>
    </div>`).join('') + (off ? '<p class="small muted">OpenAI key not set: patients hear the browser’s voice. Add OPENAI_API_KEY to choose and preview a voice.</p>' : '');
}
function wireVoices() {
  const rows = $('#pvoice-rows');
  rows.addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-pv-lang]');
    if (!sel) return;
    try {
      await api.setVoice(sel.dataset.pvLang, sel.value);
      toast(`${PV_LANG[sel.dataset.pvLang]}: ${sel.value}`);
    } catch (err) {
      showError(err);
    }
  });
  rows.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pv-preview]');
    if (!b) return;
    const lang = b.dataset.pvPreview;
    b.disabled = true;
    b.textContent = 'Making…';
    try {
      const r = await api.previewVoice(lang, $(`#pv-${lang}`).value);
      b.textContent = r.cached ? '▶ Preview' : '▶ Preview (new)';
      unlockAudio();
      playHere(r.url);
    } catch (err) {
      showError(err);
      b.textContent = '▶ Preview';
    } finally {
      b.disabled = false;
    }
  });
}

// ---------------------------------------------------------------- clinic and doctor (Settings)
async function loadClinic() {
  try {
    const d = await api.clinic();
    for (const el of document.querySelectorAll('#clinic-form input[name]')) {
      const [a, k] = el.name.split('.');
      el.value = (k ? d[a]?.[k] : d[a]) ?? '';
      el.removeAttribute('aria-invalid');
    }
    $('#clinic-status').textContent = '';
  } catch {
    $('#clinic-status').textContent = 'Could not load clinic details.';
  }
}
async function saveClinic() {
  const inputs = [...document.querySelectorAll('#clinic-form input[name]')];
  const body = { clinic: {} };
  for (const el of inputs) {
    const [a, k] = el.name.split('.');
    if (k) body[a][k] = el.value;
    else body[a] = el.value;
    el.removeAttribute('aria-invalid');
  }
  try {
    await api.saveClinic(body);
    $('#clinic-status').textContent = 'Saved ✓ (shown on all printouts)';
    await refreshState(); // the header line
  } catch (err) {
    $('#clinic-status').textContent = err.message;
    const bad = inputs.find((el) => el.name === err.data?.field);
    if (bad) {
      bad.setAttribute('aria-invalid', 'true');
      bad.focus();
    }
  }
}
function wireClinic() {
  $('#btn-clinic-save').addEventListener('click', () => saveClinic());
  $('#clinic-form').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input')) {
      e.preventDefault(); // (the Settings dialog is a form: Enter would close it)
      saveClinic();
    }
  });
}

async function init() {
  // On a shared link (anything but this computer), say plainly that the data is fictional and public.
  $('#demo-banner').hidden = isLocalHost(location.hostname) && !new URLSearchParams(location.search).has('demoBanner');
  exposeAudioHost(); // the embedded patient view plays through this page's (unlocked) audio player
  installDebugHook();
  wire();
  // Each feature wires itself; one failing must never stop the whole workspace from starting.
  for (const [name, fn] of [['home', wireHome], ['questions', wireQuestions], ['clinic', wireClinic], ['voices', wireVoices]]) {
    try {
      fn();
    } catch (err) {
      console.error(`[init] ${name} failed:`, err);
    }
  }
  $('#btn-tour').addEventListener('click', () => {
    unlockAudio();
    startTour();
  });
  // First visit: a short welcome with ▶ Play a sample visit (skipped in automated runs).
  try {
    initWelcome({ playSample: (id) => playSample(id).catch(showError), startTour, unlockAudio });
  } catch (err) {
    console.error('[init] welcome failed:', err);
  }
  try {
    state.health = await api.health();
  } catch {
    state.health = null;
  }
  chooseEngine();
  renderStatusChip();
  renderMicState();
  api.drugs().then((d) => {
    state.drugs = d.drugs;
    fillDrugList();
  }).catch(() => {});
  await refreshState();
  refreshInbox();
  loadHome();
  const openId = new URLSearchParams(location.search).get('open');
  if (openId && state.queue.some((q) => q.id === openId)) await openPatient(openId);
}

init().catch(showError);
// Installable (app shell cached, network first). Not on the test hook pages.
if ('serviceWorker' in navigator && !new URLSearchParams(location.search).has('debug')) navigator.serviceWorker.register('/sw.js').catch(() => {});

// ---------------------------------------------------------------- phone layout: Queue · Visit · Card tabs
function setTab(tab) {
  document.body.dataset.tab = tab;
  document.querySelectorAll('#mobile-tabs [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
}
document.getElementById('mobile-tabs')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  setTab(b.dataset.tab);
  window.scrollTo({ top: 0 });
});
// Prescription | Transcript tabs (the prescription is the default view).
function setVisitTab(tab) {
  document.querySelectorAll('[data-vtab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.vtab === tab)));
  document.querySelectorAll('[data-vpanel]').forEach((p) => { p.hidden = p.dataset.vpanel !== tab; });
  if (tab === 'transcript') { const t = document.getElementById('transcript'); t.scrollTop = t.scrollHeight; }
}
document.querySelector('.visit-tabs')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-vtab]');
  if (b) setVisitTab(b.dataset.vtab);
});
document.getElementById('live-caption')?.addEventListener('click', () => setVisitTab('transcript'));
if (!document.body.dataset.tab) setTab('queue');

// Patient history (the health card): a column you open with "History" ( ] ), hidden by default so the
// prescription has the room. Allergies never hide: they sit as a red chip under the patient's name.
/** The line under the patient's name: the last visit in a few words, and how many there are. */
function renderHistoryPeek() {
  const el = document.getElementById('history-peek-text');
  if (!el) return;
  const c = state.card;
  const v = c?.recentVisits || [];
  const meds = c?.currentMeds?.filter((m) => !m.course).length || 0;
  const parts = v.length
    ? [`Last visit ${fmtDate(v[0].date, { short: true })}${v[0].complaint ? `: ${v[0].complaint}` : ''}`, v.length > 1 ? `${v.length} past visits` : '']
    : [c?.header?.isNew ? 'New patient' : 'No past visits recorded'];
  if (meds) parts.push(`${meds} regular medicine${meds > 1 ? 's' : ''}`);
  el.textContent = parts.filter(Boolean).join(' · ');
}
function renderConsultAlerts() {
  const a = state.card?.alerts?.allergies || [];
  $('#consult-alerts').innerHTML = a.length
    ? a.map((x) => `<span class="allergy-chip" title="${esc(x.reaction ? `Allergy: ${x.reaction}` : 'Allergy')}">Allergy: ${esc(x.name)}</span>`).join('')
    : state.card ? '<span class="allergy-chip none">No known allergies</span>' : '';
}
function setHistoryShown(on, { remember = true } = {}) {
  document.body.classList.toggle('history-shown', on);
  const b = document.getElementById('btn-history');
  if (b) {
    b.setAttribute('aria-expanded', String(on));
    const act = document.getElementById('history-peek-action');
    if (act) act.textContent = on ? 'Hide history' : 'Show history';
  }
  if (remember) try { localStorage.setItem('sanvaad.historyShown', on ? '1' : '0'); } catch {}
}
function toggleHistory() {
  // Phone: the history is its own tab.
  if (window.matchMedia('(max-width: 760px)').matches) return setTab('card');
  setHistoryShown(!document.body.classList.contains('history-shown'));
}
document.getElementById('btn-history')?.addEventListener('click', toggleHistory);
document.getElementById('card')?.addEventListener('toggle', (e) => rememberFold(e.target), true); // 'toggle' doesn't bubble
document.getElementById('btn-history-close')?.addEventListener('click', () => setHistoryShown(false));
document.addEventListener('keydown', (e) => {
  if (e.key !== ']' || e.metaKey || e.ctrlKey || e.altKey || e.target.closest('input, textarea, select, [contenteditable]')) return;
  toggleHistory();
});
try { if (localStorage.getItem('sanvaad.historyShown') === '1') setHistoryShown(true, { remember: false }); } catch {}
window.sanvaadShowHistory = () => setHistoryShown(true, { remember: false }); // the tour's health-card step

// Patient list: collapsible to a strip of token numbers (like Linear / Gmail sidebars); remembered.
function setQueueCollapsed(on) {
  document.body.classList.toggle('queue-collapsed', on);
  const b = document.getElementById('btn-queue-collapse');
  if (b) {
    b.setAttribute('aria-expanded', String(!on));
    b.querySelector('.sr-only').textContent = on ? 'Expand the patient list' : 'Collapse the patient list';
    b.title = on ? 'Expand the patient list ( [ )' : 'Collapse the patient list ( [ )';
  }
  try { localStorage.setItem('sanvaad.queueCollapsed', on ? '1' : '0'); } catch {}
}
document.getElementById('btn-queue-collapse')?.addEventListener('click', () => setQueueCollapsed(!document.body.classList.contains('queue-collapsed')));
// "[" toggles the list (as in Linear), unless the doctor is typing.
document.addEventListener('keydown', (e) => {
  if (e.key !== '[' || e.metaKey || e.ctrlKey || e.altKey || e.target.closest('input, textarea, select, [contenteditable]')) return;
  setQueueCollapsed(!document.body.classList.contains('queue-collapsed'));
});
try { if (localStorage.getItem('sanvaad.queueCollapsed') === '1') setQueueCollapsed(true); } catch {}

// ---------------------------------------------------------------- How it works (Settings › Under the hood, live)
function renderHowItWorks() {
  const h = state.health;
  const ai = h?.providers?.understanding === 'openai';
  const lines = state.visit?.transcript || [];
  const byEngine = lines.reduce((m, l) => ((m[l.understanding || (l.speaker === 'patient' ? 'patient' : 'rules')] = (m[l.understanding || (l.speaker === 'patient' ? 'patient' : 'rules')] || 0) + 1), m), {});
  const flags = state.visit?.flags || [];
  const tier = (s) => flags.filter((f) => f.severity === s && !f.overridden).length;
  const a = state.audio;
  const step = (title, who, body) => `<li class="hw-step"><div class="hw-title">${title} <span class="hw-who ${who === 'Ours' ? 'ours' : 'api'}">${who}</span></div><div class="hw-body">${body}</div></li>`;
  const t = state.trace[0];
  const byVoice = lines.filter((l) => ['openai', 'browser', 'sample'].includes(l.source)).length;
  const voicePct = lines.length ? Math.round((byVoice / lines.length) * 100) : 0;
  $('#how-body').innerHTML = `
    <label class="hw-switch"><input type="checkbox" id="rules-only" ${state.rulesOnly ? 'checked' : ''}> <span><strong>Rules only</strong>: turn the AI off for understanding and see what our own parser does alone. Safety checks are always plain code.</span></label>
    <h3 class="hw-h">What happens to each line</h3>
    <ol class="hw-pipe">
      ${step('Listen', 'API', `OpenAI ${esc(h?.models?.stt || 'transcription')} on short clips cut at pauses; browser speech or typing (Wispr Flow) as fallbacks.`)}
      ${step('Who said it', 'Ours', 'Rules on the words themselves (orders, first person, symptoms, medicines already taken); the AI re-checks the whole conversation in the background.')}
      ${step('Understand', 'Ours', `Our rules parser reads every line first (Marathi, Hindi, Hinglish, English). Only hard lines (corrections, unknown names) go to ${ai ? esc(h?.models?.llm || 'the AI') : 'the AI when a key is set'}, and its answer is checked against what was said: no invented drugs, numbers or brands. If the AI changes a medicine you already prescribed, it becomes a suggestion you accept.`)}
      ${step('Check', 'Ours', 'Allergy, child dose by weight, maximum doses, pregnancy, interactions, duplicates: fixed rules in code, never AI. Red blocks approval, amber is a quiet check.')}
      ${step('Approve', 'Ours', 'Nothing prints, downloads or sends until you confirm the read-back card.')}
    </ol>
    <h3 class="hw-h">This visit</h3>
    <div class="hw-stats">
      <div><b>${byEngine.rules || 0}</b><span>lines by our rules</span></div>
      <div><b>${byEngine.openai || 0}</b><span>lines that needed AI</span></div>
      <div><b>${voicePct}%</b><span>of this visit done by voice (${byVoice} of ${lines.length} lines)</span></div>
      <div><b>${a.transcribed} / ${a.recorded}</b><span>clips transcribed / recorded${a.dropped ? ` · ${a.dropped} silent, not sent` : ''}${a.failed ? ` · ${a.failed} failed` : ''}</span></div>
      <div><b>${tier('red')} / ${tier('amber')}</b><span>must-fix / checks</span></div>
    </div>
    ${t ? `<h3 class="hw-h">Last line, step by step</h3>
    <ol class="hw-trace">
      <li><span>Heard</span>“${esc(t.text)}” <em>${esc(t.source || '')}${t.sttMs ? ` · ${t.sttMs} ms to transcribe` : ''}</em></li>
      <li><span>Speaker</span>${esc(t.speaker === 'doctor' ? 'Doctor' : 'Patient')}${t.why ? ` <em>(${esc(t.why)})</em>` : ''}</li>
      <li><span>Understood by</span>${t.engine === 'openai' ? `AI${t.reason ? ` <em>(${esc(t.reason)})</em>` : ''}${t.ms != null ? ` · ${t.ms} ms` : ''}` : `our rules${t.fallback ? ` <em>(${esc(t.fallback)})</em>` : ''}`}</li>
      <li><span>Changed</span>${esc(t.changes || 'nothing')}${t.suggestions ? ` · ${t.suggestions} AI suggestion${t.suggestions > 1 ? 's' : ''} waiting for you` : ''}</li>
      <li><span>Safety</span>${t.alerts.length ? esc(t.alerts.join(', ')) : 'no new alert'}</li>
      <li><span>Total</span>${t.totalMs} ms from text to updated prescription</li>
    </ol>` : '<p class="muted small">Say or type a line in a visit to see it traced here, step by step.</p>'}
    <h3 class="hw-h">Tested</h3>
    <p class="small">250+ automated tests and an accuracy check of 80 spoken prescription lines in four languages: 0 wrong drugs saved. Daily usage caps keep the public demo affordable; everything still works with no key (browser speech + our rules).</p>`;
  $('#rules-only').addEventListener('change', (e) => setRulesOnly(e.target.checked));
}
function setRulesOnly(on) {
  state.rulesOnly = on;
  try { localStorage.setItem('sanvaad.rulesOnly', on ? 'on' : 'off'); } catch {}
  document.getElementById('rules-badge').hidden = !on;
}
// Lives at the bottom of Settings, folded: doctors never need it; reviewers can open it.
document.getElementById('how-details')?.addEventListener('toggle', (e) => { if (e.target.open) renderHowItWorks(); });
document.getElementById('btn-settings')?.addEventListener('click', () => { if (document.getElementById('how-details')?.open) renderHowItWorks(); });
setRulesOnly(state.rulesOnly);

// ---------------------------------------------------------------- signature (Settings, optional)
async function loadSignature() {
  try {
    const r = await (await fetch('/api/settings/signature')).json();
    showSignature(r.signature);
  } catch {}
}
function showSignature(src) {
  const box = document.getElementById('sig-preview');
  box.innerHTML = src ? `<img src="${src}" alt="Your signature">` : '<span class="muted small">No signature uploaded</span>';
  document.getElementById('sig-remove').hidden = !src;
}
document.getElementById('sig-file')?.addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  const st = document.getElementById('sig-status');
  if (!/^image\/(png|jpeg)$/.test(f.type)) return (st.textContent = 'Use a PNG or JPG image.');
  if (f.size > 300 * 1024) return (st.textContent = 'Too large: use an image under 300 KB.');
  const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
  const r = await fetch('/api/settings/signature', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signature: dataUrl }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return (st.textContent = j.error || 'Could not save the signature.');
  st.textContent = 'Saved. It prints on every paper from now on.';
  showSignature(dataUrl);
});
document.getElementById('sig-remove')?.addEventListener('click', async () => {
  await fetch('/api/settings/signature', { method: 'DELETE' });
  document.getElementById('sig-status').textContent = 'Removed. Papers keep a line to sign by pen.';
  showSignature(null);
});
document.getElementById('btn-settings')?.addEventListener('click', loadSignature);

/** "Add to my medicines": a name not in the list, confirmed once, is never flagged again. */
async function addOwnMedicine(name) {
  try {
    const r = await fetch('/api/vocabulary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ term: name, own: true }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok && r.status !== 409) throw new Error(j.error || 'Could not add it.');
    const v = await (await fetch(`/api/visits/${state.visit.id}`)).json();
    applyVisit(v.visit);
    state.alertPop = state.alertPop.filter((a) => a.code !== 'not_in_list');
    renderAll();
    renderSafetyPop();
    toast(`${name} added to your medicines. It will not be flagged again.`);
  } catch (err) {
    showError(err);
  }
}

// Phone: Questions and More live in the bottom bar (thumb reach); More opens a small sheet.
document.getElementById('mobile-tabs')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab-action]');
  if (!b) return;
  const sheet = document.getElementById('more-sheet');
  if (b.dataset.tabAction === 'inbox') {
    sheet.hidden = true;
    document.getElementById('btn-inbox').click();
  } else {
    sheet.hidden = !sheet.hidden;
    b.setAttribute('aria-expanded', String(!sheet.hidden));
  }
});
// The More sheet closes on Escape, a tap anywhere outside it, or any other tab.
function closeMoreSheet() {
  const sheet = document.getElementById('more-sheet');
  if (!sheet || sheet.hidden) return;
  sheet.hidden = true;
  document.querySelector('[data-tab-action="more"]')?.setAttribute('aria-expanded', 'false');
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMoreSheet(); });
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#more-sheet, [data-tab-action]')) closeMoreSheet();
}, true);
document.getElementById('mobile-tabs')?.addEventListener('click', (e) => {
  if (e.target.closest('[data-tab]') && !e.target.closest('[data-tab-action]')) closeMoreSheet();
});
document.getElementById('more-sheet')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-sheet]');
  if (!b) return;
  e.currentTarget.hidden = true;
  document.getElementById(b.dataset.sheet).click();
});
// Mirror the questions badge into the bottom bar.
{
  const src = document.getElementById('inbox-count');
  const dst = document.getElementById('tab-inbox-count');
  if (src && dst) new MutationObserver(() => { dst.textContent = src.textContent; dst.hidden = src.hidden; }).observe(src, { attributes: true, childList: true, characterData: true, subtree: true });
}

// ---------------------------------------------------------------- Find patient (everyone on record, not only today)
{
  const dlg = document.getElementById('find-dialog');
  const input = document.getElementById('find-input');
  const list = document.getElementById('find-results');
  let seq = 0;
  let timer = null;
  let results = [];
  const when = (p) => (p.inQueue
    ? `Today · token ${esc(p.token)} · ${esc(STATUS_LABEL[p.status] || p.status || '')}`
    : p.lastVisit ? `Last visit ${esc(fmtDate(p.lastVisit))}` : 'No visits yet');
  async function search() {
    const mine = ++seq;
    const r = await api.findPatients(input.value.trim());
    if (mine !== seq) return; // a newer search replaced this one
    results = r.patients;
    list.innerHTML = results.length
      ? results.map((p, i) => `<li role="option" aria-selected="${i === 0}"><button type="button" class="find-item${p.inQueue ? '' : ' past'}" data-find="${esc(p.id)}">
          <span class="find-name">${esc(p.name)}</span>
          <span class="find-sub">${esc(p.age ?? '')} ${esc(p.sex ?? '')} · ${esc(LANG_LABEL[p.language] || p.language)}${p.phone ? ` · ${esc(p.phone)}` : ''}</span>
          <span class="find-when">${when(p)}</span>
        </button></li>`).join('')
      : `<li class="find-empty muted small">No one matches “${esc(input.value.trim())}”. Use + New patient to add them.</li>`;
  }
  async function pick(id) {
    dlg.close();
    await openPatient(id);
  }
  function openFind() {
    input.value = '';
    dlg.showModal();
    input.focus();
    search().catch(showError);
  }
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => search().catch(showError), 120); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && results[0]) { e.preventDefault(); pick(results[0].id).catch(showError); }
    if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('button')?.focus(); }
  });
  list.addEventListener('keydown', (e) => {
    const items = [...list.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' && i < items.length - 1) { e.preventDefault(); items[i + 1].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? items[i - 1] : input).focus(); }
  });
  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-find]');
    if (b) pick(b.dataset.find).catch(showError);
  });
  document.getElementById('btn-find')?.addEventListener('click', openFind);
  document.getElementById('btn-find-q')?.addEventListener('click', openFind);
  document.getElementById('btn-find-close')?.addEventListener('click', () => dlg.close());
  // "/" opens Find from anywhere, as in most search boxes (not while typing or with a dialog open).
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    openFind();
  });
}

// Wide screen: the ℞ is only the logo (Home is the labelled button next to it), so keep it out of the Tab order.
// On a phone the ℞ in the top bar is still the way home.
{
  const brand = document.getElementById('btn-home');
  const wide = matchMedia('(min-width: 761px)');
  const sync = () => (wide.matches ? brand?.setAttribute('tabindex', '-1') : brand?.removeAttribute('tabindex'));
  sync();
  wide.addEventListener('change', sync);
}

// ---------------------------------------------------------------- templates (Settings): add, edit, delete
{
  const FREQS = ['1-0-0', '0-1-0', '0-0-1', '1-0-1', '1-1-1', '1-1-1-1', 'SOS'];
  const FOODS = [['', '–'], ['Before', 'before food'], ['After', 'after food'], ['With', 'with food'], ['Empty stomach', 'empty stomach']];
  const dlg = document.getElementById('tpl-dialog');
  const form = document.getElementById('tpl-form');
  const meds = document.getElementById('tpl-meds');
  const err = document.getElementById('tpl-error');
  const del = document.getElementById('tpl-delete');
  let list = [];
  let editing = null; // template id, or null for a new one

  window.loadTemplates = async function loadTemplates() {
    try { list = (await api.templates()).templates; } catch { list = []; }
    renderList();
  };
  function renderList() {
    const el = document.getElementById('tpl-list');
    if (!el) return;
    el.innerHTML = list.length
      ? list.map((t) => `<li><span class="tpl-name">${esc(t.name)}</span>
          <span class="tpl-sub">${esc([(t.medicines || []).map((m) => m.generic).join(', '), (t.tests || []).length ? `${t.tests.length} test${t.tests.length > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ') || 'advice only')}</span>
          <button type="button" class="btn-link" data-tpl-edit="${esc(t.id)}">Edit</button></li>`).join('')
      : '<li class="muted">No templates yet. Add one for what you prescribe most.</li>';
  }
  const opt = (v, l, sel) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(l)}</option>`;
  function medRow(m = {}) {
    const row = document.createElement('div');
    row.className = 'tpl-med';
    const brand = m.brand ? `${m.brand} (${m.generic})` : m.generic || '';
    row.innerHTML = `
      <input data-k="generic" list="drug-list" placeholder="Medicine" aria-label="Medicine" value="${esc(brand)}" autocomplete="off">
      <input data-k="strength" placeholder="500 mg" aria-label="Strength" value="${esc(m.strength || '')}" maxlength="20">
      <select data-k="frequency" aria-label="When">${opt('', '–', !m.frequency)}${FREQS.map((f) => opt(f, f, m.frequency === f)).join('')}${m.frequency && !FREQS.includes(m.frequency) ? opt(m.frequency, m.frequency, true) : ''}</select>
      <input data-k="durationDays" type="number" min="1" max="365" placeholder="days" aria-label="Days" value="${esc(m.durationDays ?? '')}">
      <select data-k="food" aria-label="Food">${FOODS.map(([v, l]) => opt(v, l, (m.food || '') === v)).join('')}</select>
      <button type="button" class="btn btn-ghost btn-sm" data-tpl-rm aria-label="Remove this medicine">✕</button>`;
    meds.append(row);
    return row;
  }
  function open(t = null) {
    editing = t?.id || null;
    document.getElementById('tpl-title').textContent = t ? `Edit template: ${t.name}` : 'New template';
    form.elements.name.value = t?.name || '';
    const extra = (t?.trigger || []).filter((x) => x !== `${(t?.name || '').toLowerCase()} template`).map((x) => x.replace(/\s*template$/i, ''));
    form.elements.trigger.value = extra.join(', ');
    form.elements.tests.value = (t?.tests || []).join(', ');
    form.elements.advice.value = (t?.advice || []).join('\n');
    meds.innerHTML = '';
    (t?.medicines?.length ? t.medicines : [{}]).forEach((m) => medRow(m));
    err.hidden = true;
    del.hidden = !t;
    del.textContent = 'Delete template';
    delete del.dataset.armed;
    dlg.showModal();
    form.elements.name.focus();
  }
  function collect() {
    return {
      name: form.elements.name.value,
      trigger: form.elements.trigger.value.split(',').map((x) => x.trim()).filter(Boolean),
      tests: form.elements.tests.value,
      advice: form.elements.advice.value.split('\n'),
      medicines: [...meds.querySelectorAll('.tpl-med')].map((r) => Object.fromEntries([...r.querySelectorAll('[data-k]')].map((i) => [i.dataset.k, i.value.trim()]))),
    };
  }
  async function after(r) {
    list = r.templates;
    renderList();
    dlg.close();
    await refreshState(); // the visit's Template… picker and voice commands use the new list
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = editing ? await api.saveTemplate(editing, collect()) : await api.addTemplate(collect());
      await after(r);
      toast(`Template “${r.template.name}” saved. Say “${r.template.name} template” in a visit.`);
    } catch (x) {
      err.textContent = x.message;
      err.hidden = false;
      const f = x.data?.field;
      const target = f?.startsWith('med-') ? meds.querySelectorAll('.tpl-med')[Number(f.slice(4))]?.querySelector('input') : form.elements[f];
      target?.focus();
    }
  });
  // Two taps to delete, no browser pop-up: the button asks once more.
  del.addEventListener('click', async () => {
    if (!del.dataset.armed) {
      del.dataset.armed = '1';
      del.textContent = 'Tap again to delete';
      return;
    }
    try {
      const name = list.find((t) => t.id === editing)?.name;
      await after(await api.deleteTemplate(editing));
      toast(`Template “${name}” deleted.`);
    } catch (x) { showError(x); }
  });
  document.getElementById('tpl-add-med')?.addEventListener('click', () => medRow().querySelector('input').focus());
  meds.addEventListener('click', (e) => {
    if (!e.target.closest('[data-tpl-rm]')) return;
    e.target.closest('.tpl-med').remove();
    if (!meds.children.length) medRow();
  });
  dlg.addEventListener('click', (e) => { if (e.target.closest('[data-tpl-cancel]')) dlg.close(); });
  document.getElementById('tpl-new')?.addEventListener('click', () => open());
  document.getElementById('tpl-list')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tpl-edit]');
    if (b) open(list.find((t) => t.id === b.dataset.tplEdit));
  });
}

// ---------------------------------------------------------------- allergies (History › Alerts): + Add allergy, ✕ remove
{
  async function afterAllergy(r, msg) {
    state.card = r.card;
    if (r.visit) applyVisit(r.visit);
    renderAll();
    if (r.alerts?.length) onAlerts(r.alerts);
    toast(msg);
  }
  document.getElementById('card')?.addEventListener('click', async (e) => {
    const p = state.patient;
    if (!p) return;
    if (e.target.closest('[data-allergy-add]')) {
      const v = await askForm({
        title: `Add allergy: ${p.name}`,
        intro: 'Saved to the patient’s record; the safety check uses it at once. Or say: “isko sulfa se allergy hai”.',
        submit: 'Add allergy',
        fields: [
          { name: 'name', label: 'Allergic to', required: true, full: true, maxlength: 60, placeholder: 'e.g. Penicillin, Sulfa drugs, Ibuprofen, Dust', autocomplete: 'off' },
          { name: 'reaction', label: 'Reaction (optional)', full: true, maxlength: 60, placeholder: 'e.g. Rash, Swelling' },
        ],
      });
      if (!v) return;
      try {
        const r = await api.addAllergy(p.id, { name: v.name, reaction: v.reaction, visitId: state.visit?.id });
        await afterAllergy(r, r.added ? `Allergy added: ${v.name.trim()}.` : `${v.name.trim()} is already on the record.`);
      } catch (err) { showError(err); }
      return;
    }
    const del = e.target.closest('[data-allergy-del]');
    if (del) {
      // Two taps, no pop-up: the ✕ turns into "Remove?" first. Removing an allergy weakens the safety check.
      if (!del.dataset.armed) {
        del.dataset.armed = '1';
        del.textContent = 'Remove?';
        del.classList.add('armed');
        setTimeout(() => { if (del.isConnected) { delete del.dataset.armed; del.textContent = '✕'; del.classList.remove('armed'); } }, 4000);
        return;
      }
      try {
        const r = await api.removeAllergy(p.id, del.dataset.allergyDel, state.visit?.id);
        await afterAllergy(r, `Allergy removed: ${del.dataset.allergyDel}.`);
      } catch (err) { showError(err); }
    }
  });
}
