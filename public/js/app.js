// Doctor workspace (Phase 1): header, queue, health card, settings, timer.
import { api } from './api.js';
import { $, $$, esc, fmtDate, fmtTime, LANG_LABEL } from './util.js';
import { renderHealthCard } from './healthcard.js';
import { renderDraft, describeChanges } from './draft.js';

const state = {
  health: null,
  doctor: null,
  queue: [],
  current: null, // { patient, card }
  speaker: 'doctor',
  transcript: [],
  draft: null,
  flags: [],
  missing: {},
  timer: { start: null, stop: null, handle: null },
};

const STATUS_LABEL = { waiting: 'Waiting', in_consultation: 'In consultation', done: 'Done' };
const PROVIDER_LABEL = { openai: 'OpenAI', browser: 'browser', rules: 'rules' };

// ---------- header ----------
function renderStatusChip() {
  const chip = $('#status-chip');
  if (!state.health) {
    chip.textContent = 'Server unreachable';
    chip.className = 'status-chip status-bad';
    return;
  }
  const p = state.health.providers;
  chip.textContent = `Voice: ${PROVIDER_LABEL[p.voice]} · Understanding: ${PROVIDER_LABEL[p.understanding]} · TTS: ${PROVIDER_LABEL[p.tts]}`;
  chip.className = `status-chip ${p.voice === 'openai' ? 'status-ok' : 'status-local'}`;
  const keySet = state.health.keys.OPENAI_API_KEY === 'set';
  if (state.health.openaiPending) chip.textContent += ' · key set (OpenAI not wired yet)';
  chip.title = keySet
    ? state.health.openaiPending
      ? 'OpenAI key set. Providers marked browser/rules are not using OpenAI yet (Phase 5).'
      : 'OpenAI key set'
    : 'OpenAI key not set: using browser speech, rules and browser voices';

  const browserSpeech = 'webkitSpeechRecognition' in window || 'SpeechRecognition' in window;
  $('#speech-banner').hidden = !(p.voice === 'browser' && !browserSpeech);
}

function renderHeader() {
  const d = state.doctor;
  if (!d) return;
  $('#clinic-line').textContent = `${d.name}, ${d.qualifications} · Reg. ${d.registrationNo} · ${d.clinic.name}`;
}

// ---------- timer ----------
function fmtElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function startTimer() {
  stopTimerTick();
  state.timer = { start: Date.now(), stop: null, handle: null };
  const tick = () => ($('#timer-value').textContent = fmtElapsed((state.timer.stop || Date.now()) - state.timer.start));
  tick();
  state.timer.handle = setInterval(tick, 500);
  $('#timer').classList.add('running');
}
function stopTimerTick() {
  if (state.timer.handle) clearInterval(state.timer.handle);
}

