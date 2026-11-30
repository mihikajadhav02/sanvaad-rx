// ?mute=1 for automated / headless runs: speech and patient voice run exactly as usual (same timing,
// same events, TTS still generated or served from the cache) but nothing is heard through speakers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8');

test('browser speech and the patient voice are silent with ?mute=1; the patient view inherits it', () => {
  assert.match(read('tts.js'), /export const MUTED = .*get\('mute'\) === '1'/);
  assert.match(read('tts.js'), /if \(MUTED\) u\.volume = 0;/);
  assert.match(read('patient-voice.js'), /player\.muted = MUTED;/);
  assert.match(read('app.js'), /\?embed=1\$\{new URLSearchParams\(location\.search\)\.get\('mute'\) === '1' \? '&mute=1' : ''\}/);
  // The only audio element in the app is the patient-voice player.
  for (const f of fs.readdirSync(new URL('../public/js/', import.meta.url))) if (f !== 'patient-voice.js') assert.doesNotMatch(read(f), /new Audio\(/, f);
});
