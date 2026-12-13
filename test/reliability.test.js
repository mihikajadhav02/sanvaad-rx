// Reliability: try to break the app through its HTTP API the way an off-script user would.
//
// Starts the real server as its own process, exactly as it is run by hand:
//   DATA_DIR=$(mktemp -d) SANVAAD_SKIP_DOTENV=1 PORT=4202 node server/index.js
// (port from RELIABILITY_PORT, default 4202; never 3000). No OpenAI key is passed, so the
// rules parser answers and the run is deterministic and offline.
//
// Rules for every request in this file: the server must never answer 5xx (503 "no key" excepted),
// a bad ID is a 404, and nothing changes a prescription once it is approved.
// Real bugs found are written as test.todo (they run, but do not fail the suite) with the steps to
// reproduce in KNOWN BUGS below; each one starts passing once its bug is fixed.
//
// KNOWN BUGS (steps use curl against the server above; V = a visit id, P = a patient id)
//  B1  move-last rewrites an APPROVED prescription.
//      Open a visit, say "Paracetamol 650 teen baar paanch din" then "Cetirizine 10 mg raat ko 5 din",
//      POST /api/visits/V/approve, then POST /api/visits/V/move-last -> 200 and Cetirizine is gone from
//      the visit's draft (which the print view, PDF, cart and patient page read), while the health
//      record still lists it. Expected 409 like /edit, /undo and /utterance.
//  B2  override changes an APPROVED prescription.
//      Approve a visit, then POST /api/visits/V/override {"flagId":"x","reason":"y"} -> 200 and
//      draft.overrides is changed on the approved prescription. Expected 409 unless it is being amended.
//  B3  /approve accepts an EMPTY prescription.
//      Open a fresh visit, say nothing, POST /api/visits/V/approve -> 200, the patient is marked "done"
//      in the queue and an empty visit is written to the record. /confirm refuses the same visit
//      ("Prescription khaali hai", 409). Expected 409 from /approve too.
//  B4  A malformed percent-encoded ID is a 500.
//      GET /api/visits/%E0%A4 (also /api/patients/%ZZ, /print/visit/%E0%A4/rx, /api/pharmacy/%E0/orders)
//      -> 500 "internal error". Express raises a 400 for it but the error handler in server/index.js
//      ignores err.status. Expected 400 (or 404).
//  B5  /api/safety and /api/parse crash on a draft without a medicines list.
//      POST /api/safety {"patientId":"p-priya","draft":{}}  -> 500 (also draft "x", medicines "x", [null]).
//      POST /api/parse  {"patientId":"p-priya","text":"Paracetamol 500","draft":{}} -> 500.
//      Expected 400.
//  B6  /lab-values crashes when values is not a list of objects.
//      POST /api/visits/V/lab-values with {"values":"x"}, {"values":{}}, {"values":[null]} or the body
//      [1,2] -> 500. Expected 400 "No valid values to save."
//  B7  /edit med_add crashes when fields is null.
//      POST /api/visits/V/edit {"op":"med_add","fields":null} -> 500. Expected 400.
//  B8  A line of only invisible characters is accepted.
//      POST /api/visits/V/utterance {"text":"\u200b"} -> 200 and an empty-looking line is saved to the
//      transcript, while "   " is refused with 400. Expected 400 for both.
//  B9  amend accepts a non-text reason.
//      Approve a visit, POST /api/visits/V/amend {"reason":{"a":1}} -> 200; the visit is put into
//      amending and "[object Object]" is saved as the reason for the new version. Expected 400.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.RELIABILITY_PORT || 4202);
const BASE = `http://127.0.0.1:${PORT}`;
let proc;
let dataDir;
let serverLog = '';

