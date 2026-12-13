// Drug list: ~60 common Indian OPD generics with class, usual strengths, per-drug maximums,
// paediatric mg/kg ranges and brand -> generic aliases. Prototype reference data only:
// values are conservative adult OPD limits for flagging, not prescribing guidance.
import { normalize, phonetic, similarity, transliterate, DEVANAGARI } from './text.js';

// unit: unit of `strengths` and maxima. maxSingle / maxDaily in that unit.
// peds: per-dose mg/kg range and max doses a day (checked for patients under 12).
// spoken: extra spellings / Devanagari forms the doctor might say.
export const DRUGS = [
  // ---- analgesics / NSAIDs ----
  { generic: 'Paracetamol', classes: ['analgesic'], unit: 'mg', form: 'tablet', strengths: [500, 650, 1000], maxSingle: 1000, maxDaily: 4000,
    peds: { minMgKg: 10, maxMgKg: 15, maxDosesPerDay: 4 }, syrups: ['120 mg/5 ml', '250 mg/5 ml'],
    brands: ['Dolo', 'Crocin', 'Calpol', 'Pacimol'], spoken: ['paracetamol', 'pcm', 'पॅरासिटामॉल', 'पैरासिटामोल', 'पेरासिटामोल'] },
  { generic: 'Ibuprofen', classes: ['nsaid'], unit: 'mg', form: 'tablet', strengths: [200, 400, 600], maxSingle: 800, maxDaily: 2400,
    peds: { minMgKg: 5, maxMgKg: 10, maxDosesPerDay: 4 }, syrups: ['100 mg/5 ml'], brands: ['Brufen', 'Ibugesic'], spoken: ['आयबुप्रोफेन', 'इबुप्रोफेन'] },
  { generic: 'Diclofenac', classes: ['nsaid'], unit: 'mg', form: 'tablet', strengths: [50, 75, 100], maxSingle: 100, maxDaily: 150, brands: ['Voveran', 'Voltaren'], spoken: ['डायक्लोफेनाक'] },
  { generic: 'Aceclofenac', classes: ['nsaid'], unit: 'mg', form: 'tablet', strengths: [100, 200], maxSingle: 200, maxDaily: 200, brands: ['Zerodol', 'Hifenac'] },
  { generic: 'Mefenamic Acid', classes: ['nsaid'], unit: 'mg', form: 'tablet', strengths: [250, 500], maxSingle: 500, maxDaily: 1500, brands: ['Meftal'], spoken: ['mefenamic'] },
  { generic: 'Naproxen', classes: ['nsaid'], unit: 'mg', form: 'tablet', strengths: [250, 500], maxSingle: 500, maxDaily: 1000, brands: ['Naprosyn'] },
  { generic: 'Tramadol', classes: ['opioid'], unit: 'mg', form: 'tablet', strengths: [50, 100], maxSingle: 100, maxDaily: 400, brands: ['Tramazac', 'Contramal'] },
  { generic: 'Aspirin', classes: ['antiplatelet', 'salicylate'], unit: 'mg', form: 'tablet', strengths: [75, 150, 325], maxSingle: 650, maxDaily: 4000, brands: ['Ecosprin', 'Disprin'], spoken: ['एस्पिरिन', 'ऍस्पिरिन'] },

  // ---- antibiotics ----
  { generic: 'Amoxicillin', classes: ['penicillin', 'antibiotic'], unit: 'mg', form: 'capsule', strengths: [250, 500], maxSingle: 1000, maxDaily: 3000,
    peds: { minMgKg: 8, maxMgKg: 30, maxDosesPerDay: 3 }, syrups: ['125 mg/5 ml', '250 mg/5 ml'], brands: ['Mox', 'Novamox', 'Amoxil'], spoken: ['amoxycillin', 'अमोक्सिसिलिन', 'अमॉक्सिसिलिन'] },
  { generic: 'Amoxicillin + Clavulanic Acid', classes: ['penicillin', 'antibiotic'], unit: 'mg', form: 'tablet', strengths: [375, 625, 1000], maxSingle: 1000, maxDaily: 3000,
    brands: ['Augmentin', 'Clavam', 'Moxclav'], spoken: ['amoxiclav', 'co-amoxiclav', 'amoxicillin clavulanic acid', 'amoxicillin clavulanate'] },
  { generic: 'Ampicillin', classes: ['penicillin', 'antibiotic'], unit: 'mg', form: 'capsule', strengths: [250, 500], maxSingle: 1000, maxDaily: 4000, brands: ['Roscillin'] },
  { generic: 'Cloxacillin', classes: ['penicillin', 'antibiotic'], unit: 'mg', form: 'capsule', strengths: [250, 500], maxSingle: 1000, maxDaily: 4000, brands: ['Klox'] },
  { generic: 'Azithromycin', classes: ['macrolide', 'antibiotic'], unit: 'mg', form: 'tablet', strengths: [250, 500], maxSingle: 500, maxDaily: 500,
    peds: { minMgKg: 5, maxMgKg: 10, maxDosesPerDay: 1 }, syrups: ['200 mg/5 ml'], brands: ['Azee', 'Azithral', 'Zithromax'], spoken: ['azithro', 'azith', 'अझिथ्रोमायसिन', 'अजिथ्रोमाइसिन', 'अझिथ'] },
  { generic: 'Clarithromycin', classes: ['macrolide', 'antibiotic'], unit: 'mg', form: 'tablet', strengths: [250, 500], maxSingle: 500, maxDaily: 1000, brands: ['Claribid'] },
  { generic: 'Cefixime', classes: ['cephalosporin', 'antibiotic'], unit: 'mg', form: 'tablet', strengths: [100, 200, 400], maxSingle: 400, maxDaily: 400,
    peds: { minMgKg: 4, maxMgKg: 8, maxDosesPerDay: 2 }, brands: ['Taxim-O', 'Zifi'] },
  { generic: 'Cefuroxime', classes: ['cephalosporin', 'antibiotic'], unit: 'mg', form: 'tablet', strengths: [250, 500], maxSingle: 500, maxDaily: 1000, brands: ['Ceftum', 'Zocef'] },
  { generic: 'Cefpodoxime', classes: ['cephalosporin', 'antibiotic'], unit: 'mg', form: 'tablet', strengths: [100, 200], maxSingle: 400, maxDaily: 800, brands: ['Cepodem'] },
  { generic: 'Ciprofloxacin', classes: ['fluoroquinolone', 'antibiotic'], unit: 'mg', form: 'tablet', strengths: [250, 500, 750], maxSingle: 750, maxDaily: 1500, brands: ['Ciplox', 'Cifran'], spoken: ['cipro'] },
  { generic: 'Ofloxacin', classes: ['fluoroquinolone', 'antibiotic'], unit: 'mg', form: 'tablet', strengths: [200, 400], maxSingle: 400, maxDaily: 800, brands: ['Zanocin', 'Oflox'] },
  { generic: 'Levofloxacin', classes: ['fluoroquinolone', 'antibiotic'], unit: 'mg', form: 'tablet', strengths: [250, 500, 750], maxSingle: 750, maxDaily: 750, brands: ['Levoflox', 'Glevo'] },
  { generic: 'Doxycycline', classes: ['tetracycline', 'antibiotic'], unit: 'mg', form: 'capsule', strengths: [100], maxSingle: 200, maxDaily: 200, brands: ['Doxt'] },
  { generic: 'Metronidazole', classes: ['nitroimidazole', 'antibiotic'], unit: 'mg', form: 'tablet', strengths: [200, 400], maxSingle: 800, maxDaily: 2400, brands: ['Flagyl', 'Metrogyl'] },
  { generic: 'Nitrofurantoin', classes: ['nitrofuran', 'antibiotic'], unit: 'mg', form: 'capsule', strengths: [50, 100], maxSingle: 100, maxDaily: 400, brands: ['Niftran', 'Martifur'] },
  { generic: 'Cotrimoxazole', classes: ['sulfonamide', 'antibiotic'], unit: 'mg', form: 'tablet', strengths: [480, 960], maxSingle: 960, maxDaily: 1920, brands: ['Septran', 'Bactrim'], spoken: ['co-trimoxazole'] },
  { generic: 'Albendazole', classes: ['anthelmintic'], unit: 'mg', form: 'tablet', strengths: [400], maxSingle: 400, maxDaily: 800, brands: ['Zentel'] },

  // ---- GI ----
  { generic: 'Pantoprazole', classes: ['ppi'], unit: 'mg', form: 'tablet', strengths: [20, 40], maxSingle: 80, maxDaily: 80, brands: ['Pan', 'Pantocid', 'Pantop'], spoken: ['pantop', 'पॅन्टोप्राझोल', 'पैंटोप्राजोल', 'पॅन', 'पैन', 'पान'] },
  { generic: 'Omeprazole', classes: ['ppi'], unit: 'mg', form: 'capsule', strengths: [20, 40], maxSingle: 40, maxDaily: 80, brands: ['Omez'] },
  { generic: 'Esomeprazole', classes: ['ppi'], unit: 'mg', form: 'tablet', strengths: [20, 40], maxSingle: 40, maxDaily: 80, brands: ['Nexpro', 'Esoz'] },
  { generic: 'Rabeprazole', classes: ['ppi'], unit: 'mg', form: 'tablet', strengths: [10, 20], maxSingle: 20, maxDaily: 40, brands: ['Rablet', 'Razo'] },
  { generic: 'Famotidine', classes: ['h2-blocker'], unit: 'mg', form: 'tablet', strengths: [20, 40], maxSingle: 40, maxDaily: 80, brands: ['Famocid'] },
  { generic: 'Pantoprazole + Domperidone', classes: ['ppi', 'prokinetic'], unit: 'mg', form: 'capsule', strengths: [40], maxSingle: 40, maxDaily: 80, brands: ['Pan-D', 'Pan D', 'Pan DSR', 'Pantocid DSR', 'Pantop D'], spoken: ['pan d', 'pan dsr', 'pantoprazole domperidone', 'पॅन डी', 'पैन डी'] },
  { generic: 'Domperidone', classes: ['prokinetic'], unit: 'mg', form: 'tablet', strengths: [10], maxSingle: 10, maxDaily: 30, brands: ['Domstal'], spoken: ['डॉमपेरिडोन'] },
  { generic: 'Ondansetron', classes: ['antiemetic'], unit: 'mg', form: 'tablet', strengths: [4, 8], maxSingle: 8, maxDaily: 24,
    peds: { minMgKg: 0.1, maxMgKg: 0.15, maxDosesPerDay: 3 }, brands: ['Emeset', 'Ondem'] },
  { generic: 'Loperamide', classes: ['antidiarrhoeal'], unit: 'mg', form: 'capsule', strengths: [2], maxSingle: 4, maxDaily: 16, brands: ['Eldoper', 'Imodium'] },
  { generic: 'Drotaverine', classes: ['antispasmodic'], unit: 'mg', form: 'tablet', strengths: [40, 80], maxSingle: 80, maxDaily: 240, brands: ['Drotin'] },
  { generic: 'Dicyclomine', classes: ['antispasmodic'], unit: 'mg', form: 'tablet', strengths: [10, 20], maxSingle: 20, maxDaily: 80, brands: ['Cyclominol'] },

  // ---- allergy / respiratory ----
  { generic: 'Cetirizine', classes: ['antihistamine'], unit: 'mg', form: 'tablet', strengths: [5, 10], maxSingle: 10, maxDaily: 10, brands: ['Cetzine', 'Okacet', 'Alerid'], spoken: ['सेटिरिझिन', 'सिट्रिजिन'] },
  { generic: 'Levocetirizine', classes: ['antihistamine'], unit: 'mg', form: 'tablet', strengths: [5], maxSingle: 5, maxDaily: 5, brands: ['Levocet', 'Xyzal', 'Teczine'] },
  { generic: 'Fexofenadine', classes: ['antihistamine'], unit: 'mg', form: 'tablet', strengths: [120, 180], maxSingle: 180, maxDaily: 180, brands: ['Allegra'] },
  { generic: 'Montelukast', classes: ['leukotriene-antagonist'], unit: 'mg', form: 'tablet', strengths: [4, 5, 10], maxSingle: 10, maxDaily: 10, brands: ['Montair', 'Romilast'] },
  { generic: 'Salbutamol', classes: ['bronchodilator'], unit: 'mg', form: 'tablet', strengths: [2, 4], maxSingle: 4, maxDaily: 16, brands: ['Asthalin'] },
  { generic: 'Ambroxol', classes: ['mucolytic'], unit: 'mg', form: 'tablet', strengths: [30], maxSingle: 30, maxDaily: 120, brands: ['Ambrodil', 'Mucolite'] },
  { generic: 'Prednisolone', classes: ['steroid'], unit: 'mg', form: 'tablet', strengths: [5, 10, 20, 40], maxSingle: 60, maxDaily: 60,
    peds: { minMgKg: 0.5, maxMgKg: 2, maxDosesPerDay: 2 }, brands: ['Wysolone', 'Omnacortil'] },

  // ---- diabetes ----
  { generic: 'Metformin', classes: ['biguanide', 'antidiabetic'], unit: 'mg', form: 'tablet', strengths: [500, 850, 1000], maxSingle: 1000, maxDaily: 2550, brands: ['Glycomet', 'Glucophage', 'Obimet'], spoken: ['मेटफॉर्मिन', 'मेटफोर्मिन'] },
  { generic: 'Glimepiride', classes: ['sulfonylurea', 'antidiabetic'], unit: 'mg', form: 'tablet', strengths: [1, 2, 4], maxSingle: 4, maxDaily: 8, brands: ['Amaryl', 'Glimy'] },
  { generic: 'Gliclazide', classes: ['sulfonylurea', 'antidiabetic'], unit: 'mg', form: 'tablet', strengths: [40, 80], maxSingle: 160, maxDaily: 320, brands: ['Glizid', 'Reclide'] },
  { generic: 'Sitagliptin', classes: ['dpp4-inhibitor', 'antidiabetic'], unit: 'mg', form: 'tablet', strengths: [50, 100], maxSingle: 100, maxDaily: 100, brands: ['Januvia', 'Istavel'] },
  { generic: 'Vildagliptin', classes: ['dpp4-inhibitor', 'antidiabetic'], unit: 'mg', form: 'tablet', strengths: [50], maxSingle: 50, maxDaily: 100, brands: ['Galvus', 'Jalra'] },

  // ---- cardiovascular ----
  { generic: 'Amlodipine', classes: ['ccb', 'antihypertensive'], unit: 'mg', form: 'tablet', strengths: [2.5, 5, 10], maxSingle: 10, maxDaily: 10, brands: ['Amlong', 'Amlodac', 'Stamlo'], spoken: ['अमलोडिपिन', 'अम्लोडिपिन'] },
  { generic: 'Telmisartan', classes: ['arb', 'antihypertensive'], unit: 'mg', form: 'tablet', strengths: [20, 40, 80], maxSingle: 80, maxDaily: 80, brands: ['Telma', 'Telmikind'] },
  { generic: 'Losartan', classes: ['arb', 'antihypertensive'], unit: 'mg', form: 'tablet', strengths: [25, 50, 100], maxSingle: 100, maxDaily: 100, brands: ['Losar', 'Repace'] },
  { generic: 'Ramipril', classes: ['ace-inhibitor', 'antihypertensive'], unit: 'mg', form: 'capsule', strengths: [2.5, 5, 10], maxSingle: 10, maxDaily: 10, brands: ['Cardace'] },
  { generic: 'Atenolol', classes: ['beta-blocker', 'antihypertensive'], unit: 'mg', form: 'tablet', strengths: [25, 50, 100], maxSingle: 100, maxDaily: 100, brands: ['Aten', 'Tenormin'] },
  { generic: 'Metoprolol', classes: ['beta-blocker', 'antihypertensive'], unit: 'mg', form: 'tablet', strengths: [25, 50, 100], maxSingle: 200, maxDaily: 400, brands: ['Metolar', 'Met XL'] },
  { generic: 'Hydrochlorothiazide', classes: ['thiazide', 'antihypertensive'], unit: 'mg', form: 'tablet', strengths: [12.5, 25], maxSingle: 50, maxDaily: 50, brands: ['Aquazide'] },
  { generic: 'Furosemide', classes: ['loop-diuretic'], unit: 'mg', form: 'tablet', strengths: [20, 40], maxSingle: 80, maxDaily: 160, brands: ['Lasix'] },
  { generic: 'Atorvastatin', classes: ['statin'], unit: 'mg', form: 'tablet', strengths: [10, 20, 40, 80], maxSingle: 80, maxDaily: 80, brands: ['Atorva', 'Lipitor', 'Storvas'] },
  { generic: 'Rosuvastatin', classes: ['statin'], unit: 'mg', form: 'tablet', strengths: [5, 10, 20, 40], maxSingle: 40, maxDaily: 40, brands: ['Rosuvas', 'Rozavel'] },
  { generic: 'Clopidogrel', classes: ['antiplatelet'], unit: 'mg', form: 'tablet', strengths: [75], maxSingle: 300, maxDaily: 300, brands: ['Clopilet', 'Plavix', 'Clopitab'] },
  { generic: 'Warfarin', classes: ['anticoagulant'], unit: 'mg', form: 'tablet', strengths: [1, 2, 5], maxSingle: 10, maxDaily: 10, brands: ['Warf', 'Uniwarfin'] },

  // ---- thyroid / supplements ----
  { generic: 'Levothyroxine', classes: ['thyroid'], unit: 'mcg', form: 'tablet', strengths: [25, 50, 75, 88, 100, 125], maxSingle: 300, maxDaily: 300, brands: ['Thyronorm', 'Eltroxin', 'Thyrox'], spoken: ['thyroxine'] },
  // ORS: no strength (standard WHO composition); dosed in sachets / packets.
  { generic: 'ORS', classes: ['ors'], unit: null, form: 'sachet', strengths: [], noStrength: true, maxSingle: null, maxDaily: null, brands: ['Electral', 'Electral ORS'], spoken: ['oral rehydration salts', 'oral rehydration solution', 'ओआरएस', 'ओ आर एस'] },
  { generic: 'Vitamin D3', classes: ['vitamin'], unit: 'IU', form: 'sachet', strengths: [1000, 60000], maxSingle: 60000, maxDaily: 60000,
    brands: ['Uprise D3', 'Calcirol', 'D-Rise'], spoken: ['cholecalciferol', 'vitamin d'] },
  { generic: 'Calcium + Vitamin D3', classes: ['supplement'], unit: 'mg', form: 'tablet', strengths: [500], maxSingle: 1000, maxDaily: 1500, brands: ['Shelcal', 'Calcimax'] },
  { generic: 'Ferrous Ascorbate', classes: ['iron'], unit: 'mg', form: 'tablet', strengths: [100], maxSingle: 200, maxDaily: 200, brands: ['Orofer XT', 'Livogen'] },
  { generic: 'Folic Acid', classes: ['vitamin'], unit: 'mg', form: 'tablet', strengths: [5], maxSingle: 5, maxDaily: 5, brands: ['Folvite'] },
  { generic: 'Methylcobalamin', classes: ['vitamin'], unit: 'mcg', form: 'tablet', strengths: [500, 1500], maxSingle: 1500, maxDaily: 1500, brands: ['Nurokind', 'Mecobal'], spoken: ['vitamin b12'] },
];

