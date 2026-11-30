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
  assert.match(demo, /const voice = ctx\.speakLine\?\.\(text, speaker, hint\);\s*await type\(text, speaker\);\s*await voice;/);
  assert.match(demo, /ctx\.speakLine\?\.\(yes, 'patient'/, 'the consent answer is spoken too');
  assert.match(demo, /ctx\.speakLine\?\.\(d\.doctorStarts, 'doctor'\)/);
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
