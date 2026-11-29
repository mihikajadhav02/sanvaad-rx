// Patient view (/p/:visitId): dosing explanation in the patient's language, dose chart with
// morning / afternoon / night icons, play aloud, teach-back. The doctor can turn the screen
// towards the patient (embedded in the workspace) or open it on its own.
import { speakPatient, stopPatientVoice, playHere } from './patient-voice.js';
import { ClipEngine, BrowserEngine, browserSpeechSupported, clipRecordingSupported } from './voice.js';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const visitId = location.pathname.split('/').pop();
const params = new URLSearchParams(location.search);
if (params.get('embed') === '1') document.body.classList.add('embedded');

const UI = {
  mr: { listen: 'ऐका', listening: 'बोलत आहे…', morning: 'सकाळ', afternoon: 'दुपार', night: 'रात्र', tbTitle: 'समजलं का?', answer: 'उत्तर बोला', times: (n) => `${n} वेळा`, ok: 'समजलं ✓', notYet: 'अजून नीट समजलं नाही ✗', heard: 'ऐकलं', draft: 'हे औषधपत्र अजून डॉक्टरांनी मंजूर केलेलं नाही.', voice: 'आवाज', ask: 'काही प्रश्न आहे?', askPh: 'उदा. ही गोळी जेवणापूर्वी की जेवणानंतर?', share: 'WhatsApp वर पाठवा', preview: 'संदेश पहा', voiceNote: 'आवाज संदेश (MP3)', toDoctor: 'डॉक्टरांकडे पाठवला' },
  hi: { listen: 'सुनिए', listening: 'बोल रहे हैं…', morning: 'सुबह', afternoon: 'दोपहर', night: 'रात', tbTitle: 'समझ आया?', answer: 'जवाब बोलिए', times: (n) => `${n} बार`, ok: 'समझ आया ✓', notYet: 'अभी ठीक से नहीं समझा ✗', heard: 'सुना', draft: 'यह पर्चा अभी डॉक्टर ने मंज़ूर नहीं किया है।', voice: 'आवाज़', ask: 'कोई सवाल है?', askPh: 'जैसे: यह गोली खाने से पहले या बाद में?', share: 'WhatsApp पर भेजें', preview: 'संदेश देखें', voiceNote: 'आवाज़ संदेश (MP3)', toDoctor: 'डॉक्टर को भेजा गया' },
  en: { listen: 'Listen', listening: 'Speaking…', morning: 'Morning', afternoon: 'Afternoon', night: 'Night', tbTitle: 'Did that make sense?', answer: 'Say your answer', times: (n) => `${n} time${n === 1 ? '' : 's'}`, ok: 'Understood ✓', notYet: 'Not quite yet ✗', heard: 'Heard', draft: 'The doctor has not approved this prescription yet.', voice: 'Voice', ask: 'Any question?', askPh: 'e.g. Before or after food?', share: 'Send on WhatsApp', preview: 'See the message', voiceNote: 'Voice note (MP3)', toDoctor: 'sent to the doctor' },
};
const FOOD_ICON = { After: '🍽️ ✓', Before: '⏳🍽️', Any: '🍽️' };

const state = { lang: null, ex: null, health: null, speaking: false, tbBusy: false, listenFor: 'teachback', share: null, pharm: null };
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
  $('#pv-docs').innerHTML = ex.pdf
    ? `<a class="pv-btn-link" href="${esc(ex.pdf.url)}" download="${esc(ex.pdf.filename)}">⬇ PDF</a> <a class="pv-btn-link" href="/print/visit/${esc(visitId)}/rx" target="_blank" rel="noopener">📄 A4</a>`
    : '';
  $('#pv-meds').innerHTML = ex.items
    .map(
      (it) => `<article class="med ${ex.teachback?.medId === it.medId ? 'tb-target' : ''}" data-med="${esc(it.medId)}">
        <div class="med-top"><h3>${esc(it.name)}${it.brand ? ` <span class="brand">(${esc(it.brand)})</span>` : ''}</h3>
          <button type="button" class="say" data-say="${esc(it.medId)}" aria-label="${esc(ui.listen)}" title="${esc(ui.listen)}">▶</button></div>
        ${chartHtml(it, ui)}
        <p class="line">${esc(it.text)}</p>
        ${it.food ? `<div class="food">${FOOD_ICON[it.food] || ''}</div>` : ''}
      </article>`,
    )
    .join('');
  $('#pv-tail').innerHTML = ex.tail.map((t) => `<p>${esc(t)}</p>`).join('');
  $('#pv-foot').textContent = `${ex.aiVoiceNote} · Sanvaad Rx · demo data`;

  $('#pv-ask').hidden = !ex.items.length;
  $('#pv-ask-title').textContent = ui.ask;
  $('#pv-ask-input').placeholder = ui.askPh;
  $('#pv-ask-mic').hidden = !engine;
  $('#pv-share').hidden = !ex.items.length;
  $('#pv-share-title').textContent = ui.share;
  $('#pv-share-preview').textContent = ui.preview;
  renderShare();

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

