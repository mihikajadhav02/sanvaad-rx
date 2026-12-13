// Safety alerts are never spoken in front of the patient: a quiet on-screen alert (pop-up + flag by
// the medicine, with its source, Change and Override with reason) and a soft chime. Speech only if
// the doctor turns on Settings → "Read safety alerts aloud" (off by default).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fullReadback, changeReadback } from '../server/readback.js';
import { checkSafety, ALERT_CODES } from '../server/safety.js';

const read = (f) => fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');

test('the setting exists, is off by default, and gates every spoken alert', () => {
  const html = read('index.html');
  assert.match(html, /<input type="checkbox" id="read-alerts">\s*<strong>Read safety alerts aloud<\/strong>/);
  assert.match(html, /id="safety-pop"[^>]*hidden/);
  const app = read('js/app.js');
  assert.match(app, /readAlerts: localStorage\.getItem\('sanvaad\.readAlerts'\) === 'on'/, 'off unless turned on');
  assert.match(app, /if \(state\.readAlerts\) \{\s*const words = alerts\.map\(\(a\) => a\.spoken\)/);
  assert.match(app, /seq\.red\.length && state\.readAlerts/);
  assert.match(app, /return state\.readAlerts \? say\(`Dhyan dein: danger sign/);
  assert.doesNotMatch(app, /Pehle warning theek kijiye/);
  assert.match(app, /data-change-med=.*Change<\/button>/);
  assert.match(app, /Override with reason…/);
  assert.doesNotMatch(read('js/draft.js'), /Why: /); // no rule / source labels on screen (doctor feedback: keep it clean)
});

test('readbacks never carry a safety warning', () => {
  const patient = { name: 'Ramesh Patil', age: 58, allergies: [{ name: 'Penicillin' }], currentMeds: [] };
  const draft = { medicines: [{ id: 'm1', generic: 'Amoxicillin', strength: '500 mg', strengthValue: 500, strengthUnit: 'mg', frequency: '1-1-1', durationDays: 5, food: 'After' }], vitals: {}, overrides: {}, complaints: [], tests: [], advice: [], documents: [] };
  const flags = checkSafety(draft, patient);
  assert.ok(flags.some((f) => f.code === 'allergy' && f.alert && f.blocking));
  const seq = fullReadback(draft, flags);
  assert.equal(seq.closing, null, 'no "Pehle warning theek kijiye"');
  const r = changeReadback([{ kind: 'added', medId: 'm1', generic: 'Amoxicillin' }], draft);
  assert.doesNotMatch(r?.text || '', /Dhyan|allerg|warning/i);
});

test('every listed warning type is an alert that blocks approval', () => {
  for (const c of ['allergy', 'child_dose', 'elderly_nsaid', 'interaction', 'bleeding_risk', 'duplicate', 'max_single', 'max_daily', 'pregnancy', 'ambiguous']) assert.ok(ALERT_CODES.has(c), c);
});
