// Patient questions answered ONLY from this patient's prescription, with fixed templates.
// Anything the prescription does not answer goes to the doctor (and into the patient's pending items).
// Also: the WhatsApp message (text + dose chart) for sharing.
import { normalize, numberize, hasPhrase, DEVANAGARI } from './text.js';
import { findDrugMentions } from './drugs.js';
import { detectLanguage, detectLanguageConfident } from './parser.js';
import { explainMedicine, medName, durationPhrase, doseChart, buildExplanation, numWord, dateWords } from './lang.js';

// Hinglish (Roman Hindi) answers for questions asked in Roman script, e.g. "khaane se pehle ya baad mein?"
const FOOD_HG = { After: 'khaane ke baad', Before: 'khaane se pehle, khaali pet', Any: 'khaane se pehle ya baad, kabhi bhi' };
const FREQ_HG = { '1-1-1': 'din mein teen baar, subah, dopahar aur raat', '1-0-1': 'din mein do baar, subah aur raat', '1-0-0': 'roz ek baar, subah', '0-1-0': 'roz ek baar, dopahar', '0-0-1': 'roz ek baar, raat ko', '1-1-1-1': 'din mein chaar baar', SOS: 'sirf zarurat padne par', Weekly: 'hafte mein ek baar' };
const FOOD = {
  After: { mr: 'जेवणानंतर', hi: 'खाने के बाद', en: 'after food' },
  Before: { mr: 'जेवणापूर्वी, उपाशीपोटी', hi: 'खाने से पहले, खाली पेट', en: 'before food, on an empty stomach' },
  Any: { mr: 'जेवणाआधी किंवा नंतर, कधीही', hi: 'खाने से पहले या बाद, कभी भी', en: 'with or without food' },
};

export const ESCALATE = {
  hg: 'Yeh sawaal main doctor ko bhej deti hoon.',
  hi: 'यह सवाल मैं डॉक्टर को भेज देती हूँ।',
  mr: 'हा प्रश्न मी डॉक्टरांना पाठवते.', // for native-speaker review
  en: 'I’ll send this question to the doctor.',
};

const INTENTS = {
  food: ['khaane se pehle', 'khane se pehle', 'khaane ke baad', 'khane ke baad', 'pehle ya baad', 'jevnapurvi', 'jevnanantar', 'jevna aadhi', 'jevnachya aadhi', 'jevnachya nantar', 'khaali pet', 'before food', 'after food', 'before or after', 'empty stomach', 'with food',
    'खाने से पहले', 'खाने के बाद', 'पहले या बाद', 'जेवणापूर्वी', 'जेवणानंतर', 'जेवणाआधी', 'उपाशीपोटी', 'खाली पेट'],
  times: ['kitni baar', 'kitni bar', 'kitne baar', 'kiti vela', 'kiti veles', 'how many times', 'how often', 'कितनी बार', 'किती वेळा', 'किती वेळेस'],
  duration: ['kitne din', 'kab tak', 'kiti divas', 'kuthparyant', 'how many days', 'how long', 'until when', 'कितने दिन', 'कब तक', 'किती दिवस', 'कुठपर्यंत'],
  when: ['kab leni', 'kab lena', 'kab khani', 'kadhi ghyaychi', 'kadhi ghyayche', 'kadhi ghyayla', 'when should i take', 'when do i take', 'when to take', 'कब लेनी', 'कब लेना', 'कधी घ्यायची', 'कधी घ्यायचं', 'कधी घ्यायचे'],
  // Things the prescription cannot answer: always go to the doctor.
  outside: ['side effect', 'alcohol', 'daaru', 'sharab', 'pregnan', 'miss', 'bhool', 'bhul', 'visar', 'chhut', 'allergy', 'together with', 'saath mein', 'kis liye', 'kashasathi', 'why', 'kyun', 'band kar', 'stop taking',
    'दुष्परिणाम', 'साइड इफेक्ट', 'शराब', 'दारू', 'गर्भ', 'भूल', 'विसर', 'किसलिए', 'कशासाठी', 'क्यों'],
};

