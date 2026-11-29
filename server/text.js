// Text utilities shared by the parser and drug matcher:
// Unicode-aware phrase matching, Devanagari -> Latin transliteration, phonetic keys,
// edit distance, and spoken numbers (Hindi, Marathi, English; Roman and Devanagari).

// ---------- phrase matching (JS \b is ASCII-only, so build our own boundaries) ----------
const W = '[\\p{L}\\p{M}\\p{N}]';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Regex matching any of the phrases as whole words; spaces/hyphens in a phrase match any spacing. */
export function phraseRe(phrases, flags = 'giu') {
  const alts = [...phrases]
    .sort((a, b) => b.length - a.length)
    .map((p) => escapeRe(p.toLowerCase()).replace(/(\\-|\s)+/g, '[\\s-]*'));
  return new RegExp(`(?<!${W})(?:${alts.join('|')})(?!${W})`, flags);
}

/** Like phraseRe but allows Devanagari suffixes (e.g. "ऑर्थोपेडिकला"): left boundary only. */
export function prefixRe(phrases, flags = 'giu') {
  const alts = [...phrases]
    .sort((a, b) => b.length - a.length)
    .map((p) => escapeRe(p.toLowerCase()).replace(/(\\-|\s)+/g, '[\\s-]*'));
  return new RegExp(`(?<!${W})(?:${alts.join('|')})`, flags);
}

export function hasPhrase(text, phrases) {
  return phraseRe(phrases, 'iu').test(text);
}

export const DEVANAGARI = /[ऀ-ॿ]/;

