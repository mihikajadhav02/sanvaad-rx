// Continuous OpenAI listening: every segment must be its own complete, non-empty recording.
// Regression: the stopped recorder's data arrives asynchronously, AFTER the next recorder has
// started; with one shared chunk list the uploaded clip was 0 bytes ("empty audio" every time,
// while one-shot consent recording worked).
import { test } from 'node:test';
import assert from 'node:assert/strict';

// A MediaRecorder that behaves like Chrome's: no timeslice, so the whole file (header included)
// arrives in one dataavailable event shortly after stop(), followed by stop.
const recorders = [];
class FakeRecorder {
  static isTypeSupported() {
    return true;
  }
  constructor(stream, opts) {
    this.state = 'inactive';
    this.mimeType = opts?.mimeType || 'audio/webm';
    this.n = recorders.push(this);
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    setTimeout(() => {
      this.ondataavailable?.({ data: new Blob([`WEBMHEADER-rec${this.n}-`.padEnd(4000, 'x')]) });
      this.onstop?.();
    }, 5);
  }
}
globalThis.MediaRecorder = FakeRecorder;

const { ClipEngine, MIN_BLOB_BYTES } = await import('../public/js/voice.js');

function engine() {
  const segments = [];
  const dropped = [];
  const e = new ClipEngine({ onSegment: (s) => segments.push(s), onDropped: (d) => dropped.push(d) });
  // Stand-in for _ensureMic (no real microphone in Node).
  const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
  e.stream = { getTracks: () => tracks };
  e.mime = 'audio/webm;codecs=opus';
  return { e, segments, dropped, tracks };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const speak = (e, from, ms) => {
  e.vad.floor = 0.003;
  e.vad.speechStartAt = from;
  e.vad.lastVoiceAt = from + ms;
  e.vad.voicedMs = ms;
};

test('continuous mode: each cut segment is a full, non-empty recording of its own', async () => {
  const { e, segments } = engine();
  e.mode = 'continuous';
  e._newRecorder();
  for (let i = 0; i < 3; i++) {
    speak(e, performance.now() - 1500, 1200);
    e._cut(performance.now(), 'pause');
    await wait(1); // the next recorder is already running when the old one's data arrives
  }
  await wait(30);
  assert.equal(segments.length, 3);
  for (const [i, s] of segments.entries()) {
    assert.ok(s.blob.size >= MIN_BLOB_BYTES, `segment ${i} is ${s.blob.size} bytes`);
    const text = await s.blob.text();
    assert.equal(text.split('WEBMHEADER').length - 1, 1, `segment ${i} holds exactly one recording (with its header)`);
    assert.ok(text.startsWith(`WEBMHEADER-rec${i + 1}-`), `segment ${i} is recorder ${i + 1}'s own audio`);
  }
  assert.equal(e.rec.state, 'recording', 'a fresh recorder keeps listening');
  e.mode = 'off';
  e._discard();
});

test('an empty recording is never sent', async () => {
  const { e, segments, dropped } = engine();
  e.mode = 'continuous';
  e._newRecorder();
  e.rec.stop = function () {
    this.state = 'inactive';
    setTimeout(() => this.onstop?.(), 5); // no data at all
  };
  speak(e, performance.now() - 1500, 1200);
  e._cut(performance.now(), 'pause');
  await wait(30);
  assert.equal(segments.length, 0);
  assert.equal(dropped.at(-1).reason, 'empty recording');
  e.mode = 'off';
  e._discard();
});

test('stopping the mic mid-sentence still sends the last segment, then releases the mic', async () => {
  const { e, segments, tracks } = engine();
  e.mode = 'continuous';
  e._newRecorder();
  speak(e, performance.now() - 2000, 1500);
  e.stop();
  assert.equal(tracks[0].stopped, false, 'the mic stays open until the recorder has handed over its data');
  await wait(30);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].reason, 'stop');
  assert.ok(segments[0].blob.size >= MIN_BLOB_BYTES);
  assert.equal(tracks[0].stopped, true);
  assert.equal(e.mode, 'off');
});

test('stopping with nothing said sends nothing', async () => {
  const { e, segments, tracks } = engine();
  e.mode = 'continuous';
  e._newRecorder();
  e.stop();
  await wait(30);
  assert.equal(segments.length, 0);
  assert.equal(tracks[0].stopped, true);
});

test('no gap between clips: the next recorder starts before the previous one stops', async () => {
  const { e, segments } = engine();
  e.mode = 'continuous';
  e._newRecorder();
  const first = e.rec;
  speak(e, performance.now() - 1500, 1200);
  const before = recorders.length;
  e._cut(performance.now(), 'quiet-moment');
  assert.equal(recorders.length, before + 1, 'a new recorder exists');
  assert.notEqual(e.rec, first);
  assert.equal(e.rec.state, 'recording');
  await wait(15);
  assert.equal(segments.length, 1);
  e.mode = 'off';
  e._discard();
});

test('the app starting to speak never throws away what the doctor was already saying', async () => {
  const { e, segments } = engine();
  e.mode = 'continuous';
  e._newRecorder();
  speak(e, performance.now() - 1200, 1000);
  e.pause();
  await wait(15);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].reason, 'before-readback');
  assert.equal(e.rec, null, 'no recording while the app speaks');
  e.resume();
  assert.equal(e.rec.state, 'recording');
  e.mode = 'off';
  e._discard();
});
