// Clinic and doctor details from Settings appear on every printout; validated; reset restores the demo doctor.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers/server.js';

process.env.SANVAAD_SKIP_DOTENV = '1';
delete process.env.OPENAI_API_KEY;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-clinic-'));
process.env.DATA_DIR = tmp;
let base, stopServer;
before(async () => {
  ({ base, stop: stopServer } = await startTestServer());
});
after(async () => {
  await stopServer?.();
  fs.rmSync(tmp, { recursive: true, force: true });
});
const send = async (method, url, body) => {
  const r = await fetch(`${base}/api${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, ...(await r.json()) };
};

test('edit clinic and doctor in Settings: validated, printed on the A4 and the PDF, reset restores the demo doctor', async () => {
  const d0 = await send('GET', '/settings/clinic');
  assert.equal(d0.name, 'Dr. Anjali Deshpande');
  assert.equal((await send('PUT', '/settings/clinic', { registrationNo: '  ' })).status, 400);
  assert.equal((await send('PUT', '/settings/clinic', { clinic: { name: '<script>' } })).status, 400);
  const ok = await send('PUT', '/settings/clinic', { name: 'Dr. Meera Kulkarni', qualifications: 'MBBS, DNB (Family Medicine)', registrationNo: 'MMC-2011-55555', clinic: { name: 'Kulkarni Clinic', address: 'Baner Road, Pune 411045', phone: '+91 20 1111 2222', timings: 'Mon-Fri 9-1' } });
  assert.equal(ok.status, 200);
  assert.equal((await send('GET', '/state')).doctor.name, 'Dr. Meera Kulkarni');

  const v = (await send('POST', '/visits/open/p-priya', { fresh: true })).visit.id;
  await send('POST', `/visits/${v}/utterance`, { text: 'UTI template lagao' });
  await send('POST', `/visits/${v}/confirm`, { answer: 'yes' });
  const a4 = await (await fetch(`${base}/print/visit/${v}/rx`)).text();
  for (const x of ['Dr. Meera Kulkarni', 'MBBS, DNB (Family Medicine)', 'MMC-2011-55555', 'Kulkarni Clinic', 'Baner Road, Pune 411045', '+91 20 1111 2222', 'Mon-Fri 9-1']) assert.ok(a4.includes(x), x);
  assert.ok(!a4.includes('Anjali'));
  const pdf = Buffer.from(await (await fetch(`${base}/print/visit/${v}/rx.pdf`)).arrayBuffer());
  assert.ok(pdf.length > 1000);

  await send('POST', '/reset');
  assert.equal((await send('GET', '/settings/clinic')).name, 'Dr. Anjali Deshpande');
});
