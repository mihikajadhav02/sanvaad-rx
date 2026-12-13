// Settings › Templates: the doctor adds, edits and deletes templates; a visit uses them by voice at once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/server.js';

let base, stopServer;
before(async () => { ({ base, stop: stopServer } = await startTestServer('sanvaad-templates')); });
after(() => stopServer());

const call = async (method, p, body) => {
  const r = await fetch(`${base}/api${p}`, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};

test('templates: add (validated), use by voice, edit, delete', async () => {
  const bad = await call('POST', '/settings/templates', { name: 'Sore throat', medicines: [{ generic: 'Xyzzol' }] });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.field, 'med-0');
  assert.equal((await call('POST', '/settings/templates', { name: '', advice: ['Rest'] })).body.field, 'name');
  assert.equal((await call('POST', '/settings/templates', { name: 'viral FEVER', advice: ['Rest'] })).status, 400, 'duplicate name');

  const add = await call('POST', '/settings/templates', {
    name: 'Sore throat', trigger: ['gala dukhna'],
    medicines: [{ generic: 'Azithral (Azithromycin)', strength: '500 mg', frequency: '1-0-0', durationDays: '3', food: 'After' }],
    tests: 'CBC', advice: ['Warm salt-water gargles', ''],
  });
  assert.equal(add.status, 201);
  const t = add.body.template;
  assert.equal(t.id, 'sore-throat');
  assert.deepEqual(t.medicines[0], { generic: 'Azithromycin', brand: 'Azithral', strength: '500 mg', frequency: '1-0-0', durationDays: 3, food: 'After' });
  assert.deepEqual(t.trigger, ['sore throat template', 'gala dukhna template']);
  assert.deepEqual(t.advice, ['Warm salt-water gargles']);

  // Used in a visit straight away, by its name or the extra phrase.
  const { body: { visit } } = await call('POST', '/visits/open/p-priya');
  await call('POST', `/visits/${visit.id}/consent`, { answer: 'yes' });
  const said = await call('POST', `/visits/${visit.id}/utterance`, { speaker: 'doctor', text: 'gala dukhna template lagao' });
  assert.deepEqual((said.body.visit || said.body).draft.medicines.map((m) => m.generic), ['Azithromycin']);

  const edit = await call('PUT', '/settings/templates/sore-throat', { name: 'Sore throat', medicines: [{ generic: 'Paracetamol', strength: '500 mg', frequency: 'SOS' }] });
  assert.equal(edit.status, 200);
  assert.deepEqual(edit.body.template.medicines.map((m) => m.generic), ['Paracetamol']);
  assert.equal((await call('PUT', '/settings/templates/nope', { name: 'x', advice: ['y'] })).status, 404);

  const del = await call('DELETE', '/settings/templates/sore-throat');
  assert.equal(del.status, 200);
  assert.ok(!del.body.templates.some((x) => x.id === 'sore-throat'));
  assert.ok((await call('GET', '/state')).body.templates.every((x) => x.id !== 'sore-throat'), 'the visit picker no longer lists it');
});