// A reply to the consent question that is itself a question about recording: never read as yes or no.
// The doctor answers it in person (the app says nothing about it).
const PRIVACY_WORDS = ['recording', 'record', 'recorded', 'rekording', 'rikording', 'video', 'camera', 'kamera', 'awaaz save', 'awaj save', 'aawaz save', 'voice save', 'save ho', 'save hot', 'save hoga',
  'रेकॉर्ड', 'रेकॉर्डिंग', 'रिकॉर्ड', 'रिकॉर्डिंग', 'वीडियो', 'विडियो', 'व्हिडिओ', 'व्हिडीओ', 'कॅमेरा', 'कैमरा', 'सेव'];
export function isPrivacyQuestion(text) {
  return hasPhrase(numberize(normalize(text)), PRIVACY_WORDS);
}

/** Language to answer in: Devanagari Marathi/Hindi, English, or Hinglish for Roman-script Hindi. */
const EN_WORDS = new Set(['the', 'is', 'are', 'do', 'does', 'i', 'can', 'should', 'take', 'what', 'how', 'when', 'my', 'this', 'it', 'or', 'and', 'before', 'after', 'food', 'many', 'days', 'times', 'long', 'with', 'of', 'for', 'have', 'will']);

/**
 * `prefer` = the language the patient chose on their page (or their record): it only breaks ties
 * for Devanagari text, where Marathi and Hindi share words. A question gets its answer in the
 * language it was asked in.
 */
export function answerLang(text, prefer = null) {
  const l = detectLanguage(text);
  if (DEVANAGARI.test(text)) {
    const conf = detectLanguageConfident(text);
    if (conf) return conf;
    // One clear marker is enough for a short question; the patient's own language only breaks a true tie.
    const t = normalize(text);
    const hi = hasPhrase(t, ['है', 'हैं', 'क्या', 'कब', 'यह', 'ये', 'कितने', 'कितनी', 'नहीं', 'में', 'लेनी', 'सकता', 'सकती', 'चलेगा', 'के बाद', 'से पहले', 'खाने', 'दवाई', 'दवा']);
    const mr = hasPhrase(t, ['आहे', 'काय', 'कधी', 'किती', 'नाही', 'मध्ये', 'घ्यायची', 'घ्यायचं', 'चालेल', 'शकतो', 'शकते', 'ही गोळी']) || /ळ/u.test(t);
    if (hi && !mr) return 'hi';
    if (mr && !hi) return 'mr';
    return ['mr', 'hi'].includes(prefer) ? prefer : l;
  }
  // Roman-script Marathi ("he goli kadhi ghyaychi?") is answered in Marathi, never in Hindi.
  if (l === 'mr') return 'mr';
  if (l === 'hi') return 'hg';
  // Roman script with no English function words ("Daaru pi sakti hoon?") is Hinglish.
  const words = String(text).toLowerCase().match(/[a-z]+/g) || [];
  return words.some((w) => EN_WORDS.has(w)) ? 'en' : 'hg';
}

/** Is a patient's line a question (to route to the doctor during the visit)? */
const Q_WORDS = ['kya', 'kab', 'kaise', 'kitne', 'kitni', 'kitna', 'kyun', 'kyon', 'kaun', 'kahan', 'sakta', 'sakti', 'sakte', 'chalega', 'chalegi', 'leni hai', 'lena hai',
  'kay', 'kadhi', 'kiti', 'kasa', 'kashi', 'kase', 'kuthe', 'chalel', 'ghyaychi', 'ghyaycha', 'ghyayche', 'shakto', 'shakte',
  'can i', 'should i', 'when', 'how', 'what', 'why', 'is it', 'do i', 'will it', 'can we',
  'क्या', 'कब', 'कैसे', 'कितने', 'कितनी', 'कितना', 'क्यों', 'कौन', 'कहाँ', 'सकता', 'सकती', 'चलेगा', 'चलेगी', 'काय', 'कधी', 'किती', 'कसा', 'कशी', 'कुठे', 'चालेल', 'घ्यायची', 'शकतो', 'शकते'];
