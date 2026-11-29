// Patient questions answered ONLY from this patient's prescription, with fixed templates.
// Anything the prescription does not answer goes to the doctor (and into the patient's pending items).
// Also: the WhatsApp message (text + dose chart) for sharing.
import { normalize, numberize, hasPhrase, DEVANAGARI } from './text.js';
import { findDrugMentions } from './drugs.js';
import { detectLanguage } from './parser.js';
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

/** Language to answer in: Devanagari Marathi/Hindi, English, or Hinglish for Roman-script Hindi. */
const EN_WORDS = new Set(['the', 'is', 'are', 'do', 'does', 'i', 'can', 'should', 'take', 'what', 'how', 'when', 'my', 'this', 'it', 'or', 'and', 'before', 'after', 'food', 'many', 'days', 'times', 'long', 'with', 'of', 'for', 'have', 'will']);

export function answerLang(text) {
  const l = detectLanguage(text);
  if (DEVANAGARI.test(text)) return l;
  if (l === 'hi') return 'hg';
  // Roman script with no English function words ("Daaru pi sakti hoon?") is Hinglish.
  const words = String(text).toLowerCase().match(/[a-z]+/g) || [];
  return words.some((w) => EN_WORDS.has(w)) ? 'en' : 'hg';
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
export function answerQuestion(draft, text) {
  const lang = answerLang(text);
  const L = lang === 'hg' ? 'hi' : lang;
  const s = numberize(normalize(text));
  const escalate = (intent) => ({ answered: false, intent, lang, answer: ESCALATE[lang], medIds: [] });
  if (!draft.medicines.length) return escalate('no-prescription');
  if (hasPhrase(s, INTENTS.outside)) return escalate('outside');

  // Which medicine? A name (generic, brand or Devanagari) in the question, else "this tablet".
  const mentioned = findDrugMentions(s).map((x) => x.drug.generic);
  let meds = draft.medicines.filter((m) => mentioned.includes(m.generic));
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

/**
 * Short WhatsApp message in the patient's language: doctor, date, each medicine with when to take
 * it, tests, follow-up, and a link to the patient's own prescription page (/p/<visitId>).
 */
export function shareMessage(draft, patient, doctor, lang, { link = null, date = null } = {}) {
  const ex = buildExplanation(draft, patient, lang);
  const first = patient.name.split(' ')[0];
  const lines = [HEAD[lang](first, doctor.name, date ? dateWords(date, lang) || date : ''), ''];
  for (const it of ex.items) lines.push(`💊 ${it.text}`);
  if (ex.tail.length) lines.push('', ...ex.tail);
  if (link) lines.push('', LINK[lang](link));
  return lines.join('\n').trim();
}

/** "+91 90000 00011" -> "919000000011" (wa.me wants digits with country code). */
export function waPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (!d) return null;
  return d.length === 10 ? `91${d}` : d;
}

export function shareTargets(patient) {
  const out = [];
  if (patient.phone) out.push({ name: patient.name, relation: 'patient', phone: patient.phone });
  for (const f of patient.family || []) if (f.getsMessages && f.phone) out.push({ name: f.name, relation: f.relation, phone: f.phone });
  // Same number twice (a parent's phone used for a child): one link.
  return out.filter((t, i) => out.findIndex((x) => waPhone(x.phone) === waPhone(t.phone)) === i);
}
