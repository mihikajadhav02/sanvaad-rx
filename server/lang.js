// Patient-facing fixed phrases in Marathi, Hindi and English. Everything the patient hears about
// doses is built from these templates (never free LLM text).
// Marathi lines: for native-speaker review.
import { getDrug, dosesPerDay } from './drugs.js';

export const SPEECH_LANG = { mr: 'mr-IN', hi: 'hi-IN', en: 'en-IN' };

// ---------------------------------------------------------------- consent
export const CONSENT_QUESTION = {
  // Short and plain: says it listens (honest), adds nothing to worry about.
  mr: 'डॉक्टर एक सहाय्यक वापरतात, जो ऐकून तुमची चिठ्ठी लिहितो. चालेल ना?', // for native-speaker review
  hi: 'डॉक्टर एक सहायक इस्तेमाल करते हैं, जो सुनकर आपकी पर्ची लिखता है। ठीक है?',
  en: 'The doctor uses a helper that listens and writes your prescription. Is that okay?',
};
export const CONSENT_RESULT = {
  yes: { mr: 'धन्यवाद.', hi: 'धन्यवाद।', en: 'Thank you.' }, // mr: for native-speaker review
  no: { mr: 'ठीक आहे. फक्त डॉक्टर बोलतील.', hi: 'ठीक है। सिर्फ़ डॉक्टर बोलेंगे।', en: 'Okay. Only the doctor will dictate.' }, // mr: for native-speaker review
};

/** The person who answers consent: the patient, or for a child the family member who gives consent. */
export function consentGiver(patient) {
  if ((patient.age ?? 99) < 18) {
    const f = (patient.family || []).find((x) => x.givesConsent) || (patient.family || [])[0];
    if (f) return { name: f.name, relation: f.relation };
  }
  return { name: patient.name, relation: 'self' };
}