// "kadhi kadhi" / "कधी कधी" means "sometimes", not "when?".
const SOMETIMES = /(?:kadhi[\s-]+kadhi|कधी[\s-]+कधी|kabhi[\s-]+kabhi|कभी[\s-]+कभी)/giu;
export function isQuestion(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/[?？]\s*$/.test(t)) return true;
  return hasPhrase(normalize(t.replace(SOMETIMES, ' ')), Q_WORDS);
}

// English gist for the doctor, from fixed patterns (no AI needed). With a key, a GPT translation
// may replace it on the doctor's screen; the patient never sees machine-translated text.
const GIST = [
  [['daaru', 'sharab', 'alcohol', 'शराब', 'दारू', 'peg', 'beer'], 'Can I drink alcohol while taking this?'],
  [['side effect', 'दुष्परिणाम', 'साइड इफेक्ट', 'nuksan', 'नुकसान', 'traas', 'त्रास'], 'Are there side effects?'],
  [['bhool', 'bhul', 'visar', 'miss', 'chhut', 'भूल', 'विसर'], 'What if I miss a dose?'],
  [['pregnan', 'garbh', 'गर्भ', 'pet se'], 'Is this safe in pregnancy?'],
  [['drive', 'gaadi', 'गाड़ी', 'गाडी'], 'Can I drive while taking this?'],
  [['band kar', 'stop taking', 'chhod', 'बंद कर', 'सोड'], 'Can I stop taking it?'],
  [['saath mein', 'together with', 'ekatra', 'एकत्र', 'साथ में'], 'Can I take it together with another medicine?'],
  [['kis liye', 'kashasathi', 'what is it for', 'किसलिए', 'कशासाठी'], 'What is this medicine for?'],
  [['nahana', 'nahaana', 'aanghol', 'आंघोळ', 'नहाना', 'bath'], 'Can I take a bath?'],
  [['khana', 'kya khaun', 'kay khau', 'diet', 'काय खाऊ', 'क्या खाऊं'], 'What can I eat?'],
];
const INTENT_GIST = { food: 'Before or after food?', times: 'How many times a day?', duration: 'For how many days?', when: 'When should I take it?' };
export function questionGist(text) {
  const s = numberize(normalize(text));
  for (const [words, en] of GIST) if (hasPhrase(s, words)) return en;
  for (const k of ['food', 'times', 'duration', 'when']) if (hasPhrase(s, INTENTS[k])) return INTENT_GIST[k];
  // Roman-script English is already readable; otherwise say plainly that there is no translation.
  return /^[\x00-\x7f]+$/.test(String(text)) ? String(text) : null;
}

// The doctor's answer, said back to the patient in their language with fixed templates.
const YES = { mr: 'हो, चालेल.', hi: 'हाँ, ठीक है।', hg: 'Haan, theek hai.', en: 'Yes, that is fine.' };
const NO = { mr: 'नाही, नको.', hi: 'नहीं, मत लीजिए।', hg: 'Nahi, mat lijiye.', en: 'No, please don’t.' };
const DOCTOR_SAYS = { mr: (t) => `डॉक्टर म्हणतात: ${t}`, hi: (t) => `डॉक्टर कहते हैं: ${t}`, hg: (t) => `Doctor kehte hain: ${t}`, en: (t) => `The doctor says: ${t}` };
const RE_YES = /^(?:haan|ha|han|ho|hoy|yes|ji haan|chalega|chalel|theek hai|ok|okay|हाँ|हां|हो|होय|चलेगा|चालेल|ठीक है)[\s.!,]*$/iu;
const RE_NO = /^(?:nahi|nahin|na|no|nako|mat|bilkul nahi|नहीं|नाही|नको|मत|बिल्कुल नहीं)[\s.!,]*$/iu;

/**
 * Turn the doctor's answer into what the patient hears and reads (their language, fixed templates):
 * 1) the answer changed the prescription (e.g. food) -> the prescription's own answer to the question;
 * 2) a plain yes / no -> fixed sentence;
 * 3) anything else -> "The doctor says: <the doctor's words>" (never machine-translated).
 */
