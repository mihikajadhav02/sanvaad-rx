// Amending a confirmed prescription: versions with a reason, the patient sees the latest confirmed
// version (marked updated), the record is updated in place, every change is in the access log.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers/server.js';

process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-versions-'));
process.env.DATA_DIR = tmp;
let base, stopServer;
before(async () => {
  ({ base, stop: stopServer } = await startTestServer());
});
after(async () => {
  await stopServer?.();
  fs.rmSync(tmp, { recursive: true, force: true });
});
const post = async (url, body) => {
  const r = await fetch(`${base}/api${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, ...(await r.json()) };
};
const get = async (url) => (await fetch(`${base}/api${url}`)).json();
const generics = (ex) => ex.items.map((i) => i.generic || i.name);

test('v1 -> amend (reason) -> v2 -> v3: patient sees the latest confirmed version; record updated in place; audit trail', async () => {
  const v = (await post('/visits/open/p-ramesh', { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  await post(`/visits/${v}/utterance`, { text: 'Paracetamol 650 teen vela paach divas' });
  await post(`/visits/${v}/confirm`, { answer: 'yes' });
  const visitsBefore = (await get('/patients/p-ramesh')).patient.visits.length;

  assert.equal((await post(`/visits/${v}/amend`, { reason: '' })).status, 400); // reason required
  const am = await post(`/visits/${v}/amend`, { reason: 'Patient also has an allergic rash' });
  assert.equal(am.status, 200);
  assert.equal(am.visit.status, 'amending');
  assert.deepEqual(am.visit.amending.version, 2);

  // The doctor edits by voice; the patient still sees v1 (page and print).
  const ed = await post(`/visits/${v}/utterance`, { text: 'Cetirizine 10 raat ko paanch din', mode: 'edit' });
  assert.equal(ed.visit.draft.medicines.length, 2);
  let ex = await get(`/visits/${v}/explain?lang=en`);
  assert.equal(ex.approved, true);
  assert.equal(ex.items.length, 1);
  assert.equal(ex.version, null);
  assert.doesNotMatch(await (await fetch(`${base}/print/visit/${v}/rx`)).text(), /CETIRIZINE/);

  // "Theek hai" opens the confirmation card for v2 (v1 was confirmed, but the new draft is not).
  const th = await post(`/visits/${v}/utterance`, { text: 'Theek hai' });
  assert.equal(th.confirm.summary, '2 medicines. Confirm?');
  assert.equal(th.visit.confirmedAt, null);
  assert.equal((await fetch(`${base}/print/visit/${v}/rx`)).status, 200); // print still serves v1
  // Confirm v2.
  const c2 = await post(`/visits/${v}/confirm`, { answer: 'yes' });
  assert.equal(c2.confirmed, true);
  assert.equal(c2.approval.version, 2);
  assert.equal(c2.visit.status, 'approved');
  const v2 = c2.visit.versions.at(-1);
  assert.deepEqual([v2.v, v2.reason], [2, 'Patient also has an allergic rash']);
  assert.match(v2.changes, /added CETIRIZINE 10 mg/);
  ex = await get(`/visits/${v}/explain?lang=mr`);
  assert.equal(ex.items.length, 2);
  assert.equal(ex.version.v, 2);
  assert.match(await (await fetch(`${base}/print/visit/${v}/rx`)).text(), /Version 2 · updated/);
  let rec = (await get('/patients/p-ramesh')).patient;
  assert.equal(rec.visits.length, visitsBefore); // updated in place, not a second visit
  assert.ok(rec.currentMeds.some((m) => m.generic === 'Cetirizine' && m.course));

  // v3 removes Paracetamol: its course from this visit leaves the record.
  await post(`/visits/${v}/amend`, { reason: 'Fever settled' });
  const rm = await post(`/visits/${v}/utterance`, { text: 'Paracetamol hatao', mode: 'edit' });
  assert.deepEqual(rm.visit.draft.medicines.map((m) => m.generic), ['Cetirizine']);
  const c3 = await post(`/visits/${v}/confirm`, { answer: 'yes' });
  assert.equal(c3.approval.version, 3);
  assert.match(c3.visit.versions.at(-1).changes, /removed PARACETAMOL 650 mg/);
  rec = (await get('/patients/p-ramesh')).patient;
  assert.equal(rec.currentMeds.some((m) => m.generic === 'Paracetamol' && m.course), false);
  assert.match(rec.visits.at(-1).treatment, /Cetirizine/);

  // Audit trail: every change, with voice / typed, and the versions.
  const log = (await get('/access-log?limit=200')).entries.map((e) => `${e.action} | ${e.detail || ''}`);
  assert.ok(log.some((x) => /^amend prescription \(v2\) \| Patient also has an allergic rash/.test(x)));
  assert.ok(log.some((x) => /^draft changed \(typed\) · amendment \| added Cetirizine/.test(x)), log.filter((x) => /draft changed/.test(x)).join('\n'));
  assert.ok(log.some((x) => /^approve amendment v3 \| Fever settled · removed PARACETAMOL/.test(x)));
});
