// ▶ Sample visits speak every line: the doctor's and the patient's own words, each in its
// speaker's voice, one after another.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { voiceFor, spokenText, DOCTOR_VOICE } = await import('../public/js/line-voice.js');
const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));
const P = Object.fromEntries(seed.patients.map((p) => [p.id, p]));

test('voices: Dr. Anjali is marin; men cedar, women coral; a mother speaking for her child is coral', () => {
  assert.equal(DOCTOR_VOICE, 'marin');
  assert.equal(voiceFor('doctor', P['p-ramesh'], 'x'), 'marin');
  assert.equal(voiceFor('patient', P['p-ramesh'], P['p-ramesh'].demo.patientSays), 'cedar');
  assert.equal(voiceFor('patient', P['p-irfan'], P['p-irfan'].demo.patientSays), 'cedar');
  assert.equal(voiceFor('patient', P['p-kamala'], P['p-kamala'].demo.patientSays), 'coral');
  assert.equal(voiceFor('patient', P['p-sunita'], P['p-sunita'].demo.patientSays), 'coral');
  assert.equal(voiceFor('patient', P['p-priya'], P['p-priya'].demo.patientSays), 'coral');
  assert.equal(voiceFor('patient', P['p-aarav'], P['p-aarav'].demo.patientSays), 'coral', 'Aarav (7) is brought by his mother');
  assert.equal(spokenText('(mother) Kaal ratri pasun taap aahe.'), 'Kaal ratri pasun taap aahe.');
});

test('the sample player speaks each line to the end before sending it, and the next line waits', () => {
  const demo = fs.readFileSync(new URL('../public/js/demo.js', import.meta.url), 'utf8');
  assert.match(demo, /const voice = ctx\.speakLine\?\.\(text, speaker, hint, current\);\s*await type\(text, speaker\);\s*await voice;/);
  assert.match(demo, /ctx\.speakLine\?\.\(yes, 'patient'/, 'the consent answer is spoken too');
  assert.match(demo, /ctx\.speakLine\?\.\(d\.doctorStarts, 'doctor', '', patient\)/, 'said before the record opens: the sample patient is passed so its recording is found');
  const app = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  for (const s of ['pv.teachBack(tb.sampleAnswer, { sayLine: patientLine })', 'await patientLine(patient.demo.patientAsks)', 'await patientLine(patient.demo.thenPatientSays)']) assert.ok(app.includes(s), s);
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="ai-voice-label"[^>]*hidden[^>]*>AI-generated voice</);
});

test('OpenAI voice for a sample line: role instructions, chosen voice, its own cache key', async () => {
  const { ttsKey, ROLE_INSTRUCTIONS } = await import('../server/providers/openai-tts.js');
  assert.match(ROLE_INSTRUCTIONS.doctor, /calm, warm Indian doctor in Pune/);
  assert.match(ROLE_INSTRUCTIONS.patient, /tired but friendly middle-aged Indian patient/);
  assert.notEqual(ttsKey('Haan', 'mr', 'cedar', ROLE_INSTRUCTIONS.patient), ttsKey('Haan', 'mr', 'cedar'));
});

test('every spoken sample line has a pre-recorded clip (Sarvam Bulbul v3) in the manifest, and the file exists', async () => {
  const { sampleLines, fileFor } = await import('../scripts/record-sample-voices.mjs');
  const dir = new URL('../public/audio/samples/', import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', dir), 'utf8'));
  assert.equal(manifest.providerLabel, 'Sarvam Bulbul');
  assert.equal(manifest.model, 'bulbul:v3');
  const expected = sampleLines();
  // Every line a sample visit speaks: seed lines (complaint, dictation, correction, question, order)
  // plus the lines made while it plays (consent answer, teach-back answer, pincode, choice).
  for (const p of Object.values(P).filter((x) => x.demo)) {
    const d = p.demo;
    const want = [d.doctorStarts && ['doctor', d.doctorStarts], ['patient', d.patientSays], ['doctor', d.doctorSays], d.thenDoctorSays && ['doctor', d.thenDoctorSays], d.patientAsks && ['patient', d.patientAsks], d.thenPatientSays && ['patient', d.thenPatientSays]].filter(Boolean);
    for (const [role, text] of want) assert.ok(manifest.lines.some((l) => l.patientId === p.id && l.role === role && l.text === spokenText(text)), `${p.id} ${role}: ${text}`);
    assert.ok(manifest.lines.some((l) => l.patientId === p.id && l.role === 'patient' && /^(हो|हाँ|Yes)$/.test(l.text)), `${p.id}: consent answer`);
    assert.ok(manifest.lines.some((l) => l.patientId === p.id && l.role === 'patient' && /(वेळा|बार)।?\.?$/.test(l.text) && l.text.length < 25), `${p.id}: teach-back answer`);
  }
  assert.equal(manifest.lines.length, expected.length);
  let bytes = 0;
  for (const l of manifest.lines) {
    assert.ok(expected.some((e) => e.patientId === l.patientId && e.role === l.role && e.text === l.text && fileFor(e) === l.file), `manifest line is current: ${l.text}`);
    const f = new URL(l.file, dir);
    assert.ok(fs.existsSync(f), `file exists: ${l.file}`);
    const size = fs.statSync(f).size;
    assert.ok(size > 4000, `${l.file} is real audio (${size} bytes)`);
    bytes += size;
  }
  assert.ok(bytes < 8 * 1024 * 1024, `total ${bytes} bytes stays under 8 MB`);
  // Voices: the doctor is female (shreya); each patient has their own voice, never the doctor's.
  const voices = JSON.parse(fs.readFileSync(new URL('../demo-data/sample-speech.json', import.meta.url), 'utf8')).voices;
  assert.equal(voices.doctor, 'shreya');
  for (const id of ['p-ramesh', 'p-aarav', 'p-irfan', 'p-kamala', 'p-sunita', 'p-priya']) assert.ok(voices[id] && voices[id] !== 'shreya', id);
});

test('the label names the voice provider that is playing', () => {
  const lv = fs.readFileSync(new URL('../public/js/line-voice.js', import.meta.url), 'utf8');
  assert.match(lv, /AI-generated voice \(\$\{provider\}\)/);
  assert.match(lv, /provider = 'OpenAI'/);
  assert.match(lv, /m\.providerLabel \|\| 'Sarvam Bulbul'/);
});