// Keep combining marks (\p{M}): Devanagari vowel signs are marks, and dropping them turned
// "पॅन्टोप्राझोल" into "प न ट प र झ ल", so Devanagari aliases never matched exactly.
const key = (s) => normalize(s).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

// Name index: every generic, brand and spoken alias -> drug.
const NAME_INDEX = [];
for (const d of DRUGS) {
  d.key = key(d.generic);
  NAME_INDEX.push({ name: key(d.generic), drug: d, kind: 'generic' });
  for (const b of d.brands || []) NAME_INDEX.push({ name: key(b), drug: d, kind: 'brand', brand: b });
  for (const s of d.spoken || []) NAME_INDEX.push({ name: key(s), drug: d, kind: 'alias' });
}
NAME_INDEX.sort((a, b) => b.name.split(' ').length - a.name.split(' ').length || b.name.length - a.name.length);

export const ALL_NAMES = NAME_INDEX;

// ---------------------------------------------------------------- doctor's own vocabulary
// Extra spellings / brand names the doctor uses, mapped to a generic in the list (so safety checks
// still apply). Fed into the drug matcher here and into the transcription keywords and GPT prompt.
let customVocab = [];
export function setCustomVocabulary(list) {
  for (let i = NAME_INDEX.length - 1; i >= 0; i--) if (NAME_INDEX[i].custom) NAME_INDEX.splice(i, 1);
  customVocab = [];
  for (const v of list || []) {
    const name = key(v.term || '');
    // "Add to my medicines": a medicine that is not in the list at all becomes known (no dose rules, so no
    // false alerts; allergy / interaction checks need a known class and simply do not apply).
    const drug = v.own ? { generic: v.term.trim(), key: name, classes: [], unit: 'mg', form: 'tablet', strengths: [], maxSingle: Infinity, maxDaily: Infinity, brands: [], own: true } : DRUGS.find((d) => d.generic === v.generic);
    if (!drug || !name) continue;
    customVocab.push({ term: v.term, generic: drug.generic, brand: Boolean(v.brand) });
    NAME_INDEX.push({ name, drug, kind: v.brand ? 'brand' : 'alias', brand: v.brand ? v.term : undefined, custom: true });
  }
  NAME_INDEX.sort((a, b) => b.name.split(' ').length - a.name.split(' ').length || b.name.length - a.name.length);
}
export function getCustomVocabulary() {
  return customVocab.slice();
}

