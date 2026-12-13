// Thin fetch wrapper for the local API.

async function request(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    // Browsers word this differently ("Failed to fetch", "NetworkError…", "Load failed").
    throw Object.assign(new Error('Can’t reach the Sanvaad server. Check that it is running, then try again.'), { status: 0, offline: true });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || (res.status >= 500 ? 'The server hit an error. Try again.' : `${method} ${url} failed (${res.status})`)), { status: res.status, data });
  return data;
}

export const api = {
  health: () => request('GET', '/api/health'),
  state: () => request('GET', '/api/state'),
  patient: (id) => request('GET', `/api/patients/${encodeURIComponent(id)}`),
  addAllergy: (patientId, body) => request('POST', `/api/patients/${encodeURIComponent(patientId)}/allergies`, body),
  removeAllergy: (patientId, name, visitId) => request('DELETE', `/api/patients/${encodeURIComponent(patientId)}/allergies/${encodeURIComponent(name)}${visitId ? `?visitId=${encodeURIComponent(visitId)}` : ''}`),
  templates: () => request('GET', '/api/settings/templates'),
  addTemplate: (t) => request('POST', '/api/settings/templates', t),
  saveTemplate: (id, t) => request('PUT', `/api/settings/templates/${encodeURIComponent(id)}`, t),
  deleteTemplate: (id) => request('DELETE', `/api/settings/templates/${encodeURIComponent(id)}`),
  findPatients: (q) => request('GET', `/api/patients?q=${encodeURIComponent(q)}`),
  openPatient: (id) => request('POST', `/api/queue/${encodeURIComponent(id)}/open`),
  removeFromQueue: (id) => request('POST', `/api/queue/${encodeURIComponent(id)}/remove`),
  accessLog: () => request('GET', '/api/access-log?limit=200'),
  reset: () => request('POST', '/api/reset'),
  parse: (body) => request('POST', '/api/parse', body),
  safety: (body) => request('POST', '/api/safety', body),
  openVisit: (patientId, body = {}) => request('POST', `/api/visits/open/${encodeURIComponent(patientId)}`, body),
  command: (body) => request('POST', '/api/command', body),
  getVisit: (visitId) => request('GET', `/api/visits/${visitId}`),
  confirmCard: (visitId) => request('GET', `/api/visits/${visitId}/confirm-card`),
  confirm: (visitId, body) => request('POST', `/api/visits/${visitId}/confirm`, body),
  pharmacies: () => request('GET', '/api/pharmacies'),
  getPharmacy: (visitId) => request('GET', `/api/visits/${visitId}/pharmacy`),
  setPharmacy: (visitId, body) => request('POST', `/api/visits/${visitId}/pharmacy`, body),
  share: (visitId, lang) => request('GET', `/api/visits/${visitId}/share${lang ? `?lang=${lang}` : ''}`),
  daySummary: () => request('GET', '/api/day-summary'),
  home: () => request('GET', '/api/home'),
  inbox: () => request('GET', '/api/questions/inbox'),
  amend: (visitId, reason) => request('POST', `/api/visits/${visitId}/amend`, { reason }),
  undo: (visitId) => request('POST', `/api/visits/${visitId}/undo`, { source: 'button' }),
  voices: () => request('GET', '/api/settings/voices'),
  clinic: () => request('GET', '/api/settings/clinic'),
  saveClinic: (body) => request('PUT', '/api/settings/clinic', body),
  setVoice: (lang, voice) => request('PUT', '/api/settings/voices', { lang, voice }),
  appVoice: (text, lang) => request('POST', '/api/tts/app', { text, lang }),
  previewVoice: (lang, voice) => request('POST', '/api/tts/preview', { lang, voice }),
  answerQuestion: (visitId, qid, body) => request('POST', `/api/visits/${visitId}/questions/${encodeURIComponent(qid)}/answer`, body),
  drugs: () => request('GET', '/api/drugs'),
  labValues: (visitId, body) => request('POST', `/api/visits/${visitId}/lab-values`, body),
  pregnancy: (patientId, body) => request('POST', `/api/patients/${encodeURIComponent(patientId)}/pregnancy`, body),
  vocabulary: () => request('GET', '/api/vocabulary'),
  addVocabulary: (body) => request('POST', '/api/vocabulary', body),
  deleteVocabulary: (term) => request('DELETE', `/api/vocabulary/${encodeURIComponent(term)}`),
  edit: (visitId, body) => request('POST', `/api/visits/${visitId}/edit`, body),
  utterance: (visitId, body) => request('POST', `/api/visits/${visitId}/utterance`, body),
  consent: (visitId, body) => request('POST', `/api/visits/${visitId}/consent`, body),
  override: (visitId, body) => request('POST', `/api/visits/${visitId}/override`, body),
  suggestion: (visitId, sid, accept) => request('POST', `/api/visits/${visitId}/suggestions/${encodeURIComponent(sid)}`, { accept }),
  readback: (visitId) => request('POST', `/api/visits/${visitId}/readback`),
  approve: (visitId) => request('POST', `/api/visits/${visitId}/approve`),
  moveLast: (visitId) => request('POST', `/api/visits/${visitId}/move-last`),
  flipSpeaker: (visitId, lineId, speaker) => request('POST', `/api/visits/${visitId}/lines/${encodeURIComponent(lineId)}/speaker`, { speaker }),
  drugMention: (visitId, id, action) => request('POST', `/api/visits/${visitId}/drug-mentions/${encodeURIComponent(id)}`, { action }),
  // The background pass over the whole conversation; aborted when a newer one starts.
  refresh: async (visitId, signal) => {
    const res = await fetch(`/api/visits/${visitId}/refresh`, { method: 'POST', signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `refresh failed (${res.status})`), { status: res.status });
    return data;
  },
  newPatient: (body) => request('POST', '/api/patients', body),
  latency: (body) => request('POST', '/api/metrics/latency', body),
  metrics: () => request('GET', '/api/metrics'),
  /** Upload one audio clip for transcription. Returns { text, ms, model }. */
  async stt(blob, { speaker, lang, context = '' }) {
    const ctx = context ? `&ctx=${encodeURIComponent(String(context).slice(-240))}` : '';
    const res = await fetch(`/api/stt?speaker=${encodeURIComponent(speaker)}&lang=${encodeURIComponent(lang)}${ctx}`, {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'audio/webm' },
      body: blob,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Transcription failed (${res.status})`), { status: res.status, code: data.code || null });
    return data;
  },
};
