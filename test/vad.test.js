// Voice activity detection (public/js/vad.js is a pure module shared with the browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vad, mostlySilent, levelHint, phantomFromSilence } from '../public/js/vad.js';

/** Run a level script: [[rms, durationMs], ...] at 30 ms frames. Returns events with times. */
function run(vad, script, opts) {
  const events = [];
  let t = 0;
  for (const [rms, dur] of script) {
    for (let x = 0; x < dur; x += 30) {
      t += 30;
      const ev = vad.tick(rms, t, opts);
      if (ev) {
        events.push({ ...ev, t });
        if (ev.type === 'cut' || ev.type === 'recycle') vad.reset(t);
      }
    }
  }
  return events;
}

test('cuts ~550 ms after speech stops, reporting when speech ended', () => {
  const ev = run(new Vad(), [[0.002, 600], [0.08, 1500], [0.002, 900]]);
  assert.deepEqual(ev.map((e) => e.type), ['speech-start', 'cut']);
  const cut = ev[1];
  assert.equal(cut.reason, 'pause');
  assert.ok(cut.t - cut.speechEndAt >= 550 && cut.t - cut.speechEndAt < 620, `endpoint delay ${cut.t - cut.speechEndAt}`);
  assert.ok(Math.abs(cut.speechEndAt - 2100) <= 30);
});

test('short pauses inside a sentence do not cut', () => {
  const ev = run(new Vad(), [[0.002, 300], [0.08, 800], [0.002, 300], [0.08, 800], [0.002, 900]]);
  assert.deepEqual(ev.map((e) => e.type), ['speech-start', 'cut']);
});

test('a click or cough shorter than minSpeech is ignored', () => {
  const ev = run(new Vad(), [[0.002, 600], [0.2, 90], [0.002, 1200]]);
  assert.deepEqual(ev.map((e) => e.type), ['speech-start']);
});

test('long monologue is cut at max length; long silence recycles the clip', () => {
  const v = new Vad({ maxClipMs: 3000 });
  // After a max-length cut, continuing speech starts the next utterance.
  assert.deepEqual(run(v, [[0.002, 300], [0.08, 3300]]).map((e) => e.type), ['speech-start', 'cut', 'speech-start']);
  assert.deepEqual(run(new Vad(), [[0.002, 8200]]).map((e) => e.type), ['recycle']);
});

test('push-to-talk never cuts on pauses', () => {
  const ev = run(new Vad(), [[0.08, 800], [0.002, 2000]], { pttMode: true });
  // (speech from the very first frame: still detected after the short calibration)
  assert.deepEqual(ev.map((e) => e.type), ['speech-start']);
});

test('adapts to a noisy room: steady fan noise is not speech, louder voice is', () => {
  const ev = run(new Vad(), [[0.02, 3000], [0.09, 1000], [0.02, 900]]);
  assert.deepEqual(ev.map((e) => e.type), ['speech-start', 'cut']);
});

test('speech straight after tapping the mic is still detected', () => {
  const ev = run(new Vad(), [[0.08, 1200], [0.002, 900]]);
  assert.deepEqual(ev.map((e) => e.type), ['speech-start', 'cut']);
});

test('barge-in: fires on the doctor talking over the readback, not on the readback itself', async () => {
  const { BargeIn } = await import('../public/js/vad.js');
  const b = new BargeIn();
  // Readback leaking into the mic at ~0.03 for 2 s: no barge-in.
  let fired = 0;
  for (let i = 0; i < 66; i++) fired += b.tick(0.03 + (i % 3) * 0.004) ? 1 : 0;
  assert.equal(fired, 0);
  // A cough (2 loud frames): no barge-in.
  for (const x of [0.2, 0.2, 0.03, 0.03]) fired += b.tick(x) ? 1 : 0;
  assert.equal(fired, 0);
  // The doctor speaks (sustained 0.12 for 300 ms): barge-in.
  for (let i = 0; i < 10; i++) fired += b.tick(0.12) ? 1 : 0;
  assert.equal(fired, 1);
});

test('each cut reports how much was voice, the peak and near-clipping share', () => {
  const ev = run(new Vad(), [[0.002, 600], [0.08, 1500], [0.002, 900]]);
  const cut = ev.find((e) => e.type === 'cut');
  assert.ok(cut.voicedMs >= 1400 && cut.voicedMs <= 1530, `voiced ${cut.voicedMs}`);
  assert.ok(Math.abs(cut.speechMs - cut.voicedMs) <= 60);
  assert.equal(cut.peak, 0.08);
  assert.equal(cut.loudRatio, 0);
});

