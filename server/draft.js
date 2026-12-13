// Prescription draft: create one for a patient and apply parsed actions to it.
// Pure functions (no I/O) so the same logic serves the API, the demo player and the tests.
import { getDrug, normalizeFrequency, parseStrength, findDrugMentions } from './drugs.js';

export function emptyDraft(patient = null) {
  return {
    complaints: (patient?.voiceReplies || []).map((r) => ({
      speaker: 'patient', source: 'voice-reply', date: r.date, original: r.text, en: r.translation || null, symptoms: [],
    })),
    vitals: {},
    findings: [],
    diagnosis: null,
    medicines: [],
    tests: [],
    advice: [],
    followUp: null,
    documents: [],
    notes: [],
    overrides: {},
    nextMedId: 1,
    focusMedId: null,
  };
}

const clone = (x) => structuredClone(x);

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Next date (on or after tomorrow) whose day-of-month is `day`. */
function nextDayOfMonth(iso, day) {
  const d = new Date(`${iso}T00:00:00Z`);
  for (let i = 1; i <= 62; i++) {
    const c = new Date(d);
    c.setUTCDate(d.getUTCDate() + i);
    if (c.getUTCDate() === day) return c.toISOString().slice(0, 10);
  }
  return null;
}

/** Turn a stored medicine (seed currentMeds / template) into a draft medicine. */
export function medFromRecord(m, source) {
  const drug = getDrug(m.generic);
  const st = parseStrength(m.strength);
  return {
    generic: drug?.generic || m.generic,
    brand: m.brand || null,
    form: m.form || drug?.form || 'tablet',
    strength: m.strength || null,
    strengthValue: st?.value ?? null,
    strengthUnit: st?.unit ?? null,
    perMl: st?.perMl ?? null,
    dose: m.dose || null,
    doseValue: null,
    doseUnit: null,
    frequency: normalizeFrequency(m.frequency),
    durationDays: m.durationDays ?? null,
    food: m.food || null,
    notes: m.notes || '',
    source,
    ambiguous: null,
  };
}

const STRENGTH_KEYS = ['strength', 'strengthValue', 'strengthUnit', 'perMl'];
const DOSE_KEYS = ['dose', 'doseValue', 'doseUnit'];

/** Merge spoken changes into a medicine. New strength info replaces the old strength as a group. */
function mergeMed(target, changes) {
  const changed = [];
  const hasStrength = changes.strengthValue != null;
  for (const [k, v] of Object.entries(changes)) {
    if (v === null || v === undefined || ['generic', 'source', 'spoken', 'matchScore', 'ambiguous', 'notes'].includes(k)) continue;
    if (STRENGTH_KEYS.includes(k) && !hasStrength) continue;
    if (target[k] !== v) {
      target[k] = v;
      changed.push(k);
    }
  }
  if (hasStrength) {
    for (const k of STRENGTH_KEYS) if (changes[k] === undefined || changes[k] === null) target[k] = k === 'strengthUnit' ? target[k] : null;
    // Moving from a tablet strength to a syrup concentration (or back) invalidates the old dose.
    if (changes.perMl && !changes.doseValue && target.doseUnit !== 'ml') for (const k of DOSE_KEYS) target[k] = null;
    if (!changes.perMl && target.doseUnit === 'ml' && !changes.doseValue) for (const k of DOSE_KEYS) target[k] = null;
  }
  if (changes.brand) target.brand = changes.brand;
  if (changes.ambiguous !== undefined) target.ambiguous = changes.ambiguous;
  return [...new Set(changed)];
}

function findMed(draft, generic) {
  return draft.medicines.find((m) => m.generic === generic || (m.ambiguous || []).includes(generic));
}

function focusMed(draft) {
  return draft.medicines.find((m) => m.id === draft.focusMedId) || draft.medicines.at(-1) || null;
}

/**
 * Apply parsed actions to a draft.
 * ctx: { patient, templates, today: 'YYYY-MM-DD', mode: 'dictation' | 'edit' }
 *   dictation: every medicine named is added (so "Dolo ... Crocin ..." shows as a duplicate).
 *   edit: naming a medicine already in the draft updates it (readback corrections).
 * Returns { draft, changes, commands }.
 */
