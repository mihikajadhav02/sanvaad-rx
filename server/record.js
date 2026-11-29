// Writes an approved visit into the patient's record so the health card is current at the next
// visit: visit line, vitals, medicines (with "till" dates for courses), pending follow-up and tests.
// Pure function on the patient object (the caller persists and logs the write).

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const VITAL_KEYS = ['bp', 'tempF', 'pulse', 'spo2', 'fastingSugar', 'ppSugar', 'randomSugar', 'weightKg', 'tsh', 'hba1c', 'totalCholesterol', 'ldl', 'hdl', 'triglycerides'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : iso;
};
const medLabel = (m) => `${m.generic}${m.form === 'syrup' ? ' syrup' : ''}${m.strength ? ` ${m.strength}` : ''}`;

export function visitSummary(draft) {
  const consult = draft.complaints.filter((c) => c.source !== 'voice-reply');
  const complaints = (consult.length ? consult : draft.complaints).map((c) => c.en || c.original).filter(Boolean);
  const complaint = complaints.join('; ') || draft.diagnosis || 'Consultation';
  const parts = [];
  if (draft.medicines.length) {
    const repeat = draft.medicines.filter((m) => m.source === 'repeat');
    const other = draft.medicines.filter((m) => m.source !== 'repeat');
    if (other.length) parts.push(other.map(medLabel).join(', '));
    if (repeat.length) parts.push(`continued ${repeat.map((m) => m.generic).join(', ')}`);
  }
  if (draft.tests.length) parts.push(`tests: ${draft.tests.join(', ')}`);
  for (const d of draft.documents) {
    if (d.kind === 'referral') parts.push(`referred to ${d.specialty || 'specialist'}`);
    if (d.kind === 'medical_certificate') parts.push(`${d.days || ''}-day certificate`.replace(/^-/, ''));
  }
  return { complaint, treatment: parts.join('; ') || 'Advice only' };
}

export function applyVisitToRecord(p, session, today) {
  const d = session.draft;
  const { complaint, treatment } = visitSummary(d);
  const voiceReplies = p.voiceReplies || [];

  p.visits ||= [];
  p.visits.push({
    date: today, complaint, treatment, diagnosis: d.diagnosis || null, visitId: session.id,
    prescription: { medicines: d.medicines, tests: d.tests, advice: d.advice, followUp: d.followUp, documents: d.documents },
    voiceReplies,
  });

  const vit = Object.fromEntries(VITAL_KEYS.filter((k) => d.vitals?.[k] != null).map((k) => [k, d.vitals[k]]));
  if (Object.keys(vit).length) (p.vitals ||= []).push({ date: today, ...vit, ...(d.vitalsSource ? { source: d.vitalsSource } : {}) });
  if (vit.weightKg && (p.age ?? 99) < 18) p.weightKg = vit.weightKg;

  p.currentMeds ||= [];
  for (const m of d.medicines) {
    const till = m.durationDays != null ? addDays(today, m.durationDays) : null;
    const existing = p.currentMeds.find((c) => c.generic === m.generic);
    if (existing) {
      // Continued (or re-prescribed) regular medicine: update in place, never duplicate.
      Object.assign(existing, {
        strength: m.strength || existing.strength, frequency: m.frequency || existing.frequency, food: m.food || existing.food,
        brand: m.brand || existing.brand, till,
      });
    } else {
      p.currentMeds.push({
        generic: m.generic, brand: m.brand || null, strength: m.strength || null, dose: m.dose || null, form: m.form || null,
        frequency: m.frequency, food: m.food || null, since: today, till, course: true,
      });
    }
  }

  p.pending ||= [];
  for (const t of d.tests) {
    // A newly ordered test replaces an older "due / not done" note for the same test.
    p.pending = p.pending.filter((x) => !(x.type === 'test' && x.text.toLowerCase().includes(t.toLowerCase().split(' ')[0])));
    p.pending.push({ type: 'test', text: `${t} ordered ${short(today)}`, ordered: today });
  }
  if (d.followUp?.date) {
    p.pending = p.pending.filter((x) => !(x.type === 'followup' && x.fromVisit));
    p.pending.push({ type: 'followup', text: `Follow-up ${short(d.followUp.date)}`, due: d.followUp.date, fromVisit: session.id });
  }
  p.voiceReplies = []; // they belonged to "since the last visit"
  p.isNew = false;
  return p;
}
