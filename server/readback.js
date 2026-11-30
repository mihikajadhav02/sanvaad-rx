// Spoken readback to the doctor, in short Hinglish. Always built from the draft *after* the
// utterance was applied, so self-corrections ("650 nahi 500") are read back in their final form.
// Fixed templates only (no free LLM text).
import { dosesPerDay } from './drugs.js';

const NUM = { 1: 'ek', 2: 'do', 3: 'teen', 4: 'chaar', 5: 'paanch', 6: 'chhe', 7: 'saat', 8: 'aath', 9: 'nau', 10: 'das', 12: 'baarah', 14: 'chaudah', 15: 'pandrah', 20: 'bees', 21: 'ikkees', 30: 'tees' };
const num = (n) => NUM[n] || String(n);

export const FREQ_HINGLISH = {
  '1-1-1': 'din mein teen baar',
  '1-0-1': 'din mein do baar',
  '1-0-0': 'roz ek baar, subah',
  '0-1-0': 'roz ek baar, dopahar',
  '0-0-1': 'roz ek baar, raat ko',
  '1-1-0': 'subah aur dopahar',
  '0-1-1': 'dopahar aur raat',
  '1-1-1-1': 'din mein chaar baar',
  SOS: 'zarurat pe',
  Weekly: 'hafte mein ek baar',
};
const FOOD_HINGLISH = { After: 'khaane ke baad', Before: 'khaane se pehle', Any: 'kabhi bhi' };

export function durationHinglish(days) {
  if (days == null) return null;
  if (days >= 30 && days % 30 === 0) return days === 30 ? 'ek mahina' : `${num(days / 30)} mahine`;
  if (days >= 7 && days % 7 === 0) return days === 7 ? 'ek hafta' : `${num(days / 7)} hafte`;
  return `${num(days)} din`;
}

const fmt = (n) => (Number.isInteger(n) ? String(n) : String(n).replace(/\.?0+$/, ''));

function nameAndStrength(m) {
  if (m.form === 'syrup') return `${m.generic} syrup${m.dose ? `, ${m.dose.replace(/ ml$/, ' ml')}` : ''}`;
  if (m.strengthValue == null) return m.generic;
  const unit = m.strengthUnit === 'mcg' ? ' microgram' : m.strengthUnit === 'IU' ? ' IU' : '';
  return `${m.generic} ${fmt(m.strengthValue)}${unit}`;
}

/** "Paracetamol 650, din mein teen baar, paanch din, khaane ke baad." Missing parts are asked, never filled. */
export function medicineLine(m, { askMissing = true } = {}) {
  const parts = [nameAndStrength(m)];
  if (m.strengthValue == null && askMissing) parts.push('kitne mg?');
  if (m.frequency) parts.push(FREQ_HINGLISH[m.frequency] || `${m.frequency.split('-').join(' ')}`);
  else if (askMissing) parts.push('kitni baar?');
  if (m.durationDays != null) parts.push(durationHinglish(m.durationDays));
  else if (askMissing && m.frequency !== 'SOS') parts.push('kitne din?');
  if (m.food) parts.push(FOOD_HINGLISH[m.food]);
  return `${parts.join(', ')}.`;
}

const DOC = { medical_certificate: 'Medical certificate', fitness_certificate: 'Fitness certificate', referral: 'Referral letter', lab_order: 'Lab order' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const spokenDate = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : null;
};

/**
 * Short spoken confirmation (each part under ~10 words) of what an utterance changed.
 * Safety warnings are never included here (they are quiet on-screen alerts); newRedFlags is only
 * spoken if a caller passes it (the doctor's "Read safety alerts aloud" setting is client-side). Returns { text, parts } or null when there is nothing to say.
 */