export function patientReply({ question, doctorText, draft, lang }) {
  const L = ['mr', 'hi', 'hg', 'en'].includes(lang) ? lang : 'en';
  if (draft) {
    const fromRx = answerQuestion(draft, question, { lang: L });
    if (fromRx.answered) return { text: fromRx.answer, lang: L, kind: 'prescription' };
  }
  const t = String(doctorText || '').trim();
  if (RE_YES.test(t)) return { text: YES[L], lang: L, kind: 'yes' };
  if (RE_NO.test(t)) return { text: NO[L], lang: L, kind: 'no' };
  return { text: DOCTOR_SAYS[L](t), lang: L, kind: 'doctor-words' };
}

function hgLine(m) {
  const parts = [`${m.generic}${m.form === 'syrup' ? ' syrup' : ''}: ${FREQ_HG[m.frequency] || m.frequency || 'doctor ke bataye anusaar'}`];
  if (m.dose && m.doseUnit === 'ml') parts[0] += `, ${m.dose}`;
  if (m.food) parts.push(FOOD_HG[m.food]);
  if (m.durationDays != null) parts.push(`${m.durationDays} din`);
  return `${parts.join(', ')}.`;
}

/**
 * Answer a patient's question from their approved prescription.
 * Returns { answered, intent, lang, answer, medIds }.
 */
export function answerQuestion(draft, text, { lang: forced = null, prefer = null } = {}) {
  const lang = forced || answerLang(text, prefer);
  const L = lang === 'hg' ? 'hi' : lang;
  const s = numberize(normalize(text));
  const escalate = (intent) => ({ answered: false, intent, lang, answer: ESCALATE[lang], medIds: [] });
  if (!draft.medicines.length) return escalate('no-prescription');
  if (hasPhrase(s, INTENTS.outside)) return escalate('outside');

  // Which medicine? A name (generic, brand or Devanagari) in the question, else "this tablet".
  const mentioned = findDrugMentions(s).map((x) => x.drug.generic);
  let meds = draft.medicines.filter((m) => mentioned.includes(m.generic));
  // A medicine named in the question but not prescribed: never answered with the other medicines.
  if (mentioned.length && !meds.length) return escalate('not-prescribed');
  if (!meds.length) meds = draft.medicines.length === 1 ? draft.medicines : draft.medicines.filter((m) => m.source !== 'repeat');
  if (!meds.length) meds = draft.medicines;

  let intent = null;
  for (const k of ['food', 'times', 'duration', 'when']) if (hasPhrase(s, INTENTS[k])) intent = intent || k;
  if (!intent) return escalate('unknown');

  const lines = meds.map((m) => {
    const name = lang === 'hg' ? m.generic : medName(m.generic, L);
    if (intent === 'food') {
      if (!m.food) return null;
      if (lang === 'hg') return `${name} ${FOOD_HG[m.food]} leni hai.`;
      return { mr: `${name} ${FOOD[m.food].mr} घ्या.`, hi: `${name} ${FOOD[m.food].hi} लीजिए।`, en: `Take ${name} ${FOOD[m.food].en}.` }[L];
    }
    if (intent === 'duration') {
      if (m.durationDays == null) return null;
      if (lang === 'hg') return `${name} ${m.durationDays} din tak leni hai.`;
      return { mr: `${name}: ${durationPhrase(m.durationDays, 'mr')}.`, hi: `${name}: ${durationPhrase(m.durationDays, 'hi')}।`, en: `${name}: ${durationPhrase(m.durationDays, 'en')}.` }[L];
    }
    if (intent === 'times') {
      const c = doseChart(m);
      const n = [c.morning, c.afternoon, c.night].filter(Boolean).length;
      if (!n || c.note) return lang === 'hg' ? hgLine(m) : explainMedicine(m, L);
      if (lang === 'hg') return `${name} din mein ${{ 1: 'ek', 2: 'do', 3: 'teen' }[n]} baar.`;
      return { mr: `${name}: दिवसातून ${numWord(n, 'mr')} वेळा.`, hi: `${name}: दिन में ${numWord(n, 'hi')} बार।`, en: `${name}: ${numWord(n, 'en')} times a day.` }[L];
    }
    return lang === 'hg' ? hgLine(m) : explainMedicine(m, L); // "when": the full fixed line
  }).filter(Boolean);
  if (!lines.length) return escalate(`${intent}-not-in-prescription`);
  return { answered: true, intent, lang, answer: lines.join(' '), medIds: meds.map((m) => m.id) };
}

