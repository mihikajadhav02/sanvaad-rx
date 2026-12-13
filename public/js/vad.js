// Energy-based voice activity detection: a pure state machine (no browser APIs) so it can be
// unit tested in Node. Feed it the mic RMS every ~30 ms; it tells you when an utterance starts
// and when to cut the clip (the speaker has paused long enough).

// A frame this loud (RMS) is close to clipping on a typical laptop / phone mic.
const LOUD_RMS = 0.45;

/** A clip that is mostly silence is not worth sending (saves a transcription call and a "Phir se boliye"). */
// Anything with a little voice in it is sent (a soft "haan" is ~150 ms; even less is kept). Only clips
// that are really empty are skipped: on silence the transcriber invents words ("Thank you.").
export function mostlySilent({ voicedMs = 0, speechMs = 0 } = {}, { minVoicedMs = 90, minRatio = 0.2 } = {}) {
  if (voicedMs < minVoicedMs) return true;
  return speechMs > 0 && voicedMs / speechMs < minRatio;
}

/**
 * What transcribers typically invent from silence or room noise. Ignored only when the clip had very little
 * voice; said in a real sentence, the same words are kept.
 */
export const SILENCE_PHANTOMS = /^\s*(?:thank you(?: (?:so much|very much|for watching))?|thanks(?: for watching)?|you|bye|okay|subtitles? by.*|please subscribe.*|धन्यवाद|शुक्रिया|thank you for watching!?)[\s.!।]*$/iu;
export function phantomFromSilence(text, voicedMs) {
  return voicedMs != null && voicedMs < 400 && SILENCE_PHANTOMS.test(String(text || ''));
}

/** "quiet" when even the loudest moment was faint, "loud" when much of it was near clipping, else null. */
export function levelHint({ peak = 0, loudRatio = 0 } = {}, { quietPeak = 0.035, loudShare = 0.08 } = {}) {
  if (loudRatio > loudShare) return 'loud';
  if (peak > 0 && peak < quietPeak) return 'quiet';
  return null;
}

export class Vad {
  // Fast talkers rarely pause for 550 ms. After softMaxMs of speech the clip is cut at the next short dip
  // (dipMs of quiet between words) instead of mid-word at the hard maxClipMs.
  // Slow speakers: while only a short phrase has been heard (under shortPhraseMs), wait longer (slowSilenceMs)
  // before cutting, so "do din se… bukhar… aur khansi" stays one clip instead of three fragments.
  constructor({ keepFactor = 0.5, silenceMs = 550, slowSilenceMs = 900, shortPhraseMs = 1200, minSpeechMs = 220, maxClipMs = 15000, softMaxMs = 8000, dipMs = 120, idleRecycleMs = 8000, minThreshold = 0.012, floorFactor = 2.8, calibrateMs = 150, floorCap = 0.012 } = {}) {
    this.o = { keepFactor, silenceMs, slowSilenceMs, shortPhraseMs, minSpeechMs, maxClipMs, softMaxMs, dipMs, idleRecycleMs, minThreshold, floorFactor, calibrateMs, floorCap };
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
    this.lastT = null;
    this.voicedMs = 0; // how much of the clip was actually voice
    this.peak = 0; // loudest frame while speaking
    this.frames = 0;
    this.loudFrames = 0; // frames near clipping while speaking
    this.quietRun = 0; // ms of quiet since the last voiced frame (a dip between words)
    this.longestGap = 0; // longest pause inside this clip so far: a slow speaker's pace
  }

  /** What this clip sounded like (for "mostly silence" and "too quiet / too loud"). */
  summary(end = this.lastVoiceAt) {
    const speechMs = this.speechStartAt != null && end != null ? Math.max(0, end - this.speechStartAt) : 0;
    return { voicedMs: Math.round(this.voicedMs), speechMs: Math.round(speechMs), peak: this.peak, loudRatio: this.frames ? this.loudFrames / this.frames : 0 };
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
    // Hysteresis: clear speech starts a clip; once someone is talking, a much softer voice (a patient
    // trailing off, a quiet middle) still counts as talking, so it is not cut off into a clip of its own.
    const voiced = rms > (this.speechStartAt ? this.threshold() * this.o.keepFactor : this.threshold());
    const dt = this.lastT == null ? 0 : Math.min(200, Math.max(0, t - this.lastT));
    this.lastT = t;
    // Track room noise only between utterances.
    if (!this.speechStartAt) this.floor = this.floor * 0.97 + rms * 0.03;
    let event = null;
    if (voiced) {
      if (!this.speechStartAt) {
        this.speechStartAt = t;
        event = { type: 'speech-start' };
      }
      this.lastVoiceAt = t;
      this.voicedMs += dt;
      this.longestGap = Math.max(this.longestGap, this.quietRun);
      this.quietRun = 0;
    } else if (this.speechStartAt) this.quietRun += dt;
    if (this.speechStartAt) {
      this.frames += 1;
      this.peak = Math.max(this.peak, rms);
      if (rms >= LOUD_RMS) this.loudFrames += 1;
    }
    if (pttMode) return event;
    // A short phrase so far, or a speaker who has already paused for ~0.35 s mid-phrase: wait longer.
    const slow = this.lastVoiceAt - this.speechStartAt < this.o.shortPhraseMs || this.longestGap >= 350;
    const pauseMs = slow ? this.o.slowSilenceMs : this.o.silenceMs;
    if (this.speechStartAt && !voiced && t - this.lastVoiceAt >= pauseMs) {
      if (this.lastVoiceAt - this.speechStartAt >= this.o.minSpeechMs) return { type: 'cut', speechEndAt: this.lastVoiceAt, reason: 'pause', ...this.summary() };
      this.speechStartAt = null; // a click or a cough, not speech
      this.lastVoiceAt = null;
      this.voicedMs = 0;
      this.peak = 0;
      this.frames = 0;
      this.loudFrames = 0;
      return null;
    }
    if (this.speechStartAt && t - this.speechStartAt > this.o.softMaxMs && this.quietRun >= this.o.dipMs) return { type: 'cut', speechEndAt: this.lastVoiceAt, reason: 'quiet-moment', ...this.summary() };
    if (this.speechStartAt && t - this.speechStartAt > this.o.maxClipMs) return { type: 'cut', speechEndAt: t, reason: 'max-length', ...this.summary(t) };
    if (!this.speechStartAt && t - this.clipStartAt > this.o.idleRecycleMs) return { type: 'recycle' };
    return event;
  }
}

/**
 * Barge-in: while the app is speaking, notice the doctor starting to talk over it.
 * The app's own voice leaks into the mic, so the threshold adapts to the level heard while speaking
 * and needs a sustained, clearly louder sound (~200 ms) before it fires.
 */
export class BargeIn {
  constructor({ minLevel = 0.06, factor = 2.5, frames = 7 } = {}) {
    this.o = { minLevel, factor, frames };
    this.reset();
  }
  reset() {
    this.floor = null;
    this.loud = 0;
  }
  /** Feed one ~30 ms frame of mic RMS while speaking; returns true when the doctor barged in. */
  tick(rms) {
    if (this.floor === null) this.floor = rms;
    const threshold = Math.max(this.o.minLevel, this.floor * this.o.factor);
    if (rms > threshold) this.loud++;
    else {
      this.loud = 0;
      this.floor = this.floor * 0.9 + rms * 0.1; // learn the level of our own voice in the room
    }
    if (this.loud >= this.o.frames) {
      this.loud = 0;
      return true;
    }
    return false;
  }
}
