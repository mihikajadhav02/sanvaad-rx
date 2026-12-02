// End-of-day summary ("Aaj ka summary"): patients seen, prescription time, safety catches,
// documents, teach-back, patient questions, orders, and overdue / due-soon follow-ups and tests.

import { todayISO } from './store.js';

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const iso = (d) => d.toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((new Date(`${a}T00:00:00Z`) - new Date(`${b}T00:00:00Z`)) / 86400000);

/** When a pending item is due: an ISO `due`, "due Dec 2026", or "ordered on 12 Nov, not done yet" (2 weeks to do it). */
export function dueDate(item, today) {
  if (item.due && /^\d{4}-\d{2}-\d{2}$/.test(item.due)) return item.due;
  const t = String(item.text || '');
  let m = /due\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/i.exec(t);
  if (m && MONTHS[m[1].toLowerCase()] !== undefined) return iso(new Date(Date.UTC(Number(m[2]), MONTHS[m[1].toLowerCase()], 1)));
  m = /ordered on\s+(\d{1,2})\s+([A-Za-z]{3})[a-z]*.*not done/i.exec(t);
  if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
    const d = new Date(Date.UTC(Number(today.slice(0, 4)), MONTHS[m[2].toLowerCase()], Number(m[1])));
    if (iso(d) > today) d.setUTCFullYear(d.getUTCFullYear() - 1);
    d.setUTCDate(d.getUTCDate() + 14);
    return iso(d);
  }
  return null;
}

/** The last day it can still be done on time: a month-only date ("due Dec 2026") runs to the end of that month. */
export function dueBy(item, today) {
  const d = dueDate(item, today);
  if (!d || (item.due && /^\d{4}-\d{2}-\d{2}$/.test(item.due))) return d;
  if (!/due\s+[A-Za-z]{3}[a-z]*\s+\d{4}/i.test(String(item.text || ''))) return d;
  const [y, m] = d.split('-').map(Number);
  return iso(new Date(Date.UTC(y, m, 0))); // day 0 of the next month = last day of this one
}

const NOT_WARNINGS = new Set(['allergy', 'missing', 'weight_needed', 'ambiguous']);

/**
 * Time saved: an ESTIMATE against a typical handwritten prescription (assumed 2 minutes, or
 * HANDWRITTEN_RX_SECONDS). Per visit: max(0, assumed - Rx timer), so a slow visit never counts negative.
 */
export function timeSaved(durationsMs, assumedSec = Number(process.env.HANDWRITTEN_RX_SECONDS) > 0 ? Number(process.env.HANDWRITTEN_RX_SECONDS) : 120) {
  if (!durationsMs.length) return null;
  const savedSec = durationsMs.reduce((s, ms) => s + Math.max(0, assumedSec - ms / 1000), 0);
  return { estimate: true, assumedSecPerRx: assumedSec, visits: durationsMs.length, savedMinutes: Math.round((savedSec / 60) * 10) / 10 };
}

