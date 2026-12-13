// Phase 1: seed loading, store, health card, and API basics. Runs with no API keys.
import { test, before, after } from 'node:test';
import { startTestServer } from './helpers/server.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Make sure no key leaks into tests, whatever the developer's shell or .env has.
process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-test-'));
process.env.DATA_DIR = tmp;

const { createStore } = await import('../server/store.js');
const { buildHealthCard, trend } = await import('../server/healthcard.js');

let base, stopServer;
before(async () => {
  ({ base, stop: stopServer } = await startTestServer());
});
after(async () => {
  await stopServer?.();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('store seeds from demo-data/seed.json on first start', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-seed-'));
  const s = createStore({ dataDir: dir });
  assert.equal(Object.keys(s.db.patients).length, 8); // 6 in today's queue + 2 past patients
  assert.deepEqual(s.db.queue.order, ['p-ramesh', 'p-aarav', 'p-irfan', 'p-kamala', 'p-sunita', 'p-priya']);
  assert.equal(s.db.queue.tokens['p-priya'], 16);
  assert.equal(s.db.queue.nextToken, 17);
  assert.match(s.db.queue.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(fs.existsSync(path.join(dir, 'store.json')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('store persists and reset restores the seed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-reset-'));
  const s = createStore({ dataDir: dir });
  s.write('test write', 'p-ramesh', (db) => (db.queue.status['p-ramesh'] = 'done'));
  assert.equal(createStore({ dataDir: dir }).db.queue.status['p-ramesh'], 'done');
  s.reset();
  assert.equal(s.db.queue.status['p-ramesh'], 'waiting');
  assert.equal(createStore({ dataDir: dir }).db.queue.status['p-ramesh'], 'waiting');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('trend labels', () => {
  assert.equal(trend([150, 144, 140, 134, 132], { threshold: 3 }).label, 'improving');
  assert.equal(trend([138, 136, 134, 140, 142], { threshold: 3 }).label, 'worsening');
  assert.equal(trend([120, 121, 120], { threshold: 3 }).label, 'stable');
  assert.equal(trend([6.8, 4.1, 3.2], { threshold: 0.2, better: [0.4, 4.0] }).label, 'improving, in range');
  assert.equal(trend([82, 80], { threshold: 0.5, better: null }).label, 'down');
  assert.equal(trend([]).label, 'no data');
});

test('health card for Ramesh has all six boxes from the seed', () => {
  const s = createStore({ dataDir: tmp });
  const card = buildHealthCard(s.db.patients['p-ramesh']);
  assert.equal(card.header.name, 'Ramesh Patil');
  assert.equal(card.header.lastVisit, '2026-11-12');
  assert.equal(card.header.familyContact.name, 'Sagar Patil');
  assert.equal(card.alerts.allergies[0].name, 'Penicillin');
  assert.equal(card.alerts.chronic.length, 2);
  assert.equal(card.currentMeds.length, 2);
  const bp = card.vitals.find((v) => v.key === 'bp');
  assert.equal(bp.latest, '132/84');
  assert.equal(bp.trend.label, 'improving');
  assert.equal(card.vitals.find((v) => v.key === 'fastingSugar').trend.label, 'improving');
  assert.equal(card.recentVisits[0].date, '2026-11-12');
  assert.ok(card.pending.some((x) => x.kind === 'voice-reply' && x.translation === 'Fever for two days, cough at night'));
  assert.ok(card.pending.some((x) => /HbA1c/.test(x.text)));
  assert.equal(card.background.surgeries[0], 'Appendix surgery, 2010');
});

test('health card handles a brand-new patient with empty history', () => {
  const s = createStore({ dataDir: tmp });
  const card = buildHealthCard(s.db.patients['p-irfan']);
  assert.equal(card.header.isNew, true);
  assert.equal(card.header.lastVisit, null);
  assert.deepEqual(card.vitals, []);
  assert.deepEqual(card.recentVisits, []);
});

test('GET /api/health reports providers without any secret values', async () => {
  const res = await fetch(`${base}/api/health`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.keys.OPENAI_API_KEY, 'not_set');
  assert.deepEqual(body.providers, { voice: 'browser', understanding: 'rules', tts: 'browser', appVoice: 'browser' });
  assert.equal(body.keys.SARVAM_API_KEY, 'not_set');
  assert.equal(body.models, null);
});

test('state, open, read and access log', async () => {
  const st = await (await fetch(`${base}/api/state`)).json();
  assert.equal(st.queue.items.length, 6);
  assert.equal(st.queue.items[0].token, 11);
  assert.equal(st.doctor.registrationNo, 'MMC-DEMO-04821');

  assert.equal((await fetch(`${base}/api/queue/p-ramesh/open`, { method: 'POST' })).status, 200);
  const pr = await (await fetch(`${base}/api/patients/p-ramesh`)).json();
  assert.equal(pr.card.header.name, 'Ramesh Patil');

  const st2 = await (await fetch(`${base}/api/state`)).json();
  assert.equal(st2.queue.items.find((q) => q.id === 'p-ramesh').status, 'in_consultation');

  const log = await (await fetch(`${base}/api/access-log`)).json();
  const actions = log.entries.filter((e) => e.patientId === 'p-ramesh').map((e) => e.action);
  assert.ok(actions.includes('open consultation'));
  assert.ok(actions.includes('read health card'));

  assert.equal((await fetch(`${base}/api/patients/nobody`)).status, 404);
});

test('patient export and reset endpoints', async () => {
  const ex = await fetch(`${base}/api/patients/p-kamala/export`);
  assert.equal(ex.status, 200);
  assert.equal((await ex.json()).patient.name, 'Kamala Jadhav');
  const r = await fetch(`${base}/api/reset`, { method: 'POST' });
  assert.equal(r.status, 200);
  const st = await (await fetch(`${base}/api/state`)).json();
  assert.ok(st.queue.items.every((q) => q.status === 'waiting'));
});

test('static shell and patient deep link are served', async () => {
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Sanvaad Rx/);
  assert.equal((await fetch(`${base}/p/some-visit-id`)).status, 200);
});

test('POST /api/parse: patient complaint, doctor dictation, allergy flag, correction', async () => {
  const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const { draft } = await (await fetch(`${base}/api/patients/p-ramesh`)).json();
  assert.equal(draft.complaints[0].source, 'voice-reply');
  let r = await post('/api/parse', { patientId: 'p-ramesh', speaker: 'patient', text: 'Don divas zale taap aahe', draft });
  assert.deepEqual(r.complaint.symptoms, ['Fever']);
  r = await post('/api/parse', { patientId: 'p-ramesh', speaker: 'doctor', text: 'Amoxicillin 500 teen vela paach divas', draft: r.draft });
  assert.equal(r.flags[0].code, 'allergy');
  assert.equal(r.canApprove, false);
  r = await post('/api/parse', { patientId: 'p-ramesh', speaker: 'doctor', text: 'Amoxicillin hatao, Azithromycin 500 roz ek vela teen divas', draft: r.draft, mode: 'edit' });
  assert.deepEqual(r.draft.medicines.map((m) => m.generic), ['Azithromycin']);
  assert.equal(r.canApprove, true);
  assert.equal((await fetch(`${base}/api/parse`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"patientId":"nobody","text":"x"}' })).status, 404);
});

test('provider status never claims OpenAI for a path that is not implemented', async () => {
  const { providerStatus, OPENAI_IMPLEMENTED } = await import('../server/config.js');
  process.env.OPENAI_API_KEY = 'test-placeholder';
  try {
    const s = providerStatus();
    assert.equal(s.keys.OPENAI_API_KEY, 'set');
    for (const k of ['voice', 'understanding', 'tts']) {
      if (!OPENAI_IMPLEMENTED[k]) assert.notEqual(s.providers[k], 'openai', k);
    }
    assert.ok(!JSON.stringify(s).includes('test-placeholder'));
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});

test('A4 print views: prescription (draft watermark, generic caps + brand) and certificate', async () => {
  const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
  const open = await post('/api/visits/open/p-irfan', { fresh: true });
  const id = open.visit.id;
  await post(`/api/visits/${id}/utterance`, { text: 'Acidity wala template lagao. Smoking kam karo. Do din ka medical certificate banao, aaram ke liye.' });
  assert.equal((await fetch(`${base}/print/visit/${id}/rx`)).status, 403); // confirm first
  await post(`/api/visits/${id}/confirm`, { answer: 'yes' });
  let html = await (await fetch(`${base}/print/visit/${id}/rx`)).text();
  assert.match(html, /PANTOPRAZOLE 40 mg<\/span> <span class="sub">\(Pan 40\)<\/span>/);
  assert.match(html, /Reg\. No\. <strong>MMC-DEMO-04821<\/strong>/);
  assert.match(html, /Generic medicines with the same salt and strength may be used\./);
  assert.match(html, /Allergies: none known/);
  assert.doesNotMatch(html, /DRAFT · NOT APPROVED/);
  const cert = await (await fetch(`${base}/print/visit/${id}/doc/0`)).text();
  assert.match(cert, /MEDICAL CERTIFICATE/);
  assert.match(cert, /Mr\. <strong>Mohammed Irfan Shaikh<\/strong>, aged 34 years/);
  assert.match(cert, /advised rest for <strong>2 \(two\) days<\/strong>/);
  assert.match(cert, /acidity \/ gastritis/);
  const ram = await post('/api/visits/open/p-ramesh', { fresh: true });
  await post(`/api/visits/${ram.visit.id}/utterance`, { text: 'Azithromycin 500 roz ek baar teen din' });
  await post(`/api/visits/${ram.visit.id}/confirm`, { answer: 'yes' });
  assert.match(await (await fetch(`${base}/print/visit/${ram.visit.id}/rx`)).text(), /ALLERGIES: PENICILLIN \(SKIN RASH\)/);
  assert.equal((await fetch(`${base}/print/visit/nope/rx`)).status, 404);
});

test('the .env.example placeholder key counts as "key not set"', async () => {
  const { providerStatus } = await import('../server/config.js');
  for (const k of ['sk-your-key-here', 'your-openai-key', '<your key>', '']) {
    process.env.OPENAI_API_KEY = k;
    assert.equal(providerStatus().keys.OPENAI_API_KEY, 'not_set', k);
  }
  delete process.env.OPENAI_API_KEY;
});

test('referral letter and lab order print views (after confirmation)', async () => {
  const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
  const k = await post('/api/visits/open/p-kamala', { fresh: true });
  const id = k.visit.id;
  await post(`/api/visits/${id}/utterance`, { text: 'BP 142/86. Paracetamol 650 don vela paach divas. Orthopaedic la referral letter banva. Lipid profile test likho.' });
  assert.equal((await fetch(`${base}/print/visit/${id}/lab`)).status, 403);
  await post(`/api/visits/${id}/confirm`, { answer: 'yes' });
  const ref = await (await fetch(`${base}/print/visit/${id}/doc/0`)).text();
  assert.match(ref, /REFERRAL LETTER/);
  assert.match(ref, /The Consultant, Orthopaedics/);
  assert.match(ref, /Ms\. <strong>Kamala Jadhav<\/strong>, 67 years, female/);
  assert.match(ref, /Sulfa drugs \(swelling of lips\)/);
  assert.match(ref, /Clopidogrel 75 mg 0-1-0/);
  const lab = await (await fetch(`${base}/print/visit/${id}/lab`)).text();
  assert.match(lab, /LAB ORDER/);
  assert.match(lab, /Lipid profile/);
  assert.match(lab, /Fasting required/);
});

test('reset demo data: at most once a minute (public link safety)', async () => {
  // The earlier export/reset test already used it; a second reset straight away is refused.
  const again = await fetch(`${base}/api/reset`, { method: 'POST' });
  assert.equal(again.status, 429);
  const body = await again.json();
  assert.match(body.error, /Try again in \d+ s/);
  assert.ok(Number(again.headers.get('retry-after')) > 0);
});

test('demo banner shows on shared links only', async () => {
  const { isLocalHost } = await import('../public/js/util.js');
  for (const h of ['localhost', '127.0.0.1', '[::1]', '0.0.0.0']) assert.equal(isLocalHost(h), true, h);
  for (const h of ['sanvaad-rx.up.railway.app', 'rx.example.in', '192.168.1.20']) assert.equal(isLocalHost(h), false, h);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /Demo: fictional data\. Anyone with this link can see and reset it\./);
});

test('find patient: searches everyone on record by name, phone or token, not just today', async () => {
  const get = async (q) => (await (await fetch(`${base}/api/patients?q=${encodeURIComponent(q)}`)).json()).patients;
  const all = await get('');
  assert.equal(all.length, 8);
  assert.ok(all.slice(0, 6).every((p) => p.inQueue), 'today\'s queue first');
  const vikas = await get('vik');
  assert.deepEqual(vikas.map((p) => p.id), ['p-vikas']);
  assert.equal(vikas[0].inQueue, false);
  assert.equal(vikas[0].lastVisit, '2026-10-08');
  assert.deepEqual((await get('more')).map((p) => p.id), ['p-vikas'], 'surname');
  assert.equal((await get('78124')).length, 8, 'phone digits (every demo patient has the same demo number)');
  assert.deepEqual((await get('0000 0000')), [], 'the clinic phone is not a patient');
  assert.deepEqual((await get('14')).map((p) => p.id), ['p-kamala'], 'token');
  assert.deepEqual(await get('zzz'), []);
  assert.equal(all[0].allergies, undefined, 'no clinical detail in search results');
});