export function getDrug(generic) {
  const k = key(generic);
  return DRUGS.find((d) => d.key === k) || NAME_INDEX.find((n) => n.name === k)?.drug || null;
}

export function hasClass(generic, cls) {
  return Boolean(getDrug(generic)?.classes.includes(cls));
}

/** Words that must never fuzzy-match a drug (common dictation vocabulary). */
const STOPWORDS = new Set(
  `tablet tablets goli golya syrup capsule injection drops cream template prescription patient doctor follow followup
   certificate referral letter medical temperature weight sugar pressure fasting before after morning night daily
   karo kara karna banao banva lagao hatao kadha continue pichli pichhli dawai davai aushadh test tests likho
   paani pani zyada jyada piyo smoking aaram divas diwas mahine mahina hafte saal theek thik summary agla naya
   ratri raat subah sakali dopahar dupari khaane khane jevan jevna baad pehle nantar purvi khaali pet
   vitamin acid orthopaedic orthopedic urine routine profile lipid khokla khansi bukhar taap gala ghasa laal
   aahe hai mein se ka ki ke ko the tha also please wala wali tarikh kilo wazan vajan
   chest clear throat congested congestion lungs normal tender swelling soft abdomen`.split(/\s+/),
);

/**
 * Find drug mentions in a (normalized, numberized) clause.
 * Exact phrase matches win. Words of 4+ letters are fuzzy-matched; if two drugs are close,
 * or the best score is below threshold, the mention is marked ambiguous (never guessed).
 * Returns [{start, end, text, drug, brand, kind, score, ambiguous: [generic...] | null}]
 */
