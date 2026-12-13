// Emergency danger signs in what the patient says (complaint or question), in Marathi, Hindi and
// English. A fixed word list in plain code, checked BEFORE any AI. It never gives medical advice:
// the doctor gets a red alert; the patient is told to call 108 / go to the nearest hospital.
import { normalize, hasPhrase } from './text.js';

export const DANGER_SIGNS = [
  {
    code: 'chest_pain', en: 'Chest pain',
    words: ['chest pain', 'pain in my chest', 'pain in the chest', 'chest tightness', 'seene mein dard', 'seene me dard', 'sine mein dard', 'chhati mein dard', 'chhaati mein dard', 'chhati me dard',
      'chhatit dukhte', 'chhatit dukhtay', 'chhatit dukhat', 'chhati dukhte', 'chhatit kalat', 'छाती में दर्द', 'सीने में दर्द', 'सीने मे दर्द', 'छातीत दुखते', 'छातीत दुखतंय', 'छातीत दुखत', 'छातीत कळ', 'छाती दुखते'],
  },
  {
    code: 'breathless', en: 'Breathlessness',
    words: ['breathless', 'short of breath', 'shortness of breath', "can't breathe", 'cannot breathe', 'difficulty breathing', 'saans nahi', 'saans nahin', 'saans lene mein', 'saans lene me', 'saans phool', 'saas phool', 'saans phoolti', 'saans phulti', 'saans phool jaati', 'can not breathe', 'unable to breathe', 'breathing difficulty',
      'saans ki takleef', 'dum ghut', 'shwas ghyayla tras', 'shwas ghenyas tras', 'dhaap lagte', 'dhap lagte', 'dam lagto', 'dham lagto', 'सांस नहीं', 'साँस नहीं', 'सांस लेने में', 'साँस लेने में', 'सांस फूल', 'साँस फूल',
      'दम घुट', 'श्वास घ्यायला त्रास', 'श्वास घेण्यास त्रास', 'धाप लागते', 'दम लागतो'],
  },
  {
    code: 'faint', en: 'Fainting',
    words: ['fainted', 'fainting', 'passed out', 'unconscious', 'blacked out', 'behosh', 'behoshi', 'behos', 'bebhaan', 'shuddh harpali', 'shuddh gele', 'bhoval aali', 'bhovla', 'chakkar aakar gir',
      'बेहोश', 'बेहोशी', 'शुद्ध हरपली', 'शुद्ध गेली', 'भोवळ आली', 'चक्कर आकर गिर'],
  },
  {
    code: 'bleeding', en: 'Severe bleeding',
    words: ['severe bleeding', 'heavy bleeding', "bleeding won't stop", 'bleeding will not stop', 'vomiting blood', 'blood in vomit', 'coughing blood', 'bahut khoon', 'zyada khoon', 'khoon band nahi', 'khoon ruk nahi',
      'khoon ki ulti', 'khoon ki khansi', 'khup raktasrav', 'rakt thambat nahi', 'raktachi ulti', 'बहुत खून', 'ज़्यादा खून', 'ज्यादा खून', 'खून बंद नहीं', 'खून रुक नहीं', 'खून की उल्टी', 'रक्त थांबत नाही', 'खूप रक्तस्राव', 'रक्ताची उलटी'],
  },
  {
    code: 'stroke', en: 'Stroke signs',
    words: ['face drooping', 'face is drooping', 'weakness on one side', 'one side weak', 'slurred speech', 'cannot speak properly', 'paralysis', 'muh tedha', 'munh tedha', 'muh tirchha', 'ek taraf kamzori',
      'haath pair sunn', 'bolne mein dikkat', 'bolne me dikkat', 'lakwa', 'lakva', 'tond vakde', 'chehra vakda', 'bolta yet nahi', 'ek bajula ashaktpana', 'मुँह टेढ़ा', 'मुंह टेढ़ा', 'एक तरफ कमजोरी', 'एक तरफ़ कमज़ोरी',
      'बोलने में दिक्कत', 'लकवा', 'तोंड वाकडे', 'तोंड वाकडं', 'बोलता येत नाही', 'अर्धांगवायू'],
  },
  {
    code: 'seizure', en: 'Seizure',
    words: ['seizure', 'convulsion', 'fits aaye', 'fit aaya', 'fit aali', 'daura pada', 'daura aaya', 'daure', 'mirgi', 'jhatke aa rahe', 'jhatke aaye', 'aakdi', 'akdi aali', 'jhatke yetat',
      'दौरा', 'दौरे', 'मिर्गी', 'झटके आ', 'फिट आया', 'फिट आली', 'आकडी', 'झटके येतात'],
  },
];