export function applyActions(draftIn, actions, ctx = {}) {
  const draft = clone(draftIn);
  const changes = [];
  const commands = [];
  const today = ctx.today || new Date().toISOString().slice(0, 10);
  const newMed = (m) => {
    const med = { ...m, id: `m${draft.nextMedId++}` };
    delete med.spoken;
    delete med.matchScore;
    return med;
  };
  let removedAt = null; // index of a medicine removed earlier in this utterance (for replace)

  for (const a of actions) {
    switch (a.type) {
      case 'vitals':
        Object.assign(draft.vitals, a.vitals);
        changes.push({ kind: 'vitals', vitals: a.vitals });
        break;
      case 'finding':
        if (!draft.findings.includes(a.text)) draft.findings.push(a.text);
        changes.push({ kind: 'finding', text: a.text });
        break;
      case 'diagnosis':
        draft.diagnosis = a.text;
        changes.push({ kind: 'diagnosis', text: a.text });
        break;
      case 'add_med': {
        // Edit mode: naming a medicine already in the draft updates it, unless a *different brand*
        // of the same salt is named (Dolo, then Crocin): that is added so the duplicate check fires.
        const brandBase = (b) => String(b || '').toLowerCase().replace(/[\s\d.k]+$/i, '').trim();
        const existing = ctx.mode === 'edit'
          ? draft.medicines.find((m) => m.generic === a.med.generic && (!a.med.brand || !m.brand || brandBase(m.brand) === brandBase(a.med.brand)))
          : null;
        if (existing) {
          const fields = mergeMed(existing, a.med);
          draft.focusMedId = existing.id;
          changes.push({ kind: 'updated', medId: existing.id, generic: existing.generic, fields });
        } else {
          const med = newMed(a.med);
          if (removedAt !== null) {
            const replaced = changes.findLast((c) => c.kind === 'removed');
            draft.medicines.splice(removedAt, 0, med);
            if (replaced) replaced.replacedBy = med.generic;
            changes.push({ kind: 'added', medId: med.id, generic: med.generic, replaces: replaced?.generic || null });
            removedAt = null;
          } else {
            draft.medicines.push(med);
            changes.push({ kind: 'added', medId: med.id, generic: med.generic });
          }
          draft.focusMedId = med.id;
        }
        break;
      }
      case 'set_med': {
        // OpenAI understanding: final values for an existing medicine (validated by the caller).
        const med = draft.medicines.find((m) => m.id === a.medId);
        if (!med) {
          changes.push({ kind: 'no_target', change: a });
          break;
        }
        const fields = mergeMed(med, a.med);
        if (a.med.generic && a.med.generic !== med.generic) {
          med.generic = a.med.generic;
          fields.push('generic');
        }
        draft.focusMedId = med.id;
        changes.push({ kind: 'updated', medId: med.id, generic: med.generic, fields });
        break;
      }
      case 'set_value': {
        // "nahi, 500" right after a medicine: new strength (or ml dose for a syrup) of the focused medicine.
        const med = focusMed(draft);
        if (!med) {
          changes.push({ kind: 'no_target', change: a });
          break;
        }
        if (a.unit === 'ml' || (med.perMl && a.unit !== 'mg')) {
          Object.assign(med, { doseValue: a.value, doseUnit: 'ml', dose: `${a.value} ml` });
        } else {
          const from = med.strengthValue;
          med.strengthValue = a.value;
          med.strengthUnit = a.unit || med.strengthUnit || getDrug(med.generic)?.unit || 'mg';
          med.strength = med.perMl ? `${a.value} mg/${med.perMl} ml` : `${a.value} ${med.strengthUnit}`;
          if (med.brand && from != null && med.brand.includes(String(from))) med.brand = med.brand.replace(String(from), String(a.value));
        }
        draft.focusMedId = med.id;
        changes.push({ kind: 'updated', medId: med.id, generic: med.generic, fields: ['strength'] });
        break;
      }
      case 'remove_med': {
        const med = a.medId ? draft.medicines.find((m) => m.id === a.medId) : a.target === 'focus' ? focusMed(draft) : findMed(draft, a.generic);
        if (!med) {
          // "Amoxicillin... nahi, Azithromycin" while dictating: nothing to remove, nothing to report.
          if (!a.soft) changes.push({ kind: 'not_found', generic: a.generic });
          break;
        }
        removedAt = draft.medicines.indexOf(med);
        draft.medicines.splice(removedAt, 1);
        for (const k of Object.keys(draft.overrides)) if (k.endsWith(`:${med.id}`)) delete draft.overrides[k];
        if (draft.focusMedId === med.id) draft.focusMedId = null;
        changes.push({ kind: 'removed', medId: med.id, generic: med.generic });
        break;
      }
      case 'update_med': {
        const med = focusMed(draft);
        if (!med) {
          changes.push({ kind: 'no_target', changes: a.changes });
          break;
        }
        const fields = mergeMed(med, a.changes);
        draft.focusMedId = med.id;
        changes.push({ kind: 'updated', medId: med.id, generic: med.generic, fields });
        break;
      }
      case 'change_value': {
        const focus = focusMed(draft);
        const candidates = [focus, ...draft.medicines.filter((m) => m !== focus)].filter(Boolean);
        const pick = (pred) => candidates.find(pred);
        let med = null;
        let fields = [];
        if (a.field === 'dose') med = pick((m) => m.doseValue === a.from);
        else if (a.field === 'duration') med = pick((m) => m.durationDays === a.from);
        else if (a.field === 'frequency') med = focus;
        else med = pick((m) => m.strengthValue === a.from) || pick((m) => m.doseValue === a.from);
        if (!med) {
          changes.push({ kind: 'no_target', change: a });
          break;
        }
        if (a.field === 'duration') {
          med.durationDays = a.to;
          fields = ['durationDays'];
        } else if (a.field === 'frequency') {
          med.frequency = { 1: '1-0-0', 2: '1-0-1', 3: '1-1-1', 4: '1-1-1-1' }[a.to] || med.frequency;
          fields = ['frequency'];
        } else if (a.field === 'dose' || (a.field === 'strength' && med.strengthValue !== a.from)) {
          med.doseValue = a.to;
          med.dose = `${a.to} ${med.doseUnit || 'ml'}`;
          fields = ['dose'];
        } else {
          med.strengthValue = a.to;
          med.strength = med.perMl ? `${a.to} mg/${med.perMl} ml` : `${a.to} ${med.strengthUnit || 'mg'}`;
          // A brand that carried the old strength ("Dolo 650") no longer matches.
          if (med.brand && med.brand.includes(String(a.from))) med.brand = med.brand.replace(String(a.from), String(a.to));
          fields = ['strength'];
        }
        draft.focusMedId = med.id;
        changes.push({ kind: 'updated', medId: med.id, generic: med.generic, fields });
        break;
      }
      case 'template': {
        const t = (ctx.templates || []).find((x) => x.id === a.id);
        if (!t) {
          changes.push({ kind: 'template_not_found', spoken: a.spoken });
          break;
        }
        // Switching template (acidity -> UTI): take back what the previous one put in, so they don't pile up.
        // Kept: anything the doctor added themselves, and a template medicine they changed (dose, days...).
        const removed = [];
        const prev = draft.templateId && draft.templateId !== t.id ? (ctx.templates || []).find((x) => x.id === draft.templateId) : null;
        if (prev) {
          const untouched = (med) => {
            const m = (prev.medicines || []).find((x) => (getDrug(x.generic)?.generic || x.generic) === med.generic);
            if (!m || med.source !== 'template') return false;
            const r = medFromRecord(m, 'template');
            return ['strength', 'frequency', 'durationDays', 'food', 'dose'].every((k) => (med[k] ?? null) === (r[k] ?? null));
          };
          draft.medicines = draft.medicines.filter((med) => (untouched(med) ? (removed.push(med.generic), false) : true));
          draft.tests = draft.tests.filter((x) => !(prev.tests || []).includes(x));
          draft.advice = draft.advice.filter((ad) => !(prev.advice || []).includes(ad.text));
          if (draft.diagnosis === prev.name) draft.diagnosis = null;
        }
        const added = [];
        for (const m of t.medicines || []) {
          if (draft.medicines.some((x) => x.generic === (getDrug(m.generic)?.generic || m.generic))) continue;
          const med = newMed(medFromRecord(m, 'template'));
          draft.medicines.push(med);
          added.push(med.generic);
        }
        for (const x of t.tests || []) if (!draft.tests.includes(x)) draft.tests.push(x);
        for (const x of t.advice || []) if (!draft.advice.some((ad) => ad.text === x)) draft.advice.push({ text: x, original: null });
        if (!draft.diagnosis) draft.diagnosis = t.name;
        draft.templateId = t.id;
        changes.push({ kind: 'template', id: t.id, name: t.name, added, ...(removed.length ? { removed, replaced: prev.name } : {}) });
        break;
      }
      case 'repeat_meds': {
        const added = [];
        for (const m of ctx.patient?.currentMeds || []) {
          const drug = getDrug(m.generic);
          if (draft.medicines.some((x) => x.generic === (drug?.generic || m.generic))) continue;
          const med = newMed({ ...medFromRecord(m, 'repeat'), durationDays: a.durationDays ?? null });
          draft.medicines.push(med);
          added.push(med.generic);
        }
        changes.push({ kind: 'repeated', added, durationDays: a.durationDays ?? null });
        break;
      }
      case 'tests':
        for (const t of a.tests) if (!draft.tests.includes(t)) draft.tests.push(t);
        changes.push({ kind: 'tests', tests: a.tests });
        break;
      case 'advice': {
        const key = a.text || a.original;
        if (!draft.advice.some((x) => (x.text || x.original) === key)) draft.advice.push({ text: a.text, original: a.original || null });
        changes.push({ kind: 'advice', text: key });
        break;
      }
      case 'follow_up': {
        let date = null;
        if (a.dayOfMonth) date = nextDayOfMonth(today, a.dayOfMonth);
        else if (a.days) date = addDays(today, a.days);
        draft.followUp = { days: a.days ?? null, date, spoken: a.spoken || null };
        changes.push({ kind: 'follow_up', date, days: a.days ?? null });
        break;
      }
      case 'document': {
        const doc = { kind: a.kind };
        if (a.kind === 'medical_certificate') Object.assign(doc, { days: a.days ?? null, reason: a.reason ?? null });
        // Backdated by voice: "10 tareekh se" (the last 10th on or before today), "kal se" (yesterday).
        if (a.start && (a.kind === 'medical_certificate' || a.kind === 'fitness_certificate')) {
          const t = new Date(`${today}T00:00:00Z`);
          let f;
          if (a.start.offset != null) f = new Date(t.getTime() + a.start.offset * 86400000);
          else {
            f = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), a.start.dayOfMonth));
            if (a.start.dayOfMonth > t.getUTCDate()) f = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1, a.start.dayOfMonth));
          }
          const iso = f.toISOString().slice(0, 10);
          if (iso !== today) doc.from = iso;
        }
        if (a.kind === 'referral') doc.specialty = a.specialty ?? null;
        const i = draft.documents.findIndex((d) => d.kind === doc.kind && (doc.kind !== 'referral' || d.specialty === doc.specialty));
        if (i >= 0) draft.documents[i] = doc;
        else draft.documents.push(doc);
        changes.push({ kind: 'document', document: doc });
        break;
      }
      case 'note':
        draft.notes.push(a.text);
        changes.push({ kind: 'note', text: a.text });
        break;
      case 'command':
        commands.push(a);
        break;
      default:
        break;
    }
  }
  return { draft, changes, commands };
}