/** Lowercase, unify punctuation and Devanagari digits; keep Devanagari letters. */
export function normalize(text) {
  return String(text ?? '')
    .normalize('NFC')
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    // Digit grouping from transcripts: "60,000" / Indian "1,00,000" -> "60000" / "100000" (never "60, 0").
    .replace(/(?<![\d.,])\d{1,3}(?:,\d{2})*,\d{3}(?![\d,])/g, (m) => m.replace(/,/g, ''))
    .replace(/[’‘`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// ---------- Devanagari -> Latin (simple, tuned for drug-name matching) ----------
const CONS = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', ळ: 'l', व: 'v',
  श: 'sh', ष: 'sh', स: 's', ह: 'h', क़: 'q', ख़: 'kh', ग़: 'g', ज़: 'z', ड़: 'r', ढ़: 'rh', फ़: 'f',
};
const NUKTA_MAP = { क: 'q', ख: 'kh', ग: 'g', ज: 'z', ड: 'r', ढ: 'rh', फ: 'f' };
const VOWELS = { अ: 'a', आ: 'aa', इ: 'i', ई: 'ii', उ: 'u', ऊ: 'uu', ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o', ॲ: 'e', ऍ: 'e' };
const MATRAS = { 'ा': 'aa', 'ि': 'i', 'ी': 'ii', 'ु': 'u', 'ू': 'uu', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e' };
const VIRAMA = '्';
const NUKTA = '़';

export function transliterate(text) {
  const chars = [...String(text ?? '').normalize('NFC')];
  let out = '';
  let pendingA = false;
  const flush = () => {
    if (pendingA) out += 'a';
    pendingA = false;
  };
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const next = chars[i + 1];
    if (CONS[c] !== undefined) {
      flush();
      if (next === NUKTA && NUKTA_MAP[c]) {
        out += NUKTA_MAP[c];
        i++;
      } else out += CONS[c];
      pendingA = true;
    } else if (MATRAS[c] !== undefined) {
      pendingA = false;
      out += MATRAS[c];
    } else if (c === VIRAMA) {
      pendingA = false;
    } else if (c === 'ं' || c === 'ँ') {
      flush();
      out += 'n';
    } else if (c === 'ः') {
      flush();
      out += 'h';
    } else if (VOWELS[c] !== undefined) {
      flush();
      out += VOWELS[c];
    } else if (c === NUKTA) {
      /* stray nukta */
    } else {
      // Non-Devanagari char ends the word: schwa deletion (drop the trailing inherent "a").
      pendingA = false;
      out += c;
    }
  }
  return out; // trailing inherent "a" dropped
}

// ---------- phonetic key + edit distance ----------
/** Phonetic spelling key for fuzzy drug matching across English/Hinglish/transliterated spellings. */
export function phonetic(word) {
  let s = transliterate(String(word ?? '').toLowerCase()).replace(/[^a-z0-9]/g, '');
  s = s
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/chh/g, 'ch')
    .replace(/([kgbdtj])h/g, '$1')
    .replace(/sh/g, 's')
    .replace(/z/g, 'j')
    .replace(/w/g, 'v')
    .replace(/ee|ii/g, 'i')
    .replace(/oo|uu/g, 'u')
    .replace(/aa/g, 'a')
    .replace(/(.)\1+/g, '$1');
  return s;
}

/** Consonant skeleton of the phonetic key. */
export function skeleton(word) {
  return phonetic(word).replace(/[aeiou]/g, '');
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Similarity 0..1 of two words using phonetic keys, boosted when consonant skeletons agree. */
export function similarity(a, b) {
  const pa = phonetic(a), pb = phonetic(b);
  if (!pa || !pb) return 0;
  if (pa === pb) return 1;
  let s = 1 - levenshtein(pa, pb) / Math.max(pa.length, pb.length);
  const ka = skeleton(a), kb = skeleton(b);
  if (ka.length >= 3 && ka === kb) s = Math.max(s, 0.86);
  return s;
}

// ---------- spoken numbers ----------
const NUM_WORDS = {
  // Roman Hindi / Marathi
  ek: 1, ik: 1, teen: 3, tin: 3, char: 4, chaar: 4, chār: 4, paanch: 5, panch: 5, paach: 5, pach: 5, paanc: 5,
  chhe: 6, chhah: 6, chheh: 6, chah: 6, saha: 6, saat: 7, aath: 8, aat: 8, nau: 9, nou: 9, das: 10, dus: 10, daha: 10,
  gyarah: 11, gyara: 11, akra: 11, barah: 12, bara: 12, baara: 12, terah: 13, chaudah: 14, chauda: 14, chaudaa: 14,
  pandrah: 15, pandra: 15, pandhra: 15, solah: 16, sola: 16, satrah: 17, satra: 17, athrah: 18, athara: 18,
  unnis: 19, ekonis: 19, bees: 20, vees: 20, bis: 20, tees: 30, tis: 30, chalis: 40, chaalis: 40, chalees: 40,
  pachaas: 50, pachas: 50, pannas: 50, nabbe: 90, shambhar: 100,
  // English
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, ninety: 90, zero: 0, seventeen: 17, eighteen: 18, nineteen: 19, seventy: 70, eighty: 80,
  // English numbers as transcription writes them in Devanagari ("सिक्स फिफ्टी" = six fifty)
  टेन: 10, ट्वेंटी: 20, ट्वेन्टी: 20, थर्टी: 30, फोर्टी: 40, फ़ोर्टी: 40, फिफ्टी: 50, फ़िफ़्टी: 50, फिफ़्टी: 50, सिक्सटी: 60, सिक्स्टी: 60,
  सेवेंटी: 70, सेवन्टी: 70, एटी: 80, नाइंटी: 90, नाइन्टी: 90, थ्री: 3, फोर: 4, फ़ोर: 4, फाइव: 5, फ़ाइव: 5, फाईव: 5,
  सिक्स: 6, सेवन: 7, सेव्हन: 7, नाइन: 9, ज़ीरो: 0, झीरो: 0, जीरो: 0,
  // Devanagari
  एक: 1, तीन: 3, चार: 4, पांच: 5, पाँच: 5, पाच: 5, छह: 6, छः: 6, छे: 6, सहा: 6, सात: 7, आठ: 8, नौ: 9, नऊ: 9,
  दस: 10, दहा: 10, ग्यारह: 11, अकरा: 11, बारह: 12, बारा: 12, तेरह: 13, तेरा: 13, चौदह: 14, चौदा: 14,
  पंद्रह: 15, पंधरा: 15, सोलह: 16, सोळा: 16, बीस: 20, वीस: 20, तीस: 30, चालीस: 40, चाळीस: 40, पचास: 50,
  पन्नास: 50, शंभर: 100, नब्बे: 90,
};
// Words that are also ordinary words ("do" = give, "don" = don't, "saath" = with): numbers only before a unit.
const CONDITIONAL_NUM = { do: 2, don: 2, दो: 2, दोन: 2, saath: 60, sath: 60, साठ: 60 };
const FRACTIONS = { dhai: 2.5, adhai: 2.5, adich: 2.5, adhich: 2.5, dedh: 1.5, did: 1.5, ढाई: 2.5, अडीच: 2.5, डेढ़: 1.5, डेढ: 1.5, दीड: 1.5 };
const PLUS_HALF = new Set(['saade', 'sade', 'saadhe', 'sadhe', 'साडे', 'साढ़े', 'साढे']);
const MINUS_QUARTER = new Set(['paune', 'pone', 'पौने']);
const MULTIPLIERS = { sau: 100, so: 100, hundred: 100, सौ: 100, हंड्रेड: 100, थाउजेंड: 1000, थाउज़ेंड: 1000, hazaar: 1000, hazar: 1000, hajar: 1000, hajaar: 1000, thousand: 1000, हजार: 1000, हज़ार: 1000 };

// Words that may follow a number (used to decide whether "do"/"don"/"saath" are numbers).
const UNIT_STEMS = [
  'baar', 'bar', 'vel', 'times', 'time', 'din', 'day', 'divas', 'diwas', 'divs', 'haft', 'week', 'aathav', 'mahin', 'month',
  'sau', 'hazar', 'hazaar', 'hajar', 'goli', 'golya', 'tablet', 'tab', 'capsule', 'ml', 'mg', 'kilo', 'kg', 'tarikh', 'saal',
  'sal', 'varsh', 'year', 'chamach', 'spoon', 'dafa', 'she', 'packet', 'paket', 'pkt', 'sachet', 'pudi', 'pouch', 'पैकेट', 'पाकीट', 'पॅकेट', 'पुड',
  'बार', 'वेळ', 'दिन', 'दिवस', 'हफ्त', 'हफ़्त', 'आठवड', 'महिन', 'महीन', 'गोळ', 'गोली', 'सौ', 'हजार', 'हज़ार', 'किलो', 'तारीख', 'साल', 'वर्ष', 'चमच',
];
const isUnitWord = (w) => !!w && UNIT_STEMS.some((u) => w.startsWith(u));

/** Marathi hundreds as one word: "पाचशे" / "paachshe" = 500, "साडेसहाशे" / "sadesahashe" = 650. */
function marathiHundreds(w) {
  const m = /^(.+?)(?:शे|शो|she|sho)$/u.exec(w);
  if (!m) return null;
  let stem = m[1];
  let half = 0;
  for (const p of ['साडे', 'saade', 'sade']) {
    if (stem.startsWith(p) && stem.length > p.length) {
      stem = stem.slice(p.length);
      half = 0.5;
    }
  }
  const map = { ...NUM_WORDS, ...CONDITIONAL_NUM, ...FRACTIONS, दोन: 2, don: 2, paach: 5, pach: 5, saha: 6, sahā: 6, adich: 2.5, did: 1.5, छ: 6, chha: 6 };
  const v = map[stem];
  return typeof v === 'number' && v < 10 ? (v + half) * 100 : null;
}

// English number words (Latin or Devanagari spelling), for strengths said the English way.
const EN_UNIT = new Set(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'थ्री', 'फोर', 'फ़ोर', 'फाइव', 'फ़ाइव', 'फाईव', 'सिक्स', 'सेवन', 'सेव्हन', 'नाइन']);
const EN_TENS = new Set(['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety',
  'टेन', 'ट्वेंटी', 'ट्वेन्टी', 'थर्टी', 'फोर्टी', 'फ़ोर्टी', 'फिफ्टी', 'फ़िफ़्टी', 'फिफ़्टी', 'सिक्सटी', 'सिक्स्टी', 'सेवेंटी', 'सेवन्टी', 'एटी', 'नाइंटी', 'नाइन्टी']);
const EN_ROUND_TENS = new Set(['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'ट्वेंटी', 'ट्वेन्टी', 'थर्टी', 'फोर्टी', 'फ़ोर्टी', 'फिफ्टी', 'फ़िफ़्टी', 'फिफ़्टी', 'सिक्सटी', 'सिक्स्टी', 'सेवेंटी', 'सेवन्टी', 'एटी', 'नाइंटी', 'नाइन्टी']);
// Digit-by-digit ("six five zero" = 650): three or more digit words in a row.
const DIGIT_WORD = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ज़ीरो: 0, झीरो: 0, जीरो: 0, वन: 1, टू: 2, थ्री: 3, फोर: 4, फ़ोर: 4, फाइव: 5, फ़ाइव: 5, फाईव: 5, सिक्स: 6, सेवन: 7, सेव्हन: 7, एट: 8, नाइन: 9 };
const DIGIT_ALT = Object.keys(DIGIT_WORD).sort((a, b) => b.length - a.length).join('|');
const RE_DIGIT_RUN = new RegExp(`(?<![\\p{L}\\p{M}])(?:(?:${DIGIT_ALT})[\\s-]+){2,}(?:${DIGIT_ALT})(?![\\p{L}\\p{M}])`, 'giu');

function wordValue(w, next) {
  if (/^\d+(?:\.\d+)?$/.test(w)) return Number(w);
  if (NUM_WORDS[w] !== undefined) return NUM_WORDS[w];
  if (CONDITIONAL_NUM[w] !== undefined) return isUnitWord(next) || MULTIPLIERS[next] ? CONDITIONAL_NUM[w] : null;
  if (FRACTIONS[w] !== undefined) return FRACTIONS[w];
  return marathiHundreds(w);
}

/**
 * Replace spoken numbers with digits: "saade chhe sau" -> "650", "paanch din" -> "5 din",
 * "दोन वेळा" -> "2 वेळा", "saath hazaar" -> "60000", "saade 6 ml" -> "6.5 ml".
 */
export function numberize(text) {
  // "six five zero" -> "650" (digit by digit), before word-by-word conversion.
  const pre = String(text).replace(RE_DIGIT_RUN, (m) => m.split(/[\s-]+/).map((w) => DIGIT_WORD[w.toLowerCase()]).join(''));
  // Split into word tokens and separators; keep separators verbatim.
  const parts = pre.split(/([\s,;:!?।()]+)/);
  const words = []; // indices of word parts
  parts.forEach((p, i) => {
    if (p && !/^[\s,;:!?।()]+$/.test(p)) words.push(i);
  });
  const lw = (k) => (k < words.length ? parts[words[k]].toLowerCase() : undefined);
  // Only spaces may separate the words of one number ("saade chhe sau"), not commas.
  const joinedBySpace = (k) => /^\s+$/.test(parts[words[k] + 1] ?? '');

  let k = 0;
  while (k < words.length) {
    let total = 0;
    let current = null;
    let j = k;
    let used = 0;
    while (j < words.length) {
      const w = lw(j);
      const next = lw(j + 1);
      if ((PLUS_HALF.has(w) || MINUS_QUARTER.has(w)) && next !== undefined && joinedBySpace(j)) {
        const v = wordValue(next, lw(j + 2));
        if (v === null || current !== null) break;
        // "साडे सहाशे" (half past six hundred) = 650, not 600.5.
        const step = v >= 100 && v % 100 === 0 ? 50 : 0.5;
        current = v + (PLUS_HALF.has(w) ? step : -step / 2);
        j += 2;
        used += 2;
      } else if (MULTIPLIERS[w] !== undefined && used > 0) {
        total += (current ?? 1) * MULTIPLIERS[w];
        current = null;
        j++;
        used++;
      } else {
        const v = wordValue(w, next);
        if (v === null) break;
        if (current !== null) {
          // English compounds only: "twenty five" = 25, "six fifty" = 650, "two fifty" = 250.
          const prevWord = lw(j - 1);
          if (EN_ROUND_TENS.has(prevWord) && EN_UNIT.has(w)) current += v;
          else if (EN_UNIT.has(prevWord) && EN_TENS.has(w) && total === 0) current = current * 100 + v;
          else break;
        } else current = v;
        j++;
        used++;
      }
      if (j < words.length && !joinedBySpace(j - 1)) break;
    }
    if (used > 0) {
      const value = Math.round((total + (current ?? 0)) * 1000) / 1000;
      const first = words[k];
      const last = words[j - 1];
      parts[first] = String(value);
      for (let x = first + 1; x <= last; x++) parts[x] = '';
      // Keep the separator after the run.
      k = j;
    } else k++;
  }
  return parts.join('').replace(/ {2,}/g, ' ');
}

export function titleCase(s) {
  return String(s)
    .trim()
    .split(/\s+/)
    .map((w) => (DEVANAGARI.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ');
}