test('mostly silence is not sent: a short sound between pauses, or a sparse crackle', () => {
  // Three short crackles (~180 ms of sound in a ~1.1 s span): noise, not a sentence.
  const sparse = run(new Vad({ minSpeechMs: 200 }), [[0.002, 600], [0.12, 60], [0.002, 450], [0.12, 60], [0.002, 450], [0.12, 60], [0.002, 900]]).find((e) => e.type === 'cut');
  assert.ok(sparse, 'cut');
  assert.equal(mostlySilent(sparse), true);
  assert.equal(mostlySilent({ voicedMs: 1500, speechMs: 1600 }), false); // a normal sentence
  assert.equal(mostlySilent({ voicedMs: 200, speechMs: 300 }), false); // a soft "haan" / "ho" is kept
  assert.equal(mostlySilent({ voicedMs: 100, speechMs: 200 }), false); // even a very short reply is sent
  assert.equal(mostlySilent({ voicedMs: 60, speechMs: 200 }), true); // a click: too little voice
  assert.equal(mostlySilent({ voicedMs: 400, speechMs: 4000 }), true); // 10% voiced
});

test('"too quiet / too loud" hint from the level meter', () => {
  const quiet = run(new Vad({ minThreshold: 0.008 }), [[0.002, 600], [0.025, 1200], [0.002, 900]]).find((e) => e.type === 'cut');
  assert.equal(levelHint(quiet), 'quiet');
  const loud = run(new Vad(), [[0.002, 600], [0.6, 1200], [0.002, 900]]).find((e) => e.type === 'cut');
  assert.equal(levelHint(loud), 'loud');
  assert.equal(levelHint({ peak: 0.12, loudRatio: 0.01 }), null);
});

test('fast speech (pauses under 0.3 s): after 8 s the clip is cut at a short dip between words, not mid-word', () => {
  // 12 s of rapid speech: 700 ms words with 150 ms gaps (never a 550 ms pause).
  const script = [[0.002, 300]];
  for (let i = 0; i < 14; i++) script.push([0.08, 700], [0.002, 150]);
  const ev = run(new Vad(), script);
  const cut = ev.find((e) => e.type === 'cut');
  assert.equal(cut.reason, 'quiet-moment');
  assert.ok(cut.t > 8000 && cut.t < 9500, `cut at ${cut.t}`);
  assert.ok(cut.t - cut.speechEndAt >= 120 && cut.t - cut.speechEndAt < 200, 'cut inside the gap, right after the last word');
});

test('no dip at all: a hard cut at 15 s', () => {
  const ev = run(new Vad(), [[0.002, 300], [0.08, 15600]]);
  assert.equal(ev.find((e) => e.type === 'cut').reason, 'max-length');
});

test('slow speaker: pauses of ~0.7 s inside a short phrase do not chop it into fragments', () => {
  // "do din se ... bukhar ... aur khansi": 400 ms words with 700 ms pauses.
  const ev = run(new Vad(), [[0.002, 300], [0.08, 400], [0.002, 700], [0.08, 400], [0.002, 700], [0.08, 500], [0.002, 1200]]);
  assert.deepEqual(ev.map((e) => e.type), ['speech-start', 'cut'], 'one clip, not three');
  // Once a longer sentence has been heard, the usual quick cut applies.
  const quick = run(new Vad(), [[0.002, 300], [0.08, 1600], [0.002, 900]]).find((e) => e.type === 'cut');
  assert.ok(quick.t - quick.speechEndAt < 620);
});

test('a soft trailing-off ("…aur raat ko khansi bhi", said quietly) stays in the same clip', () => {
  // Clear speech, then 800 ms at a third of the level, then silence.
  const ev = run(new Vad(), [[0.002, 300], [0.08, 700], [0.009, 800], [0.002, 1200]]);
  assert.deepEqual(ev.map((e) => e.type), ['speech-start', 'cut'], 'one clip');
  const cut = ev[1];
  assert.ok(cut.speechEndAt >= 1700, `ends after the soft part (${cut.speechEndAt})`);
  // The same soft level alone, with no clear speech, never starts a clip (room noise stays out).
  assert.deepEqual(run(new Vad(), [[0.002, 300], [0.009, 1500], [0.002, 900]]).map((e) => e.type), []);
});

test('send everything with voice in it; only the transcriber\'s silence inventions are ignored', () => {
  assert.equal(phantomFromSilence('Thank you.', 120), true);
  assert.equal(phantomFromSilence('Thanks for watching!', 200), true);
  assert.equal(phantomFromSilence('Thank you.', 900), false, 'a real "thank you" in clear speech is kept');
  assert.equal(phantomFromSilence('haan', 120), false, 'a real short reply is kept');
  assert.equal(phantomFromSilence('Paracetamol 650', 150), false);
});