/** Add a patient complaint (from parsePatient) to the draft. */
export function addComplaint(draftIn, complaint) {
  const draft = clone(draftIn);
  draft.complaints.push({ speaker: 'patient', source: 'consultation', original: complaint.original, en: complaint.summaryEn, symptoms: complaint.symptoms });
  return draft;
}

/** Fields the doctor must confirm (highlighted yellow; never filled in by guessing). */
export function missingFields(med) {
  const missing = [];
  if (!med.strength && !getDrug(med.generic)?.noStrength) missing.push('strength'); // ORS has no strength
  if (!med.frequency) missing.push('frequency');
  if (med.durationDays == null && med.frequency !== 'SOS') missing.push('duration');
  if (med.form === 'syrup' && !med.dose) missing.push('dose in ml');
  return missing;
}

// ---------------------------------------------------------------- manual edits (tap / type)
export const FREQ_OPTIONS = ['1-0-0', '0-1-0', '0-0-1', '1-0-1', '1-1-1', '1-1-1-1', 'SOS', 'Weekly'];
const fmtN = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

/**
 * Validate manual field values into the draft medicine shape. Unknown names are kept but flagged
 * (ambiguous) so the doctor confirms them; invalid values are rejected with a message.
 * Only fields present in `f` are returned (so an update touches just what was edited).
 */