export function changeReadback(changes, draft, { newRedFlags = [] } = {}) {
  const parts = [];
  for (const f of newRedFlags) if (f.spoken) parts.push(f.spoken);
  const med = (id) => draft.medicines.find((m) => m.id === id);
  for (const c of changes) {
    switch (c.kind) {
      case 'added': {
        const m = med(c.medId);
        if (m) parts.push(c.replaces ? `${c.replaces} ki jagah ${medicineLine(m)}` : medicineLine(m));
        break;
      }
      case 'updated': {
        const m = med(c.medId);
        if (m) parts.push(medicineLine(m));
        break;
      }
      case 'removed':
        if (!c.replacedBy) parts.push(`${c.generic} hata diya.`);
        break;
      case 'not_found':
        parts.push(`${c.generic} list mein nahi hai.`);
        break;
      case 'no_target':
        parts.push('Kaunsi dawai?');
        break;
      case 'template':
        parts.push(`${c.name} template: ${c.added.join(', ') || 'koi nayi dawai nahi'}.`);
        break;
      case 'template_not_found':
        parts.push('Template nahi mila.');
        break;
      case 'repeated':
        parts.push(c.added.length ? `Purani dawai continue${c.durationDays ? `, ${durationHinglish(c.durationDays)}` : ', kitne din?'}.` : 'Koi regular dawai nahi hai.');
        break;
      case 'vitals': {
        const v = c.vitals;
        const bits = [v.bp && `BP ${v.bp.replace('/', ' by ')}`, v.tempF && `temperature ${v.tempF}`, v.weightKg && `wazan ${v.weightKg} kilo`, v.pulse && `pulse ${v.pulse}`,
          v.fastingSugar && `fasting sugar ${v.fastingSugar}`, v.randomSugar && `sugar ${v.randomSugar}`, v.spo2 && `oxygen ${v.spo2}`].filter(Boolean);
        if (bits.length) parts.push(`${bits.join(', ')}.`);
        break;
      }
      case 'tests':
        parts.push(`Test: ${c.tests.join(', ')}.`);
        break;
      case 'follow_up':
        parts.push(c.date ? `Follow-up ${spokenDate(c.date)}.` : 'Follow-up kab?');
        break;
      case 'document':
        parts.push(`${DOC[c.document.kind] || 'Document'}${c.document.days ? `, ${num(c.document.days)} din` : ''}${c.document.specialty ? `, ${c.document.specialty}` : ''}.`);
        break;
      case 'diagnosis':
        parts.push(`Diagnosis: ${c.text}.`);
        break;
      default:
        break;
    }
  }
  return parts.length ? { text: parts.join(' '), parts } : null;
}

/** Full readback after "Prescription banao" / "Phir se bolo": one item per medicine, then red flags. */
export function fullReadback(draft, flags = []) {
  // Food timing missing: the readback asks for it after that medicine (a short spoken answer is accepted).
  const items = draft.medicines.map((m) => ({ medId: m.id, text: medicineLine(m), askFood: !m.food && m.frequency !== 'SOS', foodQuestion: 'Khaane se pehle ya baad?' }));
  const red = flags.filter((f) => f.severity === 'red' && !f.overridden && f.spoken).map((f) => f.spoken);
  if (!items.length) return { items: [{ medId: null, text: 'Abhi koi dawai nahi likhi.' }], closing: null, red };
  // Warnings are on screen for the doctor; the closing never mentions them aloud.
  return { items, red, closing: red.length ? null : 'Theek hai?' };
}

/** "Ramesh ka summary": boxes 1, 2, 3 and 5 of the health card in about 20 seconds. */
export function cardSummary(card) {
  const h = card.header;
  const parts = [`${h.name}, ${h.age} saal.`];
  const al = card.alerts.allergies.map((a) => a.name);
  parts.push(al.length ? `Allergy: ${al.join(', ')}.` : 'Koi allergy nahi.');
  if (card.alerts.chronic.length) parts.push(`${card.alerts.chronic.map((c) => `${c.name}${c.since ? ` ${c.since} se` : ''}`).join(', ')}.`);
  if (card.currentMeds.length) parts.push(`Dawai: ${card.currentMeds.map((m) => `${m.generic} ${m.strength || ''}`.trim()).join(', ')}.`);
  for (const v of card.vitals.filter((x) => ['bp', 'fastingSugar', 'tsh'].includes(x.key))) {
    parts.push(`${v.label} ${String(v.latest).replace('/', ' by ')}, ${v.trend.label}.`);
  }
  const pend = card.pending.map((p) => (p.kind === 'voice-reply' ? `patient ne bataya: ${p.translation || p.text}` : p.text));
  if (pend.length) parts.push(`Pending: ${pend.join('; ')}.`);
  return parts.join(' ');
}

export { dosesPerDay };
