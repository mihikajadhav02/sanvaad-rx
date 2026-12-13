// The doctor's home screen (no patient open): GET /api/home gives who is next with what to know
// before they sit down, what needs the doctor, what was done today and the day's numbers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer } from './helpers/server.js';

let base, store, stopServer;
before(async () => {
  ({ base, store, stop: stopServer } = await startTestServer('sanvaad-home'));
});
after(() => stopServer());

const get = async (p) => (await fetch(`${base}/api${p}`)).json();
const post = async (p, body = {}) => (await fetch(`${base}/api${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();

test('home: first patient up next, with allergies, conditions, last visit and what they told us', async () => {
  const h = await get('/home');
  assert.equal(h.counts.total, 6);
  assert.equal(h.counts.done, 0);
  assert.equal(h.hero.id, 'p-ramesh');
  assert.equal(h.hero.resume, false);
  assert.deepEqual(h.hero.allergies, ['Penicillin']);
  assert.ok(h.hero.conditions.includes('Type 2 diabetes'));
  assert.ok(h.hero.lastVisit?.date);
  assert.ok(h.hero.complaint);
  assert.deepEqual(h.then.map((q) => q.id), ['p-aarav', 'p-irfan', 'p-kamala']);
  assert.equal(h.laterCount, 2);
  assert.ok(h.due.some((d) => d.status === 'overdue'));
  assert.deepEqual(h.recent, []);
  assert.equal(h.stats.seen, 0);
  // Showing the next patient's allergies is a record read: it is in the access log.
  assert.ok(store.db.accessLog.some((e) => e.action === 'home screen' && e.patientId === 'p-ramesh'));
});

test('home: an approved visit moves to "done today"; an open patient is "with you now"', async () => {
  const { visit } = await post('/visits/open/p-priya');
  await post(`/visits/${visit.id}/consent`, { text: 'yes', source: 'voice' });
  await post(`/visits/${visit.id}/utterance`, { speaker: 'doctor', text: 'Cetirizine 10 mg raat ko ek, paanch din, khane ke baad' });
  await post(`/visits/${visit.id}/utterance`, { speaker: 'doctor', text: 'Theek hai' });
  assert.equal((await post(`/visits/${visit.id}/confirm`, { text: 'haan' })).confirmed, true);
  await post('/queue/p-aarav/open');

  const h = await get('/home');
  assert.equal(h.counts.done, 1);
  assert.equal(h.hero.id, 'p-aarav');
  assert.equal(h.hero.resume, true);
  assert.ok(!h.then.some((q) => q.id === 'p-aarav' || q.id === 'p-priya'));
  assert.equal(h.recent.length, 1);
  assert.equal(h.recent[0].patientId, 'p-priya');
  assert.deepEqual(h.recent[0].medicines, ['Cetirizine']);
  assert.equal(h.stats.seen, 1);
});

test('home screen: Home in the app bar, the Sanvaad mark goes home, Start visit is the one primary action, nothing else', () => {
  const page = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(page, /id="btn-nav-home"[^>]*>Home</);
  assert.match(page, /<a class="app-brand" id="btn-home" href="\/"/);
  const home = page.slice(page.indexOf('id="consult-empty"'), page.indexOf('id="demo-bar"'));
  assert.equal((home.match(/btn-primary/g) || []).length, 1);
  for (const id of ['home-next-card', 'btn-next', 'btn-tour']) assert.ok(home.includes(`id="${id}"`), id);
  // Kept simple on purpose: the day's numbers live in Today's summary, patient questions in Questions.
  for (const id of ['home-stats', 'home-recent', 'home-needs']) assert.ok(!home.includes(`id="${id}"`), id);
});
