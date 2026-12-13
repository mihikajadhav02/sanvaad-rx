// Voice capture engines.
//
// ClipEngine (OpenAI): records the mic with MediaRecorder and uses a simple energy-based voice
//   activity detector. As soon as the speaker pauses (~550 ms) the clip is cut and handed over for
//   transcription, and a fresh recorder starts so nothing is lost. Push-to-talk cuts on release.
//   Raw audio is only held in memory until it is uploaded.
// BrowserEngine: Web Speech API (Chrome / Edge), no key needed.
//
// Both report timings with performance.now() so the app can measure
// "doctor stopped speaking" -> "readback started".

import { Vad, BargeIn, mostlySilent, levelHint } from './vad.js';

const now = () => performance.now();
// A recording smaller than this is only a container header (or nothing): the server rejects it as
// "empty audio", so it is never sent.
export const MIN_BLOB_BYTES = 1000;

/**
 * Browser speech recognition that actually works: Chrome and Edge only. Firefox (and others) may
 * expose the interface without a working recogniser, so they are treated as unsupported.
 */
export function browserSpeechSupported() {
  const ua = navigator.userAgent;
  const chromium = /\b(Chrome|Chromium|Edg)\//.test(ua) && !/\b(Firefox|FxiOS|OPR|SamsungBrowser)\b/.test(ua);
  return chromium && ('webkitSpeechRecognition' in window || 'SpeechRecognition' in window);
}
export function clipRecordingSupported() {
  return Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
}

function pickMime() {
  for (const t of ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported?.(t)) return t;
  }
  return '';
}

async function openMic() {
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
}

/** Mic level (RMS) from an analyser; used by both engines for the level meter. */
class Meter {
  constructor(stream) {
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    // A context created outside a user gesture starts suspended and its analyser reads silence.
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    const src = this.ctx.createMediaStreamSource(stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    src.connect(this.analyser);
    this.buf = new Float32Array(this.analyser.fftSize);
  }
  rms() {
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const x of this.buf) sum += x * x;
    return Math.sqrt(sum / this.buf.length);
  }
  close() {
    this.ctx.close().catch(() => {});
  }
}

export class ClipEngine {
  /**
   * handlers: onLevel(0..1), onSegment({ blob, mime, speechEndAt, cutAt, reason }), onSpeechStart(), onState(str), onError(err)
   */
  constructor(handlers, { silenceMs = 550, minSpeechMs = 220, maxClipMs = 15000 } = {}) {
    this.h = handlers;
    this.vad = new Vad({ silenceMs, minSpeechMs, maxClipMs });
    this.barge = new BargeIn();
    this.mode = 'off'; // off | continuous | ptt | once
    this.paused = false;
  }
  get active() {
    return this.mode !== 'off';
  }

  async _ensureMic() {
    if (this.stream) return;
    this.stream = await openMic();
    this.meter = new Meter(this.stream);
    this.vad.recalibrate();
    this.mime = pickMime();
    this.timer = setInterval(() => this._tick(), 30);
  }

  _newRecorder() {
    // One recorder (and one complete WebM/Ogg file, header included) per segment. Each recorder
    // keeps its OWN chunk list: the data of a stopped recorder arrives asynchronously, after the
    // next recorder has started, so a shared this.chunks would hand the old clip 0 bytes.
    const chunks = [];
    const rec = new MediaRecorder(this.stream, this.mime ? { mimeType: this.mime, audioBitsPerSecond: 32000 } : undefined);
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec._chunks = chunks;
    rec.start();
    this.rec = rec;
    this.vad.reset(now());
  }

  _discard() {
    if (this.rec && this.rec.state !== 'inactive') {
      this.rec.ondataavailable = null;
      this.rec.onstop = null;
      try {
        this.rec.stop();
      } catch {}
    }
    this.rec = null;
  }

  _cut(speechEndAt, reason, stats = null) {
    const rec = this.rec;
    if (!rec || rec.state === 'inactive') return;
    const info = stats || this.vad.summary(speechEndAt);
    const hint = levelHint(info);
    this.h.onLevelHint?.(hint);
    if (mostlySilent(info)) {
      // Mostly silence (a cough, a click, room noise): don't upload it.
      this._discard();
      this.h.onDropped?.({ reason: 'mostly silence', ...info });
      if (this.mode === 'continuous' && !this.paused) this._newRecorder();
      if (this.mode === 'once' || this.mode === 'ptt') this._release();
      return;
    }
    const chunks = rec._chunks;
    const mime = rec.mimeType || this.mime || 'audio/webm';
    const cutAt = now();
    // No gap between clips: the next recorder is already running before this one stops, so words said
    // right at the cut (fast speech) land in one clip or the other, never in neither.
    const next = this.mode === 'continuous' && !this.paused;
    if (next) this._newRecorder();
    else this.rec = null;
    const done = new Promise((resolve) => {
      rec.onstop = () => {
        const blob = new Blob(chunks, { type: mime });
        // Never upload an empty or header-only blob.
        if (blob.size < MIN_BLOB_BYTES) this.h.onDropped?.({ reason: 'empty recording', bytes: blob.size, ...info });
        else this.h.onSegment?.({ blob, mime, speechEndAt, cutAt, reason, voicedMs: info.voicedMs });
        resolve();
      };
    });
    this.flushing = done;
    rec.stop();
    this.h.onRecorded?.({ reason });
    if (this.mode === 'once' || this.mode === 'ptt') this._release();
  }

