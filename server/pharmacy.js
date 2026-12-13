// Pharmacy demo: "Dawai mangwa do" -> pincode by voice -> demo pharmacies -> the patient picks one
// by number or name -> "Order sent (demo)". Only the medicine list goes to the chosen pharmacy.
// The doctor never chooses the pharmacy and never sees any fee.
import { normalize, numberize, hasPhrase } from './text.js';
import { dosesPerDay } from './drugs.js';

export const ORDER_INTENT = ['dawai mangwa do', 'dawai mangwao', 'dawai mangwa dijiye', 'dawa mangwa do', 'dawai mangvayche', 'aushadh magva', 'aushadha magva', 'aushadhe magva', 'medicine order', 'order medicines', 'order my medicines', 'home delivery',
  'दवाई मंगवा दो', 'दवा मंगवा दो', 'दवाई मंगवाओ', 'दवाइयां मंगवा दो', 'औषध मागवा', 'औषधं मागवा', 'औषधे मागवा', 'होम डिलीवरी'];

export function isOrderRequest(text) {
  return hasPhrase(normalize(text), ORDER_INTENT);
}

const ZERO = /(?<![\p{L}\p{M}])(?:zero|shunya|shoonya|sunya|शून्य|शुन्य|सुन्य|ओ)(?![\p{L}\p{M}])/giu;
/** "411038", "4 1 1 0 3 8", "चार एक एक शून्य तीन आठ", "four one one zero three eight" -> "411038". */
export function parsePincode(text) {
  const s = numberize(normalize(text).replace(ZERO, ' 0 '));
  const digits = s.replace(/[^\d]/g, '');
  const m = /[1-9]\d{5}/.exec(digits);
  return m ? m[0] : null;
}

const ORDINALS = [
  [0, ['pehla', 'pehli', 'pahla', 'pahli', 'pahila', 'pahili', 'first', 'पहला', 'पहली', 'पहिला', 'पहिली', 'number 1', 'no 1']],
  [1, ['doosra', 'dusra', 'doosri', 'dusri', 'dusara', 'dusre', 'doosre', 'second', 'दूसरा', 'दुसरा', 'दूसरी', 'दुसरी', 'दूसरे', 'number 2', 'no 2']],
  [2, ['teesra', 'tisra', 'teesri', 'tisri', 'tisara', 'third', 'तीसरा', 'तिसरा', 'तीसरी', 'तिसरी', 'number 3', 'no 3']],
];
const NAME_NOISE = new Set(['demo', 'medical', 'medicals', 'chemists', 'chemist', 'kendra', 'kothrud', 'road', 'store', 'pharmacy', 'wala', 'wali']);

/** Which pharmacy the patient chose: by name ("Jan Aushadhi", "Shree") or position ("doosra", "2"). */
export function parsePharmacyChoice(text, list) {
  const s = numberize(normalize(text));
  for (let i = 0; i < list.length; i++) {
    const words = list[i].name.toLowerCase().replace(/\(.*?\)/g, '').split(/[^a-z]+/).filter((w) => w.length > 2 && !NAME_NOISE.has(w));
    if (words.length && words.some((w) => new RegExp(`(?<![a-z])${w}`, 'i').test(s))) return i;
  }
  for (const [i, words] of ORDINALS) if (i < list.length && hasPhrase(s, words)) return i;
  const d = /(?<![\d.])([1-9])(?![\d.])/.exec(s);
  if (d && Number(d[1]) <= list.length) return Number(d[1]) - 1;
  return null;
}

export function pharmaciesFor(all, pincode) {
  const near = all.filter((p) => p.pincode === pincode);
  return { pharmacies: (near.length ? near : all).slice().sort((a, b) => a.distanceKm - b.distanceKm), exact: near.length > 0 };
}