before(async () => {
  assert.notEqual(PORT, 3000, 'never run the reliability suite on port 3000');
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-reliability-'));
  const env = { ...process.env, DATA_DIR: dataDir, SANVAAD_SKIP_DOTENV: '1', PORT: String(PORT) };
  delete env.OPENAI_API_KEY;
  proc = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout.on('data', (d) => { serverLog += d; });
  proc.stderr.on('data', (d) => { serverLog += d; });
  const exited = new Promise((_, reject) => proc.once('exit', (code) => reject(new Error(`server exited (${code}) before it was ready:\n${serverLog}`))));
  const ready = (async () => {
    for (let i = 0; i < 100; i++) {
      try {
        const r = await fetch(`${BASE}/api/health`);
        if (r.ok) return;
      } catch { /* not listening yet */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`server did not answer on ${BASE} within 10 s:\n${serverLog}`);
  })();
  await Promise.race([ready, exited]);
});

after(async () => {
  if (proc && proc.exitCode == null) {
    const gone = new Promise((r) => proc.once('exit', r));
    proc.kill('SIGTERM');
    await Promise.race([gone, new Promise((r) => setTimeout(r, 4000))]);
    if (proc.exitCode == null) proc.kill('SIGKILL');
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

// ---------- helpers ----------

/** One request. `body` is JSON-encoded unless `raw` is given (then sent as is with `type`). */
async function call(method, url, body, { raw, type = 'application/json' } = {}) {
  const headers = {};
  let payload;
  if (raw !== undefined) {
    payload = raw;
    if (type) headers['content-type'] = type;
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['content-type'] = 'application/json';
  }
  const r = await fetch(BASE + url, { method, headers, body: payload });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html or binary */ }
  return { status: r.status, json, text, headers: r.headers };
}
const get = (u) => call('GET', u);
const post = (u, b, o) => call('POST', u, b, o);

function no5xx(r, what) {
  assert.ok(r.status < 500 || r.status === 503, `${what} answered ${r.status}: ${r.text.slice(0, 200)}`);
}

let seq = 0;
/** A fresh patient of our own (so tests never share state), with an open visit. */
async function freshVisit({ allergies = [], age = 35, sex = 'M', name } = {}) {
  seq += 1;
  const n = name || `Reliability Patient ${String.fromCharCode(64 + (seq % 26 || 26))}${seq}`;
  const c = await post('/api/patients', { name: n, age, sex, allergies });
  assert.ok([200, 201].includes(c.status), `create patient: ${c.status} ${c.text}`);
  const o = await post(`/api/visits/open/${c.json.patient.id}`, {});
  assert.equal(o.status, 200, o.text);
  return { pid: c.json.patient.id, vid: o.json.visit.id, visit: o.json.visit };
}
const say = (vid, text, extra = {}) => post(`/api/visits/${vid}/utterance`, { text, ...extra });
const visit = async (vid) => (await get(`/api/visits/${vid}`)).json.visit;
const meds = (v) => v.draft.medicines.map((m) => m.generic);

/** A visit with one safe medicine, approved and confirmed. */
async function approvedVisit(lines = ['Paracetamol 650 teen baar paanch din']) {
  const v = await freshVisit();
  for (const l of lines) assert.equal((await say(v.vid, l)).status, 200);
  const c = await post(`/api/visits/${v.vid}/confirm`, { answer: 'yes' });
  assert.equal(c.status, 200, c.text);
  assert.equal(c.json.confirmed, true);
  return v;
}

// ---------- utterances: odd input ----------

describe('utterances with odd input', () => {
  test('empty, whitespace-only, missing and non-string text are 400, never 500', async () => {
    const { vid } = await freshVisit();
    for (const body of [{ text: '' }, { text: '   \n\t ' }, {}, { text: null }, { text: 42 }, { text: ['Paracetamol'] }, { text: { a: 1 } }]) {
      const r = await post(`/api/visits/${vid}/utterance`, body);
      assert.equal(r.status, 400, `${JSON.stringify(body)} -> ${r.status}`);
    }
    assert.equal((await visit(vid)).transcript.length, 0, 'nothing was saved');
  });

  test.todo('B8: a line of only invisible characters is refused like a blank line', async () => {
    const { vid } = await freshVisit();
    const r = await say(vid, '\u200b\u200b');
    assert.equal(r.status, 400);
    assert.equal((await visit(vid)).transcript.length, 0);
  });

  test('a 4000-character line is accepted, 4001 is a clean 400', async () => {
    const { vid } = await freshVisit();
    const ok = await say(vid, `Paracetamol 650 teen baar paanch din ${'a'.repeat(4000 - 37)}`);
    no5xx(ok, '4000 chars');
    assert.equal(ok.status, 200);
    const tooLong = await say(vid, 'b'.repeat(4001));
    assert.equal(tooLong.status, 400);
    const huge = await say(vid, 'c'.repeat(200_000));
    assert.equal(huge.status, 400);
  });

  test('a body over the 1 MB JSON limit is 413, not 500', async () => {
    const { vid } = await freshVisit();
    const r = await say(vid, 'x'.repeat(1_100_000));
    assert.equal(r.status, 413);
  });

  test('emoji: emoji-only lines add nothing; emoji around a medicine still work', async () => {
    const { vid } = await freshVisit();
    const e = await say(vid, '🙂🙂🙂 👍');
    assert.equal(e.status, 200);
    assert.deepEqual(meds(e.json.visit), []);
    const m = await say(vid, '💊 Paracetamol 650 😷 teen baar 3 din');
    assert.equal(m.status, 200);
    assert.deepEqual(meds(m.json.visit), ['Paracetamol']);
  });

  test('Devanagari mixed with English is understood', async () => {
    const { vid } = await freshVisit();
    const r = await say(vid, 'पेशंटला ताप आहे, Paracetamol 650 दिवसातून तीन वेळा पाच दिवस');
    assert.equal(r.status, 200);
    assert.deepEqual(meds(r.json.visit), ['Paracetamol']);
    const r2 = await say(vid, 'Cetirizine 10 mg रात को एक, 5 दिन');
    assert.equal(r2.status, 200);
    assert.ok(meds(r2.json.visit).includes('Cetirizine'));
  });

  test('script injection is stored as text and never reaches the print view as HTML', async () => {
    const { vid, pid } = await freshVisit({ name: '<script>alert("pt")</script> Rao' });
    assert.equal((await say(vid, '<script>alert(1)</script> Paracetamol 500 do baar 3 din')).status, 200);
    const e = await post(`/api/visits/${vid}/edit`, { op: 'set', field: 'diagnosis', value: '<img src=x onerror=alert(2)>' });
    assert.equal(e.status, 200);
    await post(`/api/visits/${vid}/edit`, { op: 'set', field: 'advice', value: ['<b onmouseover=alert(3)>rest</b>'] });
    assert.equal((await post(`/api/visits/${vid}/confirm`, { answer: 'yes' })).status, 200);
    for (const u of [`/print/visit/${vid}/rx`]) {
      const r = await get(u);
      assert.equal(r.status, 200);
      assert.ok(!/<script>alert/i.test(r.text), `${u} contains a raw <script>`);
      assert.ok(!/<img src=x/i.test(r.text), `${u} contains a raw <img>`);
      assert.ok(!/<b onmouseover/i.test(r.text), `${u} contains a raw <b onmouseover>`);
    }
    const pdf = await call('GET', `/print/visit/${vid}/rx.pdf`);
    assert.equal(pdf.status, 200);
    assert.match(pdf.headers.get('content-disposition'), /filename="[A-Za-z0-9-]+\.pdf"/);
    // JSON APIs return it as data (escaping is the page's job), and do not break.
    for (const u of [`/api/visits/${vid}/explain`, `/api/visits/${vid}/share`, `/api/visits/${vid}/fhir`, `/api/patients/${pid}/export`]) no5xx(await get(u), u);
  });

  test('patient names in Devanagari, emoji and quotes survive create, confirm, PDF and pharmacy', async () => {
    for (const name of ['राम शर्मा', 'Ann "Quote" O\'Neil 😀', '🙂']) {
      const v = await freshVisit({ name: `${name} ${++seq}` });
      await say(v.vid, 'Paracetamol 500 din mein do baar 3 din');
      assert.equal((await post(`/api/visits/${v.vid}/confirm`, { answer: 'yes' })).status, 200);
      const pdf = await get(`/print/visit/${v.vid}/rx.pdf`);
      assert.equal(pdf.status, 200, `PDF for ${name}`);
      no5xx(await get(`/api/visits/${v.vid}/share`), 'share');
      const o = await post(`/api/visits/${v.vid}/pharmacy/order`, { pharmacyId: 'online' });
      assert.equal(o.status, 200);
      no5xx(await get('/api/pharmacy/online/orders'), 'pharmacy view');
    }
  });

  test('unknown medicine names raise a red, blocking flag and cannot be approved', async () => {
    const { vid } = await freshVisit();
    const r = await say(vid, 'Zorblaxin 500 mg din mein do baar 5 din');
    assert.equal(r.status, 200);
    const flag = r.json.visit.flags.find((f) => f.code === 'not_in_list');
    assert.ok(flag, `expected not_in_list, got ${JSON.stringify(r.json.visit.flags.map((f) => f.code))}`);
    assert.equal(flag.severity, 'red');
    assert.equal(r.json.visit.canApprove, false);
    const a = await post(`/api/visits/${vid}/approve`);
    assert.equal(a.status, 409);
    const c = await post(`/api/visits/${vid}/confirm`, { answer: 'yes' });
    assert.equal(c.status, 409);
    assert.equal((await visit(vid)).status, 'active');
    // Gibberish that is not a medicine at all adds nothing.
    const g = await say(vid, 'asdf qwer zxcv 123 !!!');
    assert.equal(g.status, 200);
    assert.equal(g.json.visit.draft.medicines.length, 1);
  });

  test('unknown speaker values fall back safely; patient lines need consent', async () => {
    const { vid } = await freshVisit();
    no5xx(await say(vid, 'Paracetamol 500 do baar 3 din', { speaker: 'robot' }), 'speaker robot');
    no5xx(await say(vid, 'Paracetamol 500 do baar 3 din', { speaker: { x: 1 } }), 'speaker object');
    const p = await say(vid, 'mujhe bukhar hai', { speaker: 'patient' });
    assert.equal(p.status, 403);
    no5xx(await say(vid, 'Paracetamol 650', { mode: 'nonsense', source: { a: 1 }, focusMedId: ['m1'] }), 'garbage options');
  });
});

// ---------- rapid fire and concurrency ----------

describe('rapid fire and two visits at once', () => {
  test('eight lines fired at once all land, with unique medicine ids', async () => {
    const { vid } = await freshVisit({ age: 45 });
    const lines = ['Paracetamol 650', 'Cetirizine 10 mg', 'Pantoprazole 40 mg', 'Metformin 500 mg', 'Amlodipine 5 mg', 'Vitamin D3', 'Ondansetron 4 mg', 'Azithromycin 500 mg'];
    const rs = await Promise.all(lines.map((l) => say(vid, `${l} din mein ek baar 5 din`)));
    for (const r of rs) assert.equal(r.status, 200, r.text);
    const v = await visit(vid);
    assert.equal(v.transcript.length, lines.length);
    assert.equal(v.draft.medicines.length, lines.length, `got ${meds(v)}`);
    assert.equal(new Set(v.draft.medicines.map((m) => m.id)).size, lines.length, 'duplicate medicine ids');
  });

  test('30 lines back to back stay in order and the server keeps answering', async () => {
    const { vid } = await freshVisit();
    for (let i = 0; i < 30; i++) {
      const r = await say(vid, i % 3 ? `line ${i} haan theek hai` : 'Paracetamol 500 do baar 3 din');
      no5xx(r, `line ${i}`);
    }
    const v = await visit(vid);
    assert.equal(v.transcript.length, 30);
    assert.match(v.transcript[0].text, /Paracetamol/);
    assert.match(v.transcript[29].text, /line 29/);
    assert.equal((await get('/api/health')).status, 200);
  });

  test('two visits at once keep their own drafts', async () => {
    const a = await freshVisit();
    const b = await freshVisit({ age: 30, sex: 'F' });
    const [ra, rb] = await Promise.all([say(a.vid, 'Cetirizine 10 mg raat ko 5 din'), say(b.vid, 'Pantoprazole 40 mg subah khali pet 5 din')]);
    assert.equal(ra.status, 200);
    assert.equal(rb.status, 200);
    assert.deepEqual(meds(await visit(a.vid)), ['Cetirizine']);
    assert.deepEqual(meds(await visit(b.vid)), ['Pantoprazole']);
    // Approving one leaves the other untouched and still editable.
    assert.equal((await post(`/api/visits/${a.vid}/confirm`, { answer: 'yes' })).status, 200);
    assert.equal((await visit(b.vid)).status, 'active');
    assert.equal((await say(b.vid, 'Paracetamol 500 do baar 3 din')).status, 200);
    assert.deepEqual(meds(await visit(a.vid)), ['Cetirizine']);
  });

  test('opening the same patient twice at once resumes one visit, not two', async () => {
    const c = await post('/api/patients', { name: `Twin Open ${++seq}`, age: 50 });
    const pid = c.json.patient.id;
    const [x, y] = await Promise.all([post(`/api/visits/open/${pid}`, {}), post(`/api/visits/open/${pid}`, {})]);
    assert.equal(x.status, 200);
    assert.equal(y.status, 200);
    assert.equal(x.json.visit.id, y.json.visit.id);
  });

  test('approve and confirm fired together write the visit to the record once', async () => {
    const { vid, pid } = await freshVisit();
    await say(vid, 'Paracetamol 650 teen baar paanch din');
    const rs = await Promise.all([post(`/api/visits/${vid}/approve`), post(`/api/visits/${vid}/approve`), post(`/api/visits/${vid}/confirm`, { answer: 'yes' })]);
    for (const r of rs) assert.equal(r.status, 200, r.text);
    const exp = await get(`/api/patients/${pid}/export`);
    assert.equal(exp.json.visits.length, 1);
  });
});

// ---------- approval rules ----------

describe('approval', () => {
  test('double approve is harmless: still one visit, same approval time', async () => {
    const { vid, pid } = await freshVisit();
    await say(vid, 'Paracetamol 650 teen baar paanch din');
    const a1 = await post(`/api/visits/${vid}/approve`);
    assert.equal(a1.status, 200);
    const t = a1.json.visit.approvedAt;
    const a2 = await post(`/api/visits/${vid}/approve`);
    assert.equal(a2.status, 200);
    assert.equal(a2.json.visit.approvedAt, t);
    const c1 = await post(`/api/visits/${vid}/confirm`, { answer: 'yes' });
    const c2 = await post(`/api/visits/${vid}/confirm`, { answer: 'yes' });
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 200);
    assert.equal(c1.json.visit.confirmedAt, c2.json.visit.confirmedAt);
    assert.equal((await get(`/api/patients/${pid}/export`)).json.visits.length, 1);
  });

  test('approve with a red allergy alert is 409 until overridden with a real reason', async () => {
    const { vid, pid } = await freshVisit({ allergies: ['Penicillin'] });
    const r = await say(vid, 'Amoxicillin 500 din mein teen baar 5 din');
    const red = r.json.visit.flags.find((f) => f.severity === 'red' && f.blocking);
    assert.ok(red, 'expected a red allergy flag');
    assert.equal((await post(`/api/visits/${vid}/approve`)).status, 409);
    assert.equal((await post(`/api/visits/${vid}/confirm`, { answer: 'yes' })).status, 409);
    assert.equal((await post(`/api/visits/${vid}/confirm`, { text: 'theek hai' })).status, 409);
    // An override for a flag that does not exist, or without a reason, unblocks nothing.
    assert.equal((await post(`/api/visits/${vid}/override`, { flagId: 'allergy:m99:Nothing', reason: 'x' })).status, 200);
    assert.equal((await visit(vid)).canApprove, false);
    assert.equal((await post(`/api/visits/${vid}/override`, { flagId: red.id, reason: '   ' })).status, 400);
    assert.equal((await post(`/api/visits/${vid}/override`, { flagId: red.id })).status, 400);
    assert.equal((await post(`/api/visits/${vid}/approve`)).status, 409);
    assert.equal((await get(`/api/patients/${pid}/export`)).json.visits.length, 0, 'nothing written to the record');
    // With a reason it goes through.
    const o = await post(`/api/visits/${vid}/override`, { flagId: red.id, reason: 'Tolerated amoxicillin in 2024' });
    assert.equal(o.status, 200);
    assert.equal(o.json.visit.canApprove, true);
    assert.equal((await post(`/api/visits/${vid}/approve`)).status, 200);
  });

  test('confirm needs a clear yes: garbage text is 422, "nahi" goes back to the draft', async () => {
    const { vid } = await freshVisit();
    await say(vid, 'Paracetamol 650 teen baar paanch din');
    for (const body of [{}, { text: '' }, { text: 'banana' }, { answer: 'maybe' }, { answer: 1 }, { text: { a: 1 } }]) {
      const r = await post(`/api/visits/${vid}/confirm`, body);
      assert.equal(r.status, 422, `${JSON.stringify(body)} -> ${r.status}`);
    }
    const no = await post(`/api/visits/${vid}/confirm`, { text: 'nahi' });
    assert.equal(no.status, 200);
    assert.equal(no.json.confirmed, false);
    assert.equal((await visit(vid)).status, 'active');
  });

  test('confirm refuses an empty prescription', async () => {
    const { vid } = await freshVisit();
    const r = await post(`/api/visits/${vid}/confirm`, { answer: 'yes' });
    assert.equal(r.status, 409);
    assert.equal((await visit(vid)).status, 'active');
  });

  test.todo('B3: /approve refuses an empty prescription, like /confirm does', async () => {
    const { vid, pid } = await freshVisit();
    const r = await post(`/api/visits/${vid}/approve`);
    assert.equal(r.status, 409);
    assert.equal((await visit(vid)).status, 'active');
    assert.equal((await get(`/api/patients/${pid}/export`)).json.visits.length, 0);
    const q = (await get('/api/state')).json.queue.items.find((i) => i.id === pid);
    assert.notEqual(q.status, 'done');
  });
});

// ---------- nothing changes after approval ----------

describe('editing after approval', () => {
  test('edit, utterance, undo, lab values, drug mentions and suggestions are all 409', async () => {
    const { vid } = await approvedVisit();
    const before = JSON.stringify((await visit(vid)).draft);
    const attempts = [
      post(`/api/visits/${vid}/edit`, { op: 'set', field: 'diagnosis', value: 'changed' }),
      post(`/api/visits/${vid}/edit`, { op: 'med_add', fields: { name: 'Cetirizine' } }),
      post(`/api/visits/${vid}/edit`, { op: 'med_remove', medId: 'm1' }),
      say(vid, 'Cetirizine 10 mg raat ko 5 din'),
      say(vid, 'Paracetamol hata do'),
      post(`/api/visits/${vid}/undo`),
      say(vid, 'undo'),
      post(`/api/visits/${vid}/lab-values`, { values: [{ field: 'bp', value: '120/80' }] }),
      post(`/api/visits/${vid}/drug-mentions/anything`, { action: 'add' }),
      post(`/api/visits/${vid}/lines/anything/speaker`, { to: 'patient' }),
    ];
    for (const r of await Promise.all(attempts)) assert.equal(r.status, 409, `${r.status} ${r.text.slice(0, 120)}`);
    assert.equal(JSON.stringify((await visit(vid)).draft), before, 'approved draft changed');
  });

  test('commands still work after approval ("print karo")', async () => {
    const { vid } = await approvedVisit();
    const r = await say(vid, 'print karo');
    no5xx(r, 'print karo');
    assert.equal(r.status, 200);
  });

  test.todo('B1: move-last cannot rewrite an approved prescription', async () => {
    const { vid } = await approvedVisit(['Paracetamol 650 teen baar paanch din', 'Cetirizine 10 mg raat ko 5 din']);
    const r = await post(`/api/visits/${vid}/move-last`);
    assert.equal(r.status, 409);
    assert.deepEqual(meds(await visit(vid)), ['Paracetamol', 'Cetirizine']);
  });

  test.todo('B2: override cannot change an approved prescription', async () => {
    const { vid } = await approvedVisit();
    const before = JSON.stringify((await visit(vid)).draft);
    const r = await post(`/api/visits/${vid}/override`, { flagId: 'allergy:m1:Anything', reason: 'after approval' });
    assert.equal(r.status, 409);
    assert.equal(JSON.stringify((await visit(vid)).draft), before);
  });

  test('changes after approval go through amend: reason required, one at a time, becomes v2', async () => {
    const { vid, pid } = await approvedVisit();
    assert.equal((await post(`/api/visits/${vid}/amend`, {})).status, 400);
    assert.equal((await post(`/api/visits/${vid}/amend`, { reason: 'x' })).status, 400);
    const a = await post(`/api/visits/${vid}/amend`, { reason: 'Add antihistamine' });
    assert.equal(a.status, 200);
    assert.equal((await post(`/api/visits/${vid}/amend`, { reason: 'again please' })).status, 409);
    // While amending, the patient-facing views keep v1.
    assert.equal((await get(`/api/visits/${vid}/cart`)).status, 200);
    assert.equal((await say(vid, 'Cetirizine 10 mg raat ko 5 din')).status, 200);
    const cart = await get(`/api/visits/${vid}/cart`);
    assert.ok(!JSON.stringify(cart.json.items).includes('Cetirizine'), 'cart showed the unconfirmed amendment');
    const ap = await post(`/api/visits/${vid}/approve`);
    assert.equal(ap.status, 200);
    assert.equal(ap.json.approval.version, 2);
    const exp = (await get(`/api/patients/${pid}/export`)).json;
    assert.equal(exp.visits.length, 1);
    assert.equal(exp.visits[0].version, 2);
    assert.equal((await post(`/api/visits/${vid}/edit`, { op: 'set', field: 'diagnosis', value: 'x' })).status, 409);
  });

  test.todo('B9: an amend reason that is not text is refused, not saved as "[object Object]"', async () => {
    const { vid } = await approvedVisit();
    const r = await post(`/api/visits/${vid}/amend`, { reason: { a: 1 } });
    assert.equal(r.status, 400);
    assert.equal((await visit(vid)).status, 'approved');
  });

  test('amend before approval is 409', async () => {
    const { vid } = await freshVisit();
    assert.equal((await post(`/api/visits/${vid}/amend`, { reason: 'too early' })).status, 409);
  });
});

// ---------- missing and wrong fields ----------

describe('missing fields', () => {
  test('creating a patient: name required, age and sex checked, allergies must be a list', async () => {
    for (const body of [{}, { name: '' }, { name: '   ' }, { name: null }, { name: 'A', age: -1 }, { name: 'A', age: 500 }, { name: 'A', age: 'abc' }, { name: 'A', sex: 'X' }, { name: 'A', allergies: 'Penicillin' }]) {
      const r = await post('/api/patients', body);
      assert.equal(r.status, 400, `${JSON.stringify(body)} -> ${r.status}`);
    }
    const long = await post('/api/patients', { name: `L${'o'.repeat(5000)}ng ${++seq}` });
    assert.ok([200, 201].includes(long.status));
    assert.ok(long.json.patient.name.length <= 80);
    const odd = await post('/api/patients', { name: `Odd Allergies ${++seq}`, allergies: [null, {}, 7, { name: 'Sulfa' }] });
    no5xx(odd, 'odd allergies');
  });

  test('edit: unknown op, unknown field, missing medicine and bad values are 4xx', async () => {
    const { vid } = await freshVisit();
    const cases = [
      [{}, 400], [{ op: 'nonsense' }, 400], [{ op: 'set', field: 'nonsense', value: 1 }, 400],
      [{ op: 'med_update', medId: 'm404', fields: { name: 'Paracetamol' } }, 404], [{ op: 'med_remove', medId: 'm404' }, 404],
      [{ op: 'med_add', fields: {} }, 400], [{ op: 'med_add' }, 400],
      [{ op: 'set', field: 'followUp', value: 'next tuesday' }, 422],
      [{ op: 'set', field: 'vitals', value: { bp: 'high' } }, 422], [{ op: 'set', field: 'vitals', value: { pulse: 'fast' } }, 422],
      [{ op: 'set', field: 'documents', value: 'x' }, 422], [{ op: 'set', field: 'documents', value: [{ kind: 'bogus' }] }, 422],
      [{ op: 'set', field: 'documents', value: [{ kind: 'medical_certificate', days: 500 }] }, 422],
      [{ op: 'set', field: 'documents', value: [null] }, 422],
    ];
    for (const [body, want] of cases) {
      const r = await post(`/api/visits/${vid}/edit`, body);
      assert.equal(r.status, want, `${JSON.stringify(body)} -> ${r.status} ${r.text.slice(0, 100)}`);
    }
    const v = await visit(vid);
    assert.equal(v.transcript.length, 0, 'a rejected edit left a line in the transcript');
  });

  test.todo('B7: edit med_add with fields: null is a 400, not a 500', async () => {
    const { vid } = await freshVisit();
    const r = await post(`/api/visits/${vid}/edit`, { op: 'med_add', fields: null });
    assert.equal(r.status, 400);
  });

  test('consent: no answer is 422; tapped yes or no is recorded', async () => {
    const { vid } = await freshVisit();
    for (const body of [{}, { answer: 'perhaps' }, { text: 'banana' }, { answer: 7 }]) {
      assert.equal((await post(`/api/visits/${vid}/consent`, body)).status, 422, JSON.stringify(body));
    }
    assert.equal((await post(`/api/visits/${vid}/consent`, { answer: 'yes' })).status, 200);
  });

  test('pharmacy pincode: nonsense is 422, a spoken pincode works', async () => {
    for (const body of [{}, { text: 'pata nahi' }, { text: 12 }, { text: '🙂' }]) {
      assert.equal((await post('/api/pharmacy/pincode', body)).status, 422, JSON.stringify(body));
    }
    const r = await post('/api/pharmacy/pincode', { text: 'mera pincode 411038 hai', lang: 'zz' });
    assert.equal(r.status, 200);
    assert.ok(r.json.pharmacies.length > 0);
  });

  test('lab values with nothing valid are 400', async () => {
    const { vid } = await freshVisit();
    for (const body of [{}, { values: [] }, { values: [{ field: 'nonsense', value: '1' }] }]) {
      assert.equal((await post(`/api/visits/${vid}/lab-values`, body)).status, 400, JSON.stringify(body));
    }
  });

  test.todo('B6: lab values that are not a list of objects are 400, not 500', async () => {
    const { vid } = await freshVisit();
    for (const body of [{ values: 'x' }, { values: {} }, { values: [null] }, { values: [1, 'x'] }]) {
      assert.equal((await post(`/api/visits/${vid}/lab-values`, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await post(`/api/visits/${vid}/lab-values`, undefined, { raw: '[1,2]' })).status, 400, 'array body');
  });

  test('settings: bad clinic, signature and voice values are 4xx', async () => {
    no5xx(await call('PUT', '/api/settings/clinic', { clinic: 'x' }), 'clinic string');
    const lt = await call('PUT', '/api/settings/clinic', { clinic: { name: '<b>Clinic</b>' } });
    assert.ok(lt.status >= 400 && lt.status < 500, `clinic with < > -> ${lt.status}`);
    assert.equal((await call('PUT', '/api/settings/signature', { signature: 'not-an-image' })).status, 422);
    assert.equal((await call('PUT', '/api/settings/voices', { lang: 'xx', voice: 'marin' })).status, 400);
    assert.equal((await call('PUT', '/api/settings/voices', { lang: 'hi', voice: 'nobody' })).status, 400);
  });

  test('/api/safety and /api/parse without a patient or draft are 4xx', async () => {
    assert.equal((await post('/api/safety', {})).status, 400);
    assert.equal((await post('/api/safety', { patientId: 'nope', draft: { medicines: [] } })).status, 400);
    assert.equal((await post('/api/parse', { text: 'Paracetamol' })).status, 404);
    assert.equal((await post('/api/parse', { patientId: 'p-priya', text: 5 })).status, 400);
    assert.equal((await post('/api/parse', { patientId: 'p-priya', text: 'x'.repeat(4001) })).status, 400);
  });

  test.todo('B5: /api/safety and /api/parse with a draft that has no medicines list are 400, not 500', async () => {
    for (const draft of [{}, 'x', { medicines: 'x' }, { medicines: [null] }]) {
      assert.equal((await post('/api/safety', { patientId: 'p-priya', draft })).status, 400, `safety ${JSON.stringify(draft)}`);
    }
    for (const draft of [{}, { medicines: 'x' }]) {
      assert.equal((await post('/api/parse', { patientId: 'p-priya', text: 'Paracetamol 500', draft })).status, 400, `parse ${JSON.stringify(draft)}`);
    }
  });
});

// ---------- bad IDs ----------

describe('bad IDs are 404, not 500', () => {
  test('every visit, patient, pharmacy and print route with an unknown ID', async () => {
    const { vid } = await freshVisit();
    const routes = [
      'GET /api/visits/nope', 'GET /api/visits/nope/cart', 'GET /api/visits/nope/orders', 'GET /api/visits/nope/explain',
      'GET /api/visits/nope/fhir', 'GET /api/visits/nope/share', 'GET /api/visits/nope/qr.svg', 'GET /api/visits/nope/confirm-card',
      'GET /api/visits/nope/aftercare', 'GET /api/visits/nope/questions',
      'POST /api/visits/nope/approve', 'POST /api/visits/nope/utterance', 'POST /api/visits/nope/edit', 'POST /api/visits/nope/confirm',
      'POST /api/visits/nope/amend', 'POST /api/visits/nope/override', 'POST /api/visits/nope/undo', 'POST /api/visits/nope/consent',
      'POST /api/visits/nope/move-last', 'POST /api/visits/nope/readback', 'POST /api/visits/nope/pharmacy/order',
      'POST /api/visits/nope/teachback', 'POST /api/visits/nope/refresh', 'POST /api/visits/nope/played', 'POST /api/visits/nope/question',
      'POST /api/visits/nope/lab-values', 'POST /api/visits/nope/suggestions/x', 'POST /api/visits/nope/lines/x/speaker',
      'POST /api/visits/nope/drug-mentions/x', 'POST /api/visits/nope/questions/x/answer',
      'POST /api/visits/open/nope', 'POST /api/queue/nope/open', 'GET /api/patients/nope', 'GET /api/patients/nope/export',
      'POST /api/patients/nope/pregnancy', 'POST /api/patients/nope/refill-order',
      'GET /api/pharmacy/nope/orders', 'POST /api/pharmacy/orders/nope/status', 'GET /api/no-such-endpoint', 'GET /api/tts/nope.mp3',
      `POST /api/visits/${vid}/suggestions/nope`, `POST /api/visits/${vid}/questions/nope/answer`,
      `POST /api/visits/${vid}/lines/nope/speaker`, `POST /api/visits/${vid}/drug-mentions/nope`,
      'GET /print/visit/nope/rx', 'GET /print/visit/nope/rx.pdf', 'GET /print/visit/nope/lab', 'GET /print/visit/nope/doc/0',
      "GET /api/visits/'%20OR%201=1--", 'GET /api/visits/..%2F..%2Fpackage.json', 'GET /api/tts/..%2F..%2Fpackage.mp3',
      `GET /api/visits/${'z'.repeat(2000)}`,
    ];
    const body = '{"text":"theek hai","answer":"yes","reason":"a reason","flagId":"x","status":"ready","to":"patient","action":"add"}';
    const wrong = [];
    for (const rt of routes) {
      const [m, u] = rt.split(' ');
      const r = await call(m, u, undefined, m === 'GET' ? {} : { raw: body });
      if (r.status !== 404) wrong.push(`${r.status} ${rt}`);
    }
    assert.deepEqual(wrong, []);
  });

  test('a confirmed visit with a bad document index is 404', async () => {
    const { vid } = await approvedVisit();
    for (const i of ['99', 'abc', '-1']) assert.equal((await get(`/print/visit/${vid}/doc/${i}`)).status, 404, i);
    assert.equal((await get(`/print/visit/${vid}/lab`)).status, 404, 'no tests ordered');
  });

  test.todo('B4: a malformed percent-encoded ID is 400 or 404, not 500', async () => {
    for (const u of ['/api/visits/%E0%A4', '/api/patients/%ZZ', '/api/pharmacy/%E0/orders', '/print/visit/%E0%A4/rx']) {
      const r = await get(u);
      assert.ok([400, 404].includes(r.status), `${u} -> ${r.status}`);
    }
  });
});

// ---------- every endpoint with a garbage body ----------

describe('garbage bodies', () => {
  // Payload kinds that hit a known bug are skipped here and covered by the todo for that bug.
  const KNOWN = new Set([
    'POST /api/safety wrongTypes', // B5
    'POST /api/visits/:vid/lab-values array', 'POST /api/visits/:vid/lab-values wrongTypes', // B6
  ]);
  const ROUTES = [
    'POST /api/parse', 'POST /api/safety', 'POST /api/queue/:pid/open', 'POST /api/visits/open/:pid',
    'POST /api/visits/:vid/consent', 'POST /api/visits/:vid/utterance', 'POST /api/patients/:pid/pregnancy',
    'POST /api/visits/:vid/lab-values', 'POST /api/vocabulary', 'DELETE /api/vocabulary/xyz', 'POST /api/visits/:vid/edit',
    'POST /api/visits/:vid/confirm', 'POST /api/visits/:vid/move-last', 'POST /api/visits/:vid/override',
    'POST /api/visits/:vid/suggestions/zz', 'POST /api/visits/:vid/readback', 'POST /api/visits/:vid/amend',
    'POST /api/visits/:vid/teachback', 'POST /api/visits/:vid/lines/zz/speaker', 'POST /api/visits/:vid/refresh',
    'POST /api/visits/:vid/drug-mentions/zz', 'POST /api/visits/:vid/undo', 'POST /api/visits/:vid/question',
    'POST /api/visits/:vid/questions/zz/answer', 'POST /api/visits/:vid/played', 'POST /api/patients/:pid/refill-order',
    'POST /api/pharmacy/pincode', 'POST /api/visits/:vid/pharmacy/order', 'POST /api/pharmacy/orders/zz/status', 'POST /api/tts',
    'PUT /api/settings/signature', 'PUT /api/settings/clinic', 'PUT /api/settings/voices', 'POST /api/tts/preview',
    'POST /api/command', 'POST /api/patients', 'POST /api/metrics/latency', 'POST /api/stt', 'POST /api/visits/:vid/lab-photo',
    // approve last: it ends the visit for the routes above
    'POST /api/visits/:vid/approve',
  ];
  const WRONG_TYPES = JSON.stringify({
    text: { a: 1 }, speaker: [1], answer: 5, draft: 'x', patientId: {}, op: 7, fields: 'x', field: {}, value: {}, flagId: {}, reason: {},
    status: {}, lang: {}, pincode: {}, pharmacyId: {}, name: {}, allergies: 'x', signature: {}, clinic: 'x', voice: {}, totalMs: 'x',
    values: 'x', to: {}, action: {}, accept: 'x', term: {}, drug: {}, questionId: [], medId: {}, choice: {},
  });
  const BODIES = {
    none: { raw: undefined, type: null },
    plainText: { raw: 'garbage \u0000 \uFFFF', type: 'text/plain' },
    brokenJson: { raw: '{"text": "Paracetamol', type: 'application/json' },
    array: { raw: '[1,2,{"x":null}]', type: 'application/json' },
    jsonNull: { raw: 'null', type: 'application/json' },
    jsonString: { raw: '"hello"', type: 'application/json' },
    wrongTypes: { raw: WRONG_TYPES, type: 'application/json' },
    deepNest: { raw: `${'{"a":'.repeat(500)}1${'}'.repeat(500)}`, type: 'application/json' },
    protoPollution: { raw: '{"__proto__":{"admin":true},"constructor":{"prototype":{"x":1}},"text":"hi"}', type: 'application/json' },
    binary: { raw: Buffer.from([0xff, 0xd8, 0x00, 0x01, 0x02]), type: 'application/octet-stream' },
  };

  test('no endpoint answers 5xx to garbage, with a real ID or an unknown one', async () => {
    const { vid, pid } = await freshVisit();
    const failures = [];
    for (const rt of ROUTES) {
      const [m, tpl] = rt.split(' ');
      for (const ids of [{ vid, pid }, { vid: 'nope', pid: 'nope' }]) {
        const u = tpl.replace(':vid', ids.vid).replace(':pid', ids.pid);
        for (const [kind, b] of Object.entries(BODIES)) {
          // /api/safety takes no ID, so its known bug shows with either; the others only with a real visit.
          if (KNOWN.has(`${rt} ${kind}`) && (ids.vid !== 'nope' || rt === 'POST /api/safety')) continue;
          const r = await call(m, u, undefined, { raw: b.raw, type: b.type });
          if (r.status >= 500 && r.status !== 503) failures.push(`${r.status} ${m} ${tpl} [${ids.vid === 'nope' ? 'bad id' : 'real id'}] body=${kind}`);
        }
      }
    }
    assert.deepEqual(failures, []);
    assert.equal((await get('/api/health')).status, 200, 'server still up');
  });

  test('broken JSON is 400 "invalid JSON" with no internals leaked', async () => {
    const r = await post('/api/patients', undefined, { raw: '{"name": ' });
    assert.equal(r.status, 400);
    assert.deepEqual(r.json, { error: 'invalid JSON' });
    assert.ok(!/at \w+ \(|node_modules|\/server\//.test(r.text), 'stack trace leaked');
  });
});

// ---------- pharmacy ----------

describe('pharmacy', () => {
  test('cart, order, FHIR, share, QR and print before approval are refused', async () => {
    const { vid } = await freshVisit();
    await say(vid, 'Paracetamol 650 teen baar paanch din');
    assert.equal((await get(`/api/visits/${vid}/cart`)).status, 409);
    assert.equal((await post(`/api/visits/${vid}/pharmacy/order`, { pharmacyId: 'online' })).status, 409);
    assert.equal((await post(`/api/visits/${vid}/pharmacy/order`, { text: 'pehla', pincode: '411038' })).status, 409);
    assert.equal((await get(`/api/visits/${vid}/fhir`)).status, 409);
    assert.equal((await get(`/api/visits/${vid}/share`)).status, 409);
    assert.equal((await get(`/api/visits/${vid}/qr.svg`)).status, 403);
    assert.equal((await get(`/print/visit/${vid}/rx`)).status, 403);
    assert.equal((await get(`/print/visit/${vid}/rx.pdf`)).status, 403);
    // Approved but not yet confirmed: the cart opens (published), print still waits for confirmation.
    assert.equal((await post(`/api/visits/${vid}/approve`)).status, 200);
    assert.equal((await get(`/api/visits/${vid}/cart`)).status, 200);
  });

  test('order flow: choice not understood is 422; online and nearby orders work', async () => {
    const { vid } = await approvedVisit();
    assert.equal((await post(`/api/visits/${vid}/pharmacy/order`, { text: 'koi bhi', pincode: '411038' })).status, 422);
    assert.equal((await post(`/api/visits/${vid}/pharmacy/order`, { pharmacyId: 'ph-404', pincode: '411038' })).status, 422);
    assert.equal((await post(`/api/visits/${vid}/pharmacy/order`, {})).status, 422);
    const online = await post(`/api/visits/${vid}/pharmacy/order`, { pharmacyId: 'online', choice: 'brand' });
    assert.equal(online.status, 200);
    assert.equal(online.json.order.choice, 'brand');
    const near = await post(`/api/visits/${vid}/pharmacy/order`, { text: 'doosra', pincode: '411038', lang: 'hg' });
    assert.equal(near.status, 200);
    const list = await get(`/api/visits/${vid}/orders`);
    assert.equal(list.json.orders.length, 2);
  });

  test('order status: every bad status is 400, unknown order 404, a good one sticks', async () => {
    const { vid } = await approvedVisit();
    const o = (await post(`/api/visits/${vid}/pharmacy/order`, { pharmacyId: 'online' })).json.order;
    for (const status of ['bogus', '', null, 123, {}, [], 'READY', ' ready', 'x'.repeat(5000)]) {
      const r = await post(`/api/pharmacy/orders/${o.id}/status`, { status });
      assert.equal(r.status, 400, `status ${JSON.stringify(status).slice(0, 30)} -> ${r.status}`);
    }
    assert.equal((await post(`/api/pharmacy/orders/${o.id}/status`, {})).status, 400);
    assert.equal((await post(`/api/pharmacy/orders/${o.id}/status`, undefined, { raw: 'ready', type: 'text/plain' })).status, 400);
    assert.equal((await post('/api/pharmacy/orders/ord-nope/status', { status: 'ready' })).status, 404);
    const ok = await post(`/api/pharmacy/orders/${o.id}/status`, { status: 'ready' });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.order.status, 'ready');
    const view = await get('/api/pharmacy/online/orders');
    assert.equal(view.json.orders.find((x) => x.id === o.id).status, 'ready');
  });

  test('rapid-fire orders get unique IDs and a status update hits only its own order', async () => {
    const { vid } = await approvedVisit();
    const rs = await Promise.all(Array.from({ length: 8 }, () => post(`/api/visits/${vid}/pharmacy/order`, { pharmacyId: 'online' })));
    for (const r of rs) assert.equal(r.status, 200);
    const ids = rs.map((r) => r.json.order.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate order ids: ${ids}`);
    await post(`/api/pharmacy/orders/${ids[0]}/status`, { status: 'ready' });
    const orders = (await get(`/api/visits/${vid}/orders`)).json.orders;
    assert.equal(orders.filter((x) => x.status === 'ready').length, 1);
  });

  test('refill order for a patient with nothing running out is 409, unknown patient 404', async () => {
    const c = await post('/api/patients', { name: `Refill Nobody ${++seq}` });
    assert.equal((await post(`/api/patients/${c.json.patient.id}/refill-order`, { text: 'pehla' })).status, 409);
    assert.equal((await post('/api/patients/nope/refill-order', { text: 'pehla' })).status, 404);
  });
});

// ---------- the server survived ----------

test('after all of this the server is still healthy and logged no crash', async () => {
  const r = await get('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(proc.exitCode, null, 'server process exited');
  assert.ok(!/Uncaught|unhandled/i.test(serverLog), `server log shows an uncaught error:\n${serverLog.slice(-2000)}`);
});
