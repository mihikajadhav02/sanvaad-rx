// Robustness and security bugs found by the QA pass (13 Dec): each test must stay fixed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/server.js';

let base, stop, store;
before(async () => ({ base, stop, store } = await startTestServer('sanvaad-qa-robust')));
after(() => stop?.());
const call = async (method, url, body) => {
  const r = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { ...(await r.json().catch(() => ({}))), status: r.status };
};
const post = (u, b) => call('POST', `/api${u}`, b);
async function confirmed(pid) {
  const v = (await post(`/visits/open/${pid}`, { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  await post(`/visits/${v}/utterance`, { speaker: 'doctor', text: 'Dolo 650 teen baar paanch din' });
  assert.equal((await post(`/visits/${v}/confirm`, { answer: 'yes' })).status, 200);
  return v;
}

test('"__proto__" / "constructor" ids are 404 and never touch Object.prototype', async () => {
  for (const id of ['__proto__', 'constructor', 'prototype', '%5F%5Fproto%5F%5F']) {
    assert.equal((await post(`/patients/${id}/pregnancy`, { status: 'pregnant', trimester: 1 })).status, 404, id);
    assert.equal((await call('GET', `/api/visits/${id}`)).status, 404, id);
    assert.equal((await call('GET', `/api/patients/${id}`)).status, 404, id);
    assert.equal((await post(`/visits/open/${id}`, {})).status, 404, id);
  }
  assert.equal({}.pregnancy, undefined);
  assert.equal(Object.prototype.pregnancy, undefined);
  const state = await call('GET', '/api/state');
  assert.ok(!JSON.stringify(state.queue).includes('Unknown'), 'no ghost queue entry');
});

test('a confirmed visit being amended survives "remove from list" and a new clinic day', async () => {
  const v = await confirmed('p-kamala');
  assert.equal((await post(`/visits/${v}/amend`, { reason: 'fix dose' })).status, 200);
  await post('/queue/p-kamala/remove', {});
  const g = await call('GET', `/api/visits/${v}`);
  assert.equal(g.status, 200);
  assert.equal(g.visit.status, 'approved');
  // The next day: an amendment left open is dropped, the confirmed visit stays.
  const v2 = await confirmed('p-sunita');
  await post(`/visits/${v2}/amend`, { reason: 'fix dose' });
  store.db.sessions[v2].startedAt = '2026-01-01T05:00:00.000Z';
  store.db.queue.date = '2026-01-01';
  const after = await call('GET', `/api/visits/${v2}`);
  assert.equal(after.status, 200);
  assert.equal(after.visit.status, 'approved');
});

test('a new patient with the same name but different details is a new record', async () => {
  const a = await post('/patients', { name: 'Rahul Sharma', age: 30, sex: 'M', phone: '9811111111', allergies: ['Penicillin'] });
  const b = await post('/patients', { name: 'rahul  sharma', age: 68, sex: 'F', phone: '9822222222', allergies: ['Sulfa'] });
  assert.equal(b.created, true);
  assert.notEqual(b.patient.id, a.patient.id);
  assert.deepEqual([b.patient.age, b.patient.sex, b.patient.allergies[0].name], [68, 'F', 'Sulfa']);
  assert.deepEqual(b.sameNameAs, [a.patient.id]);
  // Same person again (nothing contradicts): the existing record.
  const c = await post('/patients', { name: 'Rahul Sharma', age: 30 });
  assert.equal(c.created, false);
  assert.equal(c.patient.id, a.patient.id);
});

test('reset keeps the daily paid-call counts and the access log', async () => {
  store.db.usage = { ...(store.db.usage || {}), stt: 500, tts: 300, llm: 1000, date: store.db.usage?.date };
  const logBefore = store.db.accessLog.length;
  process.env.RESET_COOLDOWN_SEC = '0';
  assert.equal((await post('/reset', {})).status, 200);
  assert.equal(store.db.usage.stt, 500);
  assert.ok(store.db.accessLog.length >= logBefore, 'access log not wiped');
  assert.ok(store.db.lastResetAt, 'saved: the cooldown holds across restarts');
});

test('reads of visit data are in the access log, polling adds one entry a minute', async () => {
  const v = await confirmed('p-priya');
  const n = store.db.accessLog.length;
  for (let i = 0; i < 5; i++) await call('GET', `/api/visits/${v}/questions`);
  const added = store.db.accessLog.slice(n).filter((e) => e.action === 'read questions');
  assert.equal(added.length, 1);
  assert.equal(added[0].patientId, 'p-priya');
  await call('GET', `/api/visits/${v}`);
  assert.ok(store.db.accessLog.some((e) => e.action === 'read visit' && e.patientId === 'p-priya'));
});

test('the public patient page cannot grow the store without limit', async () => {
  const v = await confirmed('p-irfan');
  for (let i = 0; i < 230; i++) await post(`/visits/${v}/played`, { kind: 'explanation' });
  assert.ok(store.db.sessions[v].plays.length <= 200);
  let last;
  for (let i = 0; i < 22; i++) last = await post(`/visits/${v}/question`, { text: `Daaru pi sakta hoon? ${i}` });
  assert.equal(last.status, 429);
  const urgent = await post(`/visits/${v}/question`, { text: 'Chest pain ho raha hai' });
  assert.equal(urgent.status, 200, 'danger signs always go through');
});
