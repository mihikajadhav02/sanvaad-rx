// A ▶ sample visit is a show: opening the patient yourself afterwards is a fresh visit (consent asked,
// empty prescription, "Now" in the list), whether the sample finished or was stopped halfway.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/server.js';

let base, stopServer;
before(async () => { ({ base, stop: stopServer } = await startTestServer('sanvaad-sample-fresh')); });
after(() => stopServer());
const post = async (p, b = {}) => (await fetch(`${base}/api${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
const status = async (id) => (await (await fetch(`${base}/api/state`)).json()).queue.items.find((q) => q.id === id).status;

test('a finished sample is not reopened: the patient gets a fresh visit', async () => {
  const { visit } = await post('/visits/open/p-priya', { fresh: true, sample: true });
  await post(`/visits/${visit.id}/consent`, { answer: 'yes' });
  await post(`/visits/${visit.id}/utterance`, { speaker: 'doctor', text: 'UTI template lagao' });
  await post(`/visits/${visit.id}/utterance`, { speaker: 'doctor', text: 'prescription theek hai' });
  assert.equal((await post(`/visits/${visit.id}/confirm`, { text: 'haan' })).confirmed, true);
  assert.equal(await status('p-priya'), 'done');
  const mine = await post('/visits/open/p-priya');
  assert.notEqual(mine.visit.id, visit.id);
  assert.equal(mine.visit.consent, null);
  assert.equal(mine.visit.draft.medicines.length, 0);
  assert.equal(await status('p-priya'), 'in_consultation');
});

test('a sample stopped halfway is not resumed; a real unfinished visit still is', async () => {
  const { visit } = await post('/visits/open/p-sunita', { fresh: true, sample: true });
  await post(`/visits/${visit.id}/consent`, { answer: 'yes' });
  await post(`/visits/${visit.id}/utterance`, { speaker: 'doctor', text: 'Pichli dawai teen mahine continue karo' });
  const mine = await post('/visits/open/p-sunita');
  assert.notEqual(mine.visit.id, visit.id);
  assert.equal(mine.visit.draft.medicines.length, 0);
  await post(`/visits/${mine.visit.id}/consent`, { answer: 'yes' });
  await post(`/visits/${mine.visit.id}/utterance`, { speaker: 'doctor', text: 'CBC test karo' });
  const again = await post('/visits/open/p-sunita');
  assert.equal(again.visit.id, mine.visit.id, 'your own visit is resumed as before');
});
