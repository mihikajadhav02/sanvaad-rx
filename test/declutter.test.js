// Decluttered workspace: one primary action (Approve) under the draft, secondary actions in "More",
// "Hand to patient" after confirmation, the Doctor / Patient toggle only when automatic speakers are off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
const app = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const section = (startId, endMarker) => html.slice(html.indexOf(startId), html.indexOf(endMarker, html.indexOf(startId)));

test('draft head: only the More menu; Template, Continue, Lab report, Documents inside it; Undo in the Approve row', () => {
  const head = section('class="draft-actions"', '<div id="approved-banner"');
  const more = section('id="more-menu"', '</details>');
  for (const id of ['template-select', 'btn-continue', 'btn-lab-photo', 'btn-documents']) assert.match(more, new RegExp(`id="${id}"`), id);
  for (const id of ['btn-undo', 'btn-readback', 'btn-print', 'btn-patient-view']) assert.doesNotMatch(more, new RegExp(`id="${id}"`), `${id} not in More`);
  assert.match(section('id="approve-row"', '</div>'), /id="btn-undo"/, 'Undo next to Approve');
  assert.doesNotMatch(head, /btn-primary/, 'no primary button up there');
  assert.doesNotMatch(html, /btn-move-last|Last line was the patient/, 'replaced by the label flip');
});

test('one primary button under the draft: Approve; then a Hand to patient panel', () => {
  const draftArea = section('<div id="draft"></div>', '<p class="disclaimer">');
  assert.equal((draftArea.match(/btn-primary/g) || []).length, 2, 'Approve, and Explain to patient (shown only after confirmation)');
  assert.match(draftArea, /id="btn-approve"[^>]*>Approve</);
  const hand = section('id="handoff"', '</button>\n          </div>');
  for (const id of ['handoff-print', 'handoff-pdf', 'handoff-send', 'handoff-qr', 'handoff-explain']) assert.match(hand, new RegExp(`id="${id}"`), id);
  assert.match(html, /id="handoff" hidden/);
  assert.match(app, /\$\('#handoff'\)\.hidden = !\(locked && v\.confirmedAt\)/);
});

test('automatic speakers is the default; the toggle hides; mic shows Listening / Paused / Processing', () => {
  assert.match(app, /auto: localStorage\.getItem\('sanvaad\.autoSpeakers'\) !== 'off'/);
  assert.match(app, /\$\('#speaker-toggle'\)\.hidden = state\.auto/);
  assert.match(html, /id="auto-speakers"/);
  assert.match(app, /'Processing…'/);
  assert.match(app, /'Listening · tap to pause'/);
  assert.match(app, /'Paused · tap to listen'/);
});

test('privacy text: audio deleted right after processing, only the transcript kept', () => {
  assert.match(html, /Audio is deleted right after processing; only the transcript is kept\./);
  assert.match(html, /never from a voice print/);
});
