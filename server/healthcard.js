import { todayISO } from './store.js';
import { refillStatus } from './aftercare.js';

// Builds the one-screen health card ("medical resume") from a patient record.
// Pure functions: the same structure drives the UI and, later, the spoken summary.

const byDateDesc = (a, b) => String(b.date).localeCompare(String(a.date));
const byDateAsc = (a, b) => String(a.date).localeCompare(String(b.date));

const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;

/**
 * Trend of a series (oldest -> newest): the latest value against the mean of the earlier ones.
 * `better` is 'lower', 'higher', a [lo, hi] target range, or null for neutral (e.g. weight).
 */
export function trend(values, { threshold = 0, better = 'lower' } = {}) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (v.length < 2) return { label: v.length ? 'single reading' : 'no data', direction: 'none' };
  const last = v[v.length - 1];
  const prev = mean(v.slice(0, -1));
  let delta = last - prev;

  if (Array.isArray(better)) {
    // Range target: improving if the distance to the range shrank.
    const [lo, hi] = better;
    const dist = (x) => (x < lo ? lo - x : x > hi ? x - hi : 0);
    const d = dist(last) - dist(prev);
    if (Math.abs(d) <= threshold) return { label: dist(last) === 0 ? 'in range' : 'stable', direction: 'flat' };
    return d < 0
      ? { label: dist(last) === 0 ? 'improving, in range' : 'improving', direction: 'good' }
      : { label: 'worsening', direction: 'bad' };
  }

  if (Math.abs(delta) <= threshold) return { label: 'stable', direction: 'flat' };
  if (better === null) return { label: delta < 0 ? 'down' : 'up', direction: 'neutral' };
  const good = better === 'lower' ? delta < 0 : delta > 0;
  return good ? { label: 'improving', direction: 'good' } : { label: 'worsening', direction: 'bad' };
}

const systolic = (bp) => {
  const m = /^(\d{2,3})\s*\/\s*(\d{2,3})$/.exec(String(bp || '').trim());
  return m ? Number(m[1]) : null;
};

function vitalsSeries(vitals) {
  const recent = [...(vitals || [])].sort(byDateAsc).slice(-5);
  const series = [];
  const pick = (key, map = (x) => x) =>
    recent.filter((r) => r[key] != null).map((r) => ({ date: r.date, raw: r[key], value: map(r[key]) }));

  const bp = pick('bp', systolic);
  if (bp.length)
    series.push({
      key: 'bp', label: 'BP', unit: 'mmHg', points: bp,
      latest: bp[bp.length - 1].raw,
      trend: trend(bp.map((p) => p.value), { threshold: 3, better: 'lower' }),
    });
  const sugar = pick('fastingSugar');
  if (sugar.length)
    series.push({
      key: 'fastingSugar', label: 'Fasting sugar', unit: 'mg/dL', points: sugar,
      latest: sugar[sugar.length - 1].raw,
      trend: trend(sugar.map((p) => p.value), { threshold: 5, better: 'lower' }),
    });
  const weight = pick('weightKg');
  if (weight.length)
    series.push({
      key: 'weightKg', label: 'Weight', unit: 'kg', points: weight,
      latest: weight[weight.length - 1].raw,
      trend: trend(weight.map((p) => p.value), { threshold: 0.5, better: null }),
    });
  const tsh = pick('tsh');
  if (tsh.length)
    series.push({
      key: 'tsh', label: 'TSH', unit: 'mIU/L', points: tsh,
      latest: tsh[tsh.length - 1].raw,
      trend: trend(tsh.map((p) => p.value), { threshold: 0.2, better: [0.4, 4.0] }),
    });
  const a1c = pick('hba1c');
  if (a1c.length)
    series.push({
      key: 'hba1c', label: 'HbA1c', unit: '%', points: a1c,
      latest: a1c[a1c.length - 1].raw,
      trend: trend(a1c.map((p) => p.value), { threshold: 0.2, better: 'lower' }),
    });
  const ldl = pick('ldl');
  if (ldl.length)
    series.push({
      key: 'ldl', label: 'LDL', unit: 'mg/dL', points: ldl,
      latest: ldl[ldl.length - 1].raw,
      trend: trend(ldl.map((p) => p.value), { threshold: 5, better: 'lower' }),
    });
  const temp = pick('tempF');
  if (temp.length)
    series.push({
      key: 'tempF', label: 'Temperature', unit: '°F', points: temp,
      latest: temp[temp.length - 1].raw,
      trend: { label: 'last reading', direction: 'none' },
    });
  return series;
}

export function buildHealthCard(p, today = todayISO()) {
  const visits = [...(p.visits || [])].sort(byDateDesc);
  const familyContact = (p.family || []).find((f) => f.getsMessages) || (p.family || [])[0] || null;

  const pending = [
    ...(p.pending || []).map((x) => ({ kind: x.type || 'note', text: x.text, due: x.due || null })),
    ...(p.voiceReplies || []).map((r) => ({
      kind: 'voice-reply', text: r.text, translation: r.translation || null, date: r.date,
    })),
  ];

  return {
    patientId: p.id,
    header: {
      name: p.name,
      age: p.age,
      sex: p.sex,
      bloodGroup: p.bloodGroup || null,
      languages: p.languages || [],
      language: p.language || 'en',
      abha: p.abha || 'not linked',
      phone: p.phone || null,
      city: p.city || null,
      weightKg: p.weightKg ?? null,
      isNew: Boolean(p.isNew),
      lastVisit: visits[0]?.date || null,
      familyContact: familyContact
        ? { name: familyContact.name, relation: familyContact.relation, phone: familyContact.phone }
        : null,
    },
    alerts: {
      allergies: (p.allergies || []).map((a) => ({ name: a.name, reaction: a.reaction || null, since: a.since || null })),
      chronic: (p.chronic || []).map((c) => ({ name: c.name, since: c.since || null })),
      pregnancy: p.pregnancy || null,
      canBePregnant: p.sex === 'F' && (p.age == null || (p.age >= 12 && p.age <= 55)),
    },
    // Finished courses drop off; regular medicines stay (past their supply date they show as run out).
    currentMeds: (p.currentMeds || []).filter((m) => !m.course || !m.till || m.till >= today).map((m) => ({
      generic: m.generic, brand: m.brand || null, strength: m.strength || null,
      frequency: m.frequency || null, food: m.food || null, since: m.since || null, till: m.till || null, course: Boolean(m.course),
      refill: m.course ? null : refillStatus({ ...p, currentMeds: [m] }, today)[0] || null,
    })),
    vitals: vitalsSeries(p.vitals),
    recentVisits: visits.slice(0, 5).map((v) => ({ date: v.date, complaint: v.complaint, treatment: v.treatment })),
    pending,
    background: {
      surgeries: p.background?.surgeries || [],
      family: p.background?.family || [],
      lifestyle: p.background?.lifestyle || [],
    },
  };
}
