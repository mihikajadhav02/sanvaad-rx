// "Play sample visit": streams a seeded patient's demo lines into the transcript box as if spoken
// (about 40 ms per character), then runs the real pipeline: consent, parse, safety, spoken
// readback, correction and approval. Later steps (print, shop, explanation, ...) plug in
// through ctx.afterApproval. ?demoSpeed=4 plays faster (used by automated checks).

class Stopped extends Error {}

export function createDemoPlayer(ctx) {
  const speed = Math.max(0.25, Number(new URLSearchParams(location.search).get('demoSpeed')) || 1);
  let token = null;
  let current = null; // the sample patient (whose voices are used)

  const check = () => {
    if (!token || token.stopped) throw new Stopped();
  };
  const sleep = async (ms) => {
    const end = performance.now() + ms / speed;
    while (performance.now() < end) {
      check();
      await new Promise((r) => setTimeout(r, Math.min(50, end - performance.now())));
    }
  };

  async function type(text, speaker) {
    check();
    ctx.setSpeaker(speaker, { force: true });
    const el = ctx.input();
    el.value = '';
    el.classList.add('demo-typing');
    for (const ch of text) {
      check();
      el.value += ch;
      el.scrollTop = el.scrollHeight;
      await sleep(40);
    }
    await sleep(300);
    el.value = '';
    el.classList.remove('demo-typing');
  }

  /** Speak a line in its speaker's voice (to the end) while it is typed, then send it. */
  async function say(text, speaker, hint = '') {
    const voice = ctx.speakLine?.(text, speaker, hint, current);
    await type(text, speaker);
    await voice;
    check();
    const r = await ctx.submit(text, speaker);
    check();
    await r?.spoken;
    await sleep(500);
  }

  async function play(patient) {
    if (token) return stop();
    token = { stopped: false };
    current = patient;
    const d = patient.demo;
    // A natural consultation: the ordered dialogue (speaker + line) when the sample has one; the
    // older keys (patientSays / doctorSays / thenDoctorSays) otherwise.
    const dialogue = Array.isArray(d.dialogue) && d.dialogue.length ? d.dialogue : null;
    const opener = dialogue ? dialogue.find((l) => l.newPatient)?.text || null : d.doctorStarts || null;
    const talk = dialogue ? dialogue.filter((l) => !l.newPatient) : null;
    const steps = dialogue
      ? ['Consent', ...talk.map(() => 'line'), 'Confirm', ...(ctx.extraSteps?.(patient) || [])]
      : ['Consent', d.patientSays && 'Patient', 'Doctor', d.thenDoctorSays && 'Correction', 'Confirm', ...(ctx.extraSteps?.(patient) || [])].filter(Boolean);
    let n = 0;
    const step = (label, detail = '') => ctx.narrate(`Sample visit · ${patient.name} · step ${++n}/${steps.length + (opener ? 1 : 0)}: ${label}${detail ? ` · ${detail}` : ''}`);
    ctx.onPlaying(patient.id);
    try {
      if (opener) {
        step('New patient by voice');
        await ctx.closePatient();
        const voice = ctx.speakLine?.(opener, 'doctor', '', patient);
        await type(opener, 'doctor');
        await voice;
        check();
        const r = await ctx.submit(opener, 'doctor');
        await r?.spoken;
        check();
      }
      await ctx.openPatient(patient.id, { fresh: true, autoConsent: false, sample: true });
      check();

      step('Consent', 'asked in the patient’s language');
      await ctx.askConsentAloud();
      check();
      const yes = patient.language === 'en' ? 'Yes' : patient.language === 'hi' ? 'हाँ' : 'हो';
      await sleep(400);
      await ctx.speakLine?.(yes, 'patient', d.patientSays, patient);
      check();
      await ctx.answerConsent(yes);
      await sleep(400);

      if (talk) {
        // Doctor and patient just talk; each line is labelled from its words and the draft fills itself.
        // A safety problem is a quiet alert on the doctor's screen, never spoken.
        const WHO = { D: 'Doctor', P: 'Patient', M: 'Mother' };
        for (const l of talk) {
          step(WHO[l.who] || 'Patient', `“${l.text.length > 48 ? `${l.text.slice(0, 46)}…` : l.text}”`);
          await say(l.text, l.who === 'D' ? 'doctor' : 'patient', l.who === 'M' ? `(mother) ${l.text}` : '');
        }
      } else {
        if (d.patientSays) {
          step('Patient describes the problem');
          await say(d.patientSays.replace(/^\([^)]*\)\s*/, ''), 'patient', d.patientSays);
        }
        step(ctx.isAuto?.() ? 'Doctor speaks' : 'Doctor dictates', ctx.isAuto?.() ? 'labelled automatically · draft fills · safety alerts shown, not spoken' : 'parse · safety · readback');
        await say(d.doctorSays, 'doctor');
        if (d.thenDoctorSays) {
          step('Doctor corrects by voice');
          await say(d.thenDoctorSays, 'doctor');
        }
      }
      if (ctx.isAuto?.()) {
        // Automatic speakers: patients say "theek hai" / "haan" too, so the doctor taps Approve.
        step('Confirm', 'Approve → short readback + confirm card → Confirm');
        await sleep(600);
        await ctx.approve();
        check();
        await sleep(1200);
        await ctx.confirmYes();
        check();
      } else {
        step('Confirm', '“Theek hai” opens the final card · “Haan” confirms');
        await say('Theek hai', 'doctor');
        await sleep(1200);
        await say('Haan', 'doctor');
      }
      for (const extra of ctx.afterApproval ? await ctx.afterApproval(patient, { step, check, sleep, type, say }) || [] : []) void extra;
      ctx.narrate(`Sample visit · ${patient.name} · done. Say “agla patient” or play another sample.`, { done: true });
    } catch (e) {
      if (!(e instanceof Stopped)) {
        ctx.narrate(`Sample visit stopped: ${e.message}`, { done: true, error: true });
        throw e;
      }
      ctx.narrate('Sample visit stopped.', { done: true });
    } finally {
      token = null;
      ctx.onPlaying(null);
    }
  }

  function stop() {
    if (token) token.stopped = true;
    ctx.stopSpeaking();
    ctx.stopLine?.();
  }

  return { play, stop, get playing() {
    return Boolean(token);
  } };
}