function renderShare() {
  const sh = state.share;
  const ui = UI[state.ex.lang];
  if (!sh) {
    $('#pv-share-links').innerHTML = '<span class="small">…</span>';
    return;
  }
  const REL = { patient: '', son: ' (son)', daughter: ' (daughter)', mother: ' (mother)', father: ' (father)', wife: ' (wife)', husband: ' (husband)' };
  $('#pv-share-links').innerHTML = [
    ...sh.links.map((l) => `<a class="pv-wa" href="${esc(l.url)}" target="_blank" rel="noopener">🟢 WhatsApp · ${esc(l.name)}${esc(REL[l.relation] ?? ` (${l.relation})`)}</a>`),
    sh.voiceNote?.url ? `<a class="pv-btn-link" href="${esc(sh.voiceNote.url)}" download="${esc(sh.voiceNote.filename)}">⬇ ${esc(ui.voiceNote)}</a>` : '',
  ].join('');
  $('#pv-share-msg').textContent = sh.message;
}

async function loadShare() {
  try {
    state.share = await getJSON(`/api/visits/${visitId}/share?lang=${state.ex.lang}`);
  } catch {
    state.share = null;
  }
  renderShare();
}

/** The patient's question: answered only from this prescription, else sent to the doctor. */
async function ask(text, source = 'typed') {
  const ui = UI[state.ex.lang];
  $('#pv-ask-q').textContent = `❓ ${text}`;
  $('#pv-ask-a').textContent = '…';
  const r = await getJSON(`/api/visits/${visitId}/question`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, source }) });
  if (r.intent === 'pharmacy') {
    $('#pv-ask-a').className = 'pv-ask-a ok';
    $('#pv-ask-a').textContent = `🛒 ${r.answer}`;
    startPharmacy(r);
    const info = await speakPatient(r.answer, r.ttsLang, { ttsProvider: state.ex.tts });
    setVoiceNote(info);
    return r;
  }
  $('#pv-ask-a').className = `pv-ask-a ${r.answered ? 'ok' : 'doctor'}`;
  $('#pv-ask-a').textContent = r.answered ? `💬 ${r.answer}` : `📨 ${r.answer} (${ui.toDoctor})`;
  const info = await speakPatient(r.answer, r.ttsLang, { ttsProvider: state.ex.tts, onState: onVoiceState });
  if (info.blocked) showBlocked(info.url);
  setVoiceNote(info);
  return r;
}

// ---------------------------------------------------------------- pharmacy (demo)
const PH_UI = {
  mr: { title: 'औषधं घरी मागवा (डेमो)', pin: 'पिनकोड', order: 'हे निवडा', pickup: 'दुकानातून घ्या', km: 'किमी', min: 'मिनिटं' },
  hi: { title: 'दवाइयां घर मंगवाइए (डेमो)', pin: 'पिनकोड', order: 'यह चुनें', pickup: 'दुकान से लें', km: 'किमी', min: 'मिनट' },
  en: { title: 'Order your medicines (demo)', pin: 'Pincode', order: 'Choose', pickup: 'Pickup only', km: 'km', min: 'min' },
};

