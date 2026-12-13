// In-progress visits (sessions) and the voice loop's server side:
// consent, utterances -> draft + readback, overrides, approval, "ye patient ne kaha tha",
// speech-to-text (OpenAI) and latency metrics.
import express from 'express';
import { randomUUID } from 'node:crypto';
import { parseDoctor, parsePatient, parseYesNo } from './parser.js';
import { emptyDraft, applyActions, addComplaint, missingFields, medFieldsFromForm, FREQ_OPTIONS } from './draft.js';
import { DRUGS } from './drugs.js';
import { medicineLine } from './readback.js';
import { checkSafety, canApprove } from './safety.js';
import { changeReadback, fullReadback, cardSummary, FREQ_HINGLISH } from './readback.js';
import { printName } from './drugs.js';
import { pdfFilename } from './pdf.js';
import { SIGNATURE_RE, fmtDate } from './print.js';
import { buildHealthCard } from './healthcard.js';
import { CONSENT_QUESTION, CONSENT_RESULT, SPEECH_LANG, consentGiver, buildExplanation, PHRASES } from './lang.js';
import { matchLanguageCommand, detectLanguageConfident, parseFoodAnswer, lowConfidence, parsePregnancy, parseAllergy, parseConsentReply } from './parser.js';
import { setCustomVocabulary, getCustomVocabulary, getDrug } from './drugs.js';
import { initUsage, allow, count, DailyLimitError } from './usage.js';
import { sarvamSynthesize, hasSarvamKey } from './providers/sarvam-tts.js';
import { extractLabValues } from './providers/openai-vision.js';
import { validateLabValues, LAB_LABEL } from './labphoto.js';
import { understandDoctorLine, splitAiEdits } from './understanding.js';
import { isPrivacyQuestion } from './questions.js';
import { answerQuestion, ESCALATE, shareMessage, shareTargets, waPhone, answerLang, isQuestion, questionGist, patientReply } from './questions.js';
import { translateForDoctor } from './providers/openai-llm.js';
import { findDangerSigns, EMERGENCY_TEXT } from './emergency.js';
import { parsePharmacyChoice, pharmaciesFor, PHARMACY_TEXT, orderSent, findPharmacy, pharmacyMessage, onlineMessages, ONLINE_PHARMACIES, searchTerm } from './pharmacy.js';
import { resolveLinks } from './pharmacy-lookup.js';
import { computeDaySummary, daySummarySpeech, computeHome } from './day.js';
import { dosesPerDay } from './drugs.js';
import { synthesize, cachedPath, VOICES, voiceFor, setTtsVoices, PREVIEW_TEXT } from './providers/openai-tts.js';
import fs from 'node:fs';
import { todayISO } from './store.js';
import { patientLink, publicBase } from './qr.js';
import { applyVisitToRecord, reviseVisitInRecord } from './record.js';
import { visitBundle } from './fhir.js';
import { refillStatus, REFILL_TEXT, activeMeds, reminderSchedule, reminderText, followUpAttendance } from './aftercare.js';
import { hasOpenAIKey, providerStatus, config } from './config.js';
import { transcribe } from './providers/openai-stt.js';
import { classifySpeaker, isBareAck, portableActions, rebuildDraft, changedKeys, patientOp, patientComplaint, isAboutPatient, isDoctorOrder } from './conversation.js';
import { labelSpeakers } from './providers/openai-llm.js';

const MAX_HISTORY = 30;
const MAX_LATENCY = 500;

/** Add an allergy to the patient's record unless it is already there (any letter case). Returns true if added. */
function addAllergy(p, { name, reaction = null, source }) {
  p.allergies ||= [];
  const have = p.allergies.find((a) => a.name.toLowerCase() === name.toLowerCase());
  if (have) {
    if (reaction && !have.reaction) have.reaction = reaction;
    return false;
  }
  p.allergies.push({ name, reaction, since: null, source, at: new Date().toISOString() });
  return true;
}