// ---------- queue ----------
function renderQueue() {
  const ol = $('#queue');
  ol.innerHTML = state.queue
    .map(
      (q) => `<li>
        <button type="button" class="queue-item ${state.current?.patient.id === q.id ? 'active' : ''}" data-id="${esc(q.id)}">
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
}

async function refreshState() {
  const s = await api.state();
  state.doctor = s.doctor;
  state.queue = s.queue.items;
  $('#queue-date').textContent = fmtDate(s.queue.date);
  $('#seeded-at').textContent = `Seeded ${new Date(s.seededAt).toLocaleString()}`;
  renderHeader();
  renderQueue();
}

// ---------- consultation ----------
async function openPatient(id) {
  await api.openPatient(id);
  const { patient, card, draft } = await api.patient(id);
  state.current = { patient, card };
  state.transcript = [];
  state.draft = draft;
  state.flags = [];
  state.missing = {};
  $('#last-change').hidden = true;
  $('#edit-mode').checked = false;
  await refreshState();

  const token = state.queue.find((q) => q.id === id)?.token;
  $('#consult-empty').hidden = true;
  $('#consult').hidden = false;
  $('#consult-token').textContent = `Token ${token ?? ''} · ${LANG_LABEL[patient.language] || patient.language}`;
  $('#consult-name').textContent = patient.name;

  renderDraftView();
  renderTranscript();

  $('#card-empty').hidden = true;
  const cardEl = $('#card');
  cardEl.hidden = false;
  cardEl.innerHTML = renderHealthCard(card);
  $('#btn-export').disabled = false;
  startTimer();
}

function renderTranscript() {
  const el = $('#transcript');
  el.innerHTML = state.transcript.length
    ? state.transcript
        .map((l) => `<div class="line line-${esc(l.speaker)}"><span class="who">${l.speaker === 'doctor' ? 'Doctor' : 'Patient'}</span> ${esc(l.text)}</div>`)
        .join('')
    : '<div class="muted small">Nothing said yet.</div>';
  el.scrollTop = el.scrollHeight;
}

function renderDraftView() {
  $('#draft').innerHTML = renderDraft(state.draft, { flags: state.flags, missing: state.missing });
}

async function submitLine(text) {
  if (!state.current) return;
  state.transcript.push({ speaker: state.speaker, text, at: Date.now() });
  renderTranscript();
  const r = await api.parse({
    patientId: state.current.patient.id, speaker: state.speaker, text, draft: state.draft,
    mode: $('#edit-mode').checked ? 'edit' : 'dictation',
  });
  state.draft = r.draft;
  state.flags = r.flags;
  state.missing = r.missing;
  renderDraftView();
  const line = $('#last-change');
  line.textContent = describeChanges(r.changes, r.commands) || 'Nothing recognised: kept in the transcript.';
  line.hidden = false;
  for (const c of r.commands) {
    if (c.name === 'next_patient') {
      const n = nextWaiting();
      if (n) await openPatient(n.id);
    }
  }
}

async function overrideFlag(flagId) {
  const f = state.flags.find((x) => x.id === flagId);
  const reason = prompt(`Override this warning?\n\n${f?.message || ''}\n\nReason (required):`);
  if (!reason || !reason.trim()) return;
  state.draft.overrides = { ...state.draft.overrides, [flagId]: reason.trim() };
  const r = await api.safety({ patientId: state.current.patient.id, draft: state.draft });
  state.flags = r.flags;
  state.missing = r.missing;
  renderDraftView();
}

function nextWaiting() {
  return state.queue.find((q) => q.status === 'waiting');
}

// ---------- settings ----------
async function openSettings() {
  const dlg = $('#settings');
  const h = state.health;
  $('#settings-providers').innerHTML = h
    ? `OpenAI key: <strong>${h.keys.OPENAI_API_KEY === 'set' ? 'set' : 'key not set'}</strong>.
       Voice: ${esc(PROVIDER_LABEL[h.providers.voice])}, understanding: ${esc(PROVIDER_LABEL[h.providers.understanding])}, TTS: ${esc(PROVIDER_LABEL[h.providers.tts])}.
       ${h.models ? `<div class="small">Models: STT ${esc(h.models.stt)}, LLM ${esc(h.models.llm)}, TTS ${esc(h.models.tts)} (${esc(h.models.ttsVoice)})</div>` : ''}`
    : 'Server unreachable.';
  try {
    const log = await api.accessLog();
    $('#access-log').innerHTML = log.entries.length
      ? log.entries
          .map((e) => `<tr><td>${esc(fmtTime(e.time))}</td><td>${esc(e.action)}</td><td>${esc(e.patientName || e.patientId || '–')}</td></tr>`)
          .join('')
      : '<tr><td colspan="3" class="muted">No access yet.</td></tr>';
  } catch {
    $('#access-log').innerHTML = '<tr><td colspan="3" class="muted">Could not load the access log.</td></tr>';
  }
  if (!dlg.open) dlg.showModal();
}

// ---------- wiring ----------
function wire() {
  $('#queue').addEventListener('click', (e) => {
    const btn = e.target.closest('.queue-item');
    if (btn) openPatient(btn.dataset.id).catch(showError);
  });
  $('#btn-next').addEventListener('click', () => {
    const n = nextWaiting();
    if (n) openPatient(n.id).catch(showError);
  });
  $('#btn-settings').addEventListener('click', () => openSettings().catch(showError));
  $('#btn-reset').addEventListener('click', async () => {
    if (!confirm('Reset all demo data to the original seed? Visits and changes made today will be lost.')) return;
    await api.reset();
    stopTimerTick();
    state.current = null;
    $('#timer-value').textContent = '--:--';
    $('#timer').classList.remove('running');
    $('#consult').hidden = true;
    $('#consult-empty').hidden = false;
    $('#card').hidden = true;
    $('#card-empty').hidden = false;
    $('#btn-export').disabled = true;
    await refreshState();
    await openSettings();
  });
  $('#btn-export').addEventListener('click', () => {
    if (state.current) window.location.href = `/api/patients/${encodeURIComponent(state.current.patient.id)}/export`;
  });
  $('#transcript-input').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    e.preventDefault();
    const text = e.target.value.trim();
    if (!text) return;
    e.target.value = '';
    submitLine(text).catch(showError);
  });
  $('#draft').addEventListener('click', (e) => {
    const b = e.target.closest('[data-override]');
    if (b) overrideFlag(b.dataset.override).catch(showError);
  });
  $$('.speaker-toggle .seg').forEach((b) =>
    b.addEventListener('click', () => {
      state.speaker = b.dataset.speaker;
      $$('.speaker-toggle .seg').forEach((x) => x.classList.toggle('active', x === b));
    }),
  );
}

function showError(err) {
  console.error(err);
  alert(err?.message || String(err));
}

async function init() {
  wire();
  try {
    state.health = await api.health();
  } catch {
    state.health = null;
  }
  renderStatusChip();
  await refreshState();
  // Deep link for demos: /?open=p-ramesh opens that patient directly.
  const openId = new URLSearchParams(location.search).get('open');
  if (openId && state.queue.some((q) => q.id === openId)) await openPatient(openId);
}

init().catch(showError);
