// ABDM-ready export: a FHIR R4 document Bundle of the confirmed visit (no real ABDM integration).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers/server.js';

process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-fhir-'));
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

test('FHIR R4 document Bundle: Composition first, resources linked, LOINC vitals, structured dosage', async () => {
  const v = (await post('/visits/open/p-ramesh', { fresh: true })).visit.id;
  await post(`/visits/${v}/consent`, { answer: 'yes' });
  assert.equal((await fetch(`${base}/api/visits/${v}/fhir`)).status, 409); // only a confirmed prescription
  await post(`/visits/${v}/utterance`, { speaker: 'patient', text: 'Don divas zale taap aahe, ratri khokla yeto' });
  await post(`/visits/${v}/utterance`, { text: 'Temperature 100.4, BP 132/84, pulse 88. Paracetamol 650 don vela paach divas jevnanantar. Ondansetron 4 SOS' });
  await post(`/visits/${v}/confirm`, { answer: 'yes' });
  const res = await fetch(`${base}/api/visits/${v}/fhir?download=1`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/fhir\+json/);
  assert.match(res.headers.get('content-disposition'), /attachment; filename="Ramesh-Patil-\d{4}-\d{2}-\d{2}-fhir\.json"/);
  const b = await res.json();
  assert.equal(b.resourceType, 'Bundle');
  assert.equal(b.type, 'document');
  assert.equal(b.entry[0].resource.resourceType, 'Composition');
  const types = b.entry.map((e) => e.resource.resourceType);
  for (const t of ['Patient', 'Practitioner', 'Organization', 'Encounter', 'Condition', 'MedicationRequest', 'Observation']) assert.ok(types.includes(t), t);
  // Every reference resolves inside the Bundle.
  const urls = new Set(b.entry.map((e) => e.fullUrl));
  const refs = JSON.stringify(b).match(/"reference":"([^"]+)"/g).map((x) => x.slice(13, -1));
  for (const r of refs) assert.ok(urls.has(r), `dangling ${r}`);
  const pt = b.entry.find((e) => e.resource.resourceType === 'Patient').resource;
  assert.equal(pt.gender, 'male');
  // The demo record says "linked" but holds no ABHA number: none is invented, the status is kept.
  assert.equal(pt.identifier.some((i) => i.system === 'https://healthid.ndhm.gov.in'), false);
  assert.equal(pt.extension[0].valueString, 'linked');
  const { visitBundle } = await import('../server/fhir.js');
  const withNo = visitBundle({ session: { id: 'x', startedAt: '2026-11-30T10:00:00Z' }, draft: { medicines: [], complaints: [], vitals: {} }, patient: { id: 'p', name: 'A', abha: '91-2345-6789-0123' }, doctor: { name: 'D', registrationNo: 'R', clinic: {} } });
  assert.equal(withNo.entry.find((e) => e.resource.resourceType === 'Patient').resource.identifier[1].value, '91-2345-6789-0123');
  // Vitals with LOINC: BP panel with systolic / diastolic components, temperature in °F.
  const obs = b.entry.filter((e) => e.resource.resourceType === 'Observation').map((e) => e.resource);
  const bp = obs.find((o) => o.code.coding[0].code === '85354-9');
  assert.deepEqual(bp.component.map((c) => [c.code.coding[0].code, c.valueQuantity.value]), [['8480-6', 132], ['8462-4', 84]]);
  assert.equal(obs.find((o) => o.code.coding[0].code === '8310-5').valueQuantity.value, 100.4);
  // Medicines: twice a day for 5 days after food; SOS as needed.
  const mr = b.entry.filter((e) => e.resource.resourceType === 'MedicationRequest').map((e) => e.resource);
  const para = mr.find((m) => /PARACETAMOL 650 mg/.test(m.medicationCodeableConcept.text)).dosageInstruction[0];
  assert.deepEqual([para.timing.repeat.frequency, para.timing.repeat.period, para.timing.repeat.periodUnit, para.timing.repeat.boundsDuration.value], [2, 1, 'd', 5]);
  assert.equal(para.additionalInstruction[0].text, 'Take after food');
  assert.equal(mr.find((m) => /ONDANSETRON/.test(m.medicationCodeableConcept.text)).dosageInstruction[0].asNeededBoolean, true);
  assert.ok(b.entry.some((e) => e.resource.resourceType === 'Condition' && /Fever/i.test(e.resource.code.text)));
});
