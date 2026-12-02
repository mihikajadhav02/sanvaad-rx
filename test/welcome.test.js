// Welcome pop-up for first-time visitors: shown once, reopened from "How to use", never in
// automated runs, and "▶ Play a sample visit" plays Ramesh's sample.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createWelcome, shouldShowWelcome, isAutomated, WELCOME_KEY, WELCOME_SAMPLE } from '../public/js/welcome.js';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

/** A stand-in for <dialog>: showModal / close fire like the browser's (close fires 'close'). */
class FakeDialog extends EventTarget {
  open = false;
  shown = 0;
  showModal() {
    if (this.open) throw new Error('already open');
    this.open = true;
    this.shown++;
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  }
}
class FakeStorage {
  m = new Map();
  getItem(k) {
    return this.m.has(k) ? this.m.get(k) : null;
  }
  setItem(k, v) {
    this.m.set(k, String(v));
  }
}
function setup({ search = '', webdriver = false, storage = new FakeStorage() } = {}) {
  const dialog = new FakeDialog();
  const calls = { play: [], tour: 0, unlock: 0, pulse: 0 };
  const w = createWelcome({
    dialog, storage, search, webdriver,
    playSample: async (id) => calls.play.push(id),
    startTour: async () => calls.tour++,
    unlockAudio: () => calls.unlock++,
    pulse: () => calls.pulse++,
  });
  return { w, dialog, storage, calls };
}

test('the welcome shows on the first visit only (remembered in localStorage)', () => {
  const storage = new FakeStorage();
  const first = setup({ storage });
  assert.equal(first.w.maybeShow(), true);
  assert.equal(first.dialog.open, true);
  assert.equal(storage.getItem(WELCOME_KEY), '1');
  first.w.choose('try');
  // Reload: same storage, so it stays closed.
  const again = setup({ storage });
  assert.equal(again.w.maybeShow(), false);
  assert.equal(again.dialog.shown, 0);
});

test('storage that throws (private mode) never breaks the page', () => {
  const bad = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(shouldShowWelcome({ search: '', webdriver: false, storage: bad }), true);
  const { w, dialog } = setup({ storage: bad });
  assert.doesNotThrow(() => w.maybeShow());
  assert.equal(dialog.open, true);
});

test('it can be reopened any time from "How to use" in the header', () => {
  const storage = new FakeStorage();
  storage.setItem(WELCOME_KEY, '1');
  const { w, dialog } = setup({ storage });
  assert.equal(w.maybeShow(), false, 'already seen');
  w.open(); // what the header button does
  assert.equal(dialog.open, true);
  w.choose('try');
  w.open();
  assert.equal(dialog.shown, 2);
  assert.match(html, /<header[\s\S]*id="btn-how-to"[^>]*aria-haspopup="dialog"[^>]*>How to use<\/button>[\s\S]*<\/header>/);
  assert.match(fs.readFileSync(new URL('../public/js/welcome.js', import.meta.url), 'utf8'), /getElementById\('btn-how-to'\)\?\.addEventListener\('click', \(\) => w\.open\(\)\)/);
});

test('skipped in automated runs: ?mute=1, ?welcome=0, navigator.webdriver', () => {
  for (const opts of [{ search: '?mute=1' }, { search: '?welcome=0' }, { search: '?mute=1&demoSpeed=4' }, { webdriver: true }]) {
    assert.equal(isAutomated(opts), true, JSON.stringify(opts));
    const { w, dialog } = setup(opts);
    assert.equal(w.maybeShow(), false);
    assert.equal(dialog.shown, 0);
  }
  assert.equal(isAutomated({ search: '?open=p-ramesh' }), false);
});

test('"▶ Play a sample visit" closes the dialog and plays Ramesh\'s sample (no pulse)', async () => {
  const { w, dialog, calls } = setup();
  w.maybeShow();
  await w.choose('play');
  assert.equal(dialog.open, false);
  assert.equal(WELCOME_SAMPLE, 'p-ramesh');
  assert.deepEqual(calls.play, ['p-ramesh']);
  assert.equal(calls.unlock, 1, 'the click unlocks audio for the voices');
  assert.equal(calls.pulse, 0);
});

test('"Take the 2-minute tour" starts the tour; "Try it yourself", ✕ and Esc close it and pulse the ▶ buttons', async () => {
  const t = setup();
  t.w.maybeShow();
  await t.w.choose('tour');
  assert.equal(t.calls.tour, 1);
  assert.equal(t.dialog.open, false);
  assert.deepEqual(t.calls.play, []);

  const y = setup();
  y.w.maybeShow();
  await y.w.choose('try');
  assert.equal(y.dialog.open, false);
  assert.equal(y.calls.pulse, 1);

  const esc = setup();
  esc.w.maybeShow();
  esc.dialog.close(); // Esc on a modal <dialog> closes it the same way
  assert.equal(esc.calls.pulse, 1);
  assert.deepEqual(esc.calls.play, []);
});

test('the dialog: a real <dialog> with the agreed text, Play focused first, and a hint for the pulsing ▶ buttons', () => {
  const d = html.match(/<dialog id="welcome-dialog"[\s\S]*?<\/dialog>/)?.[0];
  assert.ok(d, 'welcome dialog in index.html');
  assert.match(d, /aria-labelledby="welcome-title"/);
  assert.match(d, />Welcome to Sanvaad Rx</);
  assert.match(d, /A voice-first prescription assistant for OPD doctors\. The doctor and patient just talk, in Marathi, Hindi or English\. The prescription fills itself, safety alerts appear quietly for the doctor, and the patient gets it explained in their language\./);
  assert.match(d, /class="btn btn-primary[^"]*"[^>]*data-welcome="play"[^>]*autofocus>▶ Play a sample visit</);
  assert.match(d, /Hear a full doctor–patient visit in Marathi, with recorded AI voices \(Sarvam Bulbul\)\. No microphone needed\./);
  assert.match(d, /data-welcome="tour">Take the 2-minute tour</);
  assert.match(d, /data-welcome="try">Try it yourself</);
  assert.match(d, /Want to talk to it yourself\? Use Chrome and allow the microphone\. Free server: the first load can take up to a minute\. No sign-up; all data is fictional\./);
  assert.match(html, /id="play-hint"[^>]*hidden>Press ▶ to hear a full doctor–patient visit\.</);
  const css = fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.welcome-pulse \.q-play/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.welcome-pulse/);
  // Main workspace only: the patient page doesn't load it.
  const app = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  assert.match(app, /initWelcome\(\{ playSample: \(id\) => playSample\(id\)/);
  assert.doesNotMatch(fs.readFileSync(new URL('../public/patient.html', import.meta.url), 'utf8'), /welcome/i);
  assert.doesNotMatch(fs.readFileSync(new URL('../public/js/patient.js', import.meta.url), 'utf8'), /welcome\.js/);
});