function startPharmacy(r) {
  state.pharm = { lang: r.ttsLang || 'en', pincode: null, list: null, order: null };
  const ui = PH_UI[state.ex.lang];
  $('#pv-pharm').hidden = false;
  $('#pv-pharm-title').textContent = `🛒 ${ui.title}`;
  $('#pv-pin').placeholder = `${ui.pin}${r.pincodeOnRecord ? ` (${r.pincodeOnRecord})` : ''}`;
  $('#pv-pharm-list').innerHTML = '';
  $('#pv-pharm-status').textContent = '';
  $('#pv-pharm').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function submitPincode(text) {
  const p = state.pharm;
  const ui = PH_UI[state.ex.lang];
  try {
    const r = await getJSON('/api/pharmacy/pincode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, lang: p.lang }) });
    p.pincode = r.pincode;
    p.list = r.pharmacies;
    $('#pv-pin').value = r.pincode;
    // The patient chooses; no fees or commissions are shown, and the doctor is not involved.
    $('#pv-pharm-list').innerHTML = r.pharmacies
      .map((ph, i) => `<button type="button" class="pv-ph" data-ph="${esc(ph.id)}"><span class="n">${i + 1}</span>
        <span class="nm">${esc(ph.name)}</span>
        <span class="small">${esc(ph.distanceKm)} ${ui.km} · ${ph.delivery ? `🛵 ${esc(ph.etaMinutes)} ${ui.min}` : `🏪 ${ui.pickup}`}${ph.note ? ` · ${esc(ph.note)}` : ''}</span></button>`)
      .join('');
    await speakPatient(r.say, p.lang, { ttsProvider: state.ex.tts });
    return r;
  } catch (e) {
    $('#pv-pharm-status').textContent = e.message;
    return null;
  }
}

async function choosePharmacy(body) {
  const p = state.pharm;
  try {
    const r = await getJSON(`/api/visits/${visitId}/pharmacy/order`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, pincode: p.pincode, lang: p.lang }) });
    p.order = r.order;
    document.querySelectorAll('.pv-ph').forEach((b) => b.classList.toggle('chosen', b.dataset.ph === r.order.pharmacyId));
    $('#pv-pharm-status').className = 'pv-pharm-status ok';
    $('#pv-pharm-status').textContent = `✅ ${r.say}`;
    await speakPatient(r.say, p.lang, { ttsProvider: state.ex.tts });
    return r;
  } catch (e) {
    $('#pv-pharm-status').textContent = e.message;
    return null;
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
  $('#pv-voice').classList.toggle('err', Boolean(info.error));
}

const VOICE_STATE = {
  mr: { generating: 'आवाज तयार होत आहे…', error: 'आवाज तयार झाला नाही' },
  hi: { generating: 'आवाज़ तैयार हो रही है…', error: 'आवाज़ नहीं बन पाई' },
  en: { generating: 'Generating voice…', error: 'Voice failed' },
};
function onVoiceState(st, msg) {
  const L = VOICE_STATE[state.ex.lang] || VOICE_STATE.en;
  const el = $('#pv-voice');
  if (st === 'generating') {
    el.textContent = `⏳ ${L.generating}`;
    el.classList.remove('err');
  } else if (st === 'error') {
    el.textContent = `⚠️ ${L.error}: ${msg}`;
    el.classList.add('err');
  }
}

/** Sound was blocked: show the big button; a tap on this page always plays. */
let blockedWaiters = [];
function showBlocked(url) {
  $('#pv-blocked').hidden = false;
  $('#pv-blocked-play').onclick = async () => {
    $('#pv-blocked').hidden = true;
    const waiters = blockedWaiters;
    blockedWaiters = [];
    state.speaking = true;
    render();
    await playHere(url);
    state.speaking = false;
    render();
    waiters.forEach((w) => w(true));
  };
}
/** For sample visits: wait until the blocked audio is tapped (or give up after `ms`). */
function waitForTap(ms) {
  return new Promise((resolve) => {
    blockedWaiters.push(resolve);
    setTimeout(() => resolve(false), ms);
  });
}

