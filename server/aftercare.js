// After the visit: refill alerts for regular medicines, the daily reminder schedule, and
// follow-up attendance. Pure functions; the caller persists.
import { dosesPerDay, getDrug, normalizeFrequency } from './drugs.js';
import { medName, numWord } from './lang.js';

const DAY = 86400000;
const dayDiff = (a, b) => Math.round((new Date(`${a}T00:00:00Z`) - new Date(`${b}T00:00:00Z`)) / DAY);
const addDays = (iso, n) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);

/** Did this visit prescribe or continue the medicine? (Structured prescription, or the seed's treatment text.) */
function coversMed(v, m) {
  if ((v.prescription?.medicines || []).some((x) => x.generic === m.generic)) return true;
  const t = String(v.treatment || '').toLowerCase();
  if (!t) return false;
  if (t.includes(m.generic.toLowerCase()) || (m.brand && t.includes(String(m.brand).toLowerCase().replace(/\s*[\d.]+\s*k?$/, '')))) return true;
  return /\b(medicines|regular medicines|all medicines|same medicines)\s+continued\b|\bcontinued (all|regular)\b/.test(t);
}

/**
 * Regular (chronic) medicines and when they run out.
 * - Known: a visit continued the medicine for a set period -> `till`.
 * - Estimated: otherwise 30 days (a typical monthly supply) from the last visit that prescribed or
 *   continued it, labelled as such. A later visit about something else does not refill it.
 *   If no visit mentions it, the last visit is used.
 */
export function refillStatus(p, today, { alertDays = 14 } = {}) {
  const visits = [...(p.visits || [])].filter((v) => v.date).sort((a, b) => a.date.localeCompare(b.date));
  const lastVisit = visits.at(-1)?.date || null;
  return (p.currentMeds || [])
    .filter((m) => !m.course)
    .map((m) => {
      const from = [...visits].reverse().find((v) => coversMed(v, m))?.date || lastVisit;
      const runsOut = m.till || (from ? addDays(from, 30) : null);
      if (!runsOut) return null;
      const daysLeft = dayDiff(runsOut, today);
      return {
        generic: m.generic, brand: m.brand || null, strength: m.strength || null, frequency: m.frequency || null,
        runsOut, daysLeft, estimated: !m.till, alert: daysLeft <= alertDays,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

export const REFILL_TEXT = {
  mr: (r) => `${medName(r.generic, 'mr')} ${r.daysLeft <= 0 ? 'संपली आहे' : `${numWord(r.daysLeft, 'mr')} दिवसांत संपेल`}. पुन्हा मागवायची का? "हो" म्हणा.`, // for native-speaker review
  hi: (r) => `${medName(r.generic, 'hi')} ${r.daysLeft <= 0 ? 'ख़त्म हो गई है' : `${numWord(r.daysLeft, 'hi')} दिन में ख़त्म होगी`}। दोबारा मंगवाएं? "हाँ" बोलिए।`,
  en: (r) => `${r.generic} ${r.daysLeft <= 0 ? 'has run out' : `runs out in ${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'}`}. Reorder? Say "yes".`,
};

/** Medicines active today: this visit's medicines plus regular ones not in it. */
export function activeMeds(draft, p, today) {
  const fromVisit = draft?.medicines || [];
  const regular = (p.currentMeds || []).filter((m) => (!m.till || m.till >= today) && !fromVisit.some((x) => x.generic === m.generic));
  // Seeded records may say "Once a week": normalise so every medicine lands in a slot.
  return [...fromVisit.map((m) => ({ ...m, fromVisit: true })), ...regular.map((m) => ({ ...m, frequency: normalizeFrequency(m.frequency), fromVisit: false }))];
}

const SLOT_NAMES = {
  mr: { morning: 'सकाळी', afternoon: 'दुपारी', night: 'रात्री', weekly: 'आठवड्यातून एकदा', sos: 'गरज लागेल तेव्हा' },
  hi: { morning: 'सुबह', afternoon: 'दोपहर', night: 'रात', weekly: 'हफ़्ते में एक बार', sos: 'ज़रूरत पड़ने पर' },
  en: { morning: 'Morning', afternoon: 'Afternoon', night: 'Night', weekly: 'Once a week', sos: 'Only when needed' },
};
const FOOD_SHORT = { mr: { After: 'जेवणानंतर', Before: 'जेवणापूर्वी', Any: '' }, hi: { After: 'खाने के बाद', Before: 'खाने से पहले', Any: '' }, en: { After: 'after food', Before: 'before food', Any: '' } };
const UNIT = { mr: { tablet: 'गोळी', capsule: 'कॅप्सूल', ml: 'मिली' }, hi: { tablet: 'गोली', capsule: 'कैप्सूल', ml: 'ml' }, en: { tablet: 'tablet', capsule: 'capsule', ml: 'ml' } };

/** Reminder schedule by time of day (per medicine), in the patient's language. */
export function reminderSchedule(meds, lang) {
  const slots = { morning: [], afternoon: [], night: [], weekly: [], sos: [] };
  for (const m of meds) {
    const f = m.frequency || '';
    const amount = m.doseUnit === 'ml' ? `${numWord(m.doseValue, lang)} ${UNIT[lang].ml}` : `${numWord(m.doseValue && m.doseUnit !== 'ml' ? m.doseValue : 1, lang)} ${UNIT[lang][m.form === 'capsule' ? 'capsule' : 'tablet']}`;
    const item = { generic: m.generic, name: medName(m.generic, lang), amount, food: m.food ? FOOD_SHORT[lang][m.food] : '', fromVisit: m.fromVisit };
    if (f === 'SOS') slots.sos.push(item);
    else if (f === 'Weekly') slots.weekly.push(item);
    else if (dosesPerDay(f)) {
      const [mo, af, ni] = f.split('-');
      if (f === '1-1-1-1') slots.morning.push(item), slots.afternoon.push(item), slots.night.push(item);
      else {
        if (mo !== '0') slots.morning.push(item);
        if (af !== '0') slots.afternoon.push(item);
        if (ni !== '0') slots.night.push(item);
      }
    }
  }
  return Object.entries(slots).filter(([, items]) => items.length).map(([slot, items]) => ({ slot, label: SLOT_NAMES[lang][slot], items }));
}

/** "Play today's reminder": fixed template in the patient's language. */
export function reminderText(schedule, name, lang) {
  const first = String(name).split(' ')[0];
  const head = { mr: `${first}, आजची औषधं.`, hi: `${first}, आज की दवाइयां।`, en: `${first}, today's medicines.` }[lang];
  const sep = lang === 'hi' ? '।' : '.';
  const parts = schedule.map((s) => `${s.label}: ${s.items.map((i) => `${i.name} ${i.amount}${i.food ? `, ${i.food}` : ''}`).join('; ')}${sep}`);
  return [head, ...parts].join(' ');
}

/**
 * Follow-up attendance: when a patient is seen, did they come back on time for a follow-up that was due?
 * A follow-up counts if it was due within the last 30 days or the next 3 days; on time = by the due date + 2 days.
 */
export function followUpAttendance(p, today) {
  const out = [];
  for (const item of p.pending || []) {
    if (item.type !== 'followup' || !item.due) continue;
    const late = dayDiff(today, item.due);
    if (late < -3 || late > 30) continue;
    out.push({ due: item.due, returnedOn: today, onTime: late <= 2, daysLate: Math.max(0, late), text: item.text });
  }
  return out;
}

export { getDrug };