// ---------------------------------------------------------------- WhatsApp
const isChild = (p) => p.age != null && p.age < 12;
/** For a child, the parent who gets the messages (greeted by name, "for Aarav"). */
function guardian(patient) {
  return isChild(patient) ? (patient.family || []).find((f) => f.getsMessages && f.phone) || null : null;
}
const HEAD_CHILD = {
  mr: (g, c, dr, d) => `नमस्कार ${g}, ${c} साठी ${dr} यांचं औषधपत्र (${d}):`,
  hi: (g, c, dr, d) => `नमस्ते ${g}, ${c} के लिए ${dr} का पर्चा (${d}):`,
  en: (g, c, dr, d) => `Hello ${g}, ${c}'s prescription from ${dr} (${d}):`,
};
const HEAD = {
  mr: (n, dr, d) => `नमस्कार ${n}, ${dr} यांचं औषधपत्र (${d}):`,
  hi: (n, dr, d) => `नमस्ते ${n}, ${dr} का पर्चा (${d}):`,
  en: (n, dr, d) => `Hello ${n}, your prescription from ${dr} (${d}):`,
};
const LINK = {
  mr: (u) => `औषधपत्र पहा, आवाज ऐका आणि PDF घ्या: ${u}`,
  hi: (u) => `पर्चा देखें, आवाज़ सुनें और PDF लें: ${u}`,
  en: (u) => `See your prescription, play the voice note and download the PDF: ${u}`,
};

// The one line about the shop the patient named. mr: for native-speaker review.
export const READY_AT = {
  mr: (n) => `औषधं ${n} येथे तयार ठेवली जात आहेत.`,
  hi: (n) => `दवाइयां ${n} पर तैयार रखी जा रही हैं।`,
  en: (n) => `Medicines being kept ready at ${n}.`,
};
/**
 * Short WhatsApp message in the patient's language: doctor, date, each medicine with when to take
 * it, tests, follow-up, the shop the patient named, online-pharmacy search links, and a link to the patient's own prescription page (/p/<visitId>).
 */
export function shareMessage(draft, patient, doctor, lang, { link = null, date = null, pharmacy = null, online = [] } = {}) {
  const ex = buildExplanation(draft, patient, lang);
  const first = patient.name.split(' ')[0];
  const when = date ? dateWords(date, lang) || date : '';
  const g = guardian(patient);
  const lines = [g ? HEAD_CHILD[lang](g.name.split(' ')[0], first, doctor.name, when) : HEAD[lang](first, doctor.name, when), ''];
  for (const it of ex.items) lines.push(`💊 ${it.text}`);
  if (ex.tail.length) lines.push('', ...ex.tail);
  if (pharmacy) lines.push('', `🏪 ${(READY_AT[lang] || READY_AT.en)(pharmacy)}`);
  // Search links on online pharmacies (onlineMessages in pharmacy.js): one block per site, in the same message.
  for (const o of online) lines.push('', o.text);
  if (link) lines.push('', LINK[lang](link));
  return lines.join('\n').trim();
}

/** "+91 90000 00011" -> "919000000011" (wa.me wants digits with country code). */
export function waPhone(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2); // 0091 98...
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1); // 098765 43210 (trunk 0)
  if (!d) return null;
  return d.length === 10 ? `91${d}` : d;
}

export function shareTargets(patient) {
  const out = [];
  // A child's messages go to the parent first: the parent's entry wins when they share one number.
  const family = (patient.family || []).filter((f) => f.getsMessages && f.phone).map((f) => ({ name: f.name, relation: f.relation, phone: f.phone }));
  const self = patient.phone ? [{ name: patient.name, relation: 'patient', phone: patient.phone }] : [];
  out.push(...(isChild(patient) ? [...family, ...self] : [...self, ...family]));
  // Same number twice (a parent's phone used for a child): one link.
  return out.filter((t, i) => out.findIndex((x) => waPhone(x.phone) === waPhone(t.phone)) === i);
}