// ---------------------------------------------------------------- speech
async function say(text) {
  state.speaking = true;
  render();
  try {
    const info = await speakPatient(text, state.ex.lang, { ttsProvider: state.ex.tts, onState: onVoiceState });
    if (info.blocked) showBlocked(info.url);
    else $('#pv-blocked').hidden = true;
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
    if (state.listenFor === 'pincode') return submitPincode(text);
    if (state.listenFor === 'pharmacy') return choosePharmacy({ text });
    if (state.listenFor === 'question') {
      $('#pv-ask-input').value = text;
      await ask(text, 'voice');
      return;
    }
    $('#pv-tb-status').textContent = `🎤 “${text}”`;
    await submitAnswer({ text, source: 'voice' });
  };
  if (state.health?.providers.voice === 'openai' && clipRecordingSupported()) {
    engine = new ClipEngine({
      onSegment: async (seg) => {
        $('#pv-tb-status').textContent = '…';
        try {
          const res = await fetch(`/api/stt?speaker=patient&lang=${state.listenFor === 'question' ? state.ex.patient.language : state.ex.lang}`, { method: 'POST', headers: { 'Content-Type': seg.blob.type || 'audio/webm' }, body: seg.blob });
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
  state.share = null;
  render();
  loadShare();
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
  $('#pv-pin-go').addEventListener('click', () => {
    const t = $('#pv-pin').value.trim();
    if (t) submitPincode(t);
  });
  $('#pv-pin').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('#pv-pin-go').click();
  });
  $('#pv-pin-mic').addEventListener('click', async () => {
    if (!engine) return;
    state.listenFor = state.pharm?.list ? 'pharmacy' : 'pincode';
    try {
      await engine.listenOnce(`${state.ex.patient.language}-IN`);
    } catch (e) {
      $('#pv-pharm-status').textContent = e.message;
    }
  });
  $('#pv-pharm-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ph]');
    if (b) choosePharmacy({ pharmacyId: b.dataset.ph });
  });
  $('#pv-ask-send').addEventListener('click', () => {
    const t = $('#pv-ask-input').value.trim();
    if (t) ask(t, 'typed');
  });
  $('#pv-ask-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('#pv-ask-send').click();
  });
  $('#pv-ask-mic').addEventListener('click', async () => {
    if (!engine) return;
    if (engine.active) return engine.stop();
    state.listenFor = 'question';
    $('#pv-ask-q').textContent = '🎤 …';
    try {
      await engine.listenOnce(`${state.ex.patient.language}-IN`);
    } catch (e) {
      $('#pv-ask-q').textContent = e.message;
    }
  });
  $('#pv-tb-mic').addEventListener('click', async () => {
    if (!engine) return;
    if (engine.active) return engine.stop();
    state.listenFor = 'teachback';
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
  /** Plays the explanation; if the browser blocks sound, shows ▶ and waits up to 12 s for a tap. */
  playAll: async () => {
    const info = await playAll();
    if (info?.blocked) info.tapped = await waitForTap(12000);
    return info;
  },
  teachBack: (answer) => teachBack(answer),
  ask: async (text) => {
    $('#pv-ask').scrollIntoView({ behavior: 'smooth', block: 'center' });
    for (const ch of text) {
      $('#pv-ask-input').value += ch;
      await new Promise((r) => setTimeout(r, 30));
    }
    return ask(text, 'sample');
  },
  showShare: () => $('#pv-share').scrollIntoView({ behavior: 'smooth', block: 'center' }),
  /** Sample visit: "Dawai mangwa do" -> spoken pincode -> spoken choice. */
  order: async (request, pincodeSaid, choiceSaid) => {
    await window.sanvaadPatient.ask(request);
    const slow = async (el, text) => {
      el.value = '';
      for (const ch of text) {
        el.value += ch;
        await new Promise((r) => setTimeout(r, 40));
      }
    };
    await slow($('#pv-pin'), pincodeSaid);
    await submitPincode(pincodeSaid);
    $('#pv-pharm-status').textContent = `🎤 “${choiceSaid}”`;
    await new Promise((r) => setTimeout(r, 900));
    return choosePharmacy({ text: choiceSaid });
  },
  get explanation() {
    return state.ex;
  },
};