/** What is sent to the pharmacy: medicine names, strengths and quantities only. */
export function orderLines(draft) {
  return draft.medicines.map((m) => {
    const perDay = dosesPerDay(m.frequency);
    const qty = m.form === 'syrup' ? '1 bottle' : perDay && m.durationDays ? `${Math.ceil(perDay * m.durationDays * (m.doseUnit && m.doseUnit !== 'ml' && m.doseValue ? m.doseValue : 1))} ${m.form === 'capsule' ? 'capsules' : 'tablets'}` : 'as prescribed';
    return { generic: m.generic, brand: m.brand || null, strength: m.strength || null, form: m.form || null, quantity: qty };
  });
}

// Fixed prompts (mr / hi / en / hg = Hinglish in Roman script). mr: for native-speaker review.
export const PHARMACY_TEXT = {
  askPin: { mr: 'तुमचा पिनकोड सांगा.', hi: 'अपना पिनकोड बताइए।', en: 'Please tell me your pincode.', hg: 'Apna pincode bataiye.' },
  options: { mr: 'जवळची औषध दुकानं:', hi: 'पास की दवा दुकानें:', en: 'Nearby pharmacies:', hg: 'Paas ki dawai dukaanein:' },
  pick: { mr: 'कोणतं दुकान? नंबर किंवा नाव सांगा.', hi: 'कौन सी दुकान? नंबर या नाम बताइए।', en: 'Which one? Say the number or the name.', hg: 'Kaunsi dukaan? Number ya naam bataiye.' },
  notUnderstood: { mr: 'माफ करा, परत सांगा.', hi: 'माफ़ कीजिए, फिर से बताइए।', en: 'Sorry, please say that again.', hg: 'Maaf kijiye, phir se bataiye.' },
};

export function optionLine(p, n, lang) {
  const km = String(p.distanceKm);
  const cheap = p.note && /cheap|generic/i.test(p.note);
  const L = {
    mr: `${n}. ${p.name}, ${km} किमी, ${p.delivery ? `${p.etaMinutes} मिनिटांत घरपोच` : 'दुकानातून घ्यावं लागेल'}${cheap ? ', जेनेरिक औषधं, सहसा स्वस्त' : ''}.`,
    hi: `${n}. ${p.name}, ${km} किमी, ${p.delivery ? `${p.etaMinutes} मिनट में होम डिलीवरी` : 'दुकान से लेनी होगी'}${cheap ? ', जेनेरिक दवाइयां, अक्सर सस्ती' : ''}।`,
    en: `${n}. ${p.name}, ${km} km, ${p.delivery ? `home delivery in ${p.etaMinutes} min` : 'pickup only'}${cheap ? ', generic medicines, usually cheaper' : ''}.`,
    hg: `${n}. ${p.name}, ${km} km, ${p.delivery ? `${p.etaMinutes} minute mein delivery` : 'dukaan se lena hoga'}${cheap ? ', generic dawaiyan, aksar sasti' : ''}.`,
  };
  return L[lang] || L.en;
}

export function orderSent(p, lang) {
  return {
    mr: `ऑर्डर पाठवली (डेमो). ${p.name} ${p.delivery ? `${p.etaMinutes} मिनिटांत घरी औषधं पोहोचवेल.` : 'इथून औषधं घ्या.'}`,
    hi: `ऑर्डर भेज दिया (डेमो)। ${p.name} ${p.delivery ? `${p.etaMinutes} मिनट में दवाइयां घर पहुँचाएगी।` : 'से दवाइयां ले लीजिए।'}`,
    en: `Order sent (demo). ${p.name} ${p.delivery ? `will deliver in about ${p.etaMinutes} minutes.` : 'has it ready for pickup.'}`,
    hg: `Order bhej diya (demo). ${p.name} ${p.delivery ? `${p.etaMinutes} minute mein dawai ghar pahuncha dega.` : 'se dawai le lijiye.'}`,
  }[lang];
}

