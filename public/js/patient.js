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

const state = { lang: null, ex: null, health: null, speaking: false, tbBusy: false, listenFor: 'teachback', share: null, pharm: null, care: null };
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
  showEmergency(ex.emergency?.text || null);
  // An amended prescription: always the latest confirmed version, marked "updated".
  const UPD = { mr: (v) => `अद्ययावत केलेलं औषधपत्र (आवृत्ती ${v})`, hi: (v) => `अपडेट किया गया पर्चा (संस्करण ${v})`, en: (v) => `Updated prescription (version ${v})` };
  let badge = $('#pv-updated');
  if (!badge) {
    badge = document.createElement('div');
    badge.id = 'pv-updated';
    badge.className = 'pv-updated';
    $('#pv-intro').before(badge);
  }
  badge.hidden = !ex.version;
  if (ex.version) badge.textContent = `🔄 ${UPD[ex.lang](ex.version.v)} · ${new Date(ex.version.at).toLocaleString(ex.lang === 'en' ? 'en-IN' : `${ex.lang}-IN`, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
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
  $('#pv-share').hidden = !ex.items.length || !ex.confirmed; // sharing needs the doctor's confirmation
  $('#pv-blocked-play').textContent = { mr: '▶ स्पष्टीकरण ऐका', hi: '▶ जानकारी सुनिए', en: '▶ Play explanation' }[ex.lang];
  $('#pv-blocked-hint').textContent = { mr: 'ब्राउझरने आवाज थांबवला: ऐकण्यासाठी टॅप करा.', hi: 'ब्राउज़र ने आवाज़ रोकी: सुनने के लिए टैप करें।', en: 'Your browser blocked sound: tap to play.' }[ex.lang];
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

/** Danger signs: "call 108 / go to the nearest hospital" in the patient's language, with a tap-to-call button. */
function showEmergency(text) {
  const box = $('#pv-emergency');
  box.hidden = !text;
  if (text) box.innerHTML = `⚠ ${esc(text)}<br><a class="pv-call" href="tel:108">📞 108</a>`;
}

// ---------------------------------------------------------------- your questions and the doctor's answers
const QS = {
  mr: { title: 'तुमचे प्रश्न', waiting: 'डॉक्टरांच्या उत्तराची वाट पाहत आहोत…', doctor: 'डॉक्टरांचं उत्तर', rx: 'औषधपत्रातून', play: '▶ ऐका', wa: 'WhatsApp वर पाठवा' },
  hi: { title: 'आपके सवाल', waiting: 'डॉक्टर के जवाब का इंतज़ार…', doctor: 'डॉक्टर का जवाब', rx: 'पर्चे से', play: '▶ सुनिए', wa: 'WhatsApp पर भेजें' },
  en: { title: 'Your questions', waiting: 'Waiting for the doctor’s answer…', doctor: 'Doctor’s answer', rx: 'From your prescription', play: '▶ Listen', wa: 'Send on WhatsApp' },
};
let qsTimer = null;
const seenAnswers = new Set();
async function loadQuestions() {
  let r;
  try {
    r = await getJSON(`/api/visits/${visitId}/questions`);
  } catch {
    return;
  }
  const t = QS[state.ex?.lang] || QS.en;
  const items = r.questions || [];
  $('#pv-qs').innerHTML = items.length ? `<h3>${t.title}</h3>${items.map((q) => `<div class="pv-q ${q.answer ? 'done' : 'wait'}">
      <div class="pv-q-text">❓ ${esc(q.text)}</div>
      ${q.answer ? `<div class="pv-q-ans"><span class="pv-q-by">${q.by === 'doctor' ? t.doctor : t.rx}</span> 💬 ${esc(q.answer)}</div>
        <div class="pv-q-row"><button type="button" class="pv-btn-link" data-q-play="${esc(q.id)}">${t.play}</button>${q.waUrl ? `<a class="pv-wa" href="${esc(q.waUrl)}" target="_blank" rel="noopener">🟢 ${t.wa}</a>` : ''}</div>`
        : `<div class="pv-q-wait">⏳ ${t.waiting}</div>`}
    </div>`).join('')}` : '';
  state.questions = items;
  const newlyAnswered = items.filter((q) => q.by === 'doctor' && q.answer && !seenAnswers.has(q.id));
  newlyAnswered.forEach((q) => seenAnswers.add(q.id));
  // Keep checking while the doctor still has to answer.
  clearTimeout(qsTimer);
  if (items.some((q) => !q.answer)) qsTimer = setTimeout(loadQuestions, 15000);
  return newlyAnswered;
}

/** The patient's question: answered only from this prescription, else sent to the doctor. */
async function ask(text, source = 'typed') {
  const ui = UI[state.ex.lang];
  $('#pv-ask-q').textContent = `❓ ${text}`;
  $('#pv-ask-a').textContent = '…';
  const r = await getJSON(`/api/visits/${visitId}/question`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, source, lang: state.ex.lang }) });
  loadQuestions();
  if (r.emergency) {
    // Danger signs in the question: the 108 message first, before anything else.
    showEmergency(r.answer);
    $('#pv-ask-a').className = 'pv-ask-a doctor';
    $('#pv-ask-a').textContent = `⚠ ${r.answer}`;
    $('#pv-emergency').scrollIntoView({ behavior: 'smooth', block: 'start' });
    const info = await speakPatient(r.answer, r.ttsLang, { ttsProvider: state.ex.tts, onState: onVoiceState });
    if (info.blocked) showBlocked(info.url);
    return r;
  }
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
    const url = p.refill ? `/api/patients/${state.ex.patient.id}/refill-order` : `/api/visits/${visitId}/pharmacy/order`;
    const r = await getJSON(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, pincode: p.pincode, lang: p.lang, visitId }) });
    p.order = r.order;
    document.querySelectorAll('.pv-ph').forEach((b) => b.classList.toggle('chosen', b.dataset.ph === r.order.pharmacyId));
    $('#pv-pharm-status').className = 'pv-pharm-status ok';
    $('#pv-pharm-status').textContent = `✅ ${r.say}`;
    if (r.chemist?.url) {
      const label = { mr: `${r.order.pharmacy} ला WhatsApp वर चिठ्ठी पाठवा`, hi: `${r.order.pharmacy} को WhatsApp पर पर्ची भेजें`, en: `Send the prescription to ${r.order.pharmacy} on WhatsApp` }[state.ex.lang] || '';
      const a = document.createElement('a');
      a.className = 'pv-cost-btn pv-chemist-wa'; a.href = r.chemist.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = `🟢 ${label}`;
      a.style.cssText = 'display:inline-block;margin-top:0.6rem;background:#25d366;border-color:#25d366;color:#06301a;line-height:1.3;';
      $('#pv-pharm-status').append(document.createElement('br'), a);
    }
    loadCost();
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
function recordPlay(kind, info) {
  if (!info || info.blocked || info.engine === 'none') return;
  fetch(`/api/visits/${visitId}/played`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, engine: info.engine }) }).catch(() => {});
}

async function say(text, kind = null) {
  state.speaking = true;
  render();
  try {
    const info = await speakPatient(text, state.ex.lang, { ttsProvider: state.ex.tts, onState: onVoiceState });
    if (kind) recordPlay(kind, info);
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
  if (!state.ex?.fullText) return { blocked: false, skipped: true }; // nothing confirmed to explain yet
  return say(state.ex.fullText, 'explanation');
}

// ---------------------------------------------------------------- reminders + refills
const CARE_UI = {
  mr: { rem: 'आजची औषधं (आठवण)', play: '▶ आजची आठवण ऐका', refill: 'औषध संपत आहे', est: 'अंदाजे', reorder: 'पुन्हा मागवा', yes: '🎤 "हो" म्हणा' },
  hi: { rem: 'आज की दवाइयां (याद)', play: '▶ आज की याद सुनिए', refill: 'दवा ख़त्म होने वाली है', est: 'अंदाज़न', reorder: 'दोबारा मंगवाएं', yes: '🎤 "हाँ" बोलिए' },
  en: { rem: 'Today’s reminders', play: '▶ Play today’s reminder', refill: 'Running out', est: 'estimated', reorder: 'Reorder', yes: '🎤 Say "yes"' },
};
const SLOT_ICON = { morning: '🌅', afternoon: '☀️', night: '🌙', weekly: '📅', sos: '⚠️' };

async function loadCare() {
  try {
    state.care = await getJSON(`/api/visits/${visitId}/aftercare?lang=${state.ex.lang}`);
  } catch {
    state.care = null;
  }
  renderCare();
}

function renderCare() {
  const c = state.care;
  const ui = CARE_UI[state.ex.lang];
  $('#pv-rem').hidden = !c?.schedule.length;
  $('#pv-refill').hidden = !c?.refills.some((r) => r.alert);
  if (!c) return;
  $('#pv-rem-title').textContent = `⏰ ${ui.rem}`;
  $('#pv-rem-play').textContent = ui.play;
  $('#pv-rem-grid').innerHTML = c.schedule
    .map((sl) => `<div class="rem-slot"><div class="rem-h">${SLOT_ICON[sl.slot]} ${esc(sl.label)}</div><ul>${sl.items.map((i) => `<li><strong>${esc(i.name)}</strong> · ${esc(i.amount)}${i.food ? ` · ${esc(i.food)}` : ''}</li>`).join('')}</ul></div>`)
    .join('');
  const due = c.refills.filter((r) => r.alert);
  $('#pv-refill').innerHTML = due.length
    ? `<h2>💊 ${esc(ui.refill)}</h2>${due.map((r) => `<div class="refill-row"><span>${esc(r.say.split('.')[0])}.${r.estimated ? ` <span class="small">(${esc(ui.est)})</span>` : ''}</span></div>`).join('')}
       <div class="refill-actions"><button type="button" class="pv-btn-link" data-refill-say aria-label="Play">▶</button>
       <button type="button" class="pv-btn" data-refill-go>${esc(ui.reorder)}</button>
       ${engine ? `<button type="button" class="pv-mic small-mic" data-refill-mic title="${esc(ui.yes)}">🎤</button><span class="small">${esc(ui.yes)}</span>` : ''}</div>`
    : '';
}

function startRefill() {
  startPharmacy({ ttsLang: state.ex.lang, pincodeOnRecord: null, answer: '' });
  state.pharm.refill = true;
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
async function teachBack(simulatedAnswer = null, { sayLine = null } = {}) {
  const tb = state.ex.teachback;
  if (!tb || state.tbBusy) return null;
  state.tbBusy = true;
  try {
    await say(tb.question);
    if (simulatedAnswer) {
      $('#pv-tb-status').textContent = `🎤 “${simulatedAnswer}”`;
      await Promise.all([sayLine?.(simulatedAnswer), new Promise((r) => setTimeout(r, 900))]);
      return await submitAnswer({ text: simulatedAnswer, source: 'sample' });
    }
    return null;
  } finally {
    state.tbBusy = false;
  }
}

function setupEngine() {
  const onText = async (text) => {
    if (state.listenFor === 'refill') {
      if (/^(?:\s*(?:हो|होय|हाँ|हां|हा|ho|hoy|haan|han|ha|yes|ok|okay|ji|जी)\b)/iu.test(text.trim())) return startRefill();
      return;
    }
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
const COST_UI = {
  mr: { title: 'औषधांचा खर्च', sum: (g, b) => `जेनेरिक: सुमारे ₹${g} · ब्रँड: सुमारे ₹${b}`, online: 'ऑनलाइन मागवा', near: 'जवळच्या दुकानात पाठवा', note: 'डेमो अंदाज. कोणतं दुकान, हे तुम्ही ठरवा.', st: { received: 'दुकानाला चिठ्ठी मिळाली', ready: 'औषधं तयार आहेत, जाऊन घ्या', collected: 'औषधं घेतली' } },
  hi: { title: 'दवाइयों का खर्च', sum: (g, b) => `जेनेरिक: लगभग ₹${g} · ब्रांड: लगभग ₹${b}`, online: 'ऑनलाइन मंगवाएं', near: 'पास की दुकान पर भेजें', note: 'डेमो अनुमान। कौन सी दुकान, यह आप चुनें।', st: { received: 'दुकान को पर्ची मिल गई', ready: 'दवाइयां तैयार हैं, जाकर ले लें', collected: 'दवाइयां ले लीं' } },
  en: { title: 'What your medicines cost', sum: (g, b) => `Generic: about ₹${g} · Brand: about ₹${b}`, online: 'Order online', near: 'Send to a nearby pharmacy', note: 'Demo estimates. You choose the pharmacy.', st: { received: 'The pharmacy has your prescription', ready: 'Your medicines are ready to pick up', collected: 'Collected' } },
};
async function loadCost() {
  const ui = COST_UI[state.ex.lang] || COST_UI.en;
  try {
    const cart = await getJSON(`/api/visits/${visitId}/cart`);
    if (!cart.totalGeneric) return;
    $('#pv-cost').hidden = false;
    $('#pv-cost-title').textContent = ui.title;
    $('#pv-cost-sum').textContent = ui.sum(cart.totalGeneric, cart.totalBrand || cart.totalGeneric);
    $('#pv-cost-online').textContent = ui.online;
    $('#pv-cost-online').href = `/cart/${visitId}`;
    $('#pv-cost-near').textContent = ui.near;
    $('#pv-cost-note').textContent = ui.note;
    const { orders } = await getJSON(`/api/visits/${visitId}/orders`);
    const last = orders[orders.length - 1];
    const st = last && (ui.st[last.status] || (last.status === 'sent (demo)' ? ui.st.received : null));
    $('#pv-cost-status').textContent = st ? `${last.status === 'ready' ? '✅' : '🕒'} ${last.pharmacy}: ${st}` : '';
  } catch {
    $('#pv-cost').hidden = true; // not approved yet, or offline: just don't show it
  }
}

async function load(lang) {
  state.ex = await getJSON(`/api/visits/${visitId}/explain${lang ? `?lang=${lang}` : ''}`);
  state.lang = state.ex.lang;
  state.share = null;
  render();
  loadShare();
  loadCare();
  loadQuestions();
  loadCost();
}

/** Nothing to show: say why, in all three languages, without the player or language switch. */
function showLoadError(e) {
  const notFound = e.status === 404;
  document.querySelector('.pv-langs').hidden = true;
  $('#pv-clinic').textContent = 'Sanvaad Rx';
  $('#pv-name').textContent = notFound ? 'Link not found' : 'Could not load';
  const lines = notFound
    ? ['ही लिंक सापडली नाही. कृपया क्लिनिकला विचारा.', 'यह लिंक नहीं मिला। कृपया क्लिनिक से पूछें।', 'This link was not found. It may be mistyped, or the clinic reset its demo data. Please ask the clinic for a new link.']
    : ['क्लिनिकशी संपर्क होत नाही. थोड्या वेळाने पुन्हा प्रयत्न करा.', 'क्लिनिक से संपर्क नहीं हो पा रहा। थोड़ी देर बाद फिर कोशिश करें।', `Could not reach the clinic (${e.message}). Check the connection and try again.`];
  document.querySelector('.pv-main').innerHTML = `<div class="pv-empty">${lines.map((l) => `<p>${l.replace(/[<>&]/g, '')}</p>`).join('')}${notFound ? '' : '<button type="button" class="pv-play" onclick="location.reload()">↻ Retry</button>'}</div>`;
}

// Installable: this patient's own manifest (home-screen icon opens their page), app shell cached.
if (/^\/p\/[\w-]+$/.test(location.pathname)) document.querySelector('#pv-manifest')?.setAttribute('href', `${location.pathname}/manifest.webmanifest`);
if ('serviceWorker' in navigator && !window.frameElement) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Large text toggle (remembered on this phone).
function setBig(on) {
  document.documentElement.classList.toggle('big-text', on);
  $('#pv-big').setAttribute('aria-pressed', String(on));
  try {
    localStorage.setItem('sanvaad.bigText', on ? '1' : '0');
  } catch {}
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
    showLoadError(e);
    return;
  }
  setupEngine();
  render();
  setBig((() => { try { return localStorage.getItem('sanvaad.bigText') === '1'; } catch { return false; } })());
  $('#pv-big').addEventListener('click', () => setBig(!document.documentElement.classList.contains('big-text')));

  document.querySelectorAll('[data-lang]').forEach((b) => b.addEventListener('click', () => {
    stopPatientVoice();
    load(b.dataset.lang);
  }));
  $('#pv-play').addEventListener('click', () => (state.speaking ? stopPatientVoice() : playAll()));
  $('#pv-meds').addEventListener('click', (e) => {
    const b = e.target.closest('[data-say]');
    if (b) say(state.ex.items.find((i) => i.medId === b.dataset.say).text, 'medicine');
  });
  $('#pv-tb-nums').addEventListener('click', (e) => {
    const b = e.target.closest('[data-count]');
    if (b) submitAnswer({ count: Number(b.dataset.count), text: b.textContent, source: 'tap' });
  });
  $('#pv-rem-play').addEventListener('click', () => state.care && say(state.care.reminder, 'reminder'));
  $('#pv-qs').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-q-play]');
    const q = b && (state.questions || []).find((x) => x.id === b.dataset.qPlay);
    if (!q?.answer) return;
    const info = await speakPatient(q.answer, q.lang === 'hg' ? 'hi' : q.lang, { ttsProvider: state.ex.tts, onState: onVoiceState });
    if (info.blocked) showBlocked(info.url);
  });
  $('#pv-refill').addEventListener('click', async (e) => {
    if (e.target.closest('[data-refill-say]')) return say(state.care.refills.filter((r) => r.alert).map((r) => r.say).join(' '));
    if (e.target.closest('[data-refill-go]')) return startRefill();
    if (e.target.closest('[data-refill-mic]') && engine) {
      state.listenFor = 'refill';
      try {
        await engine.listenOnce(`${state.ex.patient.language}-IN`);
      } catch (err) {
        $('#pv-pharm-status').textContent = err.message;
      }
    }
  });
  $('#pv-share-links').addEventListener('click', (e) => {
    if (e.target.closest('[download]')) recordPlay('voice-note', { engine: 'download' });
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
  $('#pv-cost-near').addEventListener('click', () => startPharmacy({ ttsLang: state.ex.lang, pincodeOnRecord: null, answer: '' }));
  setInterval(() => { if (!document.hidden && state.ex) loadCost(); }, 15000);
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
  teachBack: (answer, opts) => teachBack(answer, opts),
  ask: async (text) => {
    $('#pv-ask').scrollIntoView({ behavior: 'smooth', block: 'center' });
    for (const ch of text) {
      $('#pv-ask-input').value += ch;
      await new Promise((r) => setTimeout(r, 30));
    }
    return ask(text, 'sample');
  },
  showShare: () => $('#pv-share').scrollIntoView({ behavior: 'smooth', block: 'center' }),
  /** Sample visits: show the reminder schedule and play today's reminder. */
  playReminder: async () => {
    if (!state.care) await loadCare();
    if (!state.care?.schedule.length) return null;
    $('#pv-rem').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return say(state.care.reminder, 'reminder');
  },
  /** Sample visit: "Dawai mangwa do" -> spoken pincode -> spoken choice. */
  order: async (request, pincodeSaid, choiceSaid, { sayLine = null } = {}) => {
    await window.sanvaadPatient.ask(request);
    const said = sayLine ? (t) => sayLine(t) : async () => {};
    const slow = async (el, text) => {
      el.value = '';
      for (const ch of text) {
        el.value += ch;
        await new Promise((r) => setTimeout(r, 40));
      }
    };
    await Promise.all([said(pincodeSaid), slow($('#pv-pin'), pincodeSaid)]);
    await submitPincode(pincodeSaid);
    $('#pv-pharm-status').textContent = `🎤 “${choiceSaid}”`;
    await Promise.all([said(choiceSaid), new Promise((r) => setTimeout(r, 900))]);
    return choosePharmacy({ text: choiceSaid });
  },
  get explanation() {
    return state.ex;
  },
};
