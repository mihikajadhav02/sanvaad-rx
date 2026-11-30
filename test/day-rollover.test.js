// Bugs from 30 Nov: the queue header showed yesterday's date, and the Rx timer ran across days (674:46).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, todayISO } from '../server/store.js';

test('todayISO is the India date whatever the process time zone', () => {
  // 30 Nov 2026 00:30 IST is still 29 Nov in UTC.
  assert.equal(todayISO(new Date('2026-11-29T19:00:00Z')), '2026-11-30');
  assert.equal(todayISO(new Date('2026-11-29T18:00:00Z')), '2026-11-29');
});

test('a new clinic day: queue date is today, statuses reset, stale unconfirmed visits are closed', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanvaad-day-'));
  try {
    const store = createStore({ dataDir });
    const db = store.db;
    const [a, b] = db.queue.order;
    db.queue.date = '2026-11-29';
    db.queue.status[a] = 'done';
    db.queue.current = b;
    db.sessions.old = { id: 'old', patientId: b, status: 'active', startedAt: '2026-11-29T06:00:00Z', transcript: [{}], draft: {}, history: [] };
    db.sessions.kept = { id: 'kept', patientId: a, status: 'approved', startedAt: '2026-11-29T05:00:00Z', transcript: [], draft: {}, history: [] };
    store.save();
    const again = createStore({ dataDir }).db;
    assert.equal(again.queue.date, todayISO());
    assert.equal(again.queue.status[a], 'waiting');
    assert.equal(again.queue.current, null);
    assert.equal(again.sessions.old, undefined, 'yesterday’s unconfirmed visit is not resumed');
    assert.ok(again.sessions.kept, 'confirmed visits stay (patient links keep working)');
    assert.equal(again.abandoned.at(-1).id, 'old');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('the Rx timer stops at confirmation and never shows a visit from another day', () => {
  const src = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('function renderTimer()'), src.indexOf('// ---------------------------------------------------------------- misc UI'));
  assert.match(fn, /v\.approvedAt \|\| v\.confirmedAt/);
  assert.match(fn, /indiaDay\(start\) !== indiaDay\(t\)/);
  assert.match(fn, /'--:--'/);
});