// ---- prices (DEMO ESTIMATES, not live prices): rupees per tablet / capsule, generic and branded ----
// Production: live prices and a pre-filled cart from partner e-pharmacies' APIs.
const PRICE = {
  Paracetamol: [1.0, 2.0], Azithromycin: [8, 24], Cetirizine: [0.5, 2], 'Amoxicillin + Clavulanic Acid': [9, 22], Amoxicillin: [3, 7],
  Pantoprazole: [1, 8], 'Pantoprazole + Domperidone': [2, 11], Domperidone: [0.6, 3], Metformin: [0.6, 2], Amlodipine: [0.5, 3],
  Levothyroxine: [1, 2.5], 'Vitamin D3': [10, 30], Ibuprofen: [0.8, 2], Diclofenac: [0.7, 2.5], Aceclofenac: [1.5, 6], Nitrofurantoin: [4, 12],
  Montelukast: [3, 12], Levocetirizine: [1, 4], Telmisartan: [1.5, 7], Atorvastatin: [2, 9], Clopidogrel: [1.5, 7], Aspirin: [0.3, 1],
  Ondansetron: [1.5, 5], Ofloxacin: [3, 9], Ciprofloxacin: [2, 6], Cefixime: [6, 15], Methylcobalamin: [2, 8], 'Calcium + Vitamin D3': [2, 6],
};
const SYRUP_PRICE = [35, 85];

/** A pre-filled cart: quantities from the prescription, demo price estimates, generic and branded totals. */
export function cartFor(draft) {
  const items = orderLines(draft).map((l) => {
    const m = /^(\d+)/.exec(l.quantity || '');
    const qty = l.form === 'syrup' ? 1 : m ? Number(m[1]) : null;
    const per = l.form === 'syrup' ? SYRUP_PRICE : PRICE[l.generic] || null;
    const priceGeneric = per && qty ? Math.round(per[0] * qty) : null;
    const priceBrand = per && qty ? Math.round(per[1] * qty) : null;
    return { ...l, qty, priceGeneric, priceBrand };
  });
  const sum = (k) => items.reduce((a, i) => a + (i[k] || 0), 0) || null;
  return { items, totalGeneric: sum('priceGeneric'), totalBrand: sum('priceBrand'), complete: items.every((i) => i.priceGeneric != null), demo: true };
}

export const ORDER_STATUS = ['received', 'ready', 'collected'];
export const STATUS_TEXT = {
  received: { mr: 'दुकानाला मिळाली', hi: 'दुकान को मिल गई', en: 'Received by the pharmacy' },
  ready: { mr: 'औषधं तयार आहेत', hi: 'दवाइयां तैयार हैं', en: 'Ready for pickup' },
  collected: { mr: 'घेतली', hi: 'ले ली गईं', en: 'Collected' },
};

// Demo WhatsApp numbers for the seeded chemists (made up, like the patients' numbers).
const DEMO_PHONE = { 'ph-1': '+91 90000 00071', 'ph-2': '+91 90000 00072', 'ph-3': '+91 90000 00073' };
/**
 * The prescription to the chemist the patient chose, as a WhatsApp message the patient sends
 * (their choice, their phone). Only the first name + initial and the medicine list go to the chemist.
 */
export function chemistMessage(ph, order, patientName, viewUrl) {
  const phone = String(ph.phone || DEMO_PHONE[ph.id] || '').replace(/\D/g, '');
  if (!phone) return null;
  const [first = 'Patient', last = ''] = String(patientName || '').split(/\s+/);
  const lines = [
    `New prescription for ${first}${last ? ` ${last[0]}.` : ''} (Sanvaad Rx, demo):`,
    ...order.items.map((i) => `• ${i.generic}${i.strength ? ` ${i.strength}` : ''}${i.brand ? ` (${i.brand})` : ''} · ${i.quantity}`),
    '',
    `Mark it ready here: ${viewUrl}`,
  ];
  const text = lines.join('\n');
  return { phone, text, url: `https://wa.me/${phone}?text=${encodeURIComponent(text)}` };
}
