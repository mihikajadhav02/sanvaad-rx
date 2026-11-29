// Energy-based voice activity detection: a pure state machine (no browser APIs) so it can be
// unit tested in Node. Feed it the mic RMS every ~30 ms; it tells you when an utterance starts
// and when to cut the clip (the speaker has paused long enough).

export class Vad {
  constructor({ silenceMs = 550, minSpeechMs = 220, maxClipMs = 20000, idleRecycleMs = 8000, minThreshold = 0.012, floorFactor = 2.8, calibrateMs = 150, floorCap = 0.012 } = {}) {
    this.o = { silenceMs, minSpeechMs, maxClipMs, idleRecycleMs, minThreshold, floorFactor, calibrateMs, floorCap };
    this.floor = null; // set by a short calibration when the mic opens
    this.calib = { start: null, min: Infinity };
    this.reset(0);
  }

  /** Re-measure room noise (call when the mic opens). */
  recalibrate() {
    this.floor = null;
    this.calib = { start: null, min: Infinity };
  }

  /** Start a new clip at time t (ms). */
  reset(t) {
    this.clipStartAt = t;
    this.speechStartAt = null;
    this.lastVoiceAt = null;
  }

  threshold() {
    return Math.max(this.o.minThreshold, this.floor * this.o.floorFactor);
  }

  /**
   * One frame. Returns null, or an event:
   *   { type: 'speech-start' }
   *   { type: 'cut', speechEndAt, reason: 'pause' | 'max-length' }   -> send this clip, start a new one
   *   { type: 'recycle' }                                            -> silence only: drop clip, start a new one
   * pttMode: never cut on pauses (push-to-talk cuts on release).
   */
  tick(rms, t, { pttMode = false } = {}) {
    if (this.floor === null) {
      // Calibrate on the quietest frames of the first ~150 ms. Capped, so a doctor who starts
      // talking immediately after tapping is still heard; it keeps adapting between utterances.
      if (this.calib.start === null) this.calib.start = t;
      this.calib.min = Math.min(this.calib.min, rms);
      if (t - this.calib.start < this.o.calibrateMs) return null;
      this.floor = Math.min(this.o.floorCap, Math.max(0.002, this.calib.min));
      this.clipStartAt = t;
    }
    const voiced = rms > this.threshold();
    // Track room noise only between utterances.
    if (!this.speechStartAt) this.floor = this.floor * 0.97 + rms * 0.03;
    let event = null;
    if (voiced) {
      if (!this.speechStartAt) {
        this.speechStartAt = t;
        event = { type: 'speech-start' };
      }
      this.lastVoiceAt = t;
    }
    if (pttMode) return event;
    if (this.speechStartAt && !voiced && t - this.lastVoiceAt >= this.o.silenceMs) {
      if (this.lastVoiceAt - this.speechStartAt >= this.o.minSpeechMs) return { type: 'cut', speechEndAt: this.lastVoiceAt, reason: 'pause' };
      this.speechStartAt = null; // a click or a cough, not speech
      this.lastVoiceAt = null;
      return null;
    }
    if (this.speechStartAt && t - this.speechStartAt > this.o.maxClipMs) return { type: 'cut', speechEndAt: t, reason: 'max-length' };
    if (!this.speechStartAt && t - this.clipStartAt > this.o.idleRecycleMs) return { type: 'recycle' };
    return event;
  }
}
