// Pharmacy: one question and one WhatsApp message.
// After approval the clinic asks "Medicines from which shop?". The PATIENT names it; the clinic
// only records it (the doctor never chooses a pharmacy). The shop gets a wa.me link with the
// medicines exactly as prescribed, brand names included: no substitutes, no prices, no cart.
// The patient's own WhatsApp message gets one line: "Medicines being kept ready at <shop>" (questions.js).
import { normalize, numberize, hasPhrase } from './text.js';
import { rxText } from './print.js';
import { waPhone } from './questions.js';

const NAME_NOISE = new Set(['demo', 'medical', 'medicals', 'chemists', 'chemist', 'kendra', 'kothrud', 'road', 'store', 'stores', 'pharmacy', 'wala', 'wali', 'shop', 'the']);
const nameWords = (name) => String(name || '').toLowerCase().replace(/\(.*?\)/g, '').split(/[^a-z]+/).filter((w) => w.length > 2 && !NAME_NOISE.has(w));

/** A shop the clinic already knows, from the name the patient said ("Shree", "Karve Road Chemists"); else null. */
export function findPharmacy(list, name) {
  const s = numberize(normalize(name));
  if (!s.trim()) return null;
  // Whole words only, and every distinctive word the patient said must be in the shop's name:
  // "Shree" or "Shree Medical" is Shree Medical; "Shree Krishna Medical", "Janata Medical" or
  // "Karvenagar Chemist" are other shops (their number must not get this prescription).
  const said = nameWords(s);
  if (!said.length) return null;
  return (list || []).find((ph) => {
    const words = nameWords(ph.name);
    return words.length && said.every((w) => words.includes(w));
  }) || null;
}

/**
 * The prescription for the shop the patient named, as a wa.me link the clinic taps to send.
 * Only the first name + initial and the medicines, line by line as printed. With no number on
 * record, the link opens WhatsApp without a contact so the clinic picks the shop's chat.
 */
export function pharmacyMessage({ shop, draft, patient, doctor, date, pdfUrl = null }) {
  const parts = String(patient?.name || '').trim().split(/\s+/);
  const [first = 'Patient', last = ''] = [parts[0] || 'Patient', parts.length > 1 ? parts.at(-1) : '']; // "Shop Privacy Kumar" -> Shop K.
  const text = [
    `Prescription for ${first}${last ? ` ${last[0]}.` : ''} from ${doctor.name}${date ? ` (${date})` : ''}. Please keep these ready:`,
    ...draft.medicines.map((m, i) => `${i + 1}. ${rxText(m)}`),
    ...(pdfUrl ? ['', `Prescription (PDF): ${pdfUrl}`] : []),
  ].join('\n');
  const phone = waPhone(shop.phone);
  return { phone, text, url: `https://wa.me/${phone || ''}?text=${encodeURIComponent(text)}` };
}

// ---- online pharmacies: search links the patient may use (their choice; no cart, no prices here) ----
// Search URL patterns, one place to fix them if a site changes. All three open the site's search (checked 13 Dec 2026).
export const ONLINE_PHARMACIES = [
  { id: '1mg', name: 'Tata 1mg', search: (q) => `https://www.1mg.com/search/all?name=${encodeURIComponent(q)}` },
  { id: 'pharmeasy', name: 'PharmEasy', search: (q) => `https://pharmeasy.in/search/all?name=${encodeURIComponent(q)}` },
  { id: 'apollo', name: 'Apollo 24/7', search: (q) => `https://www.apollopharmacy.in/search-medicines/${encodeURIComponent(q)}` },
];

/** What to search for: the brand the doctor said ("Dolo 650", "Niftran 100 mg"), else generic + strength. */
export function searchTerm(m) {
  if (m.brand) return /\d/.test(m.brand) || !m.strength ? m.brand : `${m.brand} ${m.strength}`;
  return [m.generic, m.form === 'syrup' ? 'syrup' : null, m.strength].filter(Boolean).join(' ');
}