// ---------------------------------------------------------------- numbers
const NUM = {
  mr: { 1: 'एक', 2: 'दोन', 3: 'तीन', 4: 'चार', 5: 'पाच', 6: 'सहा', 7: 'सात', 8: 'आठ', 9: 'नऊ', 10: 'दहा', 12: 'बारा', 14: 'चौदा', 15: 'पंधरा', 20: 'वीस', 21: 'एकवीस', 30: 'तीस', 60: 'साठ', 90: 'नव्वद' },
  hi: { 1: 'एक', 2: 'दो', 3: 'तीन', 4: 'चार', 5: 'पांच', 6: 'छह', 7: 'सात', 8: 'आठ', 9: 'नौ', 10: 'दस', 12: 'बारह', 14: 'चौदह', 15: 'पंद्रह', 20: 'बीस', 21: 'इक्कीस', 30: 'तीस', 60: 'साठ', 90: 'नब्बे' },
  en: { 1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten', 12: 'twelve', 14: 'fourteen', 15: 'fifteen', 20: 'twenty', 30: 'thirty' },
};
const HALF = { mr: { 0.5: 'अर्धा', 1.5: 'दीड', 2.5: 'अडीच', prefix: 'साडे' }, hi: { 0.5: 'आधा', 1.5: 'डेढ़', 2.5: 'ढाई', prefix: 'साढ़े ' }, en: { 0.5: 'half', 1.5: 'one and a half', 2.5: 'two and a half' } };

// Full 1-99 for Marathi and Hindi (irregular in both languages). Marathi: for native-speaker review.
const MR_1_99 = ('एक दोन तीन चार पाच सहा सात आठ नऊ दहा अकरा बारा तेरा चौदा पंधरा सोळा सतरा अठरा एकोणीस वीस ' +
  'एकवीस बावीस तेवीस चोवीस पंचवीस सव्वीस सत्तावीस अठ्ठावीस एकोणतीस तीस एकतीस बत्तीस तेहेतीस चौतीस पस्तीस छत्तीस सदतीस अडतीस एकोणचाळीस चाळीस ' +
  'एक्केचाळीस बेचाळीस त्रेचाळीस चव्वेचाळीस पंचेचाळीस सेहेचाळीस सत्तेचाळीस अठ्ठेचाळीस एकोणपन्नास पन्नास एक्कावन्न बावन्न त्रेपन्न चोपन्न पंचावन्न छप्पन्न सत्तावन्न अठ्ठावन्न एकोणसाठ साठ ' +
  'एकसष्ट बासष्ट त्रेसष्ट चौसष्ट पासष्ट सहासष्ट सदुसष्ट अडुसष्ट एकोणसत्तर सत्तर एकाहत्तर बाहत्तर त्र्याहत्तर चौऱ्याहत्तर पंच्याहत्तर शहात्तर सत्त्याहत्तर अठ्ठ्याहत्तर एकोणऐंशी ऐंशी ' +
  'एक्याऐंशी ब्याऐंशी त्र्याऐंशी चौऱ्याऐंशी पंच्याऐंशी शहाऐंशी सत्त्याऐंशी अठ्ठ्याऐंशी एकोणनव्वद नव्वद एक्याण्णव ब्याण्णव त्र्याण्णव चौऱ्याण्णव पंचाण्णव शहाण्णव सत्त्याण्णव अठ्ठ्याण्णव नव्व्याण्णव').split(' ');
const HI_1_99 = ('एक दो तीन चार पांच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस ' +
  'इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस ' +
  'इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ साठ ' +
  'इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी अस्सी ' +
  'इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे').split(' ');
const EN_UNITS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const EN_TENS = { 2: 'twenty', 3: 'thirty', 4: 'forty', 5: 'fifty', 6: 'sixty', 7: 'seventy', 8: 'eighty', 9: 'ninety' };

/** Whole numbers as words, 1 - 99,999: 650 -> "सहाशे पन्नास" / "छह सौ पचास" / "six hundred and fifty". */
function wholeWords(n, lang) {
  if (!Number.isInteger(n) || n < 1 || n > 99999) return null;
  const under100 = (x) => (lang === 'mr' ? MR_1_99[x - 1] : lang === 'hi' ? HI_1_99[x - 1] : x < 20 ? EN_UNITS[x] : `${EN_TENS[Math.floor(x / 10)]}${x % 10 ? `-${EN_UNITS[x % 10]}` : ''}`);
  const parts = [];
  const th = Math.floor(n / 1000);
  const h = Math.floor((n % 1000) / 100);
  const r = n % 100;
  if (th) parts.push(`${under100(th)} ${{ mr: 'हजार', hi: 'हज़ार', en: 'thousand' }[lang]}`);
  if (h) {
    if (lang === 'mr') parts.push(h === 1 ? 'शंभर' : `${{ 2: 'दोन', 3: 'तीन', 4: 'चार', 5: 'पाच', 6: 'सहा', 7: 'सात', 8: 'आठ', 9: 'नऊ' }[h]}शे`);
    else if (lang === 'hi') parts.push(`${HI_1_99[h - 1]} सौ`);
    else parts.push(`${EN_UNITS[h]} hundred`);
  }
  if (r) parts.push(`${lang === 'en' && parts.length ? 'and ' : ''}${under100(r)}`);
  return parts.join(' ');
}

/** Spoken number: 5 -> "पाच", 6.5 -> "साडेसहा" / "साढ़े छह" / "six and a half", 650 -> "सहाशे पन्नास". */
export function numWord(n, lang) {
  if (NUM[lang][n]) return NUM[lang][n];
  if (HALF[lang][n]) return HALF[lang][n];
  const whole = Math.floor(n);
  if (n - whole === 0.5 && NUM[lang][whole]) return lang === 'en' ? `${NUM.en[whole]} and a half` : `${HALF[lang].prefix}${NUM[lang][whole]}`;
  return wholeWords(n, lang) ?? String(n);
}

/**
 * Text prepared for the patient's voice (not for the screen): Marathi / Hindi in Devanagari with
 * numbers as words, units spelled out, and short comma-separated phrases. Drug names stay as written.
 */
export function speechText(text, lang) {
  let s = String(text ?? '').replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
  if (lang !== 'mr' && lang !== 'hi') return s;
  const unit = { mr: { mg: 'मिलीग्रॅम', mcg: 'मायक्रोग्रॅम', ml: 'मिली', iu: 'युनिट' }, hi: { mg: 'मिलीग्राम', mcg: 'माइक्रोग्राम', ml: 'मिली', iu: 'यूनिट' } }[lang];
  // Only stand-alone numbers: "Vitamin D3" keeps its 3.
  s = s.replace(/(?<![\p{L}\p{M}\d.])(\d+(?:\.\d+)?)\s*(mg|mcg|ml|iu)(?![\p{L}])/giu, (_, n, u) => `${numWord(Number(n), lang)} ${unit[u.toLowerCase()]}`);
  s = s.replace(/(?<![\p{L}\p{M}\d.])(\d+)\/(\d+)(?![\p{L}\d])/gu, (_, a, b) => `${numWord(Number(a), lang)} बाय ${numWord(Number(b), lang)}`); // BP 132/84
  s = s.replace(/(?<![\p{L}\p{M}\d.])\d+(?:\.\d+)?(?![\p{L}\p{M}\d])/gu, (n) => numWord(Number(n), lang));
  // Short phrases: a colon, semicolon or middle dot becomes a comma (a natural breath for the voice).
  s = s.replace(/\s*[:;·]\s*/g, ', ').replace(/,\s*,/g, ',').replace(/\s{2,}/g, ' ');
  return s.trim();
}

// ---------------------------------------------------------------- medicine names
// Devanagari forms so patients who do not read English can read the explanation. Fallback: Latin.
const DEVA = {
  Paracetamol: 'पॅरासिटामॉल', Ibuprofen: 'आयबुप्रोफेन', Diclofenac: 'डायक्लोफेनाक', Aceclofenac: 'असिक्लोफेनाक', Aspirin: 'ॲस्पिरिन',
  Amoxicillin: 'अमॉक्सिसिलिन', 'Amoxicillin + Clavulanic Acid': 'अमॉक्सिसिलिन-क्लॅव्ह्युलानिक ॲसिड', Azithromycin: 'अझिथ्रोमायसिन', Cefixime: 'सेफिक्झिम',
  Ciprofloxacin: 'सिप्रोफ्लॉक्सासिन', Metronidazole: 'मेट्रोनिडाझोल', Nitrofurantoin: 'नायट्रोफ्युरँटॉइन', Doxycycline: 'डॉक्सीसायक्लिन',
  Pantoprazole: 'पॅन्टोप्राझोल', Omeprazole: 'ओमेप्राझोल', Rabeprazole: 'रॅबेप्राझोल', Domperidone: 'डॉम्पेरिडोन', Ondansetron: 'ऑन्डान्सेट्रॉन',
  Cetirizine: 'सेटिरिझिन', Levocetirizine: 'लेव्होसेटिरिझिन', Montelukast: 'मॉन्टेल्युकास्ट', Salbutamol: 'साल्ब्युटामॉल',
  Metformin: 'मेटफॉर्मिन', Glimepiride: 'ग्लिमेपिराइड', Amlodipine: 'अम्लोडिपिन', Telmisartan: 'टेल्मिसार्टन', Losartan: 'लोसार्टन',
  Atorvastatin: 'ॲटोर्व्हास्टॅटिन', Clopidogrel: 'क्लोपिडोग्रेल', Levothyroxine: 'लेव्होथायरॉक्सिन', 'Vitamin D3': 'व्हिटॅमिन डी3',
  'Folic Acid': 'फॉलिक ॲसिड', Prednisolone: 'प्रेडनिसोलोन',
};
// Hindi spellings that differ from the Marathi ones.
const DEVA_HI = { Paracetamol: 'पैरासिटामोल', Amoxicillin: 'अमोक्सिसिलिन', Azithromycin: 'अज़िथ्रोमाइसिन', Pantoprazole: 'पैंटोप्राज़ोल', 'Vitamin D3': 'विटामिन डी3', Aspirin: 'एस्पिरिन' };
const BRAND_DEVA = { Dolo: 'डोलो', Crocin: 'क्रोसिन', Calpol: 'कॅलपोल', Azee: 'अझी', Pan: 'पॅन', Pantocid: 'पॅन्टोसिड', Domstal: 'डॉमस्टाल', Niftran: 'निफ्ट्रान', Thyronorm: 'थायरोनॉर्म', 'Uprise D3': 'अपराइज डी3', Glycomet: 'ग्लायकोमेट', Amlong: 'अमलाँग', Ecosprin: 'इकोस्प्रिन', Clopilet: 'क्लोपिलेट', Atorva: 'ॲटोर्व्हा', Telma: 'टेल्मा', Cetzine: 'सेटझिन', Brufen: 'ब्रुफेन', Augmentin: 'ऑगमेंटिन' };

export function medName(generic, lang) {
  if (lang === 'en') return generic;
  return (lang === 'hi' && DEVA_HI[generic]) || DEVA[generic] || generic;
}
/** Brand as the patient knows the pack: "Dolo 650" -> "डोलो" (the strength is on the prescription). */
function brandName(brand, lang) {
  if (!brand) return brand;
  const base = brand.replace(/\s*[\d.]+\s*k?$/i, '').trim() || brand;
  if (lang === 'en') return base;
  const deva = BRAND_DEVA[base] || base;
  // Hindi spells the "æ" sound with ै (पैन), Marathi with ॅ (पॅन).
  return lang === 'hi' ? deva.replace(/ॅ/g, 'ै').replace(/ॲ/g, 'ऐ') : deva;
}

// ---------------------------------------------------------------- dosing phrases
const FREQ = {
  '1-1-1': { mr: 'सकाळी, दुपारी आणि रात्री', hi: 'सुबह, दोपहर और रात', en: 'in the morning, afternoon and at night' },
  '1-0-1': { mr: 'सकाळी आणि रात्री', hi: 'सुबह और रात', en: 'in the morning and at night' },
  '1-0-0': { mr: 'सकाळी', hi: 'सुबह', en: 'in the morning' },
  '0-1-0': { mr: 'दुपारी', hi: 'दोपहर में', en: 'in the afternoon' },
  '0-0-1': { mr: 'रात्री', hi: 'रात को', en: 'at night' },
  '1-1-0': { mr: 'सकाळी आणि दुपारी', hi: 'सुबह और दोपहर', en: 'in the morning and afternoon' },
  '0-1-1': { mr: 'दुपारी आणि रात्री', hi: 'दोपहर और रात', en: 'in the afternoon and at night' },
  '1-1-1-1': { mr: 'दिवसातून चार वेळा', hi: 'दिन में चार बार', en: 'four times a day' },
  SOS: { mr: 'गरज लागेल तेव्हाच', hi: 'ज़रूरत पड़ने पर ही', en: 'only when needed' },
  Weekly: { mr: 'आठवड्यातून एकदा', hi: 'हफ़्ते में एक बार', en: 'once a week' },
};
const FOOD = {
  After: { mr: 'जेवणानंतर', hi: 'खाने के बाद', en: 'after food' },
  Before: { mr: 'जेवणापूर्वी, उपाशीपोटी', hi: 'खाने से पहले, खाली पेट', en: 'before food, on an empty stomach' },
  Any: { mr: 'जेवणाआधी किंवा नंतर', hi: 'खाने से पहले या बाद', en: 'with or without food' },
};
const UNIT = {
  tablet: { mr: 'गोळी', hi: 'गोली', en: ['tablet', 'tablets'] },
  capsule: { mr: 'कॅप्सूल', hi: 'कैप्सूल', en: ['capsule', 'capsules'] },
  sachet: { mr: 'पुडी', hi: 'पाउच', en: ['sachet', 'sachets'] },
};

export function durationPhrase(days, lang) {
  if (days == null) return null;
  if (days >= 30 && days % 30 === 0) {
    const n = days / 30;
    return { mr: `${numWord(n, 'mr')} ${n === 1 ? 'महिना' : 'महिने'}`, hi: `${numWord(n, 'hi')} ${n === 1 ? 'महीना' : 'महीने'}`, en: `for ${numWord(n, 'en')} month${n === 1 ? '' : 's'}` }[lang];
  }
  if (days >= 7 && days % 7 === 0) {
    const n = days / 7;
    return { mr: `${numWord(n, 'mr')} ${n === 1 ? 'आठवडा' : 'आठवडे'}`, hi: `${numWord(n, 'hi')} ${n === 1 ? 'हफ़्ता' : 'हफ़्ते'}`, en: `for ${numWord(n, 'en')} week${n === 1 ? '' : 's'}` }[lang];
  }
  return { mr: `${numWord(days, 'mr')} ${days === 1 ? 'दिवस' : 'दिवस'}`, hi: `${numWord(days, 'hi')} दिन`, en: `for ${numWord(days, 'en')} day${days === 1 ? '' : 's'}` }[lang];
}

/** The unit the doctor confirmed (a "1 tablet" dose of a sachet medicine is a tablet), else the form. */
const unitOf = (m) => (['tablet', 'capsule', 'sachet'].includes(m.doseUnit) ? m.doseUnit : m.form);

const SLOT_WORD = {
  mr: ['सकाळी', 'दुपारी', 'संध्याकाळी', 'रात्री'], hi: ['सुबह', 'दोपहर', 'शाम', 'रात'], en: ['in the morning', 'in the afternoon', 'in the evening', 'at night'],
};
/**
 * Uneven or split doses spelled out slot by slot: "2-0-1" -> "सकाळी दोन गोळ्या, रात्री एक गोळी",
 * "½-0-½" -> "in the morning half a tablet, at night half a tablet". Null for an even pattern.
 */
function slotAmounts(m, lang) {
  const f = m.frequency || '';
  if (!/^[\d½.]+(-[\d½.]+){2,3}$/.test(f) || m.form === 'syrup' || m.doseUnit === 'ml') return null;
  const counts = f.split('-').map((x) => (x === '½' ? 0.5 : Number(x)));
  const given = counts.filter((c) => c);
  if (given.every((c) => c === 1) && FREQ[f]) return null; // the usual wording already says it
  const per = m.doseValue && m.doseUnit !== 'ml' ? m.doseValue : 1;
  const u = UNIT[unitOf(m)] || UNIT.tablet;
  const words = counts.length === 4 ? SLOT_WORD[lang] : [SLOT_WORD[lang][0], SLOT_WORD[lang][1], SLOT_WORD[lang][3]];
  const one = (n) => {
    // गोळी / गोली are feminine: "अर्धी गोळी", "आधी गोली".
    const w = n === 0.5 && lang === 'mr' && u.mr === 'गोळी' ? 'अर्धी' : n === 0.5 && lang === 'hi' && u.hi === 'गोली' ? 'आधी' : numWord(n, lang);
    if (lang === 'en') return n === 0.5 ? `half a ${u.en[0]}` : `${w} ${n <= 1 ? u.en[0] : u.en[1]}`;
    const plural = n > 1 && lang === 'mr' && u.mr === 'गोळी' ? 'गोळ्या' : n > 1 && lang === 'hi' && u.hi === 'गोली' ? 'गोलियां' : u[lang];
    return `${w} ${plural}`;
  };
  return counts.map((c, i) => (c ? `${words[i]} ${one(c * per)}` : null)).filter(Boolean).join(', ');
}

/** "एक-एक गोळी" / "6.5 ml" etc.: the amount per dose. */
function amountPhrase(m, lang, multi) {
  if (m.form === 'syrup' || m.doseUnit === 'ml') {
    const ml = m.doseValue ?? null;
    if (ml == null) return { mr: 'डॉक्टरांनी सांगितल्याप्रमाणे', hi: 'डॉक्टर के बताए अनुसार', en: 'as the doctor said' }[lang];
    const w = numWord(ml, lang);
    return { mr: `${multi ? `${w}-${w}` : w} मिली`, hi: `${multi ? `${w}-${w}` : w} ml`, en: `${w} ml${multi ? ' each time' : ''}` }[lang];
  }
  const count = m.doseValue && m.doseUnit !== 'ml' ? m.doseValue : 1;
  const u = UNIT[unitOf(m)] || UNIT.tablet;
  if (lang === 'en') return `${count === 0.5 ? `half a ${u.en[0]}` : `${numWord(count, 'en')} ${count <= 1 ? u.en[0] : u.en[1]}`}${multi ? ' each time' : ''}`;
  const w = count === 0.5 && u === UNIT.tablet ? (lang === 'mr' ? 'अर्धी' : 'आधी') : numWord(count, lang);
  return `${multi ? `${w}-${w}` : w} ${u[lang]}`;
}

/** Morning / afternoon / night slots for the dose chart (sun, sun-high, moon icons). */
export function doseChart(m) {
  const f = m.frequency || '';
  if (/^[\d½.]+(-[\d½.]+){2}$/.test(f)) {
    const [mo, af, ni] = f.split('-');
    return { morning: mo !== '0', afternoon: af !== '0', night: ni !== '0', note: null };
  }
  if (f === '1-1-1-1') return { morning: true, afternoon: true, night: true, note: '4×' };
  if (f === 'SOS') return { morning: false, afternoon: false, night: false, note: 'SOS' };
  if (f === 'Weekly') return { morning: true, afternoon: false, night: false, note: 'weekly' };
  return { morning: false, afternoon: false, night: false, note: f || '?' };
}

/**
 * One medicine explained to the patient, e.g. Marathi:
 * "पॅरासिटामॉल, जी डोलो नावाने मिळते: सकाळी, दुपारी आणि रात्री एक-एक गोळी, जेवणानंतर, पाच दिवस."
 */
export function explainMedicine(m, lang) {
  const name = medName(m.generic, lang);
  const brand = brandName(m.brand, lang);
  const syrup = m.form === 'syrup';
  const intro = brand
    ? { mr: `${name}, ${syrup ? 'जे' : 'जी'} ${brand} नावाने मिळते:`, hi: `${name}, ${syrup ? 'जो' : 'जो'} ${brand} नाम से मिलती है:`, en: `${name}, known as ${brand}:` }[lang]
    : `${name}${syrup ? { mr: ' (पातळ औषध)', hi: ' (सिरप)', en: ' syrup' }[lang] : ''}:`;
  const per = dosesPerDay(m.frequency);
  const multi = per != null && per > 1;
  const when = FREQ[m.frequency]?.[lang] || m.frequency || '';
  const parts = [slotAmounts(m, lang) || `${when} ${amountPhrase(m, lang, multi)}`.trim()];
  if (m.food && FOOD[m.food]) parts.push(FOOD[m.food][lang]);
  const dur = durationPhrase(m.durationDays, lang);
  if (dur) parts.push(dur);
  const end = lang === 'hi' ? '।' : '.';
  return `${intro} ${parts.join(', ')}${end}`;
}

const MONTHS = {
  mr: ['जानेवारी', 'फेब्रुवारी', 'मार्च', 'एप्रिल', 'मे', 'जून', 'जुलै', 'ऑगस्ट', 'सप्टेंबर', 'ऑक्टोबर', 'नोव्हेंबर', 'डिसेंबर'],
  hi: ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};
export function dateWords(iso, lang) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  return m ? `${Number(m[3])} ${MONTHS[lang][Number(m[2]) - 1]}` : null;
}

