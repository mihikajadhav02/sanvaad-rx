// Safety rules. Always plain code (never the LLM). Unit tested in test/safety.test.js.
//
// checkSafety(draft, patient) -> flags[]
//   flag: { id, medId, severity: 'red' | 'amber' | 'yellow', code, message, spoken, blocking, overridden, overrideReason }
// Red flags block approval until the medicine is changed/removed or the doctor overrides with a reason.
// Yellow "please confirm" flags for missing fields also block (nothing is ever guessed).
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

export function checkSafety(draft, patient = {}) {
  const flags = [];
  const meds = draft.medicines || [];
  const age = patient.age ?? null;
  const weight = draft.vitals?.weightKg ?? patient.weightKg ?? null;
  const name = firstName(patient);
  const add = (f) => flags.push({ blocking: f.severity === 'red', spoken: null, ...f, id: `${f.code}:${f.medId ?? 'all'}${f.key ? `:${f.key}` : ''}` });

  // Regular medicines the patient keeps taking (draft copies of the same generic replace them).
  const draftGenerics = new Set(meds.map((m) => m.generic));
  const ongoing = (patient.currentMeds || []).filter((m) => !draftGenerics.has(getDrug(m.generic)?.generic || m.generic));

  for (const med of meds) {
    const drug = drugOf(med);

    // ---- ambiguous drug name ----
    if (med.ambiguous?.length) {
      const q = med.ambiguous.length > 1 ? `${med.ambiguous.join(' ya ')}?` : `${med.ambiguous[0]}? Please confirm.`;
      add({ medId: med.id, severity: 'red', code: 'ambiguous', message: `Unclear medicine name: ${q}`, spoken: q });
      continue; // other checks wait until the name is confirmed
    }

    // ---- allergy ----
    for (const al of patient.allergies || []) {
      const group = ALLERGY_GROUPS.find((g) => g.match.test(al.name));
      const byClass = group && classesOf(med).some((c) => group.classes.includes(c));
      const byName = !group && drug && new RegExp(`\\b${al.name}\\b`, 'i').test(drug.generic);
      if (byClass || byName) {
        const what = group ? group.label : al.name.toLowerCase();
        add({
          medId: med.id, severity: 'red', code: 'allergy', key: al.name,
          message: `Allergy: ${patient.name || 'patient'} is allergic to ${al.name}${al.reaction ? ` (${al.reaction.toLowerCase()})` : ''}. ${med.generic} belongs to the ${what} group.`,
          spoken: `Dhyan dein: ${name} ko ${what} se allergy hai.`,
        });
      }
      // Low cross-reactivity: penicillin allergy + cephalosporin.
      if (group?.label === 'penicillin' && classesOf(med).includes('cephalosporin')) {
        add({ medId: med.id, severity: 'amber', code: 'allergy_cross', key: al.name, message: `Penicillin allergy: small risk of cross-reaction with ${med.generic}.` });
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
        add({ medId: med.id, severity: 'yellow', code: 'weight_needed', blocking: true, message: `Child under 12: weight needed to check the ${med.generic} dose.`, spoken: 'Bachche ka wazan bataiye.' });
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
          });
        } else if (mgkg < minMgKg * 0.8) {
          add({ medId: med.id, severity: 'amber', code: 'child_dose_low', message: `${med.generic} dose looks low for ${weight} kg (${fmt(mgkg)} mg/kg). ${range}.` });
        }
        if (perDay && perDay > maxDosesPerDay) {
          add({ medId: med.id, severity: 'red', code: 'child_frequency', message: `${med.generic}: at most ${maxDosesPerDay} doses a day for a child.` });
        }
      }
    }

    // ---- dose sanity (adult maximums) ----
    if (drug && perDose != null && med.strengthUnit && med.strengthUnit === drug.unit) {
      if (perDose > drug.maxSingle) {
        add({ medId: med.id, severity: 'red', code: 'max_single', message: `${med.generic} ${fmt(perDose)} ${drug.unit} per dose is above the maximum of ${drug.maxSingle} ${drug.unit}.`, spoken: `Dhyan dein: ${med.generic} ki dose zyada hai.` });
      } else if (perDay && perDose * perDay > drug.maxDaily) {
        add({ medId: med.id, severity: 'red', code: 'max_daily', message: `${med.generic} ${fmt(perDose * perDay)} ${drug.unit} a day is above the daily maximum of ${drug.maxDaily} ${drug.unit}.`, spoken: `Dhyan dein: ${med.generic} din bhar mein zyada ho raha hai.` });
      } else if (!med.perMl && med.strengthValue != null && drug.strengths?.length && !drug.strengths.includes(med.strengthValue) && !(age !== null && age < 12)) {
        add({ medId: med.id, severity: 'amber', code: 'unusual_strength', message: `${med.generic} ${med.strength} is not a usual strength (usual: ${drug.strengths.join(', ')} ${drug.unit}).` });
      }
    }
    if (med.frequency && /x\/day$/.test(med.frequency)) {
      add({ medId: med.id, severity: 'red', code: 'max_frequency', message: `${med.generic}: ${med.frequency} is more often than usual. Please confirm.` });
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
          spoken: sev === 'red' ? `Dhyan dein: patient pregnant hai. ${med.generic} nahi.` : null,
        });
      }
    }

    // ---- elderly + NSAID ----
    if (age !== null && age >= 65 && ELDERLY_NSAIDS.includes(med.generic)) {
      add({ medId: med.id, severity: 'amber', code: 'elderly_nsaid', message: `Age ${age}: ${med.generic} (NSAID) raises the risk of stomach bleeding, kidney injury and higher BP in older patients.` });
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
        spoken: severe ? `Dhyan dein: ${nsaid.generic} aur ${partners.map((p) => getDrug(p.generic)?.generic || p.generic).join(' aur ')} se bleeding ka khatra hai.` : null,
      });
    }
  }
  const pair = (a, bList, severity, code, why) => {
    for (const x of has(a)) {
      for (const b of bList.flatMap(has)) {
        if (!x.isNew && !b.isNew) continue;
        const target = x.isNew ? x : b;
        add({ medId: target.id, severity, code, key: `${x.generic}-${b.generic}`, message: `${label(x)} + ${label(b)}: ${why}`, spoken: severity === 'red' ? `Dhyan dein: ${x.generic} aur ${b.generic} saath mein nahi.` : null });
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
      });
    } else seen.set(med.generic, med);
  }
  const CLASS_DUP = ['nsaid', 'ppi', 'antihistamine', 'macrolide', 'penicillin', 'cephalosporin', 'fluoroquinolone', 'statin', 'arb', 'ccb', 'sulfonylurea', 'beta-blocker', 'ace-inhibitor', 'h2-blocker'];
  for (const cls of CLASS_DUP) {
    const inClass = meds.filter((m) => classesOf(m).includes(cls));
    const generics = [...new Set(inClass.map((m) => m.generic))];
    if (generics.length >= 2) {
      const last = inClass.findLast((m) => m.generic === generics.at(-1));
      add({ medId: last.id, severity: 'amber', code: 'class_duplicate', key: cls, message: `Two medicines of the same class (${cls}): ${generics.join(' and ')}.` });
    }
  }
  for (const med of meds) {
    if (med.source === 'repeat') continue;
    const cur = (patient.currentMeds || []).find((c) => (getDrug(c.generic)?.generic || c.generic) === med.generic);
    if (cur) add({ medId: med.id, severity: 'amber', code: 'already_taking', message: `${patient.name || 'Patient'} already takes ${cur.generic} ${cur.strength || ''} regularly.`.replace(/\s+\./, '.') });
  }

  // ---- overrides ----
  for (const f of flags) {
    const reason = draft.overrides?.[f.id];
    if (reason) {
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
