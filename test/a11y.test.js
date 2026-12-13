// Accessibility: keyboard reachable draft, labelled icon buttons, a word on every flag, large text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderDraft } from '../public/js/draft.js';

import { emptyDraft } from '../server/draft.js';

const draft = { ...emptyDraft({ name: 'Test', age: 67, allergies: [], currentMeds: [] }), medicines: [{ id: 'm1', generic: 'Amoxicillin', strength: '500 mg', frequency: '1-1-1', durationDays: 5, form: 'tablet' }] };
const flags = [
  { id: 'f1', severity: 'red', code: 'allergy', message: 'Allergy: penicillin.', medId: 'm1' },
  { id: 'f2', severity: 'amber', code: 'elderly_nsaid', message: 'Age 67.', medId: 'm1' },
  { id: 'f3', severity: 'yellow', code: 'missing', message: 'Food not said.', medId: 'm1' },
];

test('draft: rows and boxes are keyboard buttons with labels; every flag starts with a word', () => {
  const html = renderDraft(draft, { flags });
  assert.match(html, /<tr class="med-row[^"]*" data-med-id="m1" tabindex="0" role="button" aria-expanded="false" aria-label="Edit Amoxicillin \(must fix\)"/);
  // Empty sections are "+ Vitals" chips (real buttons); a filled section is a keyboard button with a label.
  assert.match(html, /<button type="button" class="add-chip" data-add-box="vitals">\+ Vitals<\/button>/);
  assert.match(renderDraft({ ...draft, diagnosis: 'Viral fever' }, { flags }), /data-edit-box="diagnosis" title="Tap to edit" tabindex="0" role="button" aria-label="Edit [^"]+"/);
  for (const w of ['⛔ Must fix:', '⚠ Check:', '✎ Fill in:']) assert.ok(html.includes(w), w);
  // Locked (confirmed): not editable, so not announced as buttons.
  assert.doesNotMatch(renderDraft(draft, { flags, locked: true }), /role="button"/);
});

test('no icon-only button without an accessible name (workspace and patient page)', () => {
  for (const f of ['public/index.html', 'public/patient.html']) {
    const html = fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
      const [, attrs, inner] = m;
      const text = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      const named = /aria-label="[^"]+"/.test(attrs) || /[A-Za-zऀ-ॿ]{2,}/.test(text) || /id="(pv-play|pv-play-label)"/.test(attrs + inner);
      assert.ok(named, `${f}: <button${attrs}>${text}</button>`);
    }
  }
});

test('patient page: large-text toggle, focus visible', () => {
  assert.match(fs.readFileSync(new URL('../public/patient.html', import.meta.url), 'utf8'), /id="pv-big" aria-pressed="false" aria-label="Larger text"/);
  assert.match(fs.readFileSync(new URL('../public/css/patient.css', import.meta.url), 'utf8'), /html\.big-text body \{ font-size: 24px; \}/);
  for (const css of ['public/css/app.css', 'public/css/patient.css']) assert.match(fs.readFileSync(new URL(`../${css}`, import.meta.url), 'utf8'), /:focus-visible \{ outline: 3px solid/);
});