export const PHRASES = {
  intro: { mr: 'तुमची औषधं:', hi: 'आपकी दवाइयां:', en: 'Your medicines:' },
  followUp: { mr: (d) => `${d}ला पुन्हा दाखवायला या.`, hi: (d) => `${d} को फिर से दिखाने आइए।`, en: (d) => `Please come back on ${d}.` },
  tests: { mr: (t) => `ही तपासणी करून घ्या: ${t}.`, hi: (t) => `ये जांच करवाइए: ${t}।`, en: (t) => `Please get these tests done: ${t}.` },
  regular: { mr: 'तुमची नेहमीची औषधं पण चालू ठेवा.', hi: 'अपनी रोज़ की दवाइयां भी चालू रखिए।', en: 'Keep taking your regular medicines too.' },
  aiVoice: { mr: 'हा आवाज संगणकाने तयार केला आहे.', hi: 'यह आवाज़ कंप्यूटर से बनी है।', en: 'This voice is AI-generated.' },
};

/** Full explanation for the patient: one line per medicine plus tests, follow-up. */
export function buildExplanation(draft, patient, lang) {
  const items = draft.medicines.map((m) => ({ medId: m.id, text: explainMedicine(m, lang), chart: doseChart(m), generic: m.generic, name: medName(m.generic, lang), brand: m.brand || null, food: m.food || null, durationDays: m.durationDays ?? null, frequency: m.frequency || null, dose: m.dose || null }));
  const tail = [];
  if (draft.tests.length) tail.push(PHRASES.tests[lang](draft.tests.join(', ')));
  const regular = (patient.currentMeds || []).filter((c) => !c.course && !draft.medicines.some((m) => m.generic === c.generic));
  if (regular.length) tail.push(PHRASES.regular[lang]);
  const fu = dateWords(draft.followUp?.date, lang);
  if (fu) tail.push(PHRASES.followUp[lang](fu));
  const fullText = [PHRASES.intro[lang], ...items.map((i) => i.text), ...tail].join(' ');
  return { lang, intro: PHRASES.intro[lang], items, tail, fullText };
}

