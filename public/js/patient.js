// Patient view (/p/:visitId): dosing explanation in the patient's language, dose chart with
// morning / afternoon / night icons, play aloud, teach-back. The doctor can turn the screen
// towards the patient (embedded in the workspace) or open it on its own.
import { speakPatient, stopPatientVoice } from './patient-voice.js';
import { ClipEngine, BrowserEngine, browserSpeechSupported, clipRecordingSupported } from './voice.js';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const visitId = location.pathname.split('/').pop();
const params = new URLSearchParams(location.search);
if (params.get('embed') === '1') document.body.classList.add('embedded');

const UI = {
  mr: { listen: 'ऐका', listening: 'बोलत आहे…', morning: 'सकाळ', afternoon: 'दुपार', night: 'रात्र', tbTitle: 'समजलं का?', answer: 'उत्तर बोला', times: (n) => `${n} वेळा`, ok: 'समजलं ✓', notYet: 'अजून नीट समजलं नाही ✗', heard: 'ऐकलं', draft: 'हे औषधपत्र अजून डॉक्टरांनी मंजूर केलेलं नाही.', voice: 'आवाज' },
  hi: { listen: 'सुनिए', listening: 'बोल रहे हैं…', morning: 'सुबह', afternoon: 'दोपहर', night: 'रात', tbTitle: 'समझ आया?', answer: 'जवाब बोलिए', times: (n) => `${n} बार`, ok: 'समझ आया ✓', notYet: 'अभी ठीक से नहीं समझा ✗', heard: 'सुना', draft: 'यह पर्चा अभी डॉक्टर ने मंज़ूर नहीं किया है।', voice: 'आवाज़' },
  en: { listen: 'Listen', listening: 'Speaking…', morning: 'Morning', afternoon: 'Afternoon', night: 'Night', tbTitle: 'Did that make sense?', answer: 'Say your answer', times: (n) => `${n} time${n === 1 ? '' : 's'}`, ok: 'Understood ✓', notYet: 'Not quite yet ✗', heard: 'Heard', draft: 'The doctor has not approved this prescription yet.', voice: 'Voice' },
};
const FOOD_ICON = { After: '🍽️ ✓', Before: '⏳🍽️', Any: '🍽️' };

const state = { lang: null, ex: null, health: null, speaking: false, tbBusy: false };
let engine = null;

async function getJSON(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  return data;
}

// ---------------------------------------------------------------- render
function chartHtml(item, ui) {
  const c = item.chart;
  const slot = (on, icon, label) => `<div class="slot ${on ? 'on' : 'off'}"><span class="ico" aria-hidden="true">${icon}</span><span>${esc(label)}</span>${on ? `<strong>${esc(item.dose || '1')}</strong>` : '<span class="x" aria-hidden="true">—</span>'}</div>`;
  if (c.note === 'SOS') return `<div class="chart sos">⚠️ ${esc(item.text.split(':')[1] || '')}</div>`;
  return `<div class="chart" aria-label="dose chart">${slot(c.morning, '🌅', ui.morning)}${slot(c.afternoon, '☀️', ui.afternoon)}${slot(c.night, '🌙', ui.night)}${c.note ? `<div class="slot note">${esc(c.note)}</div>` : ''}</div>`;
}

function render() {
  const ex = state.ex;
  const ui = UI[ex.lang];
  document.documentElement.lang = ex.lang;
  $('#pv-clinic').textContent = `${ex.clinic} · ${ex.doctor}`;
  $('#pv-name').textContent = ex.patient.name;
  document.querySelectorAll('[data-lang]').forEach((b) => b.classList.toggle('active', b.dataset.lang === ex.lang));
  $('#pv-draft').hidden = ex.approved;
  $('#pv-draft').textContent = ui.draft;
  $('#pv-play-label').textContent = state.speaking ? ui.listening : ui.listen;
  $('#pv-intro').textContent = ex.intro;
  $('#pv-meds').innerHTML = ex.items
    .map(
      (it) => `<article class="med ${ex.teachback?.medId === it.medId ? 'tb-target' : ''}" data-med="${esc(it.medId)}">
        <div class="med-top"><h3>${esc(it.name)}${it.brand ? ` <span class="brand">(${esc(it.brand)})</span>` : ''}</h3>
          <button type="button" class="say" data-say="${esc(it.medId)}" aria-label="${esc(ui.listen)}">🔊</button></div>
        ${chartHtml(it, ui)}
        <p class="line">${esc(it.text)}</p>
        ${it.food ? `<div class="food">${FOOD_ICON[it.food] || ''}</div>` : ''}
      </article>`,
    )
    .join('');
  $('#pv-tail').innerHTML = ex.tail.map((t) => `<p>${esc(t)}</p>`).join('');
  $('#pv-foot').textContent = `${ex.aiVoiceNote} · Sanvaad Rx · demo data`;

  const tb = ex.teachback;
  $('#pv-tb').hidden = !tb;
  if (tb) {
    $('#pv-tb-title').textContent = ui.tbTitle;
    $('#pv-tb-q').textContent = tb.question;
    $('#pv-tb-nums').innerHTML = [1, 2, 3, 4].map((n) => `<button type="button" data-count="${n}">${esc(ui.times(n))}</button>`).join('');
    $('#pv-tb-mic').hidden = !engine;
    $('#pv-tb-mic').title = ui.answer;
    renderResult();
  }
}