const FORMS = new Set(['tablet', 'capsule', 'sachet', 'syrup', 'injection', 'drops', 'cream', 'ointment', 'inhaler', 'gel']);

export function medFieldsFromForm(f, existing = null) {
  const out = {};
  const errors = [];
  if (f.name !== undefined) {
    const name = String(f.name || '').trim();
    if (!name) errors.push('Medicine name is required.');
    else {
      // "Dolo 650" or "Dolo (Paracetamol)" from the autocomplete resolve to the generic, keeping the brand.
      const clean = name.replace(/\s*\(([^)]+)\)\s*$/, '');
      const drug = getDrug(clean) || getDrug(name.replace(/^.*\(([^)]+)\)\s*$/, '$1')) || getDrug(clean.replace(/\s*[\d.]+\s*k?$/i, ''));
      const fuzzy = drug ? null : findDrugMentions(`${clean.toLowerCase()} 1`)[0];
      out.generic = drug?.generic || fuzzy?.drug.generic || clean;
      out.ambiguous = drug ? null : fuzzy ? (fuzzy.ambiguous || (fuzzy.score < 1 ? [fuzzy.drug.generic] : null)) : [clean];
      if (drug && drug.generic.toLowerCase() !== clean.toLowerCase() && f.brand === undefined) out.brand = clean; // a brand was picked
      if (!existing || existing.generic !== out.generic) out.form = drug?.form || fuzzy?.drug.form || 'tablet';
    }
  }
  if (f.brand !== undefined) out.brand = String(f.brand || '').trim() || null;
  if (f.form !== undefined && f.form) {
    if (!FORMS.has(String(f.form))) errors.push(`Form "${String(f.form).slice(0, 20)}" is not valid.`);
    else out.form = String(f.form);
  }
  if (f.strengthValue !== undefined) {
    if (f.strengthValue === null || f.strengthValue === '') Object.assign(out, { strength: null, strengthValue: null, strengthUnit: null, perMl: null });
    else {
      const v = Number(f.strengthValue);
      if (!(v > 0 && v < 1e6)) errors.push('Strength must be a positive number.');
      else {
        const drug = getDrug(out.generic || existing?.generic);
        const unit = ['mg', 'mcg', 'IU', 'g'].includes(f.strengthUnit) ? f.strengthUnit : drug?.unit || existing?.strengthUnit || 'mg';
        const perMl = f.perMl != null && f.perMl !== '' ? Number(f.perMl) : null;
        Object.assign(out, { strengthValue: v, strengthUnit: unit, perMl, strength: perMl ? `${fmtN(v)} mg/${fmtN(perMl)} ml` : `${fmtN(v)} ${unit}` });
        if (perMl) out.form = 'syrup';
      }
    }
  }
  if (f.doseValue !== undefined) {
    if (f.doseValue === null || f.doseValue === '') Object.assign(out, { dose: null, doseValue: null, doseUnit: null });
    else {
      const v = Number(f.doseValue);
      // A count of a capsule or sachet medicine is capsules / sachets, whatever the dropdown sent.
      const form = out.form || existing?.form;
      const unit = f.doseUnit === 'ml' ? 'ml' : ['capsule', 'sachet'].includes(f.doseUnit) ? f.doseUnit : ['capsule', 'sachet'].includes(form) ? form : 'tablet';
      if (!(v > 0 && v <= 100)) errors.push('Dose must be a positive number.');
      else Object.assign(out, { doseValue: v, doseUnit: unit, dose: `${fmtN(v)} ${unit}` });
    }
  }
  if (f.frequency !== undefined) {
    const v = f.frequency || null;
    if (v && !FREQ_OPTIONS.includes(v) && !/^[0-9½]+(-[0-9½]+){2,3}$/.test(v)) errors.push(`Frequency "${v}" is not valid.`);
    else out.frequency = v;
  }
  if (f.durationDays !== undefined) {
    const v = f.durationDays === null || f.durationDays === '' ? null : Number(f.durationDays);
    if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 3650)) errors.push('Duration must be a whole number of days.');
    else out.durationDays = v;
  }
  if (f.food !== undefined) {
    const v = f.food || null;
    if (v && !['Before', 'After', 'Any'].includes(v)) errors.push('Food must be Before, After or Any.');
    else out.food = v;
  }
  return { fields: out, errors };
}