// ---------- one printed line per medicine, in the patient's language (A4 print and PDF) ----------
const DEVA_DIGITS = '०१२३४५६७८९';
/** 5 -> "५" for Marathi / Hindi; unchanged for English. */
export const localDigits = (n, lang) => (lang === 'mr' || lang === 'hi' ? String(n).replace(/\d/g, (d) => DEVA_DIGITS[d]) : String(n));
const PRINT_FOOD = { After: { mr: 'जेवणानंतर', hi: 'खाने के बाद', en: 'after food' }, Before: { mr: 'जेवणापूर्वी', hi: 'खाने से पहले', en: 'before food' }, Any: { mr: 'केव्हाही', hi: 'कभी भी', en: 'any time' } };
function printDuration(days, lang) {
  if (days == null) return null;
  const n = localDigits(days, lang);
  return { mr: `${n} दिवस`, hi: `${n} दिन`, en: `${days} day${days === 1 ? '' : 's'}` }[lang];
}

/**
 * Short line under each medicine on the printout, e.g.
 * mr "सकाळी आणि रात्री एक गोळी, जेवणानंतर, ५ दिवस" · hi "सुबह और रात एक गोली, खाने के बाद, ५ दिन".
 * Fixed templates only (no AI). Commas only: the PDF's Devanagari font has no middle dot.
 */
export function printLine(m, lang = 'en') {
  const L = ['mr', 'hi', 'en'].includes(lang) ? lang : 'en';
  const when = FREQ[m.frequency]?.[L] || (m.frequency ? m.frequency : '');
  const amount = amountPhrase(m, L, false);
  const first = L === 'en' ? `${when ? `${when.charAt(0).toUpperCase()}${when.slice(1)}: ` : ''}${amount}` : `${when} ${amount}`.trim();
  const parts = [first];
  if (m.food && PRINT_FOOD[m.food]) parts.push(PRINT_FOOD[m.food][L]);
  const dur = printDuration(m.durationDays, L);
  if (dur) parts.push(dur);
  return parts.filter(Boolean).join(', ');
}

/** Labels under the sun / sun-high / moon chart. */
export const SLOT_LABEL = { mr: ['सकाळ', 'दुपार', 'रात्र'], hi: ['सुबह', 'दोपहर', 'रात'], en: ['Morning', 'Noon', 'Night'] };
