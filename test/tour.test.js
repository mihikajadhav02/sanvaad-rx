// The guided tour: seven steps in the order judges need, started from the start screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TOUR_STEPS } from '../public/js/tour.js';

test('tour steps: queue -> visit -> safety flag -> confirm -> patient view -> health card -> day summary', () => {
  assert.equal(TOUR_STEPS.length, 7);
  const order = [/queue/i, /visit/i, /safety flag/i, /confirm/i, /patient/i, /health card/i, /aaj ka summary/i];
  TOUR_STEPS.forEach((t, i) => assert.match(t, order[i], t));
  assert.match(fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /id="btn-tour"[^>]*>🧭 Take a 2-minute tour</);
});