function renderResult() {
  const r = state.ex.teachbackResult;
  const ui = UI[state.ex.lang];
  const el = $('#pv-tb-result');
  if (!r) {
    el.className = 'pv-tb-result';
    el.textContent = '';
    return;
  }
  const last = r.attempts.at(-1);
  el.className = `pv-tb-result ${r.passed ? 'pass' : 'fail'}`;
  el.textContent = `${r.passed ? ui.ok : ui.notYet} · ${ui.heard}: “${last.answer}”`;
}

function setVoiceNote(info) {
  const ui = UI[state.ex.lang];
  const label = info.engine === 'openai' ? 'OpenAI (AI-generated)' : info.engine === 'browser' ? `${info.voice} (browser)` : '—';
  $('#pv-voice').textContent = `${ui.voice}: ${label}${info.note ? ` · ${info.note}` : ''}`;
}

// ---------------------------------------------------------------- speech
async function say(text) {
  state.speaking = true;
  render();
  try {
    const info = await speakPatient(text, state.ex.lang, { ttsProvider: state.ex.tts });
    setVoiceNote(info);
    return info;
  } finally {
    state.speaking = false;
    render();
  }
}

async function playAll() {
  return say(state.ex.fullText);
}

// ---------------------------------------------------------------- teach-back
async function submitAnswer(body) {
  const r = await getJSON(`/api/visits/${visitId}/teachback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, lang: state.ex.lang }) });
  const ex = await getJSON(`/api/visits/${visitId}/explain?lang=${state.ex.lang}`);
  state.ex.teachbackResult = ex.teachbackResult;
  renderResult();
  await say(r.say);
  if (r.retry) {
    $('#pv-tb-status').textContent = r.question;
    await say(r.question);
  }
  return r;
}

/** Ask the teach-back question aloud, then listen for one answer (or wait for a tap). */
async function teachBack(simulatedAnswer = null) {
  const tb = state.ex.teachback;
  if (!tb || state.tbBusy) return null;
  state.tbBusy = true;
  try {
    await say(tb.question);
    if (simulatedAnswer) {
      $('#pv-tb-status').textContent = `🎤 “${simulatedAnswer}”`;
      await new Promise((r) => setTimeout(r, 900));
      return await submitAnswer({ text: simulatedAnswer, source: 'sample' });
    }
    return null;
  } finally {
    state.tbBusy = false;
  }
}

function setupEngine() {
  const onText = async (text) => {
    $('#pv-tb-status').textContent = `🎤 “${text}”`;
    await submitAnswer({ text, source: 'voice' });
  };
  if (state.health?.providers.voice === 'openai' && clipRecordingSupported()) {
    engine = new ClipEngine({
      onSegment: async (seg) => {
        $('#pv-tb-status').textContent = '…';
        try {
          const res = await fetch(`/api/stt?speaker=patient&lang=${state.ex.lang}`, { method: 'POST', headers: { 'Content-Type': seg.blob.type || 'audio/webm' }, body: seg.blob });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'transcription failed');
          if (data.text) await onText(data.text);
        } catch (e) {
          $('#pv-tb-status').textContent = `${e.message}. Tap a number below.`;
        }
      },
      onLevel: (v) => $('#pv-tb-mic').style.setProperty('--level', String(v)),
      onState: (s) => $('#pv-tb-mic').classList.toggle('on', s !== 'off'),
    });
  } else if (browserSpeechSupported()) {
    engine = new BrowserEngine({
      onText: ({ text }) => onText(text),
      onInterim: (t) => ($('#pv-tb-status').textContent = `🎤 ${t}`),
      onState: (s) => $('#pv-tb-mic').classList.toggle('on', s !== 'off'),
      onError: (e) => ($('#pv-tb-status').textContent = e.message),
    });
  }
}

// ---------------------------------------------------------------- init
async function load(lang) {
  state.ex = await getJSON(`/api/visits/${visitId}/explain${lang ? `?lang=${lang}` : ''}`);
  state.lang = state.ex.lang;
  render();
}

async function init() {
  try {
    state.health = await getJSON('/api/health');
  } catch {
    state.health = null;
  }
  try {
    await load(params.get('lang'));
  } catch (e) {
    $('#pv-name').textContent = e.status === 404 ? 'Visit not found' : e.message;
    return;
  }
  setupEngine();
  render();

  document.querySelectorAll('[data-lang]').forEach((b) => b.addEventListener('click', () => {
    stopPatientVoice();
    load(b.dataset.lang);
  }));
  $('#pv-play').addEventListener('click', () => (state.speaking ? stopPatientVoice() : playAll()));
  $('#pv-meds').addEventListener('click', (e) => {
    const b = e.target.closest('[data-say]');
    if (b) say(state.ex.items.find((i) => i.medId === b.dataset.say).text);
  });
  $('#pv-tb-nums').addEventListener('click', (e) => {
    const b = e.target.closest('[data-count]');
    if (b) submitAnswer({ count: Number(b.dataset.count), text: b.textContent, source: 'tap' });
  });
  $('#pv-tb-mic').addEventListener('click', async () => {
    if (!engine) return;
    if (engine.active) return engine.stop();
    await say(state.ex.teachback.question);
    $('#pv-tb-status').textContent = '🎤 …';
    try {
      await engine.listenOnce(`${{ mr: 'mr', hi: 'hi', en: 'en' }[state.ex.lang]}-IN`);
    } catch (e) {
      $('#pv-tb-status').textContent = e.message;
    }
  });
}

// Used by the workspace (sample visits) when this page is embedded.
window.sanvaadPatient = {
  ready: init(),
  playAll: () => playAll(),
  teachBack: (answer) => teachBack(answer),
  get explanation() {
    return state.ex;
  },
};