// Look-alike / sound-alike groups (LASA): an inexact match on one of these must ask between the
// siblings when another one also sounds close ("सेफोक्सीम" could be Cefixime or Cefuroxime).
const LASA = [
  ['Cefixime', 'Cefuroxime', 'Cefpodoxime'],
  ['Ciprofloxacin', 'Ofloxacin', 'Levofloxacin'],
  ['Cetirizine', 'Levocetirizine'],
  ['Pantoprazole', 'Omeprazole', 'Esomeprazole', 'Rabeprazole'],
  ['Glimepiride', 'Gliclazide'],
  ['Sitagliptin', 'Vildagliptin'],
  ['Atorvastatin', 'Rosuvastatin'],
  ['Amoxicillin', 'Ampicillin'],
  ['Diclofenac', 'Aceclofenac'],
  ['Metoprolol', 'Atenolol'],
];
const LASA_OF = new Map(LASA.flatMap((g) => g.map((x) => [x, g])));
export const LASA_SURE = 0.95; // inexact matches below this, with a sibling at >= LASA_SIBLING, are asked
export const LASA_SIBLING = 0.7;

export function findDrugMentions(clause, { fuzzy = true } = {}) {
  const text = clause;
  const tokens = [];
  const re = /[\p{L}\p{M}][\p{L}\p{M}\p{N}]*/gu;
  let m;
  while ((m = re.exec(text))) tokens.push({ w: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });

  const mentions = [];
  const used = new Set();
  const followedByNumber = (endIdx) => /^[\s,]*\d/.test(text.slice(endIdx));

  // 1) Exact matches, longest first (multi-word names such as "mefenamic acid", "uprise d3").
  for (let i = 0; i < tokens.length; i++) {
    if (used.has(i)) continue;
    for (const entry of NAME_INDEX) {
      const parts = entry.name.split(' ');
      if (i + parts.length > tokens.length) continue;
      let ok = true;
      for (let j = 0; j < parts.length; j++) {
        const tok = tokens[i + j].w;
        if (used.has(i + j) || tok !== parts[j]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const end = tokens[i + parts.length - 1].end;
      // Very short brands ("Pan", "Mox") only count when a strength follows ("Pan 40"); a generic such as "ORS" always counts.
      if (entry.name.length <= 3 && entry.kind !== 'generic' && !followedByNumber(end)) continue;
      for (let j = 0; j < parts.length; j++) used.add(i + j);
      mentions.push({ start: tokens[i].start, end, text: text.slice(tokens[i].start, end), drug: entry.drug, kind: entry.kind, brand: entry.brand || null, score: 1, ambiguous: null });
      break;
    }
  }

  // 2) Fuzzy matches for remaining tokens.
  if (fuzzy) {
    for (let i = 0; i < tokens.length; i++) {
      if (used.has(i)) continue;
      const t = tokens[i];
      const latin = DEVANAGARI.test(t.w) ? transliterate(t.w) : t.w;
      if (latin.replace(/[^a-z]/g, '').length < 4 || STOPWORDS.has(t.w) || STOPWORDS.has(latin)) continue;
      const perDrug = new Map();
      for (const entry of NAME_INDEX) {
        if (entry.name.includes(' ') || entry.name.length < 4) continue;
        const s = similarity(latin, entry.name);
        const prev = perDrug.get(entry.drug);
        if (!prev || s > prev.score) perDrug.set(entry.drug, { score: s, entry });
      }
      const ranked = [...perDrug.entries()].map(([drug, v]) => ({ drug, ...v })).sort((a, b) => b.score - a.score);
      const best = ranked[0];
      if (!best || best.score < 0.7) continue;
      // Without a strength/dose right after it, only accept a near-certain fuzzy match.
      const hasDoseContext = followedByNumber(t.end);
      if (!hasDoseContext && best.score < 0.86) continue;
      const second = ranked[1];
      const close = second && second.score >= 0.72 && best.score - second.score < 0.1;
      used.add(i);
      // Never guess: a Latin-script near-miss ("Losix" ~ Lasix) must be confirmed unless it is a very
      // close spelling variant (>= 0.9). Devanagari names are matched through transliteration, where an
      // identical consonant skeleton (0.86) is strong evidence.
      const minSure = DEVANAGARI.test(t.w) ? 0.8 : 0.9;
      let ambiguous = close ? [best.drug.generic, second.drug.generic] : best.score < minSure ? [best.drug.generic] : null;
      const group = LASA_OF.get(best.drug.generic);
      if (group && best.score < LASA_SURE) {
        const siblings = ranked.filter((r) => r.drug !== best.drug && group.includes(r.drug.generic) && r.score >= LASA_SIBLING).map((r) => r.drug.generic);
        if (siblings.length) ambiguous = [...new Set([...(ambiguous || [best.drug.generic]), ...siblings])];
      }
      mentions.push({
        start: t.start, end: t.end, text: t.w, drug: best.drug,
        kind: best.entry.kind, brand: best.entry.kind === 'brand' ? best.entry.brand : null,
        score: Math.round(best.score * 100) / 100, ambiguous,
      });
    }
  }
  return mentions.sort((a, b) => a.start - b.start);
}

/** Normalise a frequency written in the seed / templates ("Once a week" -> "Weekly"). */
export function normalizeFrequency(f) {
  if (!f) return null;
  const s = String(f).trim();
  if (/^[0-9½.]+(-[0-9½.]+){2,3}$/.test(s)) return s;
  const l = s.toLowerCase();
  if (/once a week|weekly/.test(l)) return 'Weekly';
  if (/sos|as needed|prn/.test(l)) return 'SOS';
  if (/^od$|once daily|once a day/.test(l)) return '1-0-0';
  if (/^bd$|twice/.test(l)) return '1-0-1';
  if (/^tds$|thrice/.test(l)) return '1-1-1';
  return s;
}

/** Doses per day for a frequency pattern (null for SOS/weekly/unknown). */
export function dosesPerDay(freq) {
  if (!freq) return null;
  if (/^[0-9½.]+(-[0-9½.]+){2,3}$/.test(freq)) {
    return freq.split('-').reduce((s, x) => s + (x === '½' ? 0.5 : Number(x)), 0);
  }
  const n = /^(\d+)x\/day$/.exec(freq); // "6x/day": more often than any slot pattern, still counted for the daily maximum
  if (n) return Number(n[1]);
  return null;
}

/** Parse a strength string like "650 mg", "50 mcg", "60000 IU", "250 mg/5 ml". */
export function parseStrength(str) {
  const s = String(str ?? '').toLowerCase();
  const conc = /(\d+(?:\.\d+)?)\s*mg\s*\/\s*(\d+(?:\.\d+)?)\s*ml/.exec(s);
  if (conc) return { value: Number(conc[1]), unit: 'mg', perMl: Number(conc[2]) };
  const m = /(\d+(?:\.\d+)?)\s*(mg|mcg|iu|g)\b/.exec(s);
  if (m) return { value: Number(m[1]), unit: m[2] === 'iu' ? 'IU' : m[2], perMl: null };
  const k = /(\d+(?:\.\d+)?)\s*k\b/.exec(s);
  if (k) return { value: Number(k[1]) * 1000, unit: 'IU', perMl: null };
  return null;
}

/** "PARACETAMOL 650 mg (Dolo 650)": generic in capitals + strength, brand in brackets if said. */
export function printName(med) {
  const generic = String(med.generic || '').toUpperCase();
  const strength = med.strength ? ` ${med.strength}` : '';
  const form = med.form === 'syrup' ? ' SYRUP' : '';
  return `${generic}${form}${strength}${med.brand ? ` (${med.brand})` : ''}`;
}
