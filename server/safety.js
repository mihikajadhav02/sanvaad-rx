// Safety rules. Always plain code (never the LLM). Unit tested in test/safety.test.js.
//
// checkSafety(draft, patient, { today }) -> flags[]
//   flag: { id, medId, severity: 'red' | 'amber' | 'yellow', code, message, source, alert, spoken, blocking, overridden, overrideReason }
// Safety alerts (ALERT_CODES) are quiet on-screen alerts for the doctor, never spoken in the room
// (flag.spoken is used only if the doctor turns on "Read safety alerts aloud"). Each one blocks
// approval until the medicine is changed/removed or the doctor overrides it with a reason.
// Yellow "please confirm" flags for missing fields (and a child's missing weight) also block:
// nothing is ever guessed.
import { getDrug, dosesPerDay } from './drugs.js';
import { missingFields } from './draft.js';

// Allergy name -> drug classes / generics it covers.
const ALLERGY_GROUPS = [
  { match: /penicillin|amoxi|ampicillin|augmentin/i, classes: ['penicillin'], label: 'penicillin' },
  { match: /sulf|sulph|sulpha|cotrimoxazole|septran/i, classes: ['sulfonamide'], label: 'sulfa drugs' },
  { match: /nsaid|ibuprofen|diclofenac|painkiller/i, classes: ['nsaid'], label: 'NSAIDs' },
  { match: /aspirin|salicylate/i, classes: ['salicylate'], label: 'aspirin' },
  { match: /cephalosporin|cef/i, classes: ['cephalosporin'], label: 'cephalosporins' },
  { match: /macrolide|azithro|clarithro|erythro/i, classes: ['macrolide'], label: 'macrolides' },
  { match: /quinolone|cipro|oflox|levoflox/i, classes: ['fluoroquinolone'], label: 'fluoroquinolones' },
  { match: /statin/i, classes: ['statin'], label: 'statins' },
];

/** Safety warnings shown as an alert (with Change / Override with reason) that block approval. */
export const ALERT_CODES = new Set(['ambiguous', 'allergy', 'child_dose', 'child_frequency', 'max_single', 'max_daily', 'max_frequency', 'pregnancy', 'elderly_nsaid', 'bleeding_risk', 'interaction', 'duplicate']);

/** The rule behind each flag, shown as the alert's "why" (rule + data used). */
export const RULE_NAME = {
  ambiguous: 'Look-alike / unclear name', not_in_list: 'Known medicines list', allergy: 'Allergy check', allergy_cross: 'Allergy cross-reaction', missing: 'Complete prescription',
  weight_needed: 'Child dose needs weight', child_dose: 'Child dose (mg/kg)', child_dose_low: 'Child dose (mg/kg)', child_frequency: 'Child doses per day',
  max_single: 'Maximum single dose', max_daily: 'Maximum daily dose', unusual_strength: 'Usual strengths', max_frequency: 'Usual frequency',
  pregnancy: 'Pregnancy safety', elderly_nsaid: 'Age 65+ and NSAIDs', bleeding_risk: 'Bleeding risk interaction', interaction: 'Drug interaction',
  duplicate: 'Same salt twice', class_duplicate: 'Same drug class twice', already_taking: 'Already a regular medicine',
};