  _tick() {
    if (!this.meter) return;
    const rms = this.meter.rms();
    this.h.onLevel?.(Math.min(1, rms * 12));
    // While the app is speaking (paused), watch for the doctor talking over it.
    if (this.paused) {
      if (this.h.onBargeIn && this.barge.tick(rms)) this.h.onBargeIn();
      return;
    }
    if (!this.rec) return;
    const ev = this.vad.tick(rms, now(), { pttMode: this.mode === 'ptt' });
    if (!ev) return;
    if (ev.type === 'speech-start') this.h.onSpeechStart?.();
    else if (ev.type === 'cut') this._cut(ev.speechEndAt, ev.reason, ev);
    else if (ev.type === 'recycle') {
      this._discard(); // drop long silence so uploads stay short
      this._newRecorder();
    }
  }

  async startContinuous() {
    await this._ensureMic();
    this.mode = 'continuous';
    this.paused = false;
    if (!this.rec) this._newRecorder();
    this.h.onState?.('listening');
  }

  /** Record a single utterance (consent answer); resolves when it is cut. */
  async listenOnce() {
    await this._ensureMic();
    this._discard();
    this.mode = 'once';
    this.paused = false;
    this._newRecorder();
    this.h.onState?.('listening');
  }

  async pttStart() {
    await this._ensureMic();
    this._discard();
    this.mode = 'ptt';
    this.paused = false;
    this._newRecorder();
    this.h.onState?.('ptt');
  }
  pttEnd() {
    if (this.mode !== 'ptt') return;
    const end = now();
    if (this.vad.speechStartAt) this._cut(end, 'ptt');
    else {
      this._discard();
      this._release();
    }
  }
  pttCancel() {
    if (this.mode !== 'ptt') return;
    this._discard();
    this.mode = 'off';
  }

  /** Half-duplex: stop listening while the app is speaking (so it does not hear itself). */
  pause() {
    this.paused = true;
    this.barge.reset();
    // The doctor may already be saying the next line when the app starts speaking: send what was heard.
    const info = this.rec && this.vad.speechStartAt ? this.vad.summary(this.vad.lastVoiceAt ?? now()) : null;
    if (info && !mostlySilent(info)) this._cut(this.vad.lastVoiceAt ?? now(), 'before-readback', info);
    else this._discard();
  }
  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.mode === 'continuous' || this.mode === 'once') this._newRecorder();
  }

  _release() {
    this.mode = 'off';
    this.stop();
  }

  /** Stop the mic. Speech already heard in the current segment is still sent (never lost). */
  stop() {
    const rec = this.rec;
    const heard = rec && rec.state !== 'inactive' && !this.paused && this.vad.speechStartAt;
    if (heard) {
      const info = this.vad.summary(this.vad.lastVoiceAt ?? now());
      this.mode = 'off';
      if (!mostlySilent(info)) {
        this._cut(this.vad.lastVoiceAt ?? now(), 'stop', info);
      }
    }
    this.mode = 'off';
    this._discard();
    clearInterval(this.timer);
    this.timer = null;
    this.meter?.close();
    this.meter = null;
    // Release the mic once the last recorder has handed over its data.
    const stream = this.stream;
    this.stream = null;
    Promise.resolve(this.flushing).finally(() => stream?.getTracks().forEach((t) => t.stop()));
    this.h.onLevel?.(0);
    this.h.onState?.('off');
  }
}

export class BrowserEngine {
  /** handlers: onText({ text, speechEndAt }), onInterim(text), onSpeechStart(), onLevel, onState, onError */
  constructor(handlers) {
    this.h = handlers;
    this.mode = 'off';
    this.paused = false;
    this.lang = 'en-IN';
  }
  get active() {
    return this.mode !== 'off';
  }

