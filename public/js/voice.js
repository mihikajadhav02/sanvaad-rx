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
  constructor(handlers, { silenceMs = 550, minSpeechMs = 220, maxClipMs = 20000 } = {}) {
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
    this.chunks = [];
    const rec = new MediaRecorder(this.stream, this.mime ? { mimeType: this.mime, audioBitsPerSecond: 32000 } : undefined);
    rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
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
    const chunks = this.chunks;
    const mime = rec.mimeType || this.mime || 'audio/webm';
    const cutAt = now();
    rec.onstop = () => this.h.onSegment?.({ blob: new Blob(chunks, { type: mime }), mime, speechEndAt, cutAt, reason });
    rec.stop();
    this.rec = null;
    if (this.mode === 'continuous' && !this.paused) this._newRecorder();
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
    this._discard();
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

  stop() {
    this.mode = 'off';
    this._discard();
    clearInterval(this.timer);
    this.timer = null;
    this.meter?.close();
    this.meter = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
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
    rec.onresult = (e) => {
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
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      this.h.onError?.(new Error(e.error === 'not-allowed' ? 'Microphone permission denied' : `Speech recognition error: ${e.error}`));
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') this.stop();
    };
    rec.onend = () => {
      // Chrome ends recognition after silence; restart while we are meant to be listening.
      if (this.rec === rec && (this.mode === 'continuous' || this.mode === 'ptt') && !this.paused) {
        try {
          rec.start();
        } catch {}
      } else if (this.rec === rec && this.mode === 'once' && !this.paused) {
        this.mode = 'off';
        this.h.onState?.('off');
      }
    };
    this.rec = rec;
    rec.start();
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
    this.mode = 'continuous';
    this.paused = false;
    await this._meter();
    this._make();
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
    if (this.mode !== 'off') this._make();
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
  stop() {
    this.mode = 'off';
    this._abort();
    clearInterval(this.timer);
    this.meter?.close();
    this.meter = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.h.onLevel?.(0);
    this.h.onState?.('off');
  }
}
