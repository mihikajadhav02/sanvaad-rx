// Right-click / long-press on a patient in today's list: "Remove from today's list".
// Never approved: the patient is deleted. A past visit or an approved prescription is a record:
// the patient only leaves today's list, and adding them again by name brings them back.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer } from './helpers/server.js';

let base, store, stopServer;
before(async () => {
  ({ base, store, stop: stopServer } = await startTestServer('sanvaad-queue-remove'));
});
after(() => stopServer());

const get = async (p) => (await fetch(`${base}/api${p}`)).json();
const post = async (p, body = {}) => {
  const res = await fetch(`${base}/api${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) };
};
const ids = async () => (await get('/state')).queue.items.map((q) => q.id);

test('a new patient with nothing approved is deleted, with their unfinished visit', async () => {
  const { patient } = await post('/patients', { name: 'hi', language: 'mr' });
  const item = (await get('/state')).queue.items.find((q) => q.id === patient.id);
  assert.equal(item.hasRecord, false);
  const { visit } = await post(`/visits/open/${patient.id}`);
  await post(`/queue/${patient.id}/open`);
  const r = await post(`/queue/${patient.id}/remove`);
  assert.equal(r.ok, true);
  assert.equal(r.deleted, true);
  assert.ok(!(await ids()).includes(patient.id));
  assert.equal(store.db.patients[patient.id], undefined);
  assert.equal(store.db.sessions[visit.id], undefined);
  assert.notEqual(store.db.queue.current, patient.id);
  assert.ok(store.db.accessLog.some((e) => e.action === 'delete patient' && e.patientId === patient.id));
});

test('a patient with past visits is only taken off the list; their record stays', async () => {
  const item = (await get('/state')).queue.items.find((q) => q.id === 'p-ramesh');
  assert.equal(item.hasRecord, true);
  const r = await post('/queue/p-ramesh/remove');
  assert.equal(r.deleted, false);
  assert.ok(!(await ids()).includes('p-ramesh'));
  assert.ok(store.db.patients['p-ramesh'], 'record kept');
  // Adding them again by name puts them back on today's list.
  const again = await post('/patients', { name: 'Ramesh Patil' });
  assert.equal(again.created, false);
  assert.ok((await ids()).includes('p-ramesh'));
});

test('a patient approved today is never deleted', async () => {
  const { patient } = await post('/patients', { name: 'Approved Today', language: 'hi' });
  const { visit } = await post(`/visits/open/${patient.id}`);
  await post(`/visits/${visit.id}/consent`, { text: 'yes', source: 'voice' });
  await post(`/visits/${visit.id}/utterance`, { speaker: 'doctor', text: 'Cetirizine 10 mg raat ko ek, paanch din, khane ke baad' });
  await post(`/visits/${visit.id}/utterance`, { speaker: 'doctor', text: 'Theek hai' });
  assert.equal((await post(`/visits/${visit.id}/confirm`, { text: 'haan' })).confirmed, true);
  assert.equal((await get('/state')).queue.items.find((q) => q.id === patient.id).hasRecord, true);
  const r = await post(`/queue/${patient.id}/remove`);
  assert.equal(r.deleted, false);
  assert.ok(store.db.patients[patient.id]);
  assert.ok(store.db.visits.some((v) => v.patientId === patient.id));
});

test('removing someone not on the list is a 404', async () => {
  assert.equal((await post('/queue/p-nobody/remove')).status, 404);
});

test('the queue offers it on right-click and long-press', () => {
  const app = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  assert.match(app, /\$\('#queue'\)\.addEventListener\('contextmenu'/);
  assert.match(app, /\$\('#queue'\)\.addEventListener\('pointerdown'/);
  assert.match(app, /'Delete patient' : 'Remove from list'/);
});