export function visitsRouter(store) {
  const r = express.Router();
  // Every read of a visit's data is in the access log (README: "every read and write"), whatever the
  // route; a page checking every few seconds adds one entry a minute, not hundreds.
  r.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    const m = /^\/visits\/([\w-]+)(?:\/([\w-]+))?/.exec(req.path);
    const what = m ? `read ${m[2] || 'visit'}` : req.path === '/questions/inbox' ? 'read questions inbox' : null;
    if (!what) return next();
    res.on('finish', () => {
      if (res.statusCode !== 200) return;
      const pid = m ? db().sessions[m[1]]?.patientId || null : null;
      if (store.logAccess(what, pid)) store.save();
    });
    next();
  });
  setCustomVocabulary(store.db.vocabulary || []);
  setTtsVoices(store.db.settings?.ttsVoices || {});
  initUsage(store);
  const db = () => store.db;
  const ctxFor = (p) => ({ patient: p, templates: db().templates, today: todayISO() });
  /** A past visit or an approved prescription: a medical record that must be kept. */
  const hasRecord = (id) => Boolean(db().patients[id]?.visits?.length) || db().visits.some((v) => v.patientId === id);
  // While a confirmed prescription is being amended, patients (page, print, PDF, answers, WhatsApp)
  // keep seeing the last confirmed version; the doctor edits the draft.
  const published = (s) => (s.amending && s.versions?.length ? s.versions.at(-1).draft : s.draft);
  const isPublished = (s) => s.status === 'approved' || Boolean(s.amending);
  /** "Added Amoxicillin; Paracetamol frequency 1-0-1" for the access log and version notes. */
  function changeSummary(changes) {
    return (changes || []).map((c) => [c.kind, c.generic || c.text || c.field || '', c.field && c.value != null ? `= ${c.value}` : ''].filter(Boolean).join(' ')).join('; ').slice(0, 200);
  }

  function view(s) {
    const p = db().patients[s.patientId];
    // An approved visit keeps the flags it was approved with (the record now includes its medicines).
    const flags = s.status === 'approved' && s.flagsAtApproval ? s.flagsAtApproval : checkSafety(s.draft, p);
    const lang = p.language || 'en';
    return {
      // While amending, the draft on screen is not the confirmed one (print / PDF still serve the last version).
      id: s.id, patientId: s.patientId, status: s.status, startedAt: s.startedAt, approvedAt: s.approvedAt || null, confirmedAt: s.amending ? null : s.confirmedAt || null,
      patientLanguage: p.language || 'en', languageSource: s.langLocked ? 'set by voice' : s.langDetected ? 'detected' : 'record',
      consent: s.consent, doctorOnly: s.consent?.answer === 'no',
      consentPrompt: { text: CONSENT_QUESTION[lang], lang, speechLang: SPEECH_LANG[lang], giver: consentGiver(p) },
      transcript: s.transcript, draft: s.draft, flags, canApprove: canApprove(flags),
      pharmacy: s.confirmedAt ? shopFor(s) : null, // the shop the patient named, with its wa.me link
      missing: Object.fromEntries(s.draft.medicines.map((m) => [m.id, missingFields(m)])),
      emergency: s.emergency || [],
      watch: s.watch || [],
      suggestions: (s.suggestions || []).filter((x) => x.status === 'pending' && s.draft.medicines.some((m) => m.generic === x.generic)).map(({ id, generic, before, after }) => ({ id, generic, before, after })),
      canUndo: s.status !== 'approved' && (s.auto ? (s.ops || []).some((o) => !o.undone && o.kind !== 'base') : s.history.length > 0),
      auto: Boolean(s.auto),
      changed: s.lastChanged || [],
      // A mention the doctor has since prescribed (by voice or tap) needs no question any more.
      drugMentions: (s.drugMentions || []).filter((d) => d.status === 'pending' && !s.draft.medicines.some((m) => m.generic === d.generic)),
      labelPass: s.labelPass || null,
      versions: (s.versions || []).map(({ v, at, reason, changes }) => ({ v, at, reason, changes })),
      amending: s.amending || null,
    };
  }

  /** Danger signs (fixed word list, checked before any AI): a red alert for the doctor, 108 for the patient. */
  function recordEmergency(s, p, text, source) {
    const all = findDangerSigns(text, { includeAmber: true });
    // On-effort symptoms: a quiet amber note for the doctor, no 108 message, no chime.
    for (const a of all.filter((x) => x.level === 'amber')) {
      s.watch ||= [];
      if (!s.watch.some((w) => w.code === a.code)) s.watch.push({ ...a, text: String(text).slice(0, 300), source, at: new Date().toISOString() });
    }
    const signs = all.filter((x) => x.level === 'red');
    if (!signs.length) return null;
    s.emergency ||= [];
    const fresh = [];
    for (const sign of signs) {
      if (s.emergency.some((e) => e.code === sign.code)) continue;
      const e = { ...sign, text: String(text).slice(0, 300), source, at: new Date().toISOString() };
      s.emergency.push(e);
      fresh.push(e);
    }
    store.logAccess('danger sign', p.id, signs.map((x) => x.en).join(', '));
    return { signs, fresh };
  }

  // ---- automatic speakers: the draft is rebuilt from the conversation's ops (see conversation.js) ----
  function ensureOps(s) {
    if (!s.ops) {
      s.ops = [];
      // Switched on part-way through a visit: keep what is already in the draft.
      if (s.transcript.some((l) => l.effects)) s.ops.push({ kind: 'base', draft: structuredClone(s.draft) });
    }
    return s.ops;
  }
  function rebuild(s, p) {
    const before = s.draft;
    s.draft = rebuildDraft(ensureOps(s), p, ctxFor(p));
    s.lastChanged = changedKeys(before, s.draft);
    rememberFlags(s, checkSafety(s.draft, p));
    return s.lastChanged;
  }
  /**
   * Safety alerts are never spoken in front of the patient: each new red / blocking flag is returned
   * once per visit as a quiet on-screen alert for the doctor (the client plays a soft chime; it reads
   * the alert aloud only if the doctor turned on "Read safety alerts aloud" in Settings).
   */
  const alertOf = (f) => ({ id: f.id, medId: f.medId ?? null, code: f.code, severity: f.severity, message: f.message, source: f.source || null, rule: f.rule || null, spoken: f.spoken || null });
  function freshAlerts(s, p, flags = checkSafety(s.draft, p)) {
    const seen = new Set(s.alertedFlags || s.spokenFlags || []);
    const out = [];
    for (const f of flags) {
      // Only RED pops up. Fill-in (yellow) and checks (amber) stay quietly by the medicine.
      if (f.overridden || f.severity !== 'red' || seen.has(f.id)) continue;
      seen.add(f.id);
      out.push(alertOf(f));
    }
    s.alertedFlags = [...seen];
    return out;
  }
  /** The effect of one doctor line, worked out once (understanding may call the AI) and kept as an op. */
  async function doctorOp(s, p, line) {
    const u = await understandDoctorLine(line.text, s.draft, ctxFor(p));
    const acts = u.actions.filter((a) => a.type !== 'command' && a.type !== 'note');
    return { op: acts.length ? { kind: 'actions', lineId: line.id, actions: portableActions(acts, s.draft), mode: s.draft.medicines.length ? 'edit' : 'dictation' } : null, u };
  }

  function getSession(req, res) {
    const s = db().sessions[req.params.id];
    if (!s) {
      res.status(404).json({ error: 'visit not found' });
      return null;
    }
    return s;
  }

  // Open (or resume) today's visit for a patient. Also marks them "in consultation".
  r.post('/visits/open/:patientId', (req, res) => {
    const p = db().patients[req.params.patientId];
    if (!p) return res.status(404).json({ error: 'patient not found' });
    const fresh = Boolean(req.body?.fresh);
    const sample = Boolean(req.body?.sample); // opened by a ▶ sample visit
    let s = Object.values(db().sessions).find((x) => x.patientId === p.id && x.status !== 'approved');
    // A sample visit is a show, not the patient's visit: opening the patient yourself never resumes it.
    if (s && !sample && s.sample && !fresh) {
      if (store.dropUnfinished(s, 'new visit')) delete db().sessions[s.id];
      s = null;
    }
    if (s && fresh) {
      // Sample playback starts from a clean visit; a confirmed one being amended is kept (amendment dropped).
      if (store.dropUnfinished(s, 'new visit')) delete db().sessions[s.id];
      s = null;
    }
    // A patient seen today (Done in the queue) opens today's confirmed prescription, so the clinic can
    // reprint, resend or amend it. A second visit the same day is asked for with { newVisit: true }.
    if (!s && !fresh && !req.body?.newVisit) {
      s = Object.values(db().sessions).filter((x) => x.patientId === p.id && x.status === 'approved' && !x.sample && todayISO(new Date(x.approvedAt || x.startedAt)) === todayISO())
        .sort((a, b) => String(b.approvedAt).localeCompare(String(a.approvedAt)))[0] || null;
    }
    store.write(s ? 'resume visit' : 'open visit', p.id, (d) => {
      if (!s) {
        s = { id: randomUUID(), patientId: p.id, status: 'active', startedAt: new Date().toISOString(), consent: null, transcript: [], draft: emptyDraft(p), history: [], ...(sample ? { sample: true } : {}) };
        d.sessions[s.id] = s;
      }
      if (d.queue.current && d.queue.current !== p.id && d.queue.status[d.queue.current] === 'in_consultation') d.queue.status[d.queue.current] = 'waiting';
      if (!d.queue.order.includes(p.id)) {
        d.queue.order.push(p.id);
        d.queue.tokens[p.id] = d.queue.nextToken++;
      }
      // "Done" only counts for a real confirmed visit: after a sample the patient is seen fresh.
      if (d.queue.status[p.id] !== 'done' || (s.status !== 'approved' && !sample)) d.queue.status[p.id] = 'in_consultation';
      d.queue.current = p.id;
    });
    res.json({ visit: view(s), patient: p, card: buildHealthCard(p) });
  });

  r.get('/visits/:id', (req, res) => {
    const s = getSession(req, res);
    if (s) res.json({ visit: view(s) });
  });

  // Spoken (or tapped) consent. For a child the consenting family member answers.
  r.post('/visits/:id/consent', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const p = db().patients[s.patientId];
    const { text = null, source = 'tap' } = req.body || {};
    // A question in reply ("recording to nahi hogi na?") is never read as yes or no: the doctor answers it in person.
    if (!req.body?.answer && text && isPrivacyQuestion(text)) return res.status(422).json({ error: 'The patient asked a question', heard: text, question: true });
    const answer = req.body?.answer || (text ? parseConsentReply(text) : null);
    if (answer !== 'yes' && answer !== 'no') return res.status(422).json({ error: 'Could not tell yes or no', heard: text });
    // The first answer tells us the patient's language (unless it was set by voice).
    let languageChanged = null;
    if (text && !s.langLocked) {
      const lang = detectLanguageConfident(text);
      if (lang && lang !== p.language) {
        languageChanged = { from: p.language, to: lang };
        p.language = lang;
        s.langDetected = true;
      }
    }
    const entry = { timestamp: new Date().toISOString(), answer, language: p.language || 'en', transcript: text, source, by: consentGiver(p) };
    store.write('record consent', p.id, () => {
      s.consent = entry;
      (p.consents ||= []).push(entry);
    }, answer);
    const lang = p.language || 'en';
    res.json({ visit: view(s), languageChanged, say: { text: CONSENT_RESULT[answer][lang], speechLang: SPEECH_LANG[lang] } });
  });

  // One utterance from the doctor or the patient (spoken or typed).
  r.post('/visits/:id/utterance', async (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const t0 = performance.now();
    const p = db().patients[s.patientId];
    const { speaker: said = 'doctor', text = '', mode = 'dictation', source = 'typed', focusMedId = null } = req.body || {};
    // 'auto': nobody pressed Doctor / Patient; the line is labelled from what was said.
    let speaker = ['doctor', 'patient', 'auto'].includes(said) ? said : 'doctor';
    if (typeof text !== 'string' || !text.replace(/[\u200b-\u200f\u2060\ufeff]/g, '').trim() || text.length > 4000) return res.status(400).json({ error: 'text must be a non-empty string under 4000 characters' });
    // "Jawab: khaane ke baad" / "Answer: yes": the doctor answers the patient's oldest open question.
    const jawab = speaker !== 'patient' ? /^\s*(?:jawab|jawaab|javab|answer|uttar|उत्तर|जवाब|जबाब)(?:\s+(?:do|dena|de|is|hai))?\s*[:,\-–]?\s*(.+)$/iu.exec(text) : null;
    const openQ = jawab ? (s.questions || []).find((q) => q.status === 'pending' && (!req.body?.questionId || q.id === req.body.questionId)) : null;
    if (jawab && openQ) {
      const out = answerByDoctor(s, db().patients[s.patientId], openQ, jawab[1], source);
      return res.json({ visit: view(s), line: null, changes: out.changes, commands: [], readback: null, answeredQuestion: out.question, patientSay: out.say, card: buildHealthCard(db().patients[s.patientId]), timings: { parseMs: Math.round(performance.now() - t0) } });
    }
    if (speaker !== 'patient' && RE_UNDO.test(text)) {
      const out = undoLast(s, db().patients[s.patientId], source === 'typed' ? 'typed' : 'voice');
      if (!out.ok) return res.status(out.status).json({ error: out.say, readback: { text: out.say } });
      return res.json({ visit: view(s), line: null, changes: [{ kind: 'undo', text: out.say }], commands: [], readback: { text: out.say }, undone: true, timings: { parseMs: Math.round(performance.now() - t0) } });
    }
    if (s.status === 'approved' && speaker !== 'patient') {
      // Approved: only commands ("print karo", "bhejo", "agla patient") are allowed, no edits.
      const acts = parseDoctor(text, ctxFor(p));
      // Automatic speakers: the conversation goes on after confirmation; anything that is not a command is ignored.
      if (speaker === 'auto' && (!acts.length || acts.some((a) => a.type !== 'command') || isBareAck(text))) return res.json({ visit: view(s), line: null, changes: [], commands: [], readback: null, ignored: true, timings: { parseMs: 0 } });
      // A certificate or referral is its own paper: it can be added after the prescription is approved,
      // without amending the prescription itself.
      const docActs = acts.filter((a) => a.type === 'document');
      if (docActs.length && acts.every((a) => a.type === 'document' || a.type === 'command')) {
        const docs = applyActions(s.draft, docActs, { ...ctxFor(p), mode: 'dictation' }).draft.documents || [];
        setDocsAfterApproval(s, docs, text, source);
        store.logAccess('document after approval', p.id, docActs.map((a) => a.kind).join(','));
        store.save();
        return res.json({ visit: view(s), line: s.transcript.at(-1), changes: docActs.map((a) => ({ kind: 'document', document: { kind: a.kind, days: a.days ?? null } })), commands: acts.filter((a) => a.type === 'command'), readback: null, timings: { parseMs: 0 } });
      }
      if (!acts.length || acts.some((a) => a.type !== 'command')) return res.status(409).json({ error: 'This prescription is already confirmed. Say "agla patient" for the next patient.' });
      const extra = runOutputCommands(s, acts);
      store.logAccess('doctor command', p.id, acts.map((a) => a.name).join(','));
      store.save();
      return res.json({ visit: view(s), line: null, changes: [], commands: acts, readback: null, sequence: null, ...extra, timings: { parseMs: 0 } });
    }
    if (s.status === 'approved') return res.status(409).json({ error: 'This prescription is already approved. Say "agla patient" for the next patient.' });
    if (speaker === 'patient' && s.consent?.answer !== 'yes') {
      return res.status(403).json({ error: s.consent?.answer === 'no' ? 'Patient declined recording: doctor-only dictation.' : 'Ask for consent before recording the patient.' });
    }

    let autoLabel = null;
    if (speaker === 'auto') {
      s.auto = true;
      ensureOps(s);
      if (s.consent?.answer !== 'yes') speaker = 'doctor'; // no consent: doctor-only dictation
      else {
        const previous = [...s.transcript].reverse().find((l) => !l.undo && l.source !== 'manual')?.speaker || null;
        autoLabel = classifySpeaker(text, { rulesActions: parseDoctor(text, ctxFor(p)), previous, patientName: p.name });
        speaker = autoLabel.speaker;
      }
    }
    const line = { id: randomUUID(), speaker, text: text.trim(), source, at: new Date().toISOString() };
    if (s.auto) Object.assign(line, { speakerAuto: Boolean(autoLabel), speakerUncertain: autoLabel ? !autoLabel.confident : false, speakerWhy: autoLabel?.why || null });
    // "Theek hai", "haan", "ok": patients say these all the time. With automatic speakers they are
    // kept in the transcript but never act (approve with the button, or "prescription theek hai").
    if (autoLabel && isBareAck(line.text)) {
      line.effects = false;
      s.transcript.push(line);
      store.save();
      return res.json({ visit: view(s), line, changes: [], commands: [], readback: null, timings: { parseMs: Math.round(performance.now() - t0) } });
    }
    const spoken = ['openai', 'browser', 'voice'].includes(source);

    // "Marathi / Hindi / English mein bolo": sets the patient's language for this visit (overrides detection).
    const langCmd = matchLanguageCommand(line.text);
    if (langCmd) {
      p.language = langCmd;
      s.langLocked = true;
      s.transcript.push({ ...line, effects: false });
      store.logAccess('set patient language', p.id, langCmd);
      store.save();
      const said = { mr: 'ठीक आहे, मराठीत बोलू.', hi: 'ठीक है, हिंदी में बात करेंगे।', en: 'Okay, we will use English.' }[langCmd];
      return res.json({ visit: view(s), line, changes: [{ kind: 'language', lang: langCmd }], commands: [], readback: { text: said, lang: langCmd }, languageChanged: { to: langCmd, by: 'voice' }, timings: { parseMs: 0 } });
    }

    // "Patient pregnant hai" / "7 mahine ki pregnancy": recorded on the health card; safety re-checks.
    // A question ("Any chance you're pregnant?") records nothing; the answer does. The patient's own
    // "Not pregnant" / "main pregnant hoon" counts too.
    const asksPreg = /[?？]/.test(line.text) || /\b(?:any chance|kya aap|aahat ka|ahat ka)\b/iu.test(line.text);
    const preg = !asksPreg ? parsePregnancy(line.text) : null;
    if (preg && (p.sex === 'F' || p.sex == null)) {
      p.pregnancy = { ...preg, source: 'voice', at: new Date().toISOString() };
      line.effects = true;
      s.transcript.push(line);
      const flagsNow = checkSafety(s.draft, p);
      rememberFlags(s, flagsNow);
      const alerts = freshAlerts(s, p, flagsNow);
      store.logAccess('pregnancy status', p.id, preg.status);
      store.save();
      // The doctor hears a short note (not in conversation mode); any new alert is only shown.
      const said = preg.status === 'pregnant' ? `Pregnancy noted${preg.trimester ? `, trimester ${preg.trimester}` : ''}.` : 'Not pregnant, noted.';
      return res.json({ visit: view(s), line, changes: [{ kind: 'pregnancy', ...preg }], commands: [], readback: s.auto ? null : { text: said }, alerts, card: buildHealthCard(p), timings: { parseMs: 0 } });
    }

    // "Isko sulfa se allergy hai" (doctor) or "mujhe penicillin se allergy hai" (patient): saved to the record,
    // and safety re-checks the draft at once. Adding an allergy only makes the checks stricter.
    const allergy = parseAllergy(line.text);
    if (allergy) {
      const added = addAllergy(p, { ...allergy, source: 'voice' });
      line.effects = true;
      s.transcript.push(line);
      const flagsNow = checkSafety(s.draft, p);
      rememberFlags(s, flagsNow);
      const alerts = freshAlerts(s, p, flagsNow);
      store.logAccess('allergy added', p.id, allergy.name);
      store.save();
      const said = added ? `${allergy.name} allergy noted.` : `${allergy.name} allergy is already on the record.`;
      return res.json({ visit: view(s), line, changes: [{ kind: 'allergy', ...allergy, added }], commands: [], readback: s.auto ? null : { text: said }, alerts, card: buildHealthCard(p), timings: { parseMs: 0 } });
    }

    // Answer to "Khaane se pehle ya baad?" during the readback.
    if (speaker === 'doctor' && req.body?.expect === 'food' && focusMedId) {
      const food = parseFoodAnswer(line.text);
      const med = s.draft.medicines.find((m) => m.id === focusMedId);
      if (food && med) {
        s.history.push({ lineId: line.id, draftBefore: s.draft });
        const acts = [{ type: 'set_med', medId: med.id, med: { food } }];
        const r2 = applyActions(s.draft, acts, { ...ctxFor(p), mode: 'edit' });
        if (s.auto) {
          s.ops.push({ kind: 'actions', lineId: line.id, actions: portableActions(acts, s.draft) });
          rebuild(s, p);
        } else s.draft = r2.draft;
        line.effects = true;
        s.transcript.push(line);
        store.save();
        const words = { After: 'khaane ke baad', Before: 'khaane se pehle', Any: 'kabhi bhi' }[food];
        return res.json({ visit: view(s), line, changes: r2.changes, commands: [], readback: { text: `Theek hai, ${words}.` }, timings: { parseMs: 0 } });
      }
    }
    let changes = [];
    let commands = [];
    let readback = null;
    let sequence = null;
    const extra = {};

    if (speaker === 'patient') {
      // First thing the patient says tells us their language (unless set by voice).
      if (!s.langLocked && !s.langDetected) {
        const lang = detectLanguageConfident(line.text);
        if (lang) {
          if (lang !== p.language) extra.languageChanged = { from: p.language, to: lang, by: 'detected' };
          p.language = lang;
          s.langDetected = true;
        }
      }
      const danger = recordEmergency(s, p, line.text, 'consultation');
      if (danger) extra.emergency = { signs: danger.signs, fresh: danger.fresh, patientSay: { text: EMERGENCY_TEXT[p.language || 'en'], lang: p.language || 'en' } };
      if (isQuestion(line.text)) {
        // A question, not a complaint: it goes straight to the doctor's screen with an English gist.
        extra.question = recordQuestion(s, p, line.text, { source, prefer: p.language });
        line.question = extra.question.id;
        line.effects = false;
        s.transcript.push(line);
        store.save();
        return res.json({ visit: view(s), line, changes: [], commands: [], readback: null, question: extra.question, ...(extra.emergency ? { emergency: extra.emergency } : {}), ...(extra.languageChanged ? { languageChanged: extra.languageChanged } : {}), timings: { parseMs: Math.round(performance.now() - t0) } });
      }
      const complaint = s.auto ? patientComplaint(line.text) : parsePatient(line.text);
      if (s.auto) {
        // Only something that sounds like a complaint goes into the draft ("achha, samajh gaya" does not).
        if (complaint.symptoms.length || complaint.duration) {
          s.ops.push({ ...patientOp(line), complaint });
          rebuild(s, p);
          changes = [{ kind: 'complaint', text: complaint.summaryEn || complaint.original }];
        }
        // A patient line never adds a medicine: drugs they mention are a question for the doctor.
        const known = new Set([...s.draft.medicines.map((m) => m.generic), ...(s.drugMentions || []).map((d) => d.generic)]);
        const mentions = (autoLabel?.drugs || []).filter((g) => !known.has(g)).map((generic) => ({ id: randomUUID(), lineId: line.id, generic, status: 'pending', at: line.at }));
        if (mentions.length) {
          (s.drugMentions ||= []).push(...mentions);
          extra.drugMentions = mentions;
        }
        extra.alerts = freshAlerts(s, p);
      } else {
        s.history.push({ lineId: line.id, draftBefore: s.draft });
        s.draft = addComplaint(s.draft, complaint);
        changes = [{ kind: 'complaint', text: complaint.summaryEn || complaint.original }];
      }
      extra.complaint = complaint;
    } else {
      const before = checkSafety(s.draft, p);
      const draftIn = focusMedId && s.draft.medicines.some((m) => m.id === focusMedId) ? { ...s.draft, focusMedId } : s.draft;
      // OpenAI understanding for medicines when the key is set (validated), rules otherwise / as fallback.
      const u = await understandDoctorLine(line.text, draftIn, ctxFor(p), { rulesOnly: req.body?.rulesOnly === true });
      // Suggest, don't edit: an AI change to a medicine already prescribed (that the literal reading does not make) waits for a tap.
      {
        const modeNow = s.auto ? (draftIn.medicines.length ? 'edit' : 'dictation') : mode === 'edit' ? 'edit' : 'dictation';
        const split = splitAiEdits(u, draftIn, parseDoctor(line.text, ctxFor(p)), (d, acts) => applyActions(d, acts, { ...ctxFor(p), mode: modeNow }).draft);
        if (split.suggestions.length) {
          u.actions = split.actions;
          const fresh = split.suggestions.map((x) => ({ ...x, id: randomUUID(), lineId: line.id, status: 'pending', at: new Date().toISOString() }));
          s.suggestions = [...(s.suggestions || []).filter((x) => !(x.status === 'pending' && fresh.some((f) => f.generic === x.generic))), ...fresh];
          extra.suggestions = fresh;
        }
      }
      // A conversation is full of questions and chatter: with automatic speakers, what is not
      // understood stays in the transcript instead of piling up as "not understood" notes.
      if (s.auto) u.actions = u.actions.filter((a) => a.type !== 'note');
      extra.understanding = { engine: u.understanding, ms: u.llmMs, fallback: u.fallback, reason: u.reason || null, dropped: u.dropped, model: u.model || null };
      line.understanding = u.understanding;
      if (u.understanding === 'openai' || u.fallback) console.log(`[understanding] ${u.understanding}${u.reason ? ` [${u.reason}]` : ''}${u.llmMs != null ? ` ${u.llmMs} ms` : ''}${u.fallback ? ` (${u.fallback === 'clean line' ? 'clean line, no GPT' : /no medicines/.test(u.fallback) ? u.fallback : `fallback: ${u.fallback}`})` : ''}${u.dropped?.length ? ` dropped: ${u.dropped.join('; ')}` : ''}`);
      // A spoken line we did not really hear: ask again, change nothing.
      const unsure = spoken ? lowConfidence(line.text, u.actions, { confidence: req.body?.confidence ?? null }) : null;
      if (unsure) {
        line.lowConfidence = unsure;
        line.effects = false;
        s.transcript.push(line);
        store.logAccess('doctor line (not heard)', p.id, unsure);
        store.save();
        return res.json({ visit: view(s), line, changes: [], commands: [], readback: s.auto ? null : { text: 'Phir se boliye.' }, lowConfidence: unsure, understanding: extra.understanding, timings: { parseMs: Math.round(performance.now() - t0) } });
      }
      // Clinical content only (GP: "it notes everything"): a line not understood stays in the transcript,
      // it is not copied onto the prescription as a note. (After the "didn't hear you" check, which uses them.)
      u.actions = u.actions.filter((a) => a.type !== 'note');
      // With automatic speakers the server decides: a medicine already in the draft is updated, not repeated.
      const effMode = s.auto ? (draftIn.medicines.length ? 'edit' : 'dictation') : mode === 'edit' ? 'edit' : 'dictation';
      const result = applyActions(draftIn, u.actions, { ...ctxFor(p), mode: effMode });
      changes = result.changes;
      commands = result.commands;
      if (changes.length && s.auto) {
        // Kept as an op; the draft is rebuilt so the doctor's hand edits stay on top.
        const focusGeneric = draftIn.focusMedId ? draftIn.medicines.find((m) => m.id === draftIn.focusMedId)?.generic || null : null;
        s.ops.push({ kind: 'actions', lineId: line.id, actions: portableActions(u.actions, draftIn), focusGeneric, mode: effMode });
        rebuild(s, p);
        // The doctor's hand edits stay on top: report only what really changed, and say what was kept.
        const kept = [];
        changes = changes.map((c) => {
          if (c.kind !== 'updated' || !Array.isArray(c.fields)) return c;
          const was = draftIn.medicines.find((m) => m.id === c.medId);
          const now = was && s.draft.medicines.find((m) => m.generic === was.generic);
          if (!now) return c;
          const fields = c.fields.filter((f) => JSON.stringify(now[f] ?? null) !== JSON.stringify(was[f] ?? null));
          kept.push(...c.fields.filter((f) => !fields.includes(f)).map((f) => `${was.generic} ${f}`));
          return fields.length ? { ...c, fields } : null;
        }).filter(Boolean);
        if (kept.length) extra.keptHandEdits = kept;
      } else if (changes.length) {
        s.history.push({ lineId: line.id, draftBefore: s.draft });
        s.draft = result.draft;
      }
      // "Patient ko teen din se bukhar hai": the doctor dictating the complaint goes into Complaints.
      if (isAboutPatient(line.text)) {
        const complaint = patientComplaint(line.text);
        if (complaint.symptoms?.length) {
          if (s.auto) {
            s.ops.push({ ...patientOp(line), complaint });
            rebuild(s, p);
          } else {
            if (!changes.length) s.history.push({ lineId: line.id, draftBefore: s.draft });
            s.draft = addComplaint(s.draft, complaint);
          }
          changes = [...changes, { kind: 'complaint', text: complaint.summaryEn || complaint.symptoms.join(', ') }];
        }
      }
      const after = checkSafety(s.draft, p);
      rememberFlags(s, after);
      void before;
      // Safety alerts are shown (and chimed), never part of the spoken readback.
      extra.alerts = freshAlerts(s, p, after);
      // A conversation is not read back line by line; the Doctor / Patient toggle reads back the change only.
      readback = s.auto ? null : changeReadback(changes, s.draft);

      for (const c of commands) {
        if (c.name === 'build_draft' || c.name === 'repeat_readback' || c.name === 'read_back') sequence = fullReadback(s.draft, after);
        if (c.name === 'move_to_patient') extra.moved = moveLastToPatient(s, line.id);
        if (c.name === 'patient_summary') {
          const who = Object.values(db().patients).find((x) => x.name.toLowerCase().startsWith(String(c.patientName).toLowerCase()) || x.name.includes(c.patientName));
          if (who) {
            store.logAccess('read summary aloud', who.id);
            extra.summary = { patientId: who.id, text: cardSummary(buildHealthCard(who)) };
          } else extra.summary = { patientId: null, text: `${c.patientName} naam ka patient nahi mila.` };
        }
        // "Theek hai", "print karo", "bhejo", "PDF": open the confirmation card first. Nothing is approved,
        // printed, downloaded or sent until the doctor confirms the card.
        if (['approve', 'print', 'send', 'download_pdf'].includes(c.name)) Object.assign(extra, runOutputCommands(s, [c]));
        if (c.name === 'day_summary') extra.daySummary = daySummaryPayload();
      }
    }
    if (s.history.length > MAX_HISTORY) s.history.splice(0, s.history.length - MAX_HISTORY);
    line.effects = changes.length > 0;
    s.transcript.push(line);
    store.logAccess(speaker === 'patient' ? 'patient line' : 'doctor line', p.id, source);
    if (changes.length && speaker === 'doctor') store.logAccess(`draft changed (${spoken ? 'voice' : source})${s.amending ? ' · amendment' : ''}`, p.id, changeSummary(changes));
    store.save();
    res.json({ visit: view(s), line, changes, commands, readback, sequence, ...extra, timings: { parseMs: Math.round(performance.now() - t0) } });
  });

  r.post('/patients/:id/pregnancy', (req, res) => {
    const p = db().patients[req.params.id];
    if (!p) return res.status(404).json({ error: 'patient not found' });
    const status = ['pregnant', 'not pregnant', 'unknown'].includes(req.body?.status) ? req.body.status : null;
    if (!status) return res.status(400).json({ error: 'status must be pregnant, not pregnant or unknown' });
    const trimester = status === 'pregnant' && [1, 2, 3].includes(Number(req.body?.trimester)) ? Number(req.body.trimester) : null;
    p.pregnancy = status === 'unknown' ? null : { status, trimester, source: 'tap', at: new Date().toISOString() };
    store.logAccess('pregnancy status', p.id, status);
    store.save();
    const s = Object.values(db().sessions).find((x) => x.patientId === p.id && x.status !== 'approved');
    res.json({ card: buildHealthCard(p), visit: s ? view(s) : null });
  });

  // ---- lab report photo: OpenAI reads values; the doctor checks them before they are saved ----
  r.post('/visits/:id/lab-photo', express.raw({ type: ['image/*'], limit: '12mb' }), async (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    if (providerStatus().keys.OPENAI_API_KEY !== 'set') return res.status(503).json({ error: 'OpenAI key not set: reading report photos needs the key. You can type the values instead.' });
    if (!Buffer.isBuffer(req.body) || req.body.length < 1000) return res.status(400).json({ error: 'No image received.' });
    if (!allow('llm')) return res.status(429).json({ error: new DailyLimitError('llm').message });
    try {
      count('llm');
      // The photo is only held in memory for this request and is never stored.
      const out = await extractLabValues(req.body, String(req.headers['content-type'] || 'image/jpeg').split(';')[0]);
      const { values, rejected } = validateLabValues(out.data);
      store.logAccess('lab report photo read', s.patientId, `${values.length} values`);
      store.save();
      res.json({ isLabReport: out.data.is_lab_report, reportDate: out.data.report_date, values, rejected, ms: out.ms, model: out.model, note: 'from report photo, check values' });
    } catch (e) {
      res.status(e.status && e.status >= 400 && e.status < 600 ? e.status : 502).json({ error: e.message });
    }
  });

  // Doctor confirmed (some of) the values: they go into today's vitals, marked with their source.
  r.post('/visits/:id/lab-values', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    if (s.status === 'approved') return res.status(409).json({ error: 'This prescription is already confirmed.' });
    const { values } = validateLabValues({ values: (req.body?.values || []).map((v) => ({ field: v.field, value: String(v.value), unit: v.unit || null, printed_as: v.printedAs || v.field })) });
    if (!values.length) return res.status(400).json({ error: 'No valid values to save.' });
    s.history.push({ lineId: null, draftBefore: s.draft });
    const d = structuredClone(s.draft);
    for (const v of values) d.vitals[v.field] = v.value;
    d.vitalsSource = { ...(d.vitalsSource || {}), ...Object.fromEntries(values.map((v) => [v.field, 'report photo (checked by doctor)'])) };
    s.draft = d;
    if (s.auto) ensureOps(s).push({ kind: 'manual', lineId: null, edit: { op: 'vitals_merge', values: Object.fromEntries(values.map((v) => [v.field, v.value])), sources: Object.fromEntries(values.map((v) => [v.field, 'report photo (checked by doctor)'])) } });
    s.transcript.push({ id: randomUUID(), speaker: 'doctor', text: `✎ from report photo (checked): ${values.map((v) => `${LAB_LABEL[v.field]} ${v.value}${v.unit && v.field !== 'bp' ? ` ${v.unit}` : ''}`).join(', ')}`, source: 'manual', at: new Date().toISOString(), effects: true });
    s.history[s.history.length - 1].lineId = s.transcript.at(-1).id;
    const p = db().patients[s.patientId];
    rememberFlags(s, checkSafety(s.draft, p));
    store.logAccess('lab values confirmed', p.id, values.map((v) => v.field).join(','));
    store.save();
    res.json({ visit: view(s), saved: values });
  });

  // ---- the doctor's own vocabulary (Settings): spellings / brands mapped to a generic ----
  r.get('/vocabulary', (_req, res) => res.json({ items: db().vocabulary || [] }));
  r.post('/vocabulary', (req, res) => {
    const term = String(req.body?.term || '').trim().slice(0, 60);
    const own = req.body?.own === true;
    const drug = own ? { generic: term } : getDrug(String(req.body?.generic || ''));
    if (!term || !/[\p{L}]/u.test(term)) return res.status(400).json({ error: 'Enter the word as you say it.' });
    if (own && getDrug(term)) return res.status(409).json({ error: `${term} is already a known medicine.` });
    if (!drug) return res.status(400).json({ error: 'Pick the medicine it means from the drug list (so safety checks still apply).' });
    const items = (db().vocabulary ||= []);
    if (items.some((v) => v.term.toLowerCase() === term.toLowerCase())) return res.status(409).json({ error: 'Already in your vocabulary.' });
    items.push(own ? { term, own: true, added: new Date().toISOString() } : { term, generic: drug.generic, brand: Boolean(req.body?.brand), added: new Date().toISOString() });
    setCustomVocabulary(items);
    store.logAccess('vocabulary add', null, `${term} = ${drug.generic}`);
    store.save();
    res.status(201).json({ items });
  });
  r.delete('/vocabulary/:term', (req, res) => {
    db().vocabulary = (db().vocabulary || []).filter((v) => v.term.toLowerCase() !== String(req.params.term).toLowerCase());
    setCustomVocabulary(db().vocabulary);
    store.logAccess('vocabulary remove', null, req.params.term);
    store.save();
    res.json({ items: db().vocabulary });
  });

  // ---- drug list for the medicine-name autocomplete and strength dropdowns ----
  r.get('/drugs', (_req, res) => {
    res.json({
      frequencies: FREQ_OPTIONS,
      drugs: DRUGS.map((d) => ({ generic: d.generic, unit: d.unit, form: d.form, strengths: d.strengths, syrups: d.syrups || [], brands: d.brands || [] })),
    });
  });

  // ---- manual edits (tap / type): same draft as voice; safety re-runs; readback text returned ----
  const VITAL_FIELDS = { bp: /^\d{2,3}\/\d{2,3}$/, tempF: 'num', pulse: 'num', spo2: 'num', fastingSugar: 'num', ppSugar: 'num', randomSugar: 'num', weightKg: 'num' };
  r.post('/visits/:id/edit', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const approvedDocs = s.status === 'approved' && req.body?.op === 'set' && req.body?.field === 'documents';
    if (s.status === 'approved' && !approvedDocs) return res.status(409).json({ error: 'This prescription is already confirmed.' });
    const p = db().patients[s.patientId];
    const { op, medId = null, fields = {}, field, value } = req.body || {};
    let actions = [];
    let label = '';
    const draftNow = s.draft;
    if (op === 'med_update' || op === 'med_add') {
      const existing = op === 'med_update' ? draftNow.medicines.find((m) => m.id === medId) : null;
      if (op === 'med_update' && !existing) return res.status(404).json({ error: 'medicine not found' });
      if (op === 'med_add' && !fields.name) return res.status(400).json({ error: 'Medicine name is required.' });
      const { fields: f, errors } = medFieldsFromForm(fields, existing);
      if (errors.length) return res.status(422).json({ error: errors.join(' ') });
      if (op === 'med_update') {
        actions = [{ type: 'set_med', medId, med: { ...f, ambiguous: f.ambiguous !== undefined ? f.ambiguous : existing.ambiguous } }];
        const LBL = { name: 'medicine', brand: 'brand', strengthValue: 'strength', strengthUnit: 'strength', perMl: 'strength', doseValue: 'dose', doseUnit: 'dose', frequency: 'when', durationDays: 'days', food: 'food', form: 'form' };
        label = `edited ${existing.generic}: ${[...new Set(Object.keys(fields).map((k) => LBL[k] || k))].join(', ')}`;
      } else {
        actions = [{ type: 'add_med', med: { brand: null, form: 'tablet', strength: null, strengthValue: null, strengthUnit: null, perMl: null, dose: null, doseValue: null, doseUnit: null, frequency: null, durationDays: null, food: null, notes: '', source: 'manual', ambiguous: null, ...f } }];
        label = `added ${f.generic}`;
      }
    } else if (op === 'med_remove') {
      const m = draftNow.medicines.find((x) => x.id === medId);
      if (!m) return res.status(404).json({ error: 'medicine not found' });
      actions = [{ type: 'remove_med', medId }];
      label = `removed ${m.generic}`;
    } else if (op !== 'set') {
      return res.status(400).json({ error: 'unknown edit' });
    }

    const draftBefore = s.draft;
    let draft = actions.length ? applyActions(draftNow, actions, { ...ctxFor(p), mode: 'edit' }).draft : structuredClone(draftNow);
    let changes = [];
    if (actions.length) ({ changes } = applyActions(draftNow, actions, { ...ctxFor(p), mode: 'edit' }));
    if (op === 'set') {
      // Text fields: text only (an object was saved as "[object Object]"), and of a sane size (a 200 kB
      // diagnosis froze the PDF and grew the store with every undo copy).
      if (['diagnosis', 'findings', 'tests', 'advice'].includes(field) && value != null && typeof value !== 'string' && !(Array.isArray(value) && value.every((x) => typeof x === 'string'))) {
        return res.status(422).json({ error: `${field} must be text.` });
      }
      const size = Array.isArray(value) ? value.join('\n').length : String(value ?? '').length;
      if (['diagnosis', 'findings', 'tests', 'advice'].includes(field) && size > 2000) return res.status(422).json({ error: `${field} is too long (max 2000 characters).` });
      const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[,;\n]/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 50);
      if (field === 'diagnosis') draft.diagnosis = String(value ?? '').trim() || null;
      else if (field === 'findings') draft.findings = list(value);
      else if (field === 'tests') draft.tests = list(value);
      else if (field === 'advice') draft.advice = list(value).map((t) => ({ text: t, original: null }));
      else if (field === 'followUp') {
        const d = String(value || '');
        if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return res.status(422).json({ error: 'Follow-up must be a date.' });
        // A real calendar day (not 30 Feb), today or later.
        if (d && (Number.isNaN(Date.parse(`${d}T00:00:00Z`)) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d)) return res.status(422).json({ error: 'Follow-up must be a real date.' });
        if (d && d < todayISO()) return res.status(422).json({ error: 'Follow-up cannot be in the past.' });
        draft.followUp = d ? { days: Math.round((new Date(`${d}T00:00:00Z`) - new Date(`${todayISO()}T00:00:00Z`)) / 86400000), date: d, spoken: null } : null;
      } else if (field === 'vitals') {
        const v = {};
        for (const [k, rule] of Object.entries(VITAL_FIELDS)) {
          const x = value?.[k];
          if (x === undefined || x === null || x === '') continue;
          if (rule === 'num') {
            if (!(Number(x) > 0)) return res.status(422).json({ error: `${k} must be a number.` });
            v[k] = Number(x);
          } else if (!rule.test(String(x).trim())) return res.status(422).json({ error: 'BP must look like 120/80.' });
          else v[k] = String(x).trim();
        }
        draft.vitals = v;
      } else if (field === 'documents') {
        // Certificates / referral letters edited by hand: days, the date the leave starts (it may be before
        // today: the patient was ill from the 10th), the reason, the specialty. The examination date itself
        // is always the real visit date.
        if (!Array.isArray(value)) return res.status(422).json({ error: 'documents must be a list' });
        const KINDS = new Set(['medical_certificate', 'fitness_certificate', 'referral', 'lab_order']);
        const today = todayISO();
        const out = [];
        for (const d of value) {
          if (!KINDS.has(d?.kind)) return res.status(422).json({ error: 'Unknown document.' });
          const doc = { ...d };
          if (d.days === '' || d.days == null) doc.days = null;
          else if (!(Number(d.days) >= 1 && Number(d.days) <= 90)) return res.status(422).json({ error: 'Rest days must be between 1 and 90.' });
          else doc.days = Math.round(Number(d.days));
          if (!d.from) delete doc.from;
          else {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(d.from)) return res.status(422).json({ error: 'The start date must be a date.' });
            const diff = Math.round((new Date(`${d.from}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / 86400000);
            if (diff < -90 || diff > 30) return res.status(422).json({ error: 'The start date must be within 90 days before today or 30 days after.' });
          }
          if (d.reason != null) doc.reason = String(d.reason).trim().slice(0, 80) || null;
          if (d.specialty != null) doc.specialty = String(d.specialty).trim().slice(0, 40) || null;
          if (d.illness != null) doc.illness = String(d.illness).trim().slice(0, 80) || null;
          out.push(doc);
        }
        draft.documents = out;
        if (approvedDocs) {
          setDocsAfterApproval(s, out, '✎ edited documents', 'manual');
          store.logAccess('document after approval', p.id, 'edit');
          store.save();
          return res.json({ visit: view(s), changes: [{ kind: 'manual', field: 'documents' }], readback: null, focusMedId: null });
        }
      } else return res.status(400).json({ error: 'unknown field' });
      label = `edited ${{ followUp: 'follow-up' }[field] || field}`;
      changes = [{ kind: field === 'followUp' ? 'follow_up' : 'manual', field, date: draft.followUp?.date ?? null }];
    }
    s.history.push({ lineId: null, draftBefore }); // only once the edit is valid (undo never hits a no-op)
    // Audit trail in the transcript; voice and manual edits share the same draft.
    s.transcript.push({ id: randomUUID(), speaker: 'doctor', text: `✎ ${label}`, source: 'manual', at: new Date().toISOString(), effects: true });
    s.history[s.history.length - 1].lineId = s.transcript.at(-1).id;
    if (s.auto) {
      // Hand edits are replayed after everything said, so no automatic update overwrites them.
      const existing = medId ? draftNow.medicines.find((m) => m.id === medId) : null;
      const edit = op === 'med_update' ? { op, generic: existing.generic, fields }
        : op === 'med_remove' ? { op, generic: existing.generic }
          : op === 'med_add' ? { op, med: actions[0].med }
            : { op: 'set', field, value: draft[field] };
      ensureOps(s).push({ kind: 'manual', lineId: s.transcript.at(-1).id, edit });
      rebuild(s, p);
      if (op === 'med_update' || op === 'med_add') {
        const m = op === 'med_add' ? s.draft.medicines.findLast((x) => x.manual) : s.draft.medicines.findLast((x) => x.generic === (fields.name ? draft.medicines.find((y) => y.id === medId)?.generic : existing.generic));
        if (m) changes = changes.map((c) => (c.medId ? { ...c, medId: m.id } : c));
      }
    } else s.draft = draft;
    const after = checkSafety(s.draft, p);
    rememberFlags(s, after);
    const touched = changes.find((c) => c.medId && c.kind !== 'removed');
    const med = touched && s.draft.medicines.find((m) => m.id === touched.medId);
    store.logAccess('manual edit', p.id, label);
    store.save();
    res.json({ visit: view(s), changes, readback: med ? medicineLine(med) : null, focusMedId: med?.id || null });
  });

  // ---- final confirmation card (before anything is printed, downloaded or sent) ----
  const FOOD_EN = { After: 'after food', Before: 'before food', Any: 'any time' };
  const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const spokenDate = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? `${Number(m[3])} ${MON[Number(m[2]) - 1]}` : null;
  };
  function confirmCard(s) {
    const p = db().patients[s.patientId];
    const d = s.draft;
    const flags = s.status === 'approved' && s.flagsAtApproval ? s.flagsAtApproval : checkSafety(d, p);
    const blocking = flags.filter((f) => f.blocking);
    const n = d.medicines.length;
    const fu = spokenDate(d.followUp?.date);
    // Spoken in the room: never names a warning (they are on screen for the doctor).
    const summary = blocking.length
      ? 'Pehle screen dekhiye.'
      : `${[
        n ? `${n} medicine${n === 1 ? '' : 's'}` : null,
        d.tests.length ? `${d.tests.length} test${d.tests.length === 1 ? '' : 's'}` : null,
        ...d.documents.map((x) => ({ medical_certificate: `medical certificate${x.days ? ` for ${x.days} day${x.days === 1 ? '' : 's'}` : ''}`, fitness_certificate: 'fitness certificate', referral: `referral${x.specialty ? ` to ${x.specialty}` : ''}` })[x.kind]).filter(Boolean),
        fu ? `follow-up ${fu}` : null,
      ].filter(Boolean).join(', ').replace(/^./, (c) => c.toUpperCase()) || 'Nothing yet'}. Confirm?`;
    return {
      patient: { name: p.name, age: p.age, sex: p.sex, phone: p.phone || null },
      allergies: (p.allergies || []).map((a) => `${a.name}${a.reaction ? ` (${a.reaction.toLowerCase()})` : ''}`),
      medicines: d.medicines.map((m) => ({
        id: m.id, name: printName(m), generic: m.generic, brand: m.brand || null, strength: m.strength || null, dose: m.dose || null,
        frequency: m.frequency || null, when: FREQ_HINGLISH[m.frequency] || m.frequency || null, days: m.durationDays ?? null, food: m.food ? FOOD_EN[m.food] : null,
      })),
      tests: d.tests, advice: d.advice.map((a) => a.text || a.original), followUp: d.followUp?.date || null,
      documents: d.documents.map((x) => x.kind),
      overridden: flags.filter((f) => f.overridden).map((f) => ({ message: f.message, reason: f.overrideReason })),
      blocking: blocking.map((f) => ({ severity: f.severity, message: f.message })),
      canConfirm: blocking.length === 0 && n + d.tests.length + d.documents.length > 0,
      alreadyApproved: s.status === 'approved', confirmedAt: s.amending ? null : s.confirmedAt || null,
      summary,
    };
  }

  /** "Theek hai" / "print karo" / "bhejo" / "PDF": card if not confirmed yet, else the action. */
  function runOutputCommands(s, cmds) {
    const extra = {};
    for (const c of cmds) {
      if (c.name === 'day_summary') extra.daySummary = daySummaryPayload();
      if (!['approve', 'print', 'send', 'download_pdf'].includes(c.name)) continue;
      if (!s.confirmedAt || s.amending) {
        // (While amending, the new version is confirmed on the card before anything goes out.)
        extra.confirm = confirmCard(s);
        if (c.name !== 'approve') extra.pendingAction = c.name;
      } else if (c.name !== 'approve') extra.action = c.name;
      else extra.alreadyConfirmed = true;
    }
    return extra;
  }

  r.get('/visits/:id/confirm-card', (req, res) => {
    const s = getSession(req, res);
    if (s) res.json({ card: confirmCard(s) });
  });

  // Doctor answers the card: yes -> approve (if needed) + confirm; no -> back to the draft.
  r.post('/visits/:id/confirm', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const text = String(req.body?.text || '');
    const answer = req.body?.answer || parseYesNo(text) || (/\b(confirm|approve)\b/i.test(text) ? 'yes' : null);
    if (answer === 'no') {
      store.logAccess('confirmation cancelled', s.patientId);
      store.save();
      return res.json({ confirmed: false, cancelled: true, visit: view(s), say: 'Theek hai, draft mein wapas.' });
    }
    if (answer !== 'yes') return res.status(422).json({ error: 'Say “theek hai” to confirm or “nahi” to go back.', heard: text });
    const card = confirmCard(s);
    if (!card.canConfirm) return res.status(409).json({ confirmed: false, card, say: card.blocking.length ? 'Pehle screen dekhiye.' : 'Prescription khaali hai.' });
    let approval = null;
    if (s.status !== 'approved') {
      approval = approve(s);
      if (!approval.ok) return res.status(409).json({ confirmed: false, card: confirmCard(s), say: approval.say });
    }
    s.confirmedAt ||= new Date().toISOString();
    store.logAccess('prescription confirmed', s.patientId);
    store.save();
    res.json({ confirmed: true, visit: view(s), approval, card: confirmCard(s), say: 'Confirm ho gaya. Print, PDF ya WhatsApp?', pdf: { url: `/print/visit/${s.id}/rx.pdf`, filename: pdfFilename(db().patients[s.patientId], todayISO(new Date(s.approvedAt))) } });
  });

  /** Every safety flag raised during the visit (for the day summary: "allergies caught"). */
  function rememberFlags(s, flags) {
    s.flagsRaised ||= [];
    for (const f of flags) {
      if (!s.flagsRaised.some((x) => x.id === f.id)) s.flagsRaised.push({ id: f.id, code: f.code, severity: f.severity });
    }
  }

  /** Undo the last doctor line's effects and re-file it as something the patient said. */
  function moveLastToPatient(s, excludeLineId) {
    const lineIdx = s.transcript.findLastIndex((l) => l.speaker === 'doctor' && l.effects && l.id !== excludeLineId);
    if (lineIdx < 0) return { ok: false, say: 'Koi line nahi mili.' };
    const l = s.transcript[lineIdx];
    const hIdx = s.history.findLastIndex((h) => h.lineId === l.id);
    if (hIdx < 0 || hIdx !== s.history.length - 1) return { ok: false, say: 'Sirf aakhri line badal sakte hain.' };
    s.draft = s.history[hIdx].draftBefore;
    s.history.splice(hIdx, 1);
    l.speaker = 'patient';
    l.movedFromDoctor = true;
    s.draft = addComplaint(s.draft, parsePatient(l.text));
    return { ok: true, lineId: l.id, say: 'Patient ki baat mein daal diya.' };
  }

  r.post('/visits/:id/move-last', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    if (s.status === 'approved') return res.status(409).json({ error: 'This prescription is already confirmed. Amend it to change it.' });
    const moved = moveLastToPatient(s, null);
    store.logAccess('move line to patient', s.patientId);
    store.save();
    res.status(moved.ok ? 200 : 409).json({ visit: view(s), moved });
  });

  r.post('/visits/:id/override', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    if (s.status === 'approved') return res.status(409).json({ error: 'This prescription is already confirmed. Amend it to change it.' });
    const { flagId, reason } = req.body || {};
    if (!flagId || !String(reason || '').trim()) return res.status(400).json({ error: 'flagId and a reason are required' });
    const flag = checkSafety(s.draft, db().patients[s.patientId]).find((f) => f.id === flagId);
    store.write('override safety flag', s.patientId, () => {
      // Remember what was overridden: if the dose changes later, the new flag blocks again.
      s.draft.overrides = { ...s.draft.overrides, [flagId]: { reason: String(reason).trim().slice(0, 500), message: flag?.message || null } };
    }, flagId);
    res.json({ visit: view(s) });
  });

  // AI suggestion chips: "Use" applies the AI's version of that medicine; "Keep mine" dismisses it.
  r.post('/visits/:id/suggestions/:sid', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const p = db().patients[s.patientId];
    const x = (s.suggestions || []).find((y) => y.id === req.params.sid);
    if (!x || x.status !== 'pending') return res.status(404).json({ error: 'That suggestion is no longer open.' });
    if (s.status === 'approved') return res.status(409).json({ error: 'The prescription is already approved.' });
    const accept = req.body?.accept === true;
    const med = s.draft.medicines.find((m) => m.id === x.medId) || [...s.draft.medicines].reverse().find((m) => m.generic === x.generic);
    if (accept && !med) return res.status(409).json({ error: `${x.generic} is not in the prescription any more.` });
    store.write(accept ? 'accept AI suggestion' : 'dismiss AI suggestion', p.id, () => {
      x.status = accept ? 'accepted' : 'dismissed';
      if (!accept) return;
      const act = { ...x.action, medId: med.id };
      if (s.auto) {
        ensureOps(s).push({ kind: 'actions', lineId: x.lineId, actions: portableActions([act], s.draft), mode: 'edit' });
        rebuild(s, p);
      } else {
        s.history.push({ lineId: x.lineId, draftBefore: s.draft });
        s.draft = applyActions(s.draft, [act], { ...ctxFor(p), mode: 'edit' }).draft;
      }
    }, x.generic);
    res.json({ visit: view(s), alerts: freshAlerts(s, p) });
  });

  r.post('/visits/:id/readback', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const p = db().patients[s.patientId];
    res.json({ sequence: fullReadback(s.draft, checkSafety(s.draft, p)) });
  });

  function approve(s) {
    const p = db().patients[s.patientId];
    const flags = checkSafety(s.draft, p);
    if (!canApprove(flags)) {
      const blocking = flags.filter((f) => f.blocking);
      return { ok: false, say: 'Pehle screen dekhiye.', blocking };
    }
    if (s.amending) {
      // A new version (v2, v3...) of a confirmed prescription, with its reason; the record is updated in place.
      const old = s.versions.at(-1).draft;
      const v = s.versions.length + 1;
      const changes = versionChanges(old, s.draft);
      s.versions.push({ v, at: new Date().toISOString(), reason: s.amending.reason, draft: structuredClone(s.draft), changes });
      s.status = 'approved';
      s.flagsAtApproval = flags;
      s.updatedAt = s.versions.at(-1).at;
      rememberFlags(s, flags);
      const visit = db().visits.find((x) => x.id === s.id);
      if (visit) Object.assign(visit, { draft: s.draft, flags, version: v, updatedAt: s.updatedAt });
      reviseVisitInRecord(p, s, old, visit?.date || todayISO());
      store.logAccess(`approve amendment v${v}`, s.patientId, `${s.amending.reason} · ${changes}`);
      store.logAccess('update health card', s.patientId);
      delete s.amending;
      s.history = [];
      return { ok: true, say: `Version ${v} confirm ho gaya.`, version: v, durationMs: new Date(s.approvedAt) - new Date(s.startedAt), card: buildHealthCard(p) };
    }
    if (s.status !== 'approved') {
      s.flagsAtApproval = flags;
      s.status = 'approved';
      s.approvedAt = new Date().toISOString();
      const durationMs = new Date(s.approvedAt) - new Date(s.startedAt);
      rememberFlags(s, flags);
      // Did the patient come back on time for a follow-up that was due? (Then it is no longer pending.)
      const attendance = followUpAttendance(p, todayISO());
      if (attendance.length) {
        (p.followUpHistory ||= []).push(...attendance);
        p.pending = (p.pending || []).filter((x) => !(x.type === 'followup' && attendance.some((a) => a.due === x.due)));
      }
      db().visits.push({ id: s.id, patientId: s.patientId, date: todayISO(), startedAt: s.startedAt, approvedAt: s.approvedAt, durationMs, consent: s.consent, draft: s.draft, flags, flagsRaised: s.flagsRaised, followUpAttendance: attendance });
      db().queue.status[s.patientId] = 'done';
      applyVisitToRecord(p, s, todayISO());
      store.logAccess('approve prescription', s.patientId);
      store.logAccess('update health card', s.patientId);
    }
    return { ok: true, say: 'Prescription approve ho gaya.', durationMs: new Date(s.approvedAt) - new Date(s.startedAt), card: buildHealthCard(p) };
  }

  // ABDM-ready export: FHIR R4 document Bundle of the latest confirmed version (no ABDM integration).
  r.get('/visits/:id/fhir', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    if (!isPublished(s)) return res.status(409).json({ error: 'Confirm the prescription first: only a confirmed prescription is exported.' });
    const p = db().patients[s.patientId];
    const bundle = visitBundle({ session: s, draft: published(s), patient: p, doctor: db().doctor });
    store.logAccess('export visit (FHIR)', p.id, `${bundle.entry.length} resources`);
    store.save();
    if (req.query.download) res.setHeader('Content-Disposition', `attachment; filename="${pdfFilename(p, todayISO(new Date(s.approvedAt))).replace(/\.pdf$/, '')}-fhir.json"`);
    res.type('application/fhir+json').send(JSON.stringify(bundle, null, 2));
  });

  // Amend a confirmed prescription: needs a reason; the patient keeps the last version until the new one is confirmed.
  r.post('/visits/:id/amend', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    if (s.status !== 'approved') return res.status(409).json({ error: s.amending ? 'Already being amended.' : 'Only a confirmed prescription can be amended; edit the draft instead.' });
    if (typeof req.body?.reason !== 'string') return res.status(400).json({ error: 'A reason is required (it is saved with the new version).' });
    const reason = req.body.reason.trim().slice(0, 200);
    if (reason.length < 3) return res.status(400).json({ error: 'A reason is required (it is saved with the new version).' });
    s.versions ||= [{ v: 1, at: s.approvedAt, reason: null, draft: structuredClone(s.draft), changes: null }];
    s.amending = { reason, startedAt: new Date().toISOString(), version: s.versions.length + 1 };
    s.status = 'amending';
    s.history = []; // undo stays within the amendment
    store.logAccess(`amend prescription (v${s.amending.version})`, s.patientId, reason);
    store.save();
    res.json({ visit: view(s), say: `Version ${s.amending.version}: badlaav boliye, phir "theek hai".` });
  });

  r.post('/visits/:id/approve', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    // Same rule as the spoken confirm: nothing to approve, nothing approved.
    if (s.status !== 'approved' && !confirmCard(s).canConfirm) return res.status(409).json({ visit: view(s), approval: { ok: false, say: 'Prescription khaali hai.' } });
    const result = approve(s);
    store.save();
    res.status(result.ok ? 200 : 409).json({ visit: view(s), approval: result });
  });

  // ---- patient explanation (fixed templates) ----
  const LANGS = ['mr', 'hi', 'en'];
  function explanationFor(s, lang) {
    const p = db().patients[s.patientId];
    const L = LANGS.includes(lang) ? lang : p.language || 'en';
    const pub = published(s);
    const ex = buildExplanation(pub, p, L);
    return {
      ...ex,
      patient: { id: p.id, name: p.name, language: p.language || 'en', phone: p.phone || null },
      emergency: s.emergency?.length ? { text: EMERGENCY_TEXT[L], signs: s.emergency.map((e) => e.en) } : null,
      clinic: db().doctor.clinic.name,
      doctor: db().doctor.name,
      approved: isPublished(s),
      version: s.versions?.length > 1 ? { v: s.versions.length, at: s.versions.at(-1).at } : null,
      speechLang: SPEECH_LANG[L],
      aiVoiceNote: PHRASES.aiVoice[L],
      followUp: pub.followUp?.date || null,
      tests: pub.tests,
      confirmed: Boolean(s.confirmedAt),
      pdf: s.confirmedAt ? { url: `/print/visit/${s.id}/rx.pdf`, filename: pdfFilename(p, todayISO(new Date(s.approvedAt))) } : null,
      tts: providerStatus().providers.tts,
    };
  }

  r.get('/visits/:id/explain', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const ex = explanationFor(s, req.query.lang);
    store.logAccess('patient explanation', s.patientId, ex.lang);
    store.save();
    // Warm the voice cache so "Play" starts at once.
    if (ex.tts === 'openai' && published(s).medicines.length) synthesize(ex.fullText, ex.lang).catch(() => {});
    res.json(ex);
  });

  // ---- the patient's own question, answered only from this prescription ----
  // ---- patient questions: patient -> (prescription or doctor) -> patient, in the patient's language ----
  const newQid = () => `q-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const FROM_RX = { mr: 'औषधपत्रातून', hi: 'पर्चे से', hg: 'Parche se', en: 'From your prescription' };
  const ANSWER_HEAD = { mr: 'डॉक्टरांचं उत्तर', hi: 'डॉक्टर का जवाब', hg: 'Doctor ka jawab', en: 'The doctor’s answer' };

  /** Doctor-facing only, with a key: a short English translation, filled in after the reply. */
  function translateLater(entry) {
    if (providerStatus().providers.understanding !== 'openai' || !allow('llm')) return;
    if (/^[\x00-\x7f]+$/.test(entry.text) && entry.en) return; // Roman script with a gist: readable already
    count('llm');
    translateForDoctor(entry.text)
      .then((t) => {
        if (t) {
          entry.enAI = t;
          store.save();
        }
      })
      .catch((e) => console.warn(`[questions] translation for the doctor failed: ${e.message}`));
  }

  /** Record a patient's question. Answered from the approved prescription if possible, else it goes to the doctor. */
  function recordQuestion(s, p, text, { source = 'typed', prefer = null, urgent = false } = {}) {
    const L = answerLang(text, prefer || p.language);
    // Danger signs: the 108 message in the language of the page the patient is reading, if known.
    // (Hinglish typed on a Hindi page stays Hinglish; Roman Marathi on a Marathi page gets Marathi.)
    const E = urgent && ['mr', 'hi', 'en'].includes(prefer) && (L === 'hg' ? 'hi' : L) !== prefer ? prefer : L;
    const out = urgent
      ? { answered: false, intent: 'danger-sign', lang: E, answer: EMERGENCY_TEXT[E] || EMERGENCY_TEXT.en, medIds: [] }
      : isPublished(s) ? answerQuestion(published(s), text, { lang: L }) : { answered: false, intent: 'not-approved', lang: L, answer: ESCALATE[L], medIds: [] };
    const entry = { id: newQid(), at: new Date().toISOString(), text, ...out, source, status: out.answered ? 'answered' : 'pending', en: questionGist(text), duringVisit: s.status !== 'approved' };
    if (!out.answered) {
      // During the visit the draft may already hold the answer: offered to the doctor as a suggestion.
      if (s.status !== 'approved') {
        const sug = answerQuestion(s.draft, text, { lang: 'en' });
        if (sug.medIds?.length) entry.medIds = sug.medIds;
        if (sug.answered) entry.suggested = sug.answer;
      }
      (p.pending ||= []).push({ type: 'question', text: `Patient asked: “${text}”`, date: todayISO(), visitId: s.id, questionId: entry.id });
      translateLater(entry);
    }
    (s.questions ||= []).push(entry);
    store.logAccess(out.answered ? 'patient question answered' : 'patient question sent to doctor', p.id, out.intent);
    return entry;
  }

  /**
   * The doctor answers (voice or text). During the visit an answer may fill a field of an existing
   * medicine (e.g. food), never add or remove one; safety re-runs. The patient then hears and reads
   * the answer in their language (fixed templates, or the doctor's own words).
   */
  function answerByDoctor(s, p, q, text, source = 'typed') {
    const t = String(text || '').trim().slice(0, 500);
    let changes = [];
    if (s.status !== 'approved') {
      const targets = (q.medIds || []).map((id) => s.draft.medicines.find((m) => m.id === id)).filter(Boolean);
      const food = parseFoodAnswer(t);
      let acts = [];
      if (food && targets.length) acts = targets.map((m) => ({ type: 'set_med', medId: m.id, med: { food } }));
      else acts = parseDoctor(t, ctxFor(p)).filter((a) => ['update_med', 'change_value', 'set_value'].includes(a.type));
      if (acts.length && s.draft.medicines.length) {
        const focus = targets[0]?.id || null;
        const r2 = applyActions(focus ? { ...s.draft, focusMedId: focus } : s.draft, acts, { ...ctxFor(p), mode: 'edit' });
        if (r2.changes.length) {
          s.history.push({ lineId: q.id, draftBefore: s.draft });
          if (s.auto) {
            ensureOps(s).push({ kind: 'actions', lineId: q.id, actions: portableActions(acts, s.draft), focusGeneric: targets[0]?.generic || null });
            rebuild(s, p);
          } else s.draft = r2.draft;
          changes = r2.changes;
          rememberFlags(s, checkSafety(s.draft, p));
        }
      }
    }
    const reply = patientReply({ question: q.text, doctorText: t, draft: s.draft, lang: q.lang });
    Object.assign(q, { status: 'doctor', doctor: { text: t, at: new Date().toISOString(), source }, reply, fieldChanges: changes.length });
    p.pending = (p.pending || []).filter((x) => !(x.type === 'question' && (x.questionId === q.id || (!x.questionId && x.visitId === s.id && x.text.includes(q.text)))));
    store.logAccess('doctor answered a patient question', p.id, `${reply.kind}${changes.length ? ', prescription updated' : ''}`);
    store.save();
    return { question: q, changes, say: reply };
  }

  // ---- "Undo karo": the last change to the draft, voice or manual ----
  const RE_UNDO = /^\s*(?:undo|undo karo|undo kar|undo kara|undo kijiye|undo please|अनडू|अनडू करो|अनडू करा|pehle jaisa karo|pehle jaisa kar do|पहले जैसा करो|aadhi sarkha kara|पूर्ववत करा|पूर्ववत करो)[\s.!।]*$/iu;
  /** What a new version changed, e.g. "added Cetirizine; Paracetamol: frequency 1-1-1 -> 1-0-1". */
  function versionChanges(prev, cur) {
    const parts = [];
    const pv = new Map(prev.medicines.map((m) => [m.id, m]));
    const cv = new Map(cur.medicines.map((m) => [m.id, m]));
    for (const [id, m] of cv) if (!pv.has(id)) parts.push(`added ${printName(m)}`);
    for (const [id, m] of pv) if (!cv.has(id)) parts.push(`removed ${printName(m)}`);
    const F = { strength: 'strength', frequency: 'frequency', durationDays: 'days', food: 'food', dose: 'dose', brand: 'brand' };
    for (const [id, m] of cv) {
      const o = pv.get(id);
      if (!o) continue;
      const diffs = Object.entries(F).filter(([k]) => JSON.stringify(o[k] ?? null) !== JSON.stringify(m[k] ?? null)).map(([k, w]) => `${w} ${o[k] ?? '–'} -> ${m[k] ?? '–'}`);
      if (diffs.length) parts.push(`${m.generic}: ${diffs.join(', ')}`);
    }
    for (const k of ['tests', 'advice', 'followUp', 'diagnosis', 'vitals', 'documents']) if (JSON.stringify(prev[k] ?? null) !== JSON.stringify(cur[k] ?? null)) parts.push(`${k === 'followUp' ? 'follow-up' : k} changed`);
    return parts.join('; ') || 'no change';
  }

  function undoText(cur, prev) {
    const parts = [];
    const byId = (d) => new Map(d.medicines.map((m) => [m.id, m]));
    const c = byId(cur);
    const pv = byId(prev);
    for (const [id, m] of c) if (!pv.has(id)) parts.push(`${m.generic} hataya`);
    for (const [id, m] of pv) if (!c.has(id)) parts.push(`${medicineLine(m)} wapas`);
    for (const [id, m] of pv) {
      const now = c.get(id);
      if (now && ['strength', 'frequency', 'durationDays', 'food', 'dose', 'brand', 'generic'].some((k) => JSON.stringify(now[k] ?? null) !== JSON.stringify(m[k] ?? null))) parts.push(`${medicineLine(m)}, pehle jaisa`);
    }
    const same = (k) => JSON.stringify(cur[k] ?? null) === JSON.stringify(prev[k] ?? null);
    const other = { vitals: 'vitals', complaints: 'complaint', tests: 'tests', advice: 'advice', followUp: 'follow-up', diagnosis: 'diagnosis', findings: 'findings', documents: 'document' };
    for (const [k, w] of Object.entries(other)) if (!same(k)) parts.push(`${w} pehle jaisa`);
    return parts.length ? `Undo: ${parts.join('. ')}.` : 'Undo kiya.';
  }
  function undoLast(s, p, source = 'button') {
    if (s.status === 'approved') return { ok: false, status: 409, say: 'Prescription confirm ho chuka hai: undo nahi hoga.' };
    if (s.auto) {
      // The last thing that changed the draft (a line or a hand edit) is switched off; the rest is rebuilt.
      const op = (s.ops || []).findLast((o) => !o.undone && o.kind !== 'base');
      if (!op) return { ok: false, status: 409, say: 'Undo karne ke liye kuch nahi hai.' };
      const before = s.draft;
      op.undone = true;
      rebuild(s, p);
      const line = s.transcript.find((l) => l.id === op.lineId);
      if (line) line.undone = true;
      const say = undoText(before, s.draft);
      s.transcript.push({ id: randomUUID(), speaker: 'doctor', text: `↶ ${say}`, source: source === 'voice' ? 'voice' : 'undo', at: new Date().toISOString(), effects: true, undo: true });
      store.logAccess('undo', p.id, say);
      store.save();
      return { ok: true, say };
    }
    const h = s.history.pop();
    if (!h) return { ok: false, status: 409, say: 'Undo karne ke liye kuch nahi hai.' };
    const before = s.draft;
    s.draft = h.draftBefore;
    const line = s.transcript.find((l) => l.id === h.lineId);
    if (line) line.undone = true;
    const say = undoText(before, s.draft);
    s.transcript.push({ id: randomUUID(), speaker: 'doctor', text: `↶ ${say}`, source: source === 'voice' ? 'voice' : 'undo', at: new Date().toISOString(), effects: true, undo: true });
    rememberFlags(s, checkSafety(s.draft, p));
    store.logAccess('undo', p.id, say);
    store.save();
    return { ok: true, say };
  }
  // ---- automatic speakers: flip a label, the background pass, drugs the patient mentioned ----
  /** Give a line a new speaker and re-derive its effect (understood against the draft as it was then). */
  /** Certificates and referrals after approval: the prescription stays as approved; the papers list changes. */
  function setDocsAfterApproval(s, docs, text, source) {
    s.draft.documents = structuredClone(docs);
    if (s.versions?.length) s.versions.at(-1).draft.documents = structuredClone(docs);
    const id = randomUUID();
    s.transcript.push({ id, speaker: 'doctor', text, source: source === 'typed' || source === 'manual' || source === 'button' ? source : 'voice', at: new Date().toISOString(), effects: true });
    if (s.auto) ensureOps(s).push({ kind: 'manual', lineId: id, edit: { op: 'set', field: 'documents', value: structuredClone(docs) } });
  }
  async function relabel(s, p, line, to) {
    line.speaker = to;
    const ops = ensureOps(s);
    const order = new Map(s.transcript.map((l, i) => [l.id, i]));
    let idx = ops.findIndex((o) => o.lineId === line.id);
    if (idx >= 0) ops.splice(idx, 1);
    else {
      const at = order.get(line.id);
      idx = ops.findIndex((o) => o.kind !== 'base' && o.kind !== 'manual' && order.has(o.lineId) && order.get(o.lineId) > at);
      if (idx < 0) idx = ops.filter((o) => o.kind !== 'manual').length;
    }
    let op = null;
    if (to === 'patient') {
      const complaint = patientComplaint(line.text);
      if (complaint.symptoms.length || complaint.duration) op = { ...patientOp(line), complaint };
    } else {
      const saved = s.draft;
      s.draft = rebuildDraft(ops.slice(0, idx).filter((o) => o.kind !== 'manual'), p, ctxFor(p));
      try {
        ({ op } = await doctorOp(s, p, line));
      } finally {
        s.draft = saved;
      }
      if (s.drugMentions) s.drugMentions = s.drugMentions.filter((d) => d.lineId !== line.id || d.status !== 'pending');
    }
    if (op) ops.splice(idx, 0, op);
    line.effects = Boolean(op);
  }

  r.post('/visits/:id/lines/:lineId/speaker', async (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    if (s.status === 'approved') return res.status(409).json({ error: 'This prescription is already confirmed.' });
    const p = db().patients[s.patientId];
    const line = s.transcript.find((l) => l.id === req.params.lineId);
    if (!line || line.source === 'manual' || line.undo) return res.status(404).json({ error: 'line not found' });
    const to = ['doctor', 'patient'].includes(req.body?.speaker) ? req.body.speaker : line.speaker === 'doctor' ? 'patient' : 'doctor';
    if (to === 'patient' && s.consent?.answer !== 'yes') return res.status(403).json({ error: 'Patient declined recording: doctor-only dictation.' });
    s.auto = true;
    if (to !== line.speaker) await relabel(s, p, line, to);
    Object.assign(line, { speakerAuto: false, speakerUncertain: false, speakerFlipped: true });
    const changed = rebuild(s, p);
    store.logAccess('speaker label changed', p.id, `${to}: ${line.text.slice(0, 40)}`);
    store.save();
    res.json({ visit: view(s), changed, readback: null, alerts: freshAlerts(s, p) });
  });

  // One AI pass over the whole conversation (only when there is new speech; cached by content).
  // A newer pass makes an older one's result stale: it is dropped, never applied.
  r.post('/visits/:id/refresh', async (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const p = db().patients[s.patientId];
    if (!s.auto || s.status === 'approved') return res.json({ visit: view(s), pass: 'none' });
    const lines = s.transcript.filter((l) => !l.undo && l.source !== 'manual').map((l, i) => ({ n: i + 1, id: l.id, text: l.text, line: l }));
    const sig = lines.map((l) => `${l.id}:${l.line.speaker}`).join('|');
    if (!lines.some((l) => l.line.speakerAuto)) return res.json({ visit: view(s), pass: 'nothing to check' });
    if (!hasOpenAIKey()) return res.json({ visit: view(s), pass: 'rules' });
    if (s.labelPass?.sig === sig) return res.json({ visit: view(s), pass: 'cached' });
    if (!allow('llm')) return res.json({ visit: view(s), pass: 'limit' });
    const gen = (s.passGen || 0) + 1;
    s.passGen = gen;
    count('llm');
    let out;
    try {
      const card = buildHealthCard(p);
      out = await labelSpeakers({ lines, card: { age: p.age, sex: p.sex, language: p.language, conditions: card.conditions || p.conditions || [], currentMedicines: (p.currentMedicines || p.medications || []).map((m) => m.generic || m.name || m) } });
    } catch (e) {
      console.warn(`[speakers] pass failed: ${e.message}`);
      return res.json({ visit: view(s), pass: 'failed', error: e.message });
    }
    if (s.passGen !== gen || s.status === 'approved') return res.json({ visit: view(s), pass: 'stale' });
    let relabelled = 0;
    for (const { n, speaker, sure } of out.labels) {
      const l = lines.find((x) => x.n === n)?.line;
      if (!l || !l.speakerAuto || l.speakerFlipped) continue; // the doctor's own flip always wins
      if (speaker === 'patient' && s.consent?.answer !== 'yes') continue;
      // A clear order in the doctor's voice ("do din ka medical certificate de do", "CBC karwa lo") stays the doctor's:
      // the AI pass may not move it to the patient and throw the order away.
      if (speaker === 'patient' && l.speaker === 'doctor' && isDoctorOrder(l.text, ctxFor(p))) continue;
      if (speaker !== l.speaker && !isBareAck(l.text)) {
        await relabel(s, p, l, speaker);
        relabelled++;
        l.speakerBy = 'ai';
      }
      l.speakerUncertain = !sure;
    }
    if (s.passGen !== gen) return res.json({ visit: view(s), pass: 'stale' });
    const changed = relabelled ? rebuild(s, p) : [];
    s.labelPass = { sig: lines.map((l) => `${l.id}:${l.line.speaker}`).join('|'), at: new Date().toISOString(), ms: out.ms, model: out.model, relabelled };
    if (relabelled) store.logAccess('speaker labels (AI pass)', p.id, `${relabelled} changed`);
    store.save();
    res.json({ visit: view(s), pass: 'openai', changed, relabelled, ms: out.ms, readback: null, alerts: freshAlerts(s, p) });
  });

  // "Add to prescription or note as current medicine?" for a drug the patient mentioned.
  r.post('/visits/:id/drug-mentions/:mid', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    if (s.status === 'approved') return res.status(409).json({ error: 'This prescription is already confirmed.' });
    const p = db().patients[s.patientId];
    const d = (s.drugMentions || []).find((x) => x.id === req.params.mid);
    if (!d) return res.status(404).json({ error: 'not found' });
    const action = req.body?.action;
    if (!['add', 'current', 'ignore'].includes(action)) return res.status(400).json({ error: 'action must be add, current or ignore' });
    d.status = action;
    const lineId = randomUUID();
    if (action === 'add') {
      const { fields: f } = medFieldsFromForm({ name: d.generic }, null);
      const med = { brand: null, form: 'tablet', strength: null, strengthValue: null, strengthUnit: null, perMl: null, dose: null, doseValue: null, doseUnit: null, frequency: null, durationDays: null, food: null, notes: '', source: 'manual', ambiguous: null, ...f };
      s.transcript.push({ id: lineId, speaker: 'doctor', text: `✎ added ${d.generic} (patient mentioned it)`, source: 'manual', at: new Date().toISOString(), effects: true });
      ensureOps(s).push({ kind: 'manual', lineId, edit: { op: 'med_add', med } });
    } else if (action === 'current') {
      s.transcript.push({ id: lineId, speaker: 'doctor', text: `✎ noted: patient already takes ${d.generic}`, source: 'manual', at: new Date().toISOString(), effects: true });
      ensureOps(s).push({ kind: 'manual', lineId, edit: { op: 'note', text: `Patient already takes ${d.generic} (said in consultation)` } });
    }
    const changed = action === 'ignore' ? [] : rebuild(s, p);
    store.logAccess('patient-mentioned medicine', p.id, `${d.generic}: ${action}`);
    store.save();
    res.json({ visit: view(s), changed });
  });

  r.post('/visits/:id/undo', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const out = undoLast(s, db().patients[s.patientId], req.body?.source || 'button');
    if (!out.ok) return res.status(out.status).json({ error: out.say, say: out.say });
    res.json({ visit: view(s), say: out.say });
  });

  r.post('/visits/:id/question', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const p = db().patients[s.patientId];
    const text = String(req.body?.text || '').trim().slice(0, 500);
    if (!text) return res.status(400).json({ error: 'question text required' });
    const prefer = ['mr', 'hi', 'en'].includes(req.body?.lang) ? req.body.lang : null; // the page's language
    // A public page: at most 20 questions waiting for the doctor per visit (danger signs always go through).
    if ((s.questions || []).filter((q) => q.status === 'pending').length >= 20 && !findDangerSigns(text).length) {
      return res.status(429).json({ error: 'Many questions are already waiting for the doctor. Please wait for the answers, or call the clinic.' });
    }
    // Danger signs first (before any AI or answer): the patient is told to call 108; the doctor is alerted.
    const danger = recordEmergency(s, p, text, 'question');
    const entry = recordQuestion(s, p, text, { source: req.body?.source || 'typed', prefer, urgent: Boolean(danger) });
    if (danger) Object.assign(entry, { emergency: danger.signs, answer: EMERGENCY_TEXT[entry.lang] || EMERGENCY_TEXT.en });
    store.save();
    res.json({ ...entry, ttsLang: entry.lang }); // 'hg' = Hinglish in Roman script
  });

  // The doctor's answer to one question.
  r.post('/visits/:id/questions/:qid/answer', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const p = db().patients[s.patientId];
    const q = (s.questions || []).find((x) => x.id === req.params.qid);
    if (!q) return res.status(404).json({ error: 'question not found' });
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'answer text required' });
    const out = answerByDoctor(s, p, q, text, req.body?.source || 'typed');
    res.json({ ...out, visit: view(s), card: buildHealthCard(p) });
  });

  // The patient's page: their questions and the answers, with a WhatsApp link in their language.
  r.get('/visits/:id/questions', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const p = db().patients[s.patientId];
    const phone = shareTargets(p)[0]?.phone || null;
    const items = (s.questions || []).map((q) => {
      // An answer from the prescription is read again from the prescription now in force: after an
      // amendment it must say the new dose or days, never the old ones.
      let auto = q.answered && !q.reply ? q.answer : null;
      if (auto && isPublished(s) && q.intent !== 'danger-sign') {
        const now = answerQuestion(published(s), q.text, { lang: q.lang });
        auto = now.answered ? now.answer : ESCALATE[q.lang] || ESCALATE.en;
      }
      const answer = q.reply?.text || auto;
      const lang = q.reply?.lang || q.lang;
      // Labelled by who answered; "The doctor says: …" already names the doctor.
      const head = q.reply ? (q.reply.kind === 'doctor-words' ? null : ANSWER_HEAD[lang] || ANSWER_HEAD.en) : FROM_RX[lang] || FROM_RX.en;
      const msg = answer ? `❓ ${q.text}\n${head ? `${head}: ` : ''}${answer}` : null;
      return { id: q.id, at: q.at, text: q.text, status: q.status, answer, lang, by: q.reply ? 'doctor' : q.answered ? 'prescription' : null, waUrl: msg && phone ? `https://wa.me/${waPhone(phone)}?text=${encodeURIComponent(msg)}` : msg ? `https://wa.me/?text=${encodeURIComponent(msg)}` : null };
    });
    res.json({ questions: items });
  });

  // The doctor's inbox: every unanswered question, newest last, across all visits.
  r.get('/questions/inbox', (_req, res) => {
    const items = [];
    for (const s of Object.values(db().sessions)) {
      for (const q of s.questions || []) {
        if (q.status !== 'pending') continue;
        const p = db().patients[s.patientId];
        items.push({ visitId: s.id, patientId: s.patientId, patientName: p?.name || '?', token: db().queue.tokens?.[s.patientId] ?? null, id: q.id, at: q.at, text: q.text, en: q.enAI || q.en || null, lang: q.lang, suggested: q.suggested || null, duringVisit: !!q.duringVisit, visitApproved: s.status === 'approved', urgent: q.intent === 'danger-sign' });
      }
    }
    items.sort((a, b) => a.at.localeCompare(b.at));
    res.json({ count: items.length, questions: items });
  });

  // ---- after the visit: refill alerts, reminder schedule, voice-note plays ----
  r.get('/visits/:id/aftercare', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const p = db().patients[s.patientId];
    const lang = LANGS.includes(req.query.lang) ? req.query.lang : p.language || 'en';
    const refills = refillStatus(p, todayISO()).map((x) => ({ ...x, say: REFILL_TEXT[lang](x) }));
    // Before confirmation the draft's medicines are not the patient's yet: only their regular ones.
    const schedule = reminderSchedule(activeMeds(isPublished(s) ? published(s) : null, p, todayISO()), lang);
    res.json({ lang, refills, schedule, reminder: reminderText(schedule, p.name, lang) });
  });

  r.post('/visits/:id/played', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const kind = ['explanation', 'medicine', 'reminder', 'voice-note', 'answer'].includes(req.body?.kind) ? req.body.kind : 'explanation';
    const play = { at: new Date().toISOString(), kind, engine: String(req.body?.engine || '').slice(0, 20) };
    // The patient page is public: keep the newest 200 plays, never an unbounded list.
    const cap = (list) => { list.push(play); if (list.length > 200) list.splice(0, list.length - 200); };
    cap((s.plays ||= []));
    const visit = db().visits.find((v) => v.id === s.id);
    if (visit) cap((visit.plays ||= []));
    store.save();
    res.json({ plays: s.plays.length });
  });

  const PLANGS = ['mr', 'hi', 'en', 'hg'];
  // Refill re-ordering (to be redesigned later): items = regular medicines running out (30 days).
  r.post('/patients/:id/refill-order', (req, res) => {
    const p = db().patients[req.params.id];
    if (!p) return res.status(404).json({ error: 'patient not found' });
    const lang = PLANGS.includes(req.body?.lang) ? req.body.lang : 'en';
    const due = refillStatus(p, todayISO()).filter((x) => x.alert);
    if (!due.length) return res.status(409).json({ error: 'Nothing is running out.' });
    const { pharmacies } = pharmaciesFor(db().pharmacies || [], String(req.body?.pincode || ''));
    const idx = req.body?.pharmacyId ? pharmacies.findIndex((x) => x.id === req.body.pharmacyId) : parsePharmacyChoice(String(req.body?.text || ''), pharmacies);
    if (idx == null || idx < 0) return res.status(422).json({ error: 'choice not understood', say: `${PHARMACY_TEXT.notUnderstood[lang]} ${PHARMACY_TEXT.pick[lang]}` });
    const ph = pharmacies[idx];
    const items = due.map((x) => ({ generic: x.generic, brand: x.brand, strength: x.strength, form: null, quantity: (() => { const n = dosesPerDay(x.frequency); return n ? `${Math.ceil(n * 30)} tablets (30 days)` : '30 days'; })() }));
    const order = { id: `ord-${Date.now().toString(36)}`, kind: 'refill', visitId: req.body?.visitId || null, patientId: p.id, pharmacyId: ph.id, pharmacy: ph.name, pincode: req.body?.pincode || null, items, at: new Date().toISOString(), status: 'sent (demo)', chosenBy: 'patient', heard: req.body?.text || null };
    (db().orders ||= []).push(order);
    store.logAccess('refill order (demo)', p.id, ph.name);
    store.save();
    res.json({ order, say: orderSent(ph, lang) });
  });

  // ---- pharmacy: the patient names the shop, the clinic records it and sends it the prescription ----
  /** The wa.me link for the shop the patient named (medicines exactly as on the confirmed prescription). */
  /** With a request, the message carries a link to the prescription PDF (the base URL comes from the request). */
  function shopFor(s, req = null) {
    if (!s.pharmacy) return null;
    const p = db().patients[s.patientId];
    const pdfUrl = req ? `${publicBase(req)}/print/visit/${s.id}/rx.pdf` : null;
    const wa = pharmacyMessage({ shop: s.pharmacy, draft: published(s), patient: p, doctor: db().doctor, date: fmtDate(todayISO(new Date(s.approvedAt))), pdfUrl });
    return { name: s.pharmacy.name, phone: s.pharmacy.phone || null, at: s.pharmacy.at, wa };
  }
  // Names only, A to Z: a typing aid for the shop the patient says, never a ranked suggestion.
  r.get('/pharmacies', (_req, res) => {
    res.json({ pharmacies: (db().pharmacies || []).map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)) });
  });
  r.post('/visits/:id/pharmacy', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    if (!s.confirmedAt || s.amending) return res.status(409).json({ error: 'Confirm the prescription first.' });
    if (!published(s).medicines.length) return res.status(409).json({ error: 'This prescription has no medicines.' });
    if (typeof req.body?.name !== 'string' || !req.body.name.trim()) return res.status(400).json({ error: 'name: the shop the patient named.' });
    const name = req.body.name.trim().replace(/\s+/g, ' ').slice(0, 80);
    let phone = null;
    if (req.body.phone != null && String(req.body.phone).trim()) {
      const d = String(req.body.phone).replace(/[\s()+-]/g, '');
      if (!/^\d{10,13}$/.test(d)) return res.status(400).json({ error: 'phone: 10 to 13 digits.' });
      phone = String(req.body.phone).trim();
    }
    // A shop the clinic already knows fills in its number; the name stays as the patient said it.
    const known = findPharmacy(db().pharmacies, name);
    const entry = { name, phone: phone || known?.phone || null, pharmacyId: known?.id || null, at: new Date().toISOString(), namedBy: 'patient' };
    store.write('pharmacy named by patient', s.patientId, () => {
      s.pharmacy = entry;
      const visit = db().visits.find((v) => v.id === s.id);
      if (visit) visit.pharmacy = entry;
    }, name);
    res.json({ pharmacy: shopFor(s, req) });
  });
  // The shop's message with the PDF link (the visit view's copy has no link: it has no request to take the address from).
  r.get('/visits/:id/pharmacy', (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    if (!s.confirmedAt || s.amending) return res.status(409).json({ error: 'Confirm the prescription first.' });
    res.json({ pharmacy: shopFor(s, req) });
  });

  // ---- end-of-day summary ----
  function daySummaryPayload() {
    const summary = computeDaySummary(db(), todayISO());
    return { summary, speech: daySummarySpeech(summary) };
  }
  // The doctor's home screen. It shows the up-next patient's allergies and conditions, so it is a record read.
  r.get('/home', (_req, res) => {
    const home = computeHome(db(), todayISO());
    store.logAccess('home screen', home.hero?.id || null);
    store.save();
    res.json(home);
  });
  r.get('/day-summary', (_req, res) => {
    store.logAccess('day summary');
    store.save();
    res.json(daySummaryPayload());
  });

  // ---- WhatsApp share: message in the patient's language + wa.me links (+ MP3 voice note with a key) ----
  r.get('/visits/:id/share', async (req, res) => {
    const s = getSession(req, res);
    if (!s) return;
    const p = db().patients[s.patientId];
    const lang = LANGS.includes(req.query.lang) ? req.query.lang : p.language || 'en';
    if (!s.confirmedAt) return res.status(409).json({ error: 'Confirm the prescription before sending it.' });
    const link = patientLink(req, s.id); // same link as the QR code
    // Search links on 1mg, PharmEasy and Apollo 24/7 go in the same message: one tap sends everything.
    // Product pages where found (saved table, then a quick live lookup), else the site's search link.
    const meds = published(s).medicines;
    const online = meds.length ? onlineMessages(published(s), lang, await resolveLinks(meds, ONLINE_PHARMACIES, searchTerm)) : [];
    const message = shareMessage(published(s), p, db().doctor, lang, { link, date: todayISO(new Date(s.approvedAt)), pharmacy: s.pharmacy?.name || null, online });
    const links = shareTargets(p).map((t) => ({ ...t, url: `https://wa.me/${waPhone(t.phone)}?text=${encodeURIComponent(message)}` }));
    let voiceNote = null;
    if (providerStatus().providers.tts === 'openai' && published(s).medicines.length) {
      try {
        const out = await synthesize(buildExplanation(published(s), p, lang).fullText, lang);
        voiceNote = { url: `/api/tts/${out.hash}.mp3`, filename: `${p.name.split(' ')[0]}-medicines-${lang}.mp3` };
      } catch (e) {
        voiceNote = { error: e.message };
      }
    }
    store.logAccess('prepare WhatsApp share', p.id, links.map((l) => l.relation).join(', '));
    store.save();
    res.json({ lang, message, links, voiceNote, pharmacy: shopFor(s, req), approved: s.status === 'approved', link, pdf: { url: `/print/visit/${s.id}/rx.pdf`, filename: pdfFilename(p, todayISO(new Date(s.approvedAt))) } });
  });

  // ---- text-to-speech (OpenAI, cached). Without a key the browser voice is used. ----
  // The app's own lines in the Indian voice (Sarvam Bulbul). 503 with fallback 'browser' when there is no key.
  r.post('/tts/app', async (req, res) => {
    const text = String(req.body?.text || '').replace(/\s+/g, ' ').trim();
    const lang = ['mr', 'hi', 'en', 'hg', 'mr-IN', 'hi-IN', 'en-IN'].includes(req.body?.lang) ? req.body.lang : 'en-IN';
    if (!text || text.length > 1500) return res.status(400).json({ error: 'text required (under 1500 characters)' });
    if (!hasSarvamKey()) return res.status(503).json({ error: 'SARVAM_API_KEY not set', fallback: 'browser' });
    try {
      const out = await sarvamSynthesize(text, lang);
      res.json({ url: `/api/tts/${out.hash}.mp3`, cached: out.cached, ms: out.ms, voice: `Sarvam Bulbul ${out.voice}` });
    } catch (e) {
      res.status(e.status && e.status >= 400 && e.status < 600 ? e.status : 502).json({ error: e.message, fallback: 'browser' });
    }
  });
  r.post('/tts', async (req, res) => {
    const text = String(req.body?.text || '').trim();
    const lang = [...LANGS, 'hg'].includes(req.body?.lang) ? req.body.lang : 'en';
    if (!text) return res.status(400).json({ error: 'text required' });
    if (providerStatus().providers.tts !== 'openai') return res.status(503).json({ error: 'OpenAI key not set', fallback: 'browser' });
    try {
      const role = ['doctor', 'patient'].includes(req.body?.role) ? req.body.role : null;
      const out = await synthesize(text, lang, { role, voice: role ? req.body?.voice : null });
      res.json({ url: `/api/tts/${out.hash}.mp3`, cached: out.cached, ms: out.ms, voice: `OpenAI ${out.voice}` });
    } catch (e) {
      res.status(e.status && e.status >= 400 && e.status < 600 ? e.status : 502).json({ error: e.message, fallback: 'browser' });
    }
  });
  // ---- clinic and doctor details (Settings): printed on every A4 page and PDF ----
  const CLINIC_FIELDS = [['name', 'Doctor name', 80, true], ['qualifications', 'Qualifications', 120, false], ['registrationNo', 'Registration number', 40, true],
    ['clinic.name', 'Clinic name', 80, true], ['clinic.address', 'Address', 160, false], ['clinic.phone', 'Phone', 30, false], ['clinic.timings', 'Timings', 80, false]];
  const clinicView = () => {
    const d = db().doctor;
    return { name: d.name, qualifications: d.qualifications, registrationNo: d.registrationNo, clinic: { ...d.clinic } };
  };
  r.get('/settings/clinic', (_req, res) => res.json(clinicView()));
  // Optional signature image for printouts (PNG / JPEG, small). Without it, papers keep a line to sign by pen.
  r.get('/settings/signature', (_req, res) => res.json({ signature: db().doctor.signature || null }));
  r.put('/settings/signature', (req, res) => {
    const s = String(req.body?.signature || '');
    if (!SIGNATURE_RE.test(s)) return res.status(422).json({ error: 'Upload a PNG or JPG image of your signature.' });
    // The bytes must really be a PNG or JPEG (a renamed text file printed as a broken image).
    const head = Buffer.from(s.split(',')[1].slice(0, 16), 'base64');
    const isPng = head.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const isJpg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    if (!isPng && !isJpg) return res.status(422).json({ error: 'That file is not a PNG or JPG image. Upload a photo or scan of your signature.' });
    if (s.length > 400_000) return res.status(413).json({ error: 'That image is too large. Use one under 300 KB (a phone photo cropped to the signature is fine).' });
    store.write('signature saved', null, (d) => { d.doctor.signature = s; });
    res.json({ ok: true });
  });
  r.delete('/settings/signature', (_req, res) => {
    store.write('signature removed', null, (d) => { delete d.doctor.signature; });
    res.json({ ok: true });
  });
  r.put('/settings/clinic', (req, res) => {
    const b = req.body || {};
    const next = clinicView();
    for (const [path, label, max, required] of CLINIC_FIELDS) {
      const [a, k] = path.split('.');
      const raw = k ? b[a]?.[k] : b[a];
      if (raw === undefined) continue;
      const v = String(raw ?? '').replace(/\s+/g, ' ').trim();
      if (required && !v) return res.status(400).json({ error: `${label} is required.`, field: path });
      if (v.length > max) return res.status(400).json({ error: `${label} is too long (max ${max} characters).`, field: path });
      if (/[<>]/.test(v)) return res.status(400).json({ error: `${label} cannot contain < or >.`, field: path });
      if (k) next[a][k] = v;
      else next[a] = v;
    }
    store.write('clinic settings', null, (d) => {
      Object.assign(d.doctor, { name: next.name, qualifications: next.qualifications, registrationNo: next.registrationNo });
      d.doctor.clinic = { ...d.doctor.clinic, ...next.clinic };
    });
    res.json({ ok: true, doctor: clinicView() });
  });

  // ---- allergies on the patient's record (tap: + Add allergy / remove in History; voice: see the utterance route) ----
  r.post('/patients/:id/allergies', (req, res) => {
    const p = db().patients[req.params.id];
    if (!p) return res.status(404).json({ error: 'patient not found' });
    const name = String(req.body?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const reaction = String(req.body?.reaction ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || null;
    if (!name) return res.status(400).json({ error: 'Type what the patient is allergic to, e.g. Penicillin.', field: 'name' });
    if (/[<>]/.test(name + (reaction || ''))) return res.status(400).json({ error: 'Allergy cannot contain < or >.', field: 'name' });
    const added = addAllergy(p, { name, reaction, source: 'typed' });
    store.logAccess('allergy added', p.id, name);
    const out = allergyReply(p, req.body?.visitId);
    store.save();
    res.json({ added, ...out });
  });
  r.delete('/patients/:id/allergies/:name', (req, res) => {
    const p = db().patients[req.params.id];
    if (!p) return res.status(404).json({ error: 'patient not found' });
    const before = (p.allergies || []).length;
    p.allergies = (p.allergies || []).filter((a) => a.name.toLowerCase() !== String(req.params.name).toLowerCase());
    if (p.allergies.length === before) return res.status(404).json({ error: 'allergy not found' });
    store.logAccess('allergy removed', p.id, req.params.name);
    const out = allergyReply(p, req.query.visitId);
    store.save();
    res.json(out);
  });
  /** After an allergy changes: the health card, and the open visit with its safety flags re-checked. */
  function allergyReply(p, visitId) {
    const s = visitId && db().sessions[visitId]?.patientId === p.id ? db().sessions[visitId] : null;
    if (!s) return { card: buildHealthCard(p) };
    const flagsNow = checkSafety(s.draft, p);
    rememberFlags(s, flagsNow);
    return { card: buildHealthCard(p), visit: view(s), alerts: freshAlerts(s, p, flagsNow) };
  }

  // ---- templates (Settings): the doctor's own, editable. Reset demo data restores the three demo ones. ----
  const FOODS = ['Before', 'After', 'With', 'Empty stomach'];
  const cleanText = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  /** Validate a template from the form. Returns { template } or { error, field }. */
  function readTemplate(b, id) {
    const name = cleanText(b?.name, 60);
    if (!name) return { error: 'Give the template a name, e.g. “Viral fever”.', field: 'name' };
    if (/[<>]/.test(name)) return { error: 'The name cannot contain < or >.', field: 'name' };
    const dupe = (db().templates || []).find((t) => t.id !== id && t.name.toLowerCase() === name.toLowerCase());
    if (dupe) return { error: `There is already a template called “${dupe.name}”.`, field: 'name' };
    const list = (v, max, n) => (Array.isArray(v) ? v : String(v ?? '').split(/\n|,/)).map((x) => cleanText(x, max)).filter((x) => x && !/[<>]/.test(x)).slice(0, n);
    const medicines = [];
    for (const [i, m] of (Array.isArray(b?.medicines) ? b.medicines : []).slice(0, 12).entries()) {
      const raw = cleanText(m?.generic, 60);
      if (!raw) continue;
      const drug = getDrug(raw.replace(/\s*\(.*\)$/, '')); // "Dolo 650 (Paracetamol)" from the drug list
      if (!drug) return { error: `Medicine ${i + 1}: “${raw}” is not in the medicine list. Pick it from the list, or add it under My medicines first, so the safety checks know it.`, field: `med-${i}` };
      const days = m?.durationDays === '' || m?.durationDays == null ? null : Number(m.durationDays);
      if (days != null && !(Number.isInteger(days) && days >= 1 && days <= 365)) return { error: `Medicine ${i + 1}: days must be a whole number from 1 to 365.`, field: `med-${i}` };
      const food = FOODS.includes(m?.food) ? m.food : null;
      const brand = cleanText(m?.brand, 40) || (raw.match(/^(.*?)\s*\(/)?.[1] ?? null);
      medicines.push({ generic: drug.generic, brand: brand && brand.toLowerCase() !== drug.generic.toLowerCase() ? brand : null,
        strength: cleanText(m?.strength, 20) || null, frequency: cleanText(m?.frequency, 20) || null, durationDays: days, food });
    }
    const tests = list(b?.tests, 60, 12);
    const advice = list(b?.advice, 140, 12);
    if (!medicines.length && !tests.length && !advice.length) return { error: 'Add at least one medicine, test or advice line.', field: 'med-0' };
    const said = list(b?.trigger, 60, 6).map((x) => x.toLowerCase());
    const trigger = [...new Set([`${name.toLowerCase()} template`, ...said.map((x) => (/template|टेम्प/.test(x) ? x : `${x} template`))])];
    return { template: { id, name, trigger, medicines, ...(tests.length ? { tests } : {}), ...(advice.length ? { advice } : {}) } };
  }
  const slug = (name) => {
    let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'template';
    const base = id;
    for (let n = 2; db().templates.some((t) => t.id === id); n++) id = `${base}-${n}`;
    return id;
  };
  r.get('/settings/templates', (_req, res) => res.json({ templates: db().templates || [] }));
  r.post('/settings/templates', (req, res) => {
    const out = readTemplate(req.body, null);
    if (out.error) return res.status(400).json(out);
    out.template.id = slug(out.template.name);
    store.write('template added', null, (d) => { d.templates.push(out.template); }, out.template.name);
    res.status(201).json({ template: out.template, templates: db().templates });
  });
  r.put('/settings/templates/:id', (req, res) => {
    const i = db().templates.findIndex((t) => t.id === req.params.id);
    if (i < 0) return res.status(404).json({ error: 'template not found' });
    const out = readTemplate(req.body, req.params.id);
    if (out.error) return res.status(400).json(out);
    store.write('template edited', null, (d) => { d.templates[i] = out.template; }, out.template.name);
    res.json({ template: out.template, templates: db().templates });
  });
  r.delete('/settings/templates/:id', (req, res) => {
    const t = db().templates.find((x) => x.id === req.params.id);
    if (!t) return res.status(404).json({ error: 'template not found' });
    store.write('template deleted', null, (d) => { d.templates = d.templates.filter((x) => x.id !== t.id); }, t.name);
    res.json({ ok: true, templates: db().templates });
  });

  // ---- patient voice per language (Settings), with a cached preview ----
  r.get('/settings/voices', (_req, res) => {
    res.json({
      voices: VOICES,
      chosen: { mr: voiceFor('mr'), hi: voiceFor('hi'), en: voiceFor('en') },
      saved: db().settings?.ttsVoices || {},
      model: config.models.tts,
      keySet: providerStatus().providers.tts === 'openai',
      preview: PREVIEW_TEXT,
    });
  });
  r.put('/settings/voices', (req, res) => {
    const { lang, voice } = req.body || {};
    if (!LANGS.includes(lang)) return res.status(400).json({ error: 'lang must be mr, hi or en' });
    if (!VOICES.includes(voice)) return res.status(400).json({ error: `voice must be one of ${VOICES.join(', ')}` });
    store.write('patient voice', null, (d) => {
      d.settings ||= {};
      d.settings.ttsVoices = { ...(d.settings.ttsVoices || {}), [lang]: voice };
    });
    setTtsVoices(db().settings.ttsVoices);
    res.json({ ok: true, chosen: { mr: voiceFor('mr'), hi: voiceFor('hi'), en: voiceFor('en') } });
  });
  r.post('/tts/preview', async (req, res) => {
    const lang = LANGS.includes(req.body?.lang) ? req.body.lang : 'en';
    const voice = VOICES.includes(req.body?.voice) ? req.body.voice : voiceFor(lang);
    if (providerStatus().providers.tts !== 'openai') return res.status(503).json({ error: 'OpenAI key not set: previews use the OpenAI voice. Without a key the browser voice is used.', fallback: 'browser' });
    try {
      const out = await synthesize(PREVIEW_TEXT[lang], lang, { voice }); // cached after the first time
      res.json({ url: `/api/tts/${out.hash}.mp3`, cached: out.cached, voice: out.voice, text: PREVIEW_TEXT[lang] });
    } catch (e) {
      res.status(e.status && e.status >= 400 && e.status < 600 ? e.status : 502).json({ error: e.message, fallback: 'browser' });
    }
  });
  r.get('/tts/:hash.mp3', (req, res) => {
    const file = cachedPath(req.params.hash);
    if (!file || !fs.existsSync(file)) return res.status(404).json({ error: 'not found' });
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.type('audio/mpeg').sendFile(file);
  });

  // Commands spoken with no patient open.
  r.post('/command', (req, res) => {
    const text = String(req.body?.text || '').slice(0, 1000);
    const actions = parseDoctor(text, ctxFor(null));
    const commands = actions.filter((a) => a.type === 'command');
    const extra = {};
    for (const c of commands) {
      if (c.name === 'day_summary') extra.daySummary = daySummaryPayload();
      if (c.name === 'patient_summary') {
        const who = Object.values(db().patients).find((x) => x.name.toLowerCase().startsWith(String(c.patientName).toLowerCase()) || x.name.includes(c.patientName));
        if (who) store.logAccess('read summary aloud', who.id);
        extra.summary = who ? { patientId: who.id, text: cardSummary(buildHealthCard(who)) } : { patientId: null, text: `${c.patientName} naam ka patient nahi mila.` };
      }
    }
    store.save();
    res.json({ commands, ignored: actions.length - commands.length, ...extra });
  });

  // New patient by voice or button. A seeded "new" patient with the same name is reused (demo).
  r.post('/patients', (req, res) => {
    const { name, age = null, sex = null, language = null, phone = null, allergies = [] } = req.body || {};
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'name is required' });
    const ageN = age == null || age === '' ? null : Number(age);
    if (ageN != null && !(ageN >= 0 && ageN <= 120)) return res.status(400).json({ error: 'age must be between 0 and 120' });
    if (sex != null && !['M', 'F', 'O'].includes(sex)) return res.status(400).json({ error: 'sex must be M, F or O' });
    if (!Array.isArray(allergies)) return res.status(400).json({ error: 'allergies must be a list' });
    const lang = LANGS.includes(language) ? language : 'hi';
    const clean = String(name).trim().replace(/\s+/g, ' ').slice(0, 80);
    // The same name is the same person only if nothing given contradicts the record: a 68-year-old
    // woman is never filed under a 30-year-old man called the same (two "Rahul Sharma"s).
    const digits = (x) => String(x || '').replace(/\D/g, '').slice(-10);
    const sameName = Object.values(db().patients).filter((x) => x.name.toLowerCase() === clean.toLowerCase());
    const existing = sameName.find((x) => !((ageN != null && x.age != null && Math.abs(ageN - x.age) > 1)
      || (sex && x.sex && sex !== x.sex)
      || (phone && x.phone && digits(phone) !== digits(x.phone))));
    if (existing) {
      // Taken off today's list earlier: adding them again puts them back with a new token.
      if (!db().queue.order.includes(existing.id)) {
        store.write('back in queue', existing.id, (d) => {
          d.queue.order.push(existing.id);
          d.queue.tokens[existing.id] = d.queue.nextToken++;
          d.queue.status[existing.id] = 'waiting';
        });
      }
      return res.json({ patient: existing, created: false });
    }
    let id = `p-${clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'new'}`;
    while (db().patients[id]) id += '-2';
    const p = {
      id, name: clean, age: ageN, sex, phone: phone ? String(phone).trim().slice(0, 20) : null, bloodGroup: null, language: lang,
      languages: [{ mr: 'Marathi', hi: 'Hindi', en: 'English' }[lang]], abha: 'not linked', city: null, isNew: true, family: [],
      allergies: allergies.map((a) => String(a?.name ?? a).trim().slice(0, 60)).filter(Boolean).slice(0, 10).map((n) => ({ name: n })), chronic: [], currentMeds: [], vitals: [], visits: [], pending: [], voiceReplies: [],
      background: { surgeries: [], family: [], lifestyle: [] }, consents: [],
    };
    store.write('create patient', id, (d) => {
      d.patients[id] = p;
      d.queue.order.push(id);
      d.queue.tokens[id] = d.queue.nextToken++;
      d.queue.status[id] = 'waiting';
    });
    res.status(201).json({ patient: p, created: true, ...(sameName.length ? { sameNameAs: sameName.map((x) => x.id) } : {}) });
  });

  // Take a patient off today's list (right-click / long-press in the queue).
  // Nothing approved, ever: the patient is deleted with any unfinished visit.
  // Anyone with a past visit or an approved prescription is only hidden from today's list:
  // their record stays, and adding them again by name brings them back.
  r.post('/queue/:id/remove', (req, res) => {
    const id = req.params.id;
    const p = db().patients[id];
    if (!p || !db().queue.order.includes(id)) return res.status(404).json({ error: 'patient not in today\'s list' });
    const deleted = !hasRecord(id);
    store.write(deleted ? 'delete patient' : 'remove from queue', id, (d) => {
      d.queue.order = d.queue.order.filter((x) => x !== id);
      delete d.queue.status[id];
      delete d.queue.tokens[id];
      if (d.queue.current === id) d.queue.current = null;
      for (const s of Object.values(d.sessions)) if (s.patientId === id && s.status !== 'approved' && store.dropUnfinished(s, 'removed from the list')) delete d.sessions[s.id];
      if (deleted) delete d.patients[id];
    });
    res.json({ ok: true, deleted });
  });

  // ---- speech-to-text (OpenAI). Audio is held in memory only for the request. ----
  r.post('/stt', express.raw({ type: () => true, limit: '25mb' }), async (req, res) => {
    if (!hasOpenAIKey() || providerStatus().providers.voice !== 'openai') return res.status(503).json({ error: 'OpenAI key not set' });
    const audio = req.body;
    if (!Buffer.isBuffer(audio) || audio.length < 800) return res.status(400).json({ error: 'empty audio' });
    const speaker = req.query.speaker === 'patient' ? 'patient' : 'doctor';
    const lang = ['mr', 'hi', 'en'].includes(req.query.lang) ? req.query.lang : 'hi';
    if (!allow('stt')) {
      const e = new DailyLimitError('stt');
      return res.status(429).json({ error: e.message, code: e.code, source: 'limit' });
    }
    try {
      count('stt');
      const context = String(req.query.ctx || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 240);
      const out = await transcribe(audio, { mimeType: req.headers['content-type'] || 'audio/webm', speaker, lang, context });
      console.log(`[stt] ${out.ms} ms model=${out.model} (${out.attempt}) bytes=${audio.length} speaker=${speaker}`);
      res.json(out);
    } catch (e) {
      // Details were logged by the provider; the client gets status + a short reason (never the key).
      const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 502;
      res.status(status).json({ error: e.message, code: e.code || null, source: 'openai' });
    }
  });

  // ---- latency: doctor stops speaking -> readback starts ----
  r.post('/metrics/latency', (req, res) => {
    const b = req.body || {};
    const n = (x) => (Number.isFinite(Number(x)) ? Math.round(Number(x)) : null);
    const entry = { at: new Date().toISOString(), totalMs: n(b.totalMs), sttMs: n(b.sttMs), uploadMs: n(b.uploadMs), parseMs: n(b.parseMs), llmMs: n(b.llmMs), ttsStartMs: n(b.ttsStartMs), endpointMs: n(b.endpointMs), engine: String(b.engine || '').slice(0, 20), kind: String(b.kind || '').slice(0, 20), understanding: b.understanding === 'openai' ? 'openai' : 'rules', route: String(b.route || '').slice(0, 40) };
    if (entry.totalMs == null) return res.status(400).json({ error: 'totalMs required' });
    const m = db().metrics.latency;
    m.push(entry);
    if (m.length > MAX_LATENCY) m.splice(0, m.length - MAX_LATENCY);
    store.save();
    console.log(`[latency] ${entry.totalMs} ms total (endpoint ${entry.endpointMs ?? '-'} · stt ${entry.sttMs ?? '-'} · understanding ${entry.parseMs ?? '-'} ${entry.understanding}${entry.llmMs != null ? ` [model ${entry.llmMs}]` : ''} · tts start ${entry.ttsStartMs ?? '-'}) engine=${entry.engine} ${entry.kind}`);
    res.json({ ok: true });
  });

  r.get('/metrics', (_req, res) => {
    const m = db().metrics.latency;
    const stats = (rows) => {
      const t = rows.map((x) => x.totalMs).sort((a, b) => a - b);
      const q = (k) => (t.length ? t[Math.min(t.length - 1, Math.floor(k * t.length))] : null);
      return { count: t.length, medianMs: q(0.5), p90Ms: q(0.9), under2s: t.length ? Math.round((100 * t.filter((x) => x < 2000).length) / t.length) : null };
    };
    // Split by who understood the line: clean lines (rules, no network) vs lines sent to GPT.
    const byRoute = {
      rules: stats(m.filter((x) => x.understanding !== 'openai')),
      openai: stats(m.filter((x) => x.understanding === 'openai')),
    };
    res.json({ ...stats(m), byRoute, recent: m.slice(-20).reverse() });
  });

  return r;
}