/** "30 Nov" from 2026-11-30. */
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${Number(m[3])} ${MON[Number(m[2]) - 1]}` : null;
};
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
// India date (the clinic's "today"), whatever the server's time zone.
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.CLINIC_TZ || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });

/**
 * The weight to check a child's dose with, and where it came from. Never guessed:
 *   1. said / typed this visit (draft vitals) -> "said this visit"
 *   2. the latest dated weight in the patient's record, if from the last 30 days -> "from record, 30 Nov"
 *   otherwise null (the doctor is asked: "Weight needed").
 */
export function weightForDose(draft, patient = {}, today = dayFmt.format(new Date())) {
  const said = draft.vitals?.weightKg;
  if (said) return { kg: Number(said), source: 'said this visit', from: 'visit' };
  const dated = (patient.vitals || []).filter((v) => v.weightKg && /^\d{4}-\d{2}-\d{2}/.test(v.date || '')).sort((a, b) => a.date.localeCompare(b.date));
  const last = dated.at(-1);
  if (last && daysBetween(last.date.slice(0, 10), today) <= 30) return { kg: Number(last.weightKg), source: `from record, ${shortDate(last.date)}`, from: 'record', date: last.date.slice(0, 10) };
  return { kg: null, source: last ? `last recorded ${last.weightKg} kg on ${shortDate(last.date)}, more than 30 days ago` : 'no weight in the record', from: null, stale: last || null };
}

const ELDERLY_NSAIDS = ['Ibuprofen', 'Diclofenac', 'Aceclofenac', 'Mefenamic Acid', 'Naproxen'];

// Pregnancy: a small curated list. DEMO VALUES, NEEDS CLINICAL REVIEW before any real use.
const PREG_NOTE = ' (demo list, needs clinical review)';
export const PREGNANCY_RULES = [
  { generics: ['Ibuprofen', 'Diclofenac', 'Aceclofenac', 'Naproxen', 'Mefenamic Acid'], severity: (t) => (t === 3 ? 'red' : 'amber'),
    why: (t) => (t === 3 ? 'NSAIDs in the third trimester can close the baby’s ductus arteriosus early and reduce amniotic fluid' : `NSAIDs in pregnancy: avoid unless essential${t ? '' : '; trimester not recorded (red in the third trimester)'}`) },
  { generics: ['Doxycycline'], severity: () => 'red', why: () => 'tetracyclines affect the baby’s teeth and bones' },
  { generics: ['Atorvastatin', 'Rosuvastatin'], severity: () => 'red', why: () => 'statins are not used in pregnancy' },
  { generics: ['Warfarin'], severity: () => 'red', why: () => 'warfarin can cause birth defects and fetal bleeding' },
  { generics: ['Telmisartan', 'Losartan', 'Ramipril'], severity: () => 'red', why: () => 'ARB / ACE inhibitors harm the baby’s kidneys' },
  { generics: ['Ciprofloxacin', 'Ofloxacin', 'Levofloxacin'], severity: () => 'amber', why: () => 'fluoroquinolones are usually avoided in pregnancy' },
  { generics: ['Cotrimoxazole'], severity: (t) => (t === 1 ? 'red' : 'amber'), why: (t) => (t === 1 ? 'folate antagonist in the first trimester' : 'cotrimoxazole is usually avoided in pregnancy') },
];
const ANTITHROMBOTIC = ['Aspirin', 'Clopidogrel', 'Warfarin'];

function drugOf(m) {
  return getDrug(m.generic);
}
const classesOf = (m) => drugOf(m)?.classes || [];
const isNsaid = (m) => classesOf(m).includes('nsaid');

/** Per-dose amount in the drug's unit (mg for syrups via concentration). null if unknown. */
export function perDoseAmount(med) {
  if (med.strengthValue == null) return null;
  if (med.perMl) {
    if (med.doseUnit !== 'ml' || med.doseValue == null) return null;
    return (med.strengthValue / med.perMl) * med.doseValue;
  }
  const count = med.doseValue != null && med.doseUnit !== 'ml' ? med.doseValue : 1;
  return med.strengthValue * count;
}

const round = (n) => Math.round(n * 10) / 10;
const fmt = (n) => (Number.isInteger(round(n)) ? String(round(n)) : String(round(n)));

function firstName(patient) {
  return String(patient?.name || 'patient').split(/\s+/)[0];
}

/**
 * The medicines an allergy entry names, lower case: "Brufen" -> brufen (a brand, resolved by getDrug),
 * "Paracetamol (rash)" -> paracetamol, "Penicillin, Sulpha" -> both. Never a regular expression built
 * from what was typed (a "[" in it used to crash every check).
 */
function allergyNames(text) {
  return String(text || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, ' ').split(/[,;/+&]|\band\b/).map((x) => x.replace(/[^\p{L}\p{N}\s-]/gu, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
}

export function checkSafety(draft, patient = {}, { today } = {}) {
  const flags = [];
  const meds = draft.medicines || [];
  const age = patient.age ?? null;
  const w = weightForDose(draft, patient, today);
  const weight = w.kg;
  const name = firstName(patient);
  // Three tiers (alert fatigue): RED pops up for the doctor and blocks approval; YELLOW (fill in) blocks
  // quietly by the row; AMBER is one folded line by the medicine and never blocks or pops up.
  const add = (f) => flags.push({ spoken: null, source: null, ...f, rule: RULE_NAME[f.code] || f.code, alert: f.severity === 'red', blocking: f.blocking ?? f.severity === 'red', id: `${f.code}:${f.medId ?? 'all'}${f.key ? `:${f.key}` : ''}` });
  const RECORD = 'patient record';

  // Regular medicines the patient keeps taking (draft copies of the same generic replace them).
  const draftGenerics = new Set(meds.map((m) => m.generic));
  const ongoing = (patient.currentMeds || []).filter((m) => !draftGenerics.has(getDrug(m.generic)?.generic || m.generic));

  for (const med of meds) {
    const drug = drugOf(med);

    // ---- a name that is not in the medicine list at all ----
    if (med.notInList && !getDrug(med.generic)) {
      add({ medId: med.id, severity: 'red', code: 'not_in_list', message: `${med.generic} is not in the medicine list. Check the name (Change), remove it, or override with a reason if you are sure.`, source: med.spoken ? `heard: “${med.spoken}”` : 'what was said this visit' });
      continue; // no dose or interaction checks are possible for an unknown medicine
    }
    // ---- ambiguous drug name (an own medicine added from "not in the list" is no longer unclear) ----
    if (med.ambiguous?.length && !(med.notInList && getDrug(med.generic))) {
      const q = med.ambiguous.length > 1 ? `${med.ambiguous.join(' ya ')}?` : `${med.ambiguous[0]}? Please confirm.`;
      add({ medId: med.id, severity: 'red', code: 'ambiguous', message: `Unclear medicine name: ${q}`, spoken: q, source: med.spoken ? `heard: “${med.spoken}”` : "what was said this visit" });
      continue; // other checks wait until the name is confirmed
    }

    // ---- allergy ----
    for (const al of patient.allergies || []) {
      const group = ALLERGY_GROUPS.find((g) => g.match.test(al.name));
      const byClass = group && classesOf(med).some((c) => group.classes.includes(c));
      const byName = !byClass && drug && allergyNames(al.name).some((n) => n === drug.generic.toLowerCase() || getDrug(n)?.generic === drug.generic);
      if (byClass || byName) {
        const what = byClass ? group.label : al.name.toLowerCase();
        add({
          medId: med.id, severity: 'red', code: 'allergy', key: al.name,
          message: `Allergy: ${patient.name || 'patient'} is allergic to ${al.name}${al.reaction ? ` (${al.reaction.toLowerCase()})` : ''}. ${med.generic} belongs to the ${what} group.`,
          spoken: `Dhyan dein: ${name} ko ${what} se allergy hai.`,
          source: `${RECORD}: allergies`,
        });
      }
      // Low cross-reactivity: penicillin allergy + cephalosporin.
      if (group?.label === 'penicillin' && classesOf(med).includes('cephalosporin')) {
        add({ medId: med.id, severity: 'amber', code: 'allergy_cross', key: al.name, message: `Penicillin allergy: small risk of cross-reaction with ${med.generic}.`, source: `${RECORD}: allergies` });
      }
    }

    // ---- missing fields: please confirm, never guessed ----
    const missing = missingFields(med);
    if (missing.length) {
      add({ medId: med.id, severity: 'yellow', code: 'missing', blocking: true, message: `Please confirm ${missing.join(', ')} for ${med.generic}.` });
    }

    const perDose = perDoseAmount(med);
    const perDay = dosesPerDay(med.frequency);

    // ---- child dose (under 12) ----
    if (age !== null && age < 12 && drug?.peds) {
      if (!weight) {
        // A quiet prompt, never a guess: say or type the weight ("wazan 22 kilo") and the dose is checked.
        add({ medId: med.id, severity: 'yellow', code: 'weight_needed', blocking: true, message: `Weight needed: ${name} is ${age}; the ${med.generic} dose is checked against a weight from the last 30 days.`, source: w.source });
      } else if (perDose != null) {
        const { minMgKg, maxMgKg, maxDosesPerDay } = drug.peds;
        const lo = minMgKg * weight, hi = maxMgKg * weight;
        const mgkg = perDose / weight;
        const range = `${weight} kg → ${fmt(lo)}–${fmt(hi)} ${drug.unit} per dose`;
        if (mgkg > maxMgKg * 1.05) {
          add({
            medId: med.id, severity: 'red', code: 'child_dose',
            message: `${med.generic} ${fmt(perDose)} ${drug.unit} per dose is too high for a ${age}-year-old of ${weight} kg (${fmt(mgkg)} mg/kg; max ${maxMgKg} mg/kg). ${range}.`,
            spoken: `Dhyan dein: ${med.generic} ki dose ${weight} kilo ke bachche ke liye zyada hai.`,
            source: `${weight} kg (${w.source}) → max ${maxMgKg} mg/kg per dose; age ${age} (${RECORD})`,
          });
        } else if (mgkg < minMgKg * 0.8) {
          add({ medId: med.id, severity: 'amber', code: 'child_dose_low', message: `${med.generic} dose looks low for ${weight} kg (${fmt(mgkg)} mg/kg). ${range}.`, source: `weight ${weight} kg (${w.source}); min ${minMgKg} mg/kg per dose` });
        }
        if (perDay && perDay > maxDosesPerDay) {
          add({ medId: med.id, severity: 'red', code: 'child_frequency', message: `${med.generic}: at most ${maxDosesPerDay} doses a day for a child.`, source: `age ${age} (${RECORD}); frequency as written` });
        }
      }
    }

    // ---- dose sanity (adult maximums) ----
    if (drug && perDose != null && med.strengthUnit && med.strengthUnit === drug.unit) {
      if (perDose > drug.maxSingle) {
        add({ medId: med.id, severity: 'red', code: 'max_single', message: `${med.generic} ${fmt(perDose)} ${drug.unit} per dose is above the maximum of ${drug.maxSingle} ${drug.unit}.`, spoken: `Dhyan dein: ${med.generic} ki dose zyada hai.`, source: 'dose as written; limit from the drug table' });
      } else if (perDay && perDose * perDay > drug.maxDaily) {
        add({ medId: med.id, severity: 'red', code: 'max_daily', message: `${med.generic} ${fmt(perDose * perDay)} ${drug.unit} a day is above the daily maximum of ${drug.maxDaily} ${drug.unit}.`, spoken: `Dhyan dein: ${med.generic} din bhar mein zyada ho raha hai.`, source: 'dose and frequency as written; limit from the drug table' });
      } else if (!med.perMl && med.strengthValue != null && drug.strengths?.length && !drug.strengths.includes(med.strengthValue) && !(age !== null && age < 12)) {
        add({ medId: med.id, severity: 'amber', code: 'unusual_strength', message: `${med.generic} ${med.strength} is not a usual strength (usual: ${drug.strengths.join(', ')} ${drug.unit}).`, source: 'strength as written; usual strengths from the drug table' });
      }
    }
    if (med.frequency && /x\/day$/.test(med.frequency)) {
      add({ medId: med.id, severity: 'red', code: 'max_frequency', message: `${med.generic}: ${med.frequency} is more often than usual. Please confirm.`, source: 'frequency as written' });
    }

    // ---- pregnancy ----
    if (patient.pregnancy?.status === 'pregnant') {
      const t = patient.pregnancy.trimester ?? null;
      const rule = PREGNANCY_RULES.find((x) => x.generics.includes(med.generic));
      if (rule) {
        const sev = rule.severity(t);
        add({
          medId: med.id, severity: sev, code: 'pregnancy',
          message: `Pregnant${t ? ` (trimester ${t})` : ''}: ${med.generic}: ${rule.why(t)}.${PREG_NOTE}`,
          spoken: `Dhyan dein: patient pregnant hai. ${med.generic} nahi.`,
          source: patient.pregnancy.source === 'voice' ? 'pregnancy said this visit' : patient.pregnancy.source === 'tap' ? 'pregnancy set on the health card' : `${RECORD}: pregnancy`,
        });
      }
    }

    // ---- elderly + NSAID ----
    if (age !== null && age >= 65 && ELDERLY_NSAIDS.includes(med.generic)) {
      add({ medId: med.id, severity: 'amber', code: 'elderly_nsaid', message: `Age ${age}: ${med.generic} (NSAID) raises the risk of stomach bleeding, kidney injury and higher BP in older patients.`, spoken: `Dhyan dein: ${age} saal ki umar mein ${med.generic} se pet aur kidney ka khatra hai.`, source: `age ${age} (${RECORD})` });
    }
  }

  // ---- interactions (new medicine with another new or ongoing medicine) ----
  const all = [...meds.filter((m) => !m.ambiguous?.length).map((m) => ({ ...m, isNew: true })), ...ongoing.map((m) => ({ ...m, isNew: false }))];
  const has = (generic) => all.filter((m) => m.generic === generic || getDrug(m.generic)?.generic === generic);
  const label = (m) => `${getDrug(m.generic)?.generic || m.generic}${m.isNew ? '' : ' (regular)'}`;

  for (const nsaid of all.filter((m) => m.isNew && isNsaid(m))) {
    const partners = ANTITHROMBOTIC.flatMap(has).filter((p) => p !== nsaid);
    if (partners.length) {
      const severe = partners.some((p) => getDrug(p.generic)?.generic === 'Warfarin') || partners.length >= 2;
      add({
        medId: nsaid.id, severity: severe ? 'red' : 'amber', code: 'bleeding_risk',
        message: `Bleeding risk: ${nsaid.generic} with ${partners.map(label).join(' + ')}.`,
        spoken: `Dhyan dein: ${nsaid.generic} aur ${partners.map((p) => getDrug(p.generic)?.generic || p.generic).join(' aur ')} se bleeding ka khatra hai.`,
        source: partners.some((p) => !p.isNew) ? `${RECORD}: regular medicines` : 'this prescription',
      });
    }
  }
  const pair = (a, bList, severity, code, why) => {
    for (const x of has(a)) {
      for (const b of bList.flatMap(has)) {
        if (!x.isNew && !b.isNew) continue;
        const target = x.isNew ? x : b;
        add({ medId: target.id, severity, code, key: `${x.generic}-${b.generic}`, message: `${label(x)} + ${label(b)}: ${why}`, spoken: `Dhyan dein: ${x.generic} aur ${b.generic} saath mein nahi.`, source: !x.isNew || !b.isNew ? `${RECORD}: regular medicines` : 'this prescription' });
      }
    }
  };
  pair('Warfarin', ['Metronidazole', 'Ciprofloxacin'], 'red', 'interaction', 'raises INR and bleeding risk.');
  pair('Clopidogrel', ['Omeprazole', 'Esomeprazole'], 'amber', 'interaction', 'reduces the effect of clopidogrel; pantoprazole is preferred.');
  pair('Atorvastatin', ['Clarithromycin'], 'amber', 'interaction', 'raises statin levels (muscle damage risk).');

  // ---- duplicates ----
  const seen = new Map();
  for (const med of meds) {
    if (seen.has(med.generic)) {
      const first = seen.get(med.generic);
      add({
        medId: med.id, severity: 'red', code: 'duplicate',
        message: `Duplicate: ${med.generic} is already in this prescription${first.brand || med.brand ? ` (${[first.brand, med.brand].filter(Boolean).join(' and ')} are the same salt)` : ''}.`,
        spoken: `Dhyan dein: ${med.generic} do baar likha hai.`,
        source: 'this prescription',
      });
    } else seen.set(med.generic, med);
  }
  const CLASS_DUP = ['nsaid', 'ppi', 'antihistamine', 'macrolide', 'penicillin', 'cephalosporin', 'fluoroquinolone', 'statin', 'arb', 'ccb', 'sulfonylurea', 'beta-blocker', 'ace-inhibitor', 'h2-blocker'];
  for (const cls of CLASS_DUP) {
    const inClass = meds.filter((m) => classesOf(m).includes(cls));
    const generics = [...new Set(inClass.map((m) => m.generic))];
    if (generics.length >= 2) {
      const last = inClass.findLast((m) => m.generic === generics.at(-1));
      add({ medId: last.id, severity: 'amber', code: 'class_duplicate', key: cls, message: `Two medicines of the same class (${cls}): ${generics.join(' and ')}.`, source: 'this prescription' });
    }
  }
  for (const med of meds) {
    if (med.source === 'repeat') continue;
    const cur = (patient.currentMeds || []).find((c) => (getDrug(c.generic)?.generic || c.generic) === med.generic);
    if (cur) add({ medId: med.id, severity: 'amber', code: 'already_taking', message: `${patient.name || 'Patient'} already takes ${cur.generic} ${cur.strength || ''} regularly.`.replace(/\s+\./, '.'), source: `${RECORD}: regular medicines` });
  }

  // ---- overrides ----
  for (const f of flags) {
    // An override covers the flag as it read when the doctor overrode it: a changed dose or frequency
    // changes the message, and the flag blocks again. (Older overrides were a bare reason string.)
    const o = draft.overrides?.[f.id];
    const reason = typeof o === 'string' ? o : o?.reason;
    if (reason && (typeof o === 'string' || !o.message || o.message === f.message)) {
      f.overridden = true;
      f.overrideReason = reason;
      f.blocking = false;
    }
  }
  const order = { red: 0, yellow: 1, amber: 2 };
  return flags.sort((a, b) => order[a.severity] - order[b.severity]);
}

/** Approval is allowed only when no blocking flag remains. */
export function canApprove(flags) {
  return !flags.some((f) => f.blocking);
}