// "seene mein dard nahi hai" / "no chest pain" is not a danger sign.
const NEG = ['nahi', 'nahin', 'nai', 'nahi hai', 'not', 'no', 'नहीं', 'नही', 'नाही', 'never'];
const NEG_BEFORE = ['no', 'not', 'never', 'koi', 'bina'];
const NEG_AFTER = ['nahi', 'nahin', 'nai', 'नहीं', 'नही', 'नाही'];

function negated(s, phrase) {
  const i = s.indexOf(phrase);
  if (i < 0) return false;
  if (NEG.some((n) => phrase.includes(n))) return false; // the phrase itself says "can't" ("saans nahi aa rahi")
  // Only within the same clause: "chest pain, not able to sleep" is still chest pain. After the phrase
  // only Hindi / Marathi negation counts ("seene mein dard nahi"); English negates before it ("no chest pain").
  const after = s.slice(i + phrase.length).split(/[,.!?।;]/)[0].trim().split(/\s+/).slice(0, 3);
  const before = s.slice(0, i).split(/[,.!?।;]/).at(-1).trim().split(/\s+/).slice(-3); // "no history of chest pain"
  return after.some((w) => NEG_AFTER.includes(w)) || before.some((w) => NEG_BEFORE.includes(w));
}

// Acute only (the GP's feedback): breathlessness or chest pain that comes ON EFFORT (stairs, walking)
// and not at rest is worth checking, but it is not a call-108 emergency. It becomes an amber note.
const EXERTION = ['stairs', 'staircase', 'climbing', 'climb', 'walking', 'walk', 'running', 'exercise', 'exertion', 'on effort', 'seedhi', 'seedhiyan', 'sidhi', 'sidhiyan',
  'chadhte', 'chadhne', 'chadte', 'chalne', 'chalte', 'chalte waqt', 'daudne', 'kaam karte', 'jine', 'jina', 'jinyavar', 'chadhtana', 'chaltana', 'सीढ़ी', 'सीढ़ियाँ', 'सीढ़ियां', 'चढ़ते', 'चढ़ने', 'चलते', 'चलने', 'जिना', 'जिने', 'चढताना', 'चालताना'];
const AT_REST = ['at rest', 'resting', 'while sitting', 'lying down', 'even sitting', 'aaram', 'aram mein', 'baithe baithe', 'baithe hue', 'letne par', 'let ke', 'raat ko', 'sote hue', 'neend mein', 'basun', 'zoplyavar',
  'आराम', 'बैठे बैठे', 'बैठे-बैठे', 'लेटने', 'रात को', 'बसून', 'झोपल्यावर'];
const EFFORT_CODES = new Set(['breathless', 'chest_pain']);

/** Danger signs in one line: [{ code, en, matched, level }]. level 'red' = acute (108); 'amber' = on effort only. */
export function findDangerSigns(text, { includeAmber = false } = {}) {
  const s = normalize(text);
  if (!s) return [];
  const out = [];
  const effort = hasPhrase(s, EXERTION.map(normalize)) && !hasPhrase(s, AT_REST.map(normalize));
  for (const sign of DANGER_SIGNS) {
    const hit = sign.words.find((w) => hasPhrase(s, [w]) && !negated(s, normalize(w)));
    if (!hit) continue;
    if (EFFORT_CODES.has(sign.code) && effort) {
      if (includeAmber) out.push({ code: `${sign.code}_effort`, en: `${sign.en} on effort (not at rest)`, matched: hit, level: 'amber' });
      continue;
    }
    out.push({ code: sign.code, en: sign.en, matched: hit, level: 'red' });
  }
  return out;
}

/** What the patient is told: call 108 or go to the nearest hospital. No medical advice. */
export const EMERGENCY_TEXT = {
  mr: 'ही लक्षणं धोक्याची असू शकतात. लगेच 108 वर फोन करा किंवा जवळच्या रुग्णालयात जा.',
  hi: 'ये लक्षण ख़तरनाक हो सकते हैं। तुरंत 108 पर फ़ोन करें या नज़दीकी अस्पताल जाएँ।',
  hg: 'Ye lakshan khatarnaak ho sakte hain. Turant 108 par phone karein ya nazdeeki aspatal jaayein.',
  en: 'These signs can be serious. Call 108 now or go to the nearest hospital.',
};