export function computeDaySummary(db, today) {
  const visits = db.visits.filter((v) => v.date === today);
  const name = (id) => db.patients[id]?.name || id;
  const durations = visits.map((v) => v.durationMs).filter((x) => Number.isFinite(x));
  const fastest = visits.filter((v) => Number.isFinite(v.durationMs)).sort((a, b) => a.durationMs - b.durationMs)[0];
  const raised = (v) => v.flagsRaised || v.flags || [];
  const docs = visits.flatMap((v) => v.draft.documents || []);
  const tb = visits.filter((v) => v.teachback);
  const sessions = visits.map((v) => db.sessions[v.id]).filter(Boolean);
  const questions = sessions.flatMap((s) => s.questions || []);

  const due = [];
  for (const p of Object.values(db.patients)) {
    for (const item of p.pending || []) {
      if (item.type === 'question') continue;
      if (item.fromVisit || item.ordered === today) continue; // booked today: not overdue
      const d = dueDate(item, today);
      if (!d) continue;
      const diff = dayDiff(d, today);
      if (dayDiff(dueBy(item, today), today) < 0) due.push({ patientId: p.id, patient: p.name, text: item.text, due: d, status: 'overdue' });
      else if (diff <= 7) due.push({ patientId: p.id, patient: p.name, text: item.text, due: d, status: 'due soon' });
    }
  }
  due.sort((a, b) => a.due.localeCompare(b.due));

  return {
    date: today,
    seen: new Set(visits.map((v) => v.patientId)).size,
    avgRxMs: durations.length ? Math.round(durations.reduce((s, x) => s + x, 0) / durations.length) : null,
    timeSaved: timeSaved(durations),
    fastest: fastest ? { patient: name(fastest.patientId), ms: fastest.durationMs } : null,
    allergiesCaught: visits.filter((v) => raised(v).some((f) => f.code === 'allergy')).length,
    safetyWarnings: visits.filter((v) => raised(v).some((f) => !NOT_WARNINGS.has(f.code) && (f.severity === 'red' || f.severity === 'amber'))).length,
    certificates: docs.filter((d) => /certificate/.test(d.kind)).length,
    referrals: docs.filter((d) => d.kind === 'referral').length,
    labOrders: visits.filter((v) => (v.draft.tests || []).length).length,
    teachback: { asked: tb.length, understood: tb.filter((v) => v.teachback.passed).length },
    questions: {
      answered: questions.filter((q) => q.answered && q.intent !== 'pharmacy').length,
      toDoctor: questions.filter((q) => !q.answered).length,
      answeredByDoctor: questions.filter((q) => q.status === 'doctor').length,
      // Every question still waiting for the doctor, from any day: the doctor's to-do list.
      unanswered: Object.values(db.sessions || {}).flatMap((s) => (s.questions || []).filter((q) => q.status === 'pending').map((q) => ({ patient: name(s.patientId), patientId: s.patientId, visitId: s.id, id: q.id, text: q.text, en: q.enAI || q.en || null, at: q.at }))),
    },
    // `at` is a UTC timestamp: compare its local (clinic) date, or orders placed 00:00–05:30 IST count as yesterday.
    orders: (db.orders || []).filter((o) => o.at && todayISO(new Date(o.at)) === today).length,
    voiceNotes: {
      plays: visits.reduce((n, v) => n + (v.plays || []).filter((x) => x.kind !== 'answer').length, 0),
      patients: visits.filter((v) => (v.plays || []).some((x) => x.kind !== 'answer')).length,
    },
    followUps: {
      due: visits.reduce((n, v) => n + (v.followUpAttendance || []).length, 0),
      onTime: visits.reduce((n, v) => n + (v.followUpAttendance || []).filter((a) => a.onTime).length, 0),
    },
    due,
    visits: visits.map((v) => ({ patient: name(v.patientId), ms: v.durationMs, teachback: v.teachback ? v.teachback.passed : null })),
  };
}

const secs = (ms) => (ms == null ? null : Math.round(ms / 1000));

/** Spoken Hinglish summary (about 20 seconds). */
export function daySummarySpeech(s) {
  if (!s.seen) return 'Aaj abhi tak koi prescription approve nahi hua.';
  const parts = [`Aaj ${s.seen} patient dekhe.`];
  if (s.avgRxMs != null) parts.push(`Average prescription time ${secs(s.avgRxMs)} second.`);
  if (s.timeSaved?.savedMinutes) parts.push(`Andaazan ${s.timeSaved.savedMinutes} minute bache, haath se likhne ke ${Math.round(s.timeSaved.assumedSecPerRx / 60)} minute maan kar.`);
  parts.push(`${s.allergiesCaught} allergy pakdi, ${s.safetyWarnings} safety warning.`);
  const d = [s.certificates && `${s.certificates} certificate`, s.referrals && `${s.referrals} referral`, s.labOrders && `${s.labOrders} lab order`].filter(Boolean);
  if (d.length) parts.push(`${d.join(', ')}.`);
  if (s.teachback.asked) parts.push(`Teach-back: ${s.teachback.asked} mein se ${s.teachback.understood} ne samjha.`);
  if (s.voiceNotes.patients) parts.push(`${s.voiceNotes.patients} patient ne voice note suna.`);
  if (s.followUps.due) parts.push(`Follow-up: ${s.followUps.due} mein se ${s.followUps.onTime} time pe aaye.`);
  const open = s.questions?.unanswered || [];
  if (open.length) parts.push(`${open.length} patient ${open.length === 1 ? 'sawaal' : 'sawaal'} ka jawab baaki hai: ${[...new Set(open.map((x) => x.patient.split(' ')[0]))].join(', ')}.`);
  const overdue = s.due.filter((x) => x.status === 'overdue');
  const soon = s.due.filter((x) => x.status === 'due soon');
  if (overdue.length) parts.push(`Overdue: ${overdue.map((x) => `${x.patient.split(' ')[0]} ka ${x.text.split(/ (ordered|due)/)[0]}`).join(', ')}.`);
  if (soon.length) parts.push(`Is hafte due: ${soon.map((x) => `${x.patient.split(' ')[0]} ka ${x.text.split(/ (ordered|due)/)[0]}`).join(', ')}.`);
  return parts.join(' ');
}