// mr: for native-speaker review.
const ONLINE_HEAD = {
  mr: (n) => `${n} वर तुमची औषधं शोधा (ऑनलाइन घ्यायची की नाही, हे तुम्ही ठरवा):`,
  hi: (n) => `${n} पर अपनी दवाइयां खोजें (ऑनलाइन लेनी हैं या नहीं, यह आप तय करें):`,
  en: (n) => `Find your medicines on ${n} (buying online is your choice):`,
};

/**
 * One block per online pharmacy: every medicine of the prescription with a link. `resolved` (from
 * resolveLinks in pharmacy-lookup.js) gives product pages where found; otherwise the search link.
 */
export function onlineMessages(draft, lang = 'en', resolved = null) {
  const head = ONLINE_HEAD[lang] || ONLINE_HEAD.en;
  return ONLINE_PHARMACIES.map((ph) => ({
    id: ph.id,
    name: ph.name,
    text: [head(ph.name), ...draft.medicines.map((m) => `💊 ${searchTerm(m)}: ${resolved?.[m.id]?.[ph.id]?.url || ph.search(searchTerm(m))}`)].join('\n'),
  }));
}

// ---- refill re-ordering (to be redesigned later; kept as it was) ----
const ORDINALS = [
  [0, ['pehla', 'pehli', 'pahla', 'pahli', 'pahila', 'pahili', 'first', 'पहला', 'पहली', 'पहिला', 'पहिली', 'number 1', 'no 1']],
  [1, ['doosra', 'dusra', 'doosri', 'dusri', 'dusara', 'dusre', 'doosre', 'second', 'दूसरा', 'दुसरा', 'दूसरी', 'दुसरी', 'दूसरे', 'number 2', 'no 2']],
  [2, ['teesra', 'tisra', 'teesri', 'tisri', 'tisara', 'third', 'तीसरा', 'तिसरा', 'तीसरी', 'तिसरी', 'number 3', 'no 3']],
];

/** Which pharmacy the patient chose: by name ("Jan Aushadhi", "Shree") or position ("doosra", "2"). */
export function parsePharmacyChoice(text, list) {
  const s = numberize(normalize(text));
  const byName = findPharmacy(list, text);
  if (byName) return list.indexOf(byName);
  for (const [i, words] of ORDINALS) if (i < list.length && hasPhrase(s, words)) return i;
  const d = /(?<![\d.])([1-9])(?![\d.])/.exec(s);
  if (d && Number(d[1]) <= list.length) return Number(d[1]) - 1;
  return null;
}

export function pharmaciesFor(all, pincode) {
  const near = all.filter((p) => p.pincode === pincode);
  return { pharmacies: (near.length ? near : all).slice().sort((a, b) => a.distanceKm - b.distanceKm), exact: near.length > 0 };
}

export const PHARMACY_TEXT = {
  pick: { mr: 'कोणतं दुकान? नंबर किंवा नाव सांगा.', hi: 'कौन सी दुकान? नंबर या नाम बताइए।', en: 'Which one? Say the number or the name.', hg: 'Kaunsi dukaan? Number ya naam bataiye.' },
  notUnderstood: { mr: 'माफ करा, परत सांगा.', hi: 'माफ़ कीजिए, फिर से बताइए।', en: 'Sorry, please say that again.', hg: 'Maaf kijiye, phir se bataiye.' },
};

export function orderSent(p, lang) {
  return {
    mr: `ऑर्डर पाठवली (डेमो). ${p.name} ${p.delivery ? `${p.etaMinutes} मिनिटांत घरी औषधं पोहोचवेल.` : 'इथून औषधं घ्या.'}`,
    hi: `ऑर्डर भेज दिया (डेमो)। ${p.name} ${p.delivery ? `${p.etaMinutes} मिनट में दवाइयां घर पहुँचाएगी।` : 'से दवाइयां ले लीजिए।'}`,
    en: `Order sent (demo). ${p.name} ${p.delivery ? `will deliver in about ${p.etaMinutes} minutes.` : 'has it ready for pickup.'}`,
    hg: `Order bhej diya (demo). ${p.name} ${p.delivery ? `${p.etaMinutes} minute mein dawai ghar pahuncha dega.` : 'se dawai le lijiye.'}`,
  }[lang];
}
