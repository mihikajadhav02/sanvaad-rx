// Record bugs found by the QA pass (13 Dec): each test reproduces one report and must stay fixed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/server.js';
import { buildHealthCard } from '../server/healthcard.js';

let base, stop;
before(async () => ({ base, stop } = await startTestServer('sanvaad-qa-record')));
after(() => stop?.());
const call = async (method, url, body) => {
  const r = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
const post = (u, b) => call('POST', `/api${u}`, b);
async function confirmed(pid, line) {
  const v = (await post(`/visits/open/${pid}`, { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  await post(`/visits/${v}/utterance`, { speaker: 'doctor', text: line });
  assert.equal((await post(`/visits/${v}/confirm`, { answer: 'yes' })).status, 200);
  return v;
}

test('opening a fresh visit never deletes a confirmed prescription that is being amended', async () => {
  const v = await confirmed('p-irfan', 'Dolo 650 teen baar paanch din');
  assert.equal((await post(`/visits/${v}/amend`, { reason: 'add antacid' })).status, 200);
  const fresh = await post('/visits/open/p-irfan', { fresh: true });
  assert.notEqual(fresh.visit.id, v);
  const old = await call('GET', `/api/visits/${v}`);
  assert.equal(old.status, 200);
  assert.equal(old.visit.status, 'approved');
  assert.equal(old.visit.amending, null);
  for (const u of [`/print/visit/${v}/rx`, `/api/visits/${v}/fhir`]) assert.equal((await fetch(`${base}${u}`)).status, 200, u);
});

test('a short course of a regular medicine keeps it on the health card after the course', async () => {
  await confirmed('p-sunita', 'Tab Thyronorm 50 mcg roz ek baar khaali pet 7 din');
  const p = (await call('GET', '/api/patients/p-sunita')).patient;
  const levo = p.currentMeds.find((m) => m.generic === 'Levothyroxine');
  assert.ok(levo && !levo.course, 'still a regular medicine');
  const later = buildHealthCard(p, '2027-01-15').currentMeds;
  assert.ok(later.some((m) => m.generic === 'Levothyroxine'), 'still listed weeks later (as run out)');
});

test('a 5-day course ends on its 5th day', async () => {
  await confirmed('p-priya', 'Cetirizine 10 mg raat ko paanch din');
  const p = (await call('GET', '/api/patients/p-priya')).patient;
  const c = p.currentMeds.find((m) => m.generic === 'Cetirizine');
  const days = (new Date(c.till) - new Date(c.since)) / 86400000 + 1;
  assert.equal(days, 5, `${c.since} .. ${c.till}`);
});

test('PDF text in mixed scripts: Latin letters in Helvetica, Devanagari as written (never transliterated)', async () => {
  const { scriptRuns } = await import('../server/pdf.js');
  assert.deepEqual(scriptRuns('सुबह, दोपहर और रात दस ml, ७ दिन').map((r) => [r.kind, r.text]), [['deva', 'सुबह, दोपहर और रात दस '], ['latin', 'ml, '], ['deva', '७ दिन']]);
  assert.deepEqual(scriptRuns('राहुल 😀 शर्मा · page 2').map((r) => r.kind), ['deva', 'latin'], 'emoji dropped; "·" is Helvetica');
  assert.equal(scriptRuns('Ramesh Patil, 58 y').length, 1);
});
