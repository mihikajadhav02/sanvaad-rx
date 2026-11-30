// Browser speech (Chrome's recogniser): it must keep listening for a whole consultation, listen in
// the language it is given, and stopping must still deliver the words already heard.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const made = [];
class FakeSR {
  constructor() {
    this.started = false;
    made.push(this);
  }
  start() {
    this.started = true;
    setTimeout(() => this.onstart?.(), 1);
  }
  stop() {
    // Chrome delivers the final result for words already heard, then ends.
    setTimeout(() => {
      if (this.pending) this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: this.pending, confidence: 0.9 }], { isFinal: true })] });
      this.onend?.();
    }, 5);
  }
  abort() {
    setTimeout(() => this.onend?.(), 1);
  }
  /** Chrome ending recognition by itself (silence, ~1 minute, network blip). */
  endByItself() {
    this.onend?.();
  }
}
globalThis.window = { SpeechRecognition: FakeSR };
const { BrowserEngine } = await import('../public/js/voice.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function engine() {
  const texts = [];
  const states = [];
  const e = new BrowserEngine({ onText: (r) => texts.push(r.text), onState: (s) => states.push(s) });
  e._meter = async () => {}; // no microphone level meter in Node
  return { e, texts, states };
}

test('listens in the language it is given (the patient’s, e.g. mr-IN)', async () => {
  const { e } = engine();
  await e.startContinuous('mr-IN');
  assert.equal(made.at(-1).lang, 'mr-IN');
  e.setLang('hi-IN');
  assert.equal(made.at(-1).lang, 'hi-IN');
  e._abort();
  e._teardown();
});

test('Chrome ending recognition by itself is restarted with a fresh recogniser', async () => {
  const { e } = engine();
  await e.startContinuous('hi-IN');
  await wait(5);
  const first = made.at(-1);
  first.endByItself();
  await wait(80);
  assert.notEqual(made.at(-1), first, 'a new recogniser was started');
  assert.equal(made.at(-1).started, true);
  assert.equal(e.isStalled, false);
  e._abort();
  e._teardown();
});

test('if Chrome keeps refusing, the mic says it stopped (no fake "listening")', async () => {
  const { e, states } = engine();
  await e.startContinuous('hi-IN');
  for (let i = 0; i < 8; i++) {
    await wait(5);
    made.at(-1).endByItself();
    await wait(i > 2 ? 420 : 70);
  }
  assert.equal(e.isStalled, true);
  assert.equal(states.at(-1), 'stalled');
  // Tapping the mic starts it again.
  await e.startContinuous('hi-IN');
  assert.equal(e.isStalled, false);
  e._abort();
  e._teardown();
});

test('stopping the mic still delivers the words already heard', async () => {
  const { e, texts } = engine();
  await e.startContinuous('hi-IN');
  await wait(5);
  made.at(-1).pending = 'Paracetamol 650 teen baar';
  e.stop();
  await wait(30);
  assert.deepEqual(texts, ['Paracetamol 650 teen baar']);
  assert.equal(e.mode, 'off');
});

test('the app gives browser speech the patient’s language with automatic speakers, and retries OpenAI before giving up', async () => {
  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  // Only an explicit "Doctor" speaker uses the doctor's setting; 'auto' and 'patient' use the patient's language.
  assert.match(app, /const recLang = \(speaker = curSpeaker\(\)\) => \(speaker === 'doctor' \? state\.doctorLang : SPEECH_LANG\[state\.patient\?\.language\]/);
  assert.match(app, /async function sttWithRetry/);
  assert.match(app, /state\.sttFailures < 2/);
  assert.match(app, /function probeOpenAI/);
  assert.match(app, /Mic stopped · tap to resume/);
});