  _make() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new SR();
    rec.lang = this.lang;
    rec.continuous = this.mode !== 'once';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let lastInterimAt = null;
    this.lastAliveAt = now();
    rec.onresult = (e) => {
      this.lastAliveAt = this.lastResultAt = now();
      this.stalled = false;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = r[0].transcript.trim();
        if (r.isFinal) {
          const speechEndAt = lastInterimAt || now();
          lastInterimAt = null;
          if (text) this.h.onText?.({ text, speechEndAt, finalAt: now(), confidence: typeof r[0].confidence === 'number' && r[0].confidence > 0 ? r[0].confidence : null });
          if (this.mode === 'once') this.stop();
        } else {
          if (!lastInterimAt) this.h.onSpeechStart?.();
          lastInterimAt = now();
          this.h.onInterim?.(text);
        }
      }
    };
    rec.onstart = () => {
      if (this.rec === rec) this.running = true;
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.h.onError?.(new Error('Microphone permission denied'));
        this.stop();
        return;
      }
      // network / audio-capture: onend follows and the recogniser is restarted (see _restart).
      console.warn(`[voice] browser speech error: ${e.error}`);
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this.running = false;
      if (this.mode === 'stopping' || (this.mode === 'once' && !this.paused)) {
        this.rec = null;
        this._teardown();
        return;
      }
      // Chrome ends recognition after silence, after ~1 minute, and on network errors:
      // start a fresh recogniser while we are meant to be listening.
      if ((this.mode === 'continuous' || this.mode === 'ptt') && !this.paused) this._restart();
    };
    this.rec = rec;
    this.running = false;
    this.madeAt = now();
    try {
      rec.start();
    } catch {
      this._restart();
    }
  }

  /** Restart after Chrome ended recognition. Too many restarts with no words heard -> "stalled". */
  _restart() {
    const t = now();
    this.restarts = (this.restarts || []).filter((x) => t - x < 30000);
    this.restarts.push(t);
    if (this.restarts.length > 6 && !(this.lastResultAt > t - 30000)) {
      this.stalled = true;
      this.h.onState?.('stalled'); // the app shows "Mic stopped, tap to resume"
      return;
    }
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if ((this.mode === 'continuous' || this.mode === 'ptt') && !this.paused && !this.running) {
        this._abort();
        this._make();
      }
    }, this.restarts.length > 2 ? 400 : 50);
  }

  /** Watchdog: Chrome sometimes stops recognising without firing onend; a silent recogniser is replaced. */
  _watch() {
    clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      if (this.mode !== 'continuous' || this.paused || this.stalled) return;
      if (!this.running && !this.restartTimer && now() - this.madeAt > 5000) this._restart();
      else if (this.running && now() - this.lastAliveAt > 70000) {
        // Running but nothing (not even a no-speech end) for 70 s: replace it.
        this._abort();
        this._make();
      }
    }, 3000);
  }
  get isStalled() {
    return Boolean(this.stalled);
  }

  async _meter() {
    if (this.stream) return;
    try {
      this.stream = await openMic();
      this.meter = new Meter(this.stream);
      this.barge = new BargeIn({ frames: 4 }); // 60 ms frames here
      this.timer = setInterval(() => {
        const rms = this.meter.rms();
        this.h.onLevel?.(Math.min(1, rms * 12));
        if (this.paused && this.mode !== 'off' && this.h.onBargeIn && this.barge.tick(rms)) this.h.onBargeIn();
      }, 60);
    } catch {
      /* the level meter is optional */
    }
  }

  setLang(lang) {
    if (lang === this.lang) return;
    this.lang = lang;
    if (this.rec && this.active && !this.paused) {
      this.rec.onend = null;
      this.rec.abort();
      this._make();
    }
  }

  async startContinuous(lang) {
    this.lang = lang || this.lang;
    this._abort();
    this.mode = 'continuous';
    this.paused = false;
    this.stalled = false;
    this.restarts = [];
    await this._meter();
    this._make();
    this._watch();
    this.h.onState?.('listening');
  }
  async listenOnce(lang) {
    this.lang = lang || this.lang;
    this._abort();
    this.mode = 'once';
    this.paused = false;
    await this._meter();
    this._make();
    this.h.onState?.('listening');
  }
  async pttStart(lang) {
    this.lang = lang || this.lang;
    this._abort();
    this.mode = 'ptt';
    await this._meter();
    this._make();
    this.h.onState?.('ptt');
  }
  pttEnd() {
    if (this.mode !== 'ptt') return;
    this.mode = 'once'; // deliver the final result, then stop
    this.rec?.stop();
  }
  pttCancel() {
    this._abort();
    this.mode = 'off';
  }
  pause() {
    this.paused = true;
    this.barge?.reset();
    this.rec?.abort();
  }
  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.mode !== 'off' && this.mode !== 'stopping') {
      this._abort();
      this._make();
    }
  }
  _abort() {
    if (this.rec) {
      this.rec.onend = null;
      this.rec.onresult = null;
      try {
        this.rec.abort();
      } catch {}
    }
    this.rec = null;
  }
  /** Stop listening. Words already heard still arrive: stop() (not abort) delivers the final result. */
  stop() {
    clearInterval(this.watchdog);
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.stalled = false;
    const rec = this.rec;
    if (rec && this.running && !this.paused && this.mode !== 'off' && this.mode !== 'stopping') {
      this.mode = 'stopping';
      try {
        rec.stop();
      } catch {}
      // If onend never comes, tear down anyway.
      setTimeout(() => {
        if (this.rec === rec) {
          this._abort();
          this._teardown();
        }
      }, 2500);
      this.h.onState?.('off');
      return;
    }
    this._abort();
    this._teardown();
  }
  _teardown() {
    this.mode = 'off';
    clearInterval(this.watchdog);
    clearInterval(this.timer);
    this.meter?.close();
    this.meter = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.h.onLevel?.(0);
    this.h.onState?.('off');
  }
}
