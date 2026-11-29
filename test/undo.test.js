// "Undo karo": the last change to the draft (voice or manual) is undone and read back.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers/server.js';

process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-undo-'));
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
const meds = (r) => r.visit.draft.medicines.map((m) => `${m.generic} ${m.strength || ''} ${m.frequency || ''}`.trim());

test('undo by voice and by button, voice and manual changes, read back; nothing left; not after approval', async () => {
  const v = (await post('/visits/open/p-ramesh', { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  await post(`/visits/${v}/utterance`, { text: 'Paracetamol 650 teen vela paach divas' });
  const two = await post(`/visits/${v}/utterance`, { text: 'Amoxicillin 500 teen vela paach divas', mode: 'edit' });
  assert.equal(two.visit.canUndo, true);
  assert.deepEqual(meds(two), ['Paracetamol 650 mg 1-1-1', 'Amoxicillin 500 mg 1-1-1']);

  // Voice: "Undo karo" removes the Amoxicillin line and says so.
  const u1 = await post(`/visits/${v}/utterance`, { text: 'Undo karo', source: 'openai' });
  assert.equal(u1.undone, true);
  assert.equal(u1.readback.text, 'Undo: Amoxicillin hataya.');
  assert.deepEqual(meds(u1), ['Paracetamol 650 mg 1-1-1']);
  assert.ok(u1.visit.transcript.find((l) => /Amoxicillin 500/.test(l.text)).undone);
  assert.equal(u1.visit.flags.some((f) => f.code === 'allergy'), false); // safety re-run

  // Manual edit, then the button undoes it and reads the old line back.
  const m = u1.visit.draft.medicines[0];
  await post(`/visits/${v}/edit`, { op: 'med_update', medId: m.id, fields: { frequency: '1-0-1' } });
  const u2 = await post(`/visits/${v}/undo`, { source: 'button' });
  assert.equal(u2.status, 200);
  assert.match(u2.say, /^Undo: Paracetamol 650, din mein teen baar.*pehle jaisa\.$/);
  assert.deepEqual(meds(u2), ['Paracetamol 650 mg 1-1-1']);

  // An invalid manual edit leaves no history entry behind.
  const bad = await post(`/visits/${v}/edit`, { op: 'set', field: 'vitals', value: { bp: 'high' } });
  assert.equal(bad.status, 422);
  const u3 = await post(`/visits/${v}/undo`);
  assert.equal(u3.say, 'Undo: Paracetamol hataya.'); // the first line, not a no-op
  const none = await post(`/visits/${v}/undo`);
  assert.equal(none.status, 409);
  assert.equal(none.say, 'Undo karne ke liye kuch nahi hai.');

  await post(`/visits/${v}/utterance`, { text: 'Paracetamol 650 teen vela paach divas' });
  await post(`/visits/${v}/confirm`, { answer: 'yes' });
  const late = await post(`/visits/${v}/utterance`, { text: 'Undo karo' });
  assert.equal(late.status, 409);
});
